// Drives the client tracker against a fake DOM, a fake clock and a fake
// long-poll endpoint: `node .probe/flow.test.mjs`.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../client.js'), 'utf8')

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.parentNode = null
    this.attrs = new Map()
    this.style = {}
    this.dataset = {}
    this.className = ''
    this._text = ''
    this._html = ''
  }
  get nextSibling() {
    if (this.parentNode === null) return null
    const index = this.parentNode.children.indexOf(this)
    return index >= 0 && index + 1 < this.parentNode.children.length ? this.parentNode.children[index + 1] : null
  }
  setAttribute(key, value) { this.attrs.set(key, String(value)) }
  getAttribute(key) { return this.attrs.has(key) ? this.attrs.get(key) : null }
  removeAttribute(key) { this.attrs.delete(key) }
  appendChild(child) { return this.insertBefore(child, null) }
  append(...nodes) { for (const node of nodes) this.appendChild(node) }
  insertBefore(child, reference) {
    if (child.parentNode !== null) child.parentNode.removeChild(child)
    const index = reference === null || reference === undefined ? this.children.length : this.children.indexOf(reference)
    if (index < 0) throw new Error('insertBefore: reference is not a child')
    this.children.splice(index, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentNode = null
  }
  get textContent() { return this._text }
  set textContent(value) { this._text = String(value); this.children = [] }
  get innerHTML() { return this._html }
  set innerHTML(value) { this._html = String(value); this.children = [] }
  getBoundingClientRect() { return { width: 800, height: 320 } }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  querySelectorAll(selector) {
    const name = /^\[([^\]=]+)\]$/.exec(selector)?.[1] ?? null
    if (name === null) return []
    const out = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.attrs.has(name)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
}

const flow = new FakeElement('div')
flow.setAttribute('data-slot', 'conversation.chat.flow')
const running = new FakeElement('div')
running.setAttribute('data-chat-running', '')
flow.appendChild(running)

const documentStub = {
  head: new FakeElement('head'),
  createElement: (tag) => new FakeElement(tag),
  querySelector: (selector) => (selector === '[data-chat-running]' ? running : null),
  querySelectorAll: (selector) => (selector.includes('conversation.chat.flow') ? [flow] : []),
}

const clock = { now: 0, intervals: new Map(), timeouts: new Map(), nextId: 1 }
const windowStub = {
  setInterval: (fn, ms) => { const id = clock.nextId++; clock.intervals.set(id, { fn, ms }); return id },
  clearInterval: (id) => clock.intervals.delete(id),
  setTimeout: (fn, ms) => { const id = clock.nextId++; clock.timeouts.set(id, { fn, deadline: clock.now + ms }); return id },
  clearTimeout: (id) => clock.timeouts.delete(id),
  __ModuleLoader__: { load(definition) { windowStub.captured = definition.factory } },
}
Date.now = () => clock.now

let jobBody = null
const pending = []
const fetchCalls = []
const fetchStub = async (url) => {
  fetchCalls.push(String(url))
  if (String(url).includes('wait=1')) {
    return new Promise((resolve) => pending.push(() => resolve({ ok: true, json: async () => jobBody })))
  }
  return { ok: true, json: async () => jobBody }
}
const wake = () => pending.shift()?.()

const run = new Function('window', 'document', 'fetch', source)
run(windowStub, documentStub, fetchStub)
const exports = windowStub.captured()

const zh = { 'verb.downloading': '正在下载', 'verb.downloaded': '下载完成', 'fallback.file': '文件', 'bytes': '{loaded} / {total}', 'aria': '{verb} {target}' }
const translate = (key, vars) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars?.[name] ?? ''))
exports.apply({ locale: { bind: () => translate, register: () => () => {} }, effect: (fn) => fn() })

const flush = () => new Promise((resolve) => setImmediate(resolve))
async function advance(ms) {
  const end = clock.now + ms
  while (clock.now < end) {
    clock.now = Math.min(end, clock.now + 50)
    for (const [id, timeout] of [...clock.timeouts]) {
      if (timeout.deadline <= clock.now) { clock.timeouts.delete(id); timeout.fn() }
    }
    for (const interval of [...clock.intervals.values()]) interval.fn()
    await flush()
  }
}

let failures = 0
const expect = (ok, label, detail) => {
  if (ok) return
  failures += 1
  console.log('FAIL', label, detail)
}
const card = () => flow.children.find((node) => node.className.includes('dsdm--flow')) ?? null
const says = (node, index) => node?.children[0]?.children[index]?.textContent

const styleTag = documentStub.head.children.find((node) => node.tagName === 'STYLE')
expect(Boolean(styleTag) && styleTag.textContent.includes('dsdm--flow'), 'styles injected')
expect(card() === null, 'nothing rendered before a download')
expect(fetchCalls.filter((url) => url.includes('wait=1')).length === 1, 'one parked request while idle')
expect(clock.intervals.size === 0 && clock.timeouts.size === 0, 'no timers while idle')
await advance(60000)
expect(fetchCalls.length === 1, 'idle costs a single request per minute', String(fetchCalls.length))

jobBody = { active: true, call: 'call-1', command: 'curl -L -o model.bin https://example.com/model.bin', loaded: 2000000, total: 10000000, done: false, failed: false, startedAt: 0 }
wake()
await advance(1200)
const meter = card()
expect(meter !== null, 'meter shown for an active download')
expect(meter !== null && flow.children.indexOf(meter) === flow.children.indexOf(running) - 1, 'meter sits directly above the running row')
expect(says(meter, 1) === '正在下载', 'verb', says(meter, 1))
expect(says(meter, 2) === 'model.bin', 'target', says(meter, 2))
expect(says(meter, 3) === '20%', 'percent', says(meter, 3))
expect(meter?.children[1]?.children[0]?.className.includes('dsdm__segment--fill'), 'fill segment')
expect(meter?.children[1]?.children[0]?.style.width === '20.0%', 'fill width', meter?.children[1]?.children[0]?.style.width)
expect(meter?.children[2]?.textContent === '1.9 MB / 9.5 MB', 'bytes line', meter?.children[2]?.textContent)

jobBody = { active: false, call: 'call-1', command: 'curl -L -o model.bin https://example.com/model.bin', loaded: 10000000, total: 10000000, done: true, failed: false, startedAt: 0 }
await advance(600)
expect(card()?.getAttribute('data-status') === 'ok', 'settled as ok')
expect(card()?.children[1]?.children[0]?.className.includes('dsdm__segment--done'), 'done segment')
await advance(3000)
expect(card() !== null, 'settled meter stays during the hold')
expect(pending.length === 1, 'a parked request waits for the next download')

jobBody = { active: true, call: 'call-2', command: 'wget -O /tmp/big.zip https://example.com/big.zip', loaded: 500, total: 0, done: false, failed: false, startedAt: 0 }
wake()
await advance(1200)
const second = card()
expect(second !== null, 'a new download takes over during the hold')
expect(says(second, 2) === 'big.zip', 'second target', says(second, 2))
expect(second?.children[1]?.children[0]?.className === 'dsdm__segment', 'indeterminate when the size is unknown')
await advance(11000)
expect(card() !== null, 'the takeover cancelled the old hold')

jobBody = { active: false, call: 'call-2', command: 'wget -O /tmp/big.zip https://example.com/big.zip', loaded: 9000, total: 0, done: true, failed: false, startedAt: 0 }
await advance(600)
expect(card()?.getAttribute('data-status') === 'ok', 'second download settles ok')
await advance(11000)
expect(card() === null, 'meter removed after the hold')
expect(clock.intervals.size === 0, 'no interval left after the hold')

console.log(failures === 0 ? 'all flow checks passed' : failures + ' failing checks')
process.exitCode = failures === 0 ? 0 : 1