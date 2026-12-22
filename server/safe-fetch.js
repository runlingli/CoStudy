// Server-side fetch for user-supplied links, hardened against SSRF.
//
// Users paste arbitrary URLs, so the server must never be tricked into
// requesting its own internal network (localhost services, cloud metadata,
// private LAN ranges). Every hostname is resolved here and the socket is
// pinned to the address that passed the check, so a DNS answer cannot change
// between validation and connection. Redirects are followed manually and each
// hop is validated again.

import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'

const blockList = new net.BlockList()
for (const [addr, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes broadcast
]) {
  blockList.addSubnet(addr, prefix, 'ipv4')
}
for (const [addr, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is unwrapped and checked as IPv4 in
  // isBlockedAddress. Adding ::ffff:0:0/96 here would make BlockList match
  // every IPv4 address.
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
]) {
  blockList.addSubnet(addr, prefix, 'ipv6')
}

export function isBlockedAddress(address) {
  const family = net.isIP(address)
  if (family === 0) return true
  if (family === 6) {
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return blockList.check(mapped[1], 'ipv4')
    return blockList.check(address, 'ipv6')
  }
  return blockList.check(address, 'ipv4')
}

// dns.lookup replacement used by the HTTP agent: resolves the name and refuses
// to connect if any returned address is internal.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err)
    const list = Array.isArray(addresses) ? addresses : [addresses]
    if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
      const e = new Error(`blocked address for ${hostname}`)
      e.code = 'EBLOCKED'
      return callback(e)
    }
    if (options && options.all) return callback(null, list)
    callback(null, list[0].address, list[0].family)
  })
}

export function checkUrl(raw) {
  let u
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, reason: 'invalid URL' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: 'only http and https links are allowed' }
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'links with credentials are not allowed' }
  }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && isBlockedAddress(host)) {
    return { ok: false, reason: 'internal addresses are not allowed' }
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    return { ok: false, reason: 'internal addresses are not allowed' }
  }
  return { ok: true, url: u }
}

function requestOnce(u, { headers, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http
    const req = lib.get(
      u,
      { headers, lookup: guardedLookup, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          return resolve({ status, location: res.headers.location })
        }
        const chunks = []
        let size = 0
        res.on('data', (c) => {
          size += c.length
          if (size > maxBytes) {
            chunks.push(c.subarray(0, c.length - (size - maxBytes)))
            res.destroy()
            return
          }
          chunks.push(c)
        })
        const done = () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') })
        res.on('end', done)
        res.on('close', done)
        res.on('error', reject)
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

// Fetch a user-supplied URL and return its text, or { ok: false, reason }.
export async function safeFetchText(
  raw,
  { headers = {}, timeoutMs = 8000, maxBytes = 1_500_000, maxRedirects = 3 } = {},
) {
  let target = raw
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const checked = checkUrl(target)
    if (!checked.ok) return checked
    let r
    try {
      r = await requestOnce(checked.url, { headers, timeoutMs, maxBytes })
    } catch (e) {
      return { ok: false, reason: e.code === 'EBLOCKED' ? 'internal addresses are not allowed' : e.message }
    }
    if (r.location) {
      target = new URL(r.location, checked.url).toString()
      continue
    }
    if (r.status < 200 || r.status >= 300) return { ok: false, reason: `HTTP ${r.status}` }
    return { ok: true, text: r.body, finalUrl: checked.url.toString() }
  }
  return { ok: false, reason: 'too many redirects' }
}
