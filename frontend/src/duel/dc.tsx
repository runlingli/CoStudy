// A small runtime for the design canvas component format: a template with
// {{ bindings }}, <sc-if> and <sc-for>, driven by a class whose renderVals()
// returns the values. It lets the duel prototype run unchanged inside React.
import { Component, Fragment, createElement, type ReactNode } from 'react'

type Scope = Record<string, unknown>[]

const ATTR: Record<string, string> = {
  class: 'className', for: 'htmlFor', onclick: 'onClick', onchange: 'onChange',
  oninput: 'onInput', tabindex: 'tabIndex', readonly: 'readOnly', 'xlink:href': 'xlinkHref',
}
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const BIND = /\{\{\s*([\w.]+)\s*\}\}/g
const ONLY = /^\{\{\s*([\w.]+)\s*\}\}$/

function look(scope: Scope, path: string): unknown {
  const [head, ...rest] = path.split('.')
  let v: unknown
  for (let i = scope.length - 1; i >= 0; i -= 1) if (head in scope[i]) { v = scope[i][head]; break }
  for (const k of rest) v = v == null ? undefined : (v as Record<string, unknown>)[k]
  return v
}
const fill = (s: string, scope: Scope) => {
  const m = s.match(ONLY)
  if (m) return look(scope, m[1])
  return s.indexOf('{{') < 0 ? s : s.replace(BIND, (_, p) => { const v = look(scope, p); return v == null ? '' : String(v) })
}
function css(s: string) {
  const o: Record<string, string> = {}
  s.split(';').forEach((d) => {
    const i = d.indexOf(':')
    if (i < 0) return
    const k = d.slice(0, i).trim(), v = d.slice(i + 1).trim()
    if (k) o[k.startsWith('--') ? k : camel(k)] = v
  })
  return o
}

function node(n: Node, scope: Scope, key: number): ReactNode {
  if (n.nodeType === 3) {
    const t = n.textContent || ''
    return t.indexOf('{{') < 0 ? t : String(fill(t, scope) ?? '')
  }
  if (n.nodeType !== 1) return null
  const e = n as Element, tag = e.localName
  if (tag === 'sc-if') return look(scope, (e.getAttribute('value') || '').replace(/[{}\s]/g, '')) ? kids(e, scope, key) : null
  if (tag === 'sc-for') {
    const list = look(scope, (e.getAttribute('list') || '').replace(/[{}\s]/g, '')) as unknown[] | undefined
    const as = e.getAttribute('as') || 'it'
    return (list || []).map((x, i) => kids(e, [...scope, { [as]: x }], i))
  }
  const props: Record<string, unknown> = { key }
  for (const a of Array.from(e.attributes)) {
    if (a.name.startsWith('hint-')) continue
    const name = ATTR[a.name] || (a.name.startsWith('aria-') || a.name.startsWith('data-') ? a.name : camel(a.name))
    let v = fill(a.value, scope)
    if (name === 'style' && typeof v === 'string') v = css(v)
    if (name === 'disabled' && typeof v !== 'boolean') v = v === 'true' || v === ''
    if (name === 'ref' && typeof v !== 'function') continue
    props[name] = v
  }
  if (tag === 'textarea' || tag === 'input') {
    if (!('onChange' in props)) props.readOnly = true
    return createElement(tag, props)
  }
  const c = Array.from(e.childNodes).map((x, i) => node(x, scope, i))
  return createElement(tag, props, ...c)
}
const kids = (e: Element, scope: Scope, key: number): ReactNode =>
  createElement(Fragment, { key }, ...Array.from(e.childNodes).map((x, i) => node(x, scope, i)))

const cache = new Map<string, Element>()
export function parse(html: string): Element {
  let root = cache.get(html)
  if (!root) {
    const d = new DOMParser().parseFromString('<body><div>' + html + '</div></body>', 'text/html')
    // drop whitespace between tags so React does not render stray text nodes in svg
    const w = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT)
    const dead: Node[] = []
    while (w.nextNode()) if (!/\S/.test(w.currentNode.textContent || '')) dead.push(w.currentNode)
    dead.forEach((x) => x.parentNode?.removeChild(x))
    root = d.body.firstElementChild as Element
    cache.set(html, root)
  }
  return root
}

export function render(html: string, vals: Record<string, unknown>): ReactNode {
  const root = parse(html)
  return Array.from(root.childNodes).map((x, i) => node(x, [vals], i))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class DCLogic<P = any, S = any> extends Component<P, S> {
  static template = ''
  renderVals(): Record<string, unknown> { return {} }
  render() { return render((this.constructor as typeof DCLogic).template, this.renderVals()) }
}
