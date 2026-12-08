/**
 * Host-side checks for the download meter: parked waits, wake-up, timeout,
 * call lookups and settled payloads. Runs against the real module with a fake
 * web server and session feed: `node .probe/host.test.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'

function mount() {
  let handler = null
  let feed = null
  const ctx = {
    effect: (fn) => fn(),
    on: (name, listener) => {
      if (name === 'session/event') feed = listener
    },
    workingDirectory: { get: () => '/tmp' },
    webServer: {
      register: (route) => {
        handler = route.handler
      },
    },
  }
  apply(ctx)
  return { handler, fire: (event) => feed(null, event) }
}

function request(handler, query) {
  const closers = []
  const res = {
    body: '',
    writableEnded: false,
    destroyed: false,
    writeHead(status) {
      this.status = status
    },
    end(chunk) {
      this.body += String(chunk ?? '')
      this.writableEnded = true
    },
    on(name, listener) {
      if (name === 'close') closers.push(listener)
    },
  }
  handler({ url: '/dsh-download-meter/progress' + query }, res)
  return res
}

const body = (res) => JSON.parse(res.body)
const start = (callId, command) =>
  ({ type: 'tool/call', data: { callId, name: 'bash', arguments: JSON.stringify({ command }) } })
const finish = (callId, isError = false) => ({ type: 'tool/result', data: { message: { source: { callId }, isError } } })

test('an idle request without wait answers at once', () => {
  const { handler } = mount()
  assert.deepEqual(body(request(handler, '')), { active: false })
})

test('a parked wait wakes up when a download starts', () => {
  const { handler, fire } = mount()
  const parked = request(handler, '?wait=1')
  assert.equal(parked.body, '')
  fire(start('c1', 'curl -s -o out.bin http://127.0.0.1:9/x'))
  const reply = body(parked)
  assert.equal(reply.active, true)
  assert.equal(reply.call, 'c1')
  assert.equal(reply.wait, true)
  assert.match(reply.command, /curl -s -o out\.bin/)
  fire(finish('c1'))
})

test('a parked wait gives up after the window', () => {
  const { handler } = mount()
  const real = globalThis.setTimeout
  let scheduled = null
  globalThis.setTimeout = (fn) => {
    scheduled = fn
    return 1
  }
  let res
  try {
    res = request(handler, '?wait=1')
  } finally {
    globalThis.setTimeout = real
  }
  assert.equal(res.body, '')
  assert.equal(typeof scheduled, 'function')
  scheduled()
  assert.deepEqual(body(res), { active: false, wait: true })
})

test('call lookups report progress and the settled result', () => {
  const { handler, fire } = mount()
  const dir = mkdtempSync(join(tmpdir(), 'dsh-dm-'))
  const file = join(dir, 'out.bin')
  writeFileSync(file, Buffer.alloc(4199, 7))
  fire(start('c2', `curl -s -o ${file} http://127.0.0.1:9/x`))
  const running = body(request(handler, '?call=c2'))
  assert.equal(running.active, true)
  assert.equal(running.loaded, 0)
  assert.deepEqual(body(request(handler, '?call=missing')), { active: false })
  fire(finish('c2'))
  const done = body(request(handler, '?call=c2'))
  assert.equal(done.active, false)
  assert.equal(done.done, true)
  assert.equal(done.failed, false)
  assert.equal(done.loaded, 4199)
})

test('a failed result is reported as failure', () => {
  const { handler, fire } = mount()
  fire(start('c3', 'wget -O out.bin http://127.0.0.1:9/x'))
  fire(finish('c3', true))
  const reply = body(request(handler, '?call=c3'))
  assert.equal(reply.active, false)
  assert.equal(reply.failed, true)
})