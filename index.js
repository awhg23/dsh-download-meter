/**
 * Host half of the download meter: follows the bytes curl/wget write, and
 * serves them on a local endpoint. Idle pages park on `?wait=1` (no polling),
 * and a new download wakes every parked request at once.
 *
 * The Client half owns every pixel; this module only measures.
 */
import { statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'

export const name = 'download-meter'
export const inject = ['webServer', 'workingDirectory']

const PROGRESS_PATH = '/dsh-download-meter/progress'
const SAMPLE_MS = 250
const WAIT_MS = 25000
const PROBE_TIMEOUT_MS = 3000
const MAX_TRACK_MS = 6 * 60 * 60 * 1000
const RETENTION_MS = 5000
const MAX_TRACKERS = 32
const SEPARATORS = new Set(['|', '||', '&&', '&', ';', '>', '>>', '<', '<<'])

const trackers = new Map()
const waiters = new Set()

/** Split a shell command into tokens while keeping quoted text in one token. */
function tokenize(text) {
  const tokens = []
  let current = ''
  let quote = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = ''
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) current += text[++i]
      else current += ch
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '\\' && i + 1 < text.length) current += text[++i]
    else if (/\s/.test(ch)) {
      if (current) tokens.push(current)
      current = ''
    } else current += ch
  }
  if (current) tokens.push(current)
  return tokens
}

/** Split tokens into simple command segments at shell operators. */
function segments(tokens) {
  const out = []
  let current = []
  for (const token of tokens) {
    if (!SEPARATORS.has(token)) {
      current.push(token)
      continue
    }
    if (current.length) out.push(current)
    current = []
  }
  if (current.length) out.push(current)
  return out
}

function remoteName(url) {
  if (!url) return null
  try {
    return decodeURIComponent(basename(new URL(url).pathname)) || null
  } catch {
    const tail = String(url).split(/[?#]/)[0]
    return decodeURIComponent(tail.slice(tail.lastIndexOf('/') + 1)) || null
  }
}

function parseCurl(args) {
  let output = null
  let remote = false
  let dir = null
  let url = null
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '-o' || token === '--output') output = args[++i] ?? null
    else if (token.startsWith('--output=')) output = token.slice(9)
    else if (token === '-O' || token === '--remote-name') remote = true
    else if (token === '--output-dir') dir = args[++i] ?? null
    else if (token.startsWith('--output-dir=')) dir = token.slice(13)
    else if (token === '--url') url = args[++i] ?? null
    else if (token.startsWith('--url=')) url = token.slice(6)
    else if (!url && /^https?:\/\//.test(token)) url = token
  }
  if (output === '-' || (!output && !remote)) return null
  const base = output ?? remoteName(url)
  return base ? { url, path: dir && !isAbsolute(base) ? resolve(dir, base) : base } : null
}

function parseWget(args) {
  let output = null
  let url = null
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '-O' || token === '--output-document') output = args[++i] ?? null
    else if (token.startsWith('--output-document=')) output = token.slice(18)
    else if (!url && /^https?:\/\//.test(token)) url = token
  }
  if (!url || output === '-') return null
  const name = output ?? remoteName(url)
  return name ? { url, path: name } : null
}

/** Resolve the file a curl/wget command writes, or null when it streams. */
export function parseDownloadCommand(command) {
  for (const tokens of segments(tokenize(String(command ?? '')))) {
    for (let i = 0; i < tokens.length; i += 1) {
      const tool = basename(tokens[i])
      if (tool !== 'curl' && tool !== 'wget') continue
      const parsed = tool === 'curl' ? parseCurl(tokens.slice(i + 1)) : parseWget(tokens.slice(i + 1))
      if (parsed) return parsed
    }
  }
  return null
}

/** The most recently started tracker that has not settled yet. */
function newestActive() {
  let newest
  for (const tracker of trackers.values()) {
    if (tracker.done || tracker.failed) continue
    if (newest === undefined || tracker.startedAt > newest.startedAt) newest = tracker
  }
  return newest
}

function payload(tracker) {
  if (tracker === undefined) return { active: false }
  return {
    active: !(tracker.done || tracker.failed),
    call: tracker.callId,
    command: tracker.command,
    loaded: tracker.loaded,
    total: tracker.total,
    done: tracker.done,
    failed: tracker.failed,
    startedAt: tracker.startedAt,
  }
}

/** Parked requests wake here as soon as a download starts. */
function flushWaiters() {
  const tracker = newestActive()
  if (tracker === undefined) return
  for (const waiter of [...waiters]) waiter.finish(tracker)
}

function stopTracking(callId) {
  const tracker = trackers.get(callId)
  if (tracker === undefined) return
  if (tracker.timer !== null) clearInterval(tracker.timer)
  trackers.delete(callId)
}

/** Mark a tracker finished; it stays readable for a short retention window. */
function settle(callId, done, failed) {
  const tracker = trackers.get(callId)
  if (tracker === undefined) return
  try {
    tracker.loaded = statSync(tracker.path).size
  } catch {
    // The command may delete its own file: keep the last measured size.
  }
  if (done && !failed && tracker.total > 0) tracker.loaded = tracker.total
  tracker.done = done
  tracker.failed = failed
  if (tracker.timer !== null) clearInterval(tracker.timer)
  tracker.timer = null
  const timer = setTimeout(() => stopTracking(callId), RETENTION_MS)
  timer.unref?.()
}

function sample(callId, tracker) {
  try {
    const size = statSync(tracker.path).size
    tracker.loaded = size
    if (tracker.total > 0 && size >= tracker.total) settle(callId, true, false)
  } catch {
    // Not created yet (or removed): keep the last known numbers.
  }
  if (Date.now() - tracker.startedAt > MAX_TRACK_MS) settle(callId, true, true)
}

function startTracking(callId, cwd, parsed, command) {
  stopTracking(callId)
  if (trackers.size >= MAX_TRACKERS) stopTracking(trackers.keys().next().value)
  const tracker = {
    callId,
    command,
    path: isAbsolute(parsed.path) ? parsed.path : resolve(cwd, parsed.path),
    url: parsed.url,
    loaded: 0,
    total: 0,
    done: false,
    failed: false,
    startedAt: Date.now(),
    timer: null,
  }
  trackers.set(callId, tracker)
  tracker.timer = setInterval(() => sample(callId, tracker), SAMPLE_MS)
  tracker.timer.unref?.()
  probeTotal(tracker.url).then((total) => {
    if (total > 0) tracker.total = total
  }, () => {})
  flushWaiters()
}

/**
 * Probe the response size: HEAD first, then a one-byte ranged GET, then a plain
 * GET whose body is cancelled as soon as the headers arrive. Some CDNs (the
 * Cloudflare speed endpoint, for one) answer 403 to HEAD and to Range, so one
 * probe method is not enough.
 */
async function probeTotal(url) {
  const headers = { 'user-agent': 'dsh-download-meter/1' }
  const attempt = async (run) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    timer.unref?.()
    try {
      return await run(controller.signal)
    } finally {
      clearTimeout(timer)
    }
  }
  const lengthOf = (response) => {
    const length = Number(response.headers.get('content-length'))
    return response.ok && Number.isFinite(length) && length > 0 ? length : 0
  }
  const discard = (response) => {
    response.body?.cancel?.().catch(() => {})
  }

  const head = await attempt(async (signal) => lengthOf(await fetch(url, { method: 'HEAD', redirect: 'follow', signal, headers }))).catch(() => 0)
  if (head > 0) return head

  const ranged = await attempt(async (signal) => {
    const response = await fetch(url, { method: 'GET', redirect: 'follow', signal, headers: { ...headers, range: 'bytes=0-0' } })
    if (response.status !== 206) return lengthOf(response)
    const total = Number(/\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? 0)
    discard(response)
    return total
  }).catch(() => 0)
  if (ranged > 0) return ranged

  return attempt(async (signal) => {
    const response = await fetch(url, { method: 'GET', redirect: 'follow', signal, headers })
    const total = lengthOf(response)
    discard(response)
    return total
  }).catch(() => 0)
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function handleProgress(req, res) {
  const url = new URL(String(req.url ?? '/'), 'http://localhost')
  const call = url.searchParams.get('call')
  if (call !== null) return sendJson(res, 200, payload(trackers.get(call)))
  const active = newestActive()
  if (active !== undefined) return sendJson(res, 200, payload(active))
  if (url.searchParams.get('wait') !== '1') return sendJson(res, 200, { active: false })

  let timer = null
  const waiter = {
    finish(tracker) {
      if (timer === null) return
      clearTimeout(timer)
      timer = null
      waiters.delete(waiter)
      if (res.destroyed || res.writableEnded) return
      sendJson(res, 200, { ...payload(tracker), wait: true })
    },
  }
  timer = setTimeout(() => waiter.finish(undefined), WAIT_MS)
  timer.unref?.()
  waiters.add(waiter)
  res.on('close', () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    waiters.delete(waiter)
  })
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: PROGRESS_PATH, handler: handleProgress }),
    'download-meter: progress endpoint',
  )

  ctx.on('session/event', (session, event) => {
    if (event.type === 'tool/result') {
      const message = event.data?.message
      const callId = String(message?.source?.callId ?? '')
      if (callId) settle(callId, true, Boolean(message.isError))
      return
    }
    if (event.type !== 'tool/call') return
    const data = event.data
    if (String(data?.name ?? '').toLowerCase() !== 'bash') return
    let args = null
    try {
      args = JSON.parse(String(data.arguments ?? ''))
    } catch {
      return
    }
    const command = typeof args?.command === 'string' ? args.command : ''
    const callId = String(data.callId ?? '')
    if (!command || !callId) return
    const parsed = parseDownloadCommand(command)
    if (parsed === null) return
    let cwd = ''
    try {
      cwd = ctx.workingDirectory.get(session) ?? ''
    } catch {
      cwd = ''
    }
    startTracking(callId, cwd || process.cwd(), parsed, command)
  })
}