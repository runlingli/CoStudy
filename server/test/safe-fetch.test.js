import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { checkUrl, isBlockedAddress, safeFetchText } from '../safe-fetch.js'

test('blocks internal and special addresses', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.5', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '100.64.0.1']) {
    assert.equal(isBlockedAddress(a), true, a)
  }
  for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) {
    assert.equal(isBlockedAddress(a), false, a)
  }
})

test('rejects bad schemes, credentials and localhost names', () => {
  assert.equal(checkUrl('file:///etc/passwd').ok, false)
  assert.equal(checkUrl('ftp://example.com').ok, false)
  assert.equal(checkUrl('http://user:pw@example.com').ok, false)
  assert.equal(checkUrl('http://localhost:3000').ok, false)
  assert.equal(checkUrl('http://[::1]/').ok, false)
  assert.equal(checkUrl('http://169.254.169.254/latest/meta-data').ok, false)
  assert.equal(checkUrl('https://example.com/a').ok, true)
})

test('refuses to fetch a local server, directly or by hostname', async () => {
  const srv = http.createServer((req, res) => res.end('secret')).listen(0, '127.0.0.1')
  await new Promise((r) => srv.once('listening', r))
  const port = srv.address().port
  try {
    const direct = await safeFetchText(`http://127.0.0.1:${port}/`)
    assert.equal(direct.ok, false)
    const named = await safeFetchText(`http://localtest.me:${port}/`)
    assert.equal(named.ok, false)
  } finally {
    srv.close()
  }
})
