/**
 * Client half of the download-meter bundle: one small bar inside the Chat flow,
 * directly above the "thinking" row. The Host measures; this file paints.
 *
 * Idle costs nothing: the browser parks one long-poll request (`?wait=1`) and
 * starts no timers. A download wakes that request, then the bar polls the call
 * twice a second while it runs and holds the final state for HOLD_MS.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-download-meter',
  factory(require) {
    const NS = 'download-meter'
    const PROGRESS_PATH = '/dsh-download-meter/progress'
    const POLL_MS = 500      // one request per 500ms while a download runs
    const RETRY_MS = 1500    // idle retry when the Host endpoint is unreachable
    const HOLD_MS = 10000    // keep the settled bar on screen this long
    const TICK_MS = 250      // re-anchor the node while a job lives

    const DICTIONARIES = {
      zh: { 'verb.downloading': '正在下载', 'verb.installing': '正在安装', 'verb.downloaded': '下载完成', 'verb.installed': '安装完成', 'verb.failed.download': '下载失败', 'verb.failed.install': '安装失败', 'fallback.file': '文件', 'fallback.repository': '代码仓库', 'fallback.image': '镜像', 'fallback.model': '模型', 'fallback.package': '依赖包', 'bytes': '{loaded} / {total}', 'aria': '{verb} {target}' },
      en: { 'verb.downloading': 'Downloading', 'verb.installing': 'Installing', 'verb.downloaded': 'Downloaded', 'verb.installed': 'Installed', 'verb.failed.download': 'Download failed', 'verb.failed.install': 'Install failed', 'fallback.file': 'file', 'fallback.repository': 'repository', 'fallback.image': 'image', 'fallback.model': 'model', 'fallback.package': 'dependencies', 'bytes': '{loaded} / {total}', 'aria': '{verb} {target}' },
    }
    const ACTIVE_VERBS = { download: 'verb.downloading', install: 'verb.installing' }
    const DONE_VERBS = { download: 'verb.downloaded', install: 'verb.installed' }
    const FAILED_VERBS = { download: 'verb.failed.download', install: 'verb.failed.install' }

    const CSS = `
.dsdm{--dsdm-accent:var(--dsh-claude-custom-accent,#d97757);--dsdm-track:rgba(120,96,80,.16);display:flex;flex-direction:column;gap:4px;font:inherit;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));color:var(--dsw-alias-label-secondary);user-select:none;animation:dsdm-enter 200ms ease-out both}
body[data-ds-dark-theme] .dsdm{--dsdm-track:rgba(255,255,255,.11)}
.dsdm--flow{margin:10px 0 6px;width:min(320px,100%);max-width:100%;pointer-events:none}
.dsdm__head{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}
.dsdm__icon{display:inline-flex;flex:none;color:var(--dsdm-accent)}
.dsdm__icon svg{display:block;width:12px;height:12px}
.dsdm[data-status='ok'] .dsdm__icon{color:var(--dsw-alias-state-success-primary)}
.dsdm[data-status='failed'] .dsdm__icon{color:var(--dsw-alias-state-error-primary)}
.dsdm__verb{flex:none;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dsdm[data-status='failed'] .dsdm__verb{color:var(--dsw-alias-state-error-primary)}
.dsdm__target{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsdm__time{margin-left:auto;flex:none;padding-left:8px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;letter-spacing:.01em}
.dsdm__track{position:relative;height:3px;border-radius:999px;overflow:hidden;background:var(--dsdm-track)}
.dsdm:not([data-status]) .dsdm__track{box-shadow:0 0 10px color-mix(in srgb,var(--dsdm-accent) 32%,transparent)}
.dsdm__segment{position:absolute;top:0;bottom:0;left:0;width:42%;border-radius:999px;transform-origin:left center;background:linear-gradient(90deg,transparent 0%,var(--dsdm-accent) 26%,rgba(255,255,255,.78) 58%,var(--dsdm-accent) 84%,transparent 100%);animation:dsdm-sweep 1.9s cubic-bezier(.45,0,.55,1) infinite}
.dsdm__segment--done{width:100%;background:var(--dsdm-accent);animation:dsdm-finish 300ms cubic-bezier(.22,1,.36,1) both}
.dsdm__segment--failed{width:100%;background:var(--dsw-alias-state-error-primary);animation:dsdm-finish 300ms cubic-bezier(.22,1,.36,1) both}
.dsdm__segment--fill{width:0%;background:var(--dsdm-accent);box-shadow:0 0 6px color-mix(in srgb,var(--dsdm-accent) 45%,transparent);animation:none;transition:width 260ms ease-out}
.dsdm__bytes{font-variant-numeric:tabular-nums;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px);line-height:1;color:var(--dsw-alias-label-tertiary)}
@keyframes dsdm-enter{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}
@keyframes dsdm-sweep{0%{transform:translateX(-105%)}100%{transform:translateX(252%)}}
@keyframes dsdm-finish{from{opacity:.7;transform:scaleX(.55)}to{opacity:1;transform:scaleX(1)}}
@media (prefers-reduced-motion:reduce){.dsdm,.dsdm__segment,.dsdm__segment--done,.dsdm__segment--failed{animation:none!important;transition:none!important}.dsdm__segment{width:100%;transform:none;opacity:.55;background:linear-gradient(90deg,transparent 0%,var(--dsdm-accent) 50%,transparent 100%)}.dsdm__segment--done{opacity:1;background:var(--dsdm-accent)}.dsdm__segment--failed{opacity:1;background:var(--dsw-alias-state-error-primary)}}
`

    /** Options that consume the following token, per command family. */
    const GIT_VALUE_FLAGS = new Set(['--depth', '--branch', '-b', '--origin', '-o', '--reference', '--separate-git-dir', '-c', '--config', '--upload-pack', '--template', '--jobs', '-j', '--filter', '--shallow-since', '--shallow-exclude', '--revision', '--reference-if-able'])
    const DOCKER_VALUE_FLAGS = new Set(['--platform', '--os', '--arch', '--variant'])
    const GH_VALUE_FLAGS = new Set(['--pattern', '-p', '--dir', '-D', '--archive', '-A', '--output', '-O', '--repo', '-R', '--name'])
    const MODEL_VALUE_FLAGS = new Set(['--include', '--exclude', '--local-dir', '--revision', '--token', '--cache-dir'])
    const NPM_VALUE_FLAGS = new Set(['--registry', '--prefix', '--cache', '--store-dir', '--filter', '--workspace', '-w', '--save-prefix', '--tag', '--omit', '--include', '--os', '--cpu', '--libc', '--python', '--global-dir', '--target', '--depth', '--before', '--changed'])
    const PIP_VALUE_FLAGS = new Set(['-i', '--index-url', '--extra-index-url', '-t', '--target', '--prefix', '--root', '--python-version', '--platform', '--implementation', '--abi', '--upgrade-strategy', '--src', '-e', '--editable'])
    const CONDA_VALUE_FLAGS = new Set(['-c', '--channel', '-n', '--name', '-p', '--prefix', '--file'])
    const POETRY_VALUE_FLAGS = new Set(['--group', '-G', '--source', '--python', '--with', '--without', '-E'])
    const CARGO_VALUE_FLAGS = new Set(['--version', '--features', '--toolchain', '--git', '--branch', '--rev', '--path', '--tag'])
    const SUDO_VALUE_FLAGS = new Set(['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U'])

    /** First bare operand of a shell tail: skip options and their values. */
    function firstOperand(tail, valueFlags) {
      let skipValue = false
      for (const raw of String(tail ?? '').trim().split(/\s+/).filter(Boolean)) {
        const token = raw.replace(/^["']|["']$/g, '')
        if (token === '') continue
        if (skipValue) { skipValue = false; continue }
        if (token === '>' || token === '>>' || token === '&&' || token === '||' || token === ';') break
        if (token.startsWith('-')) {
          if (valueFlags && !token.includes('=') && valueFlags.has(token.split('=')[0])) skipValue = true
          continue
        }
        return token
      }
      return ''
    }

    /** Trailing name of a repository URL, scp-style path, or directory. */
    function repoName(source) {
      if (!source) return ''
      return (String(source).replace(/\/+$/, '').split(/[/:]/).filter(Boolean).pop() || '').replace(/\.git$/i, '')
    }

    /** File name of a URL when it has one, else its bare host. */
    function urlLabel(url) {
      try {
        const parsed = new URL(url)
        const segments = parsed.pathname.split('/').filter(Boolean)
        let last = segments[segments.length - 1] || ''
        try { last = decodeURIComponent(last) } catch { /* keep the raw segment */ }
        return /\.[a-z0-9]{1,8}$/i.test(last) ? last : parsed.hostname.replace(/^www\./i, '')
      } catch {
        return url.split(/[/?#]/).filter(Boolean).pop() || ''
      }
    }

    /** A package-manager description: name the first package when there is one. */
    function installRule(valueFlags) {
      return (match) => {
        const operand = firstOperand(match[1], valueFlags)
        return operand ? { kind: 'install', target: operand } : { kind: 'install', generic: 'package' }
      }
    }

    /** Shell segments in execution order: one command word plus its tail. */
    function commandSegments(command) {
      return String(command).split(/\n|;|&&|\|\||\|/).map((part) => part.trim()).filter(Boolean)
    }

    /** Drop leading `sudo` options so the wrapped command word leads. */
    function stripLeadingOptions(text) {
      const tokens = text.split(/\s+/).filter(Boolean)
      let index = 0
      while (index < tokens.length && tokens[index].startsWith('-')) {
        const flag = tokens[index].split('=')[0]
        const inline = tokens[index].includes('=')
        index += 1
        if (!inline && SUDO_VALUE_FLAGS.has(flag)) index += 1
      }
      return tokens.slice(index).join(' ')
    }

    /** Drop wrappers (`sudo`, `env`, VARIABLE=value) so the real command word leads. */
    function unwrapSegment(segment) {
      let text = segment
      if (/^(?:sudo|doas)\b/.test(text)) text = stripLeadingOptions(text.replace(/^(?:sudo|doas)\b\s*/, ''))
      for (let guard = 0; guard < 4; guard += 1) {
        const match = /^(?:time|env|nohup|command|exec|nice|xargs)\s+([\s\S]*)$/.exec(text)
          || /^[A-Za-z_][A-Za-z0-9_]*=\S*\s+([\s\S]*)$/.exec(text)
        if (!match) return text
        text = match[1].trim()
      }
      return text
    }

    const downloadUrl = (tail) => {
      const url = /(https?:\/\/[^\s'"`|]+)/.exec(tail)
      return url ? { kind: 'download', target: urlLabel(url[1]) } : { kind: 'download', generic: 'file' }
    }

    /** Rules match the leading command word of one segment, not text inside it. */
    const SEGMENT_RULES = [
      { re: /^git\s+(clone|pull|fetch)\b([\s\S]*)$/i, describe: (m) => { const target = repoName(firstOperand(m[2], GIT_VALUE_FLAGS)); return { kind: 'download', ...(target ? { target } : { generic: 'repository' }) } } },
      { re: /^(?:curl|wget)\b([\s\S]*)$/i, describe: (m) => { const out = /(?:^|\s)(?:-o|--output)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(m[1]); const name = out ? (out[1] || out[2] || out[3] || '').split('/').filter(Boolean).pop() : ''; return name ? { kind: 'download', target: name } : downloadUrl(m[1]) } },
      { re: /^(?:aria2c|axel|yt-dlp|youtube-dl)\b([\s\S]*)$/i, describe: (m) => downloadUrl(m[1]) },
      { re: /^gh\s+(?:repo\s+clone|release\s+download)\b([\s\S]*)$/i, describe: (m) => { const repo = /(?:^|\s)(?:-R|--repo)(?:\s+|=)(\S+)/.exec(m[1]); const target = repoName(repo ? repo[1] : firstOperand(m[1], GH_VALUE_FLAGS)); return { kind: 'download', ...(target ? { target } : { generic: 'repository' }) } } },
      { re: /^(?:docker|podman)\s+pull\b([\s\S]*)$/i, describe: (m) => { const target = firstOperand(m[1], DOCKER_VALUE_FLAGS); return target ? { kind: 'download', target } : { kind: 'download', generic: 'image' } } },
      { re: /^(?:ollama|hf|huggingface-cli)\s+(?:pull|download)\b([\s\S]*)$/i, describe: (m) => { const target = firstOperand(m[1], MODEL_VALUE_FLAGS); return target ? { kind: 'download', target } : { kind: 'download', generic: 'model' } } },
      { re: /^(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b([\s\S]*)$/i, describe: installRule(NPM_VALUE_FLAGS) },
      { re: /^pip3?\s+install\b([\s\S]*)$/i, describe: installRule(PIP_VALUE_FLAGS) },
      { re: /^python[0-9.]*\s+-m\s+pip\s+install\b([\s\S]*)$/i, describe: installRule(PIP_VALUE_FLAGS) },
      { re: /^uv\s+(?:pip\s+install|add|sync)\b([\s\S]*)$/i, describe: installRule(PIP_VALUE_FLAGS) },
      { re: /^poetry\s+(?:add|install|update)\b([\s\S]*)$/i, describe: installRule(POETRY_VALUE_FLAGS) },
      { re: /^(?:brew|port)\s+(?:install|upgrade)\b([\s\S]*)$/i, describe: installRule(null) },
      { re: /^(?:conda|mamba)\s+(?:install|upgrade)\b([\s\S]*)$/i, describe: installRule(CONDA_VALUE_FLAGS) },
      { re: /^(?:cargo|gem)\s+install\b([\s\S]*)$/i, describe: installRule(CARGO_VALUE_FLAGS) },
      { re: /^go\s+(?:install|get)\b([\s\S]*)$/i, describe: installRule(null) },
      { re: /^npx\s+\S+\s+install\b([\s\S]*)$/i, describe: installRule(NPM_VALUE_FLAGS) },
    ]

    /** Describe the first download-ish operation inside one shell command. */
    function describeBashCommand(command) {
      for (const segment of commandSegments(command)) {
        for (const rule of SEGMENT_RULES) {
          const match = rule.re.exec(unwrapSegment(segment.trim()))
          if (match) {
            try { return rule.describe(match) } catch { return null }
          }
        }
      }
      return null
    }

    /** Short elapsed reading: 0.4s, 9.8s, 12s, 1m 5s. */
    function formatElapsed(ms) {
      const total = Math.max(0, ms) / 1000
      if (total < 9.95) return total.toFixed(1) + 's'
      const rounded = Math.round(total)
      if (rounded < 60) return rounded + 's'
      const minutes = Math.floor(rounded / 60)
      const seconds = rounded % 60
      return seconds === 0 ? minutes + 'm' : minutes + 'm ' + seconds + 's'
    }

    /** Byte count in the largest unit that keeps the number readable. */
    function formatBytes(bytes) {
      const value = Math.max(0, Number(bytes) || 0)
      if (value < 1024) return Math.round(value) + ' B'
      const units = ['KB', 'MB', 'GB', 'TB']
      let scaled = value / 1024
      let unit = 0
      while (scaled >= 1024 && unit < units.length - 1) { scaled /= 1024; unit += 1 }
      return (scaled < 10 ? scaled.toFixed(1) : String(Math.round(scaled))) + ' ' + units[unit]
    }

    /* Glyphs are static markup: the meter lives outside React. */
    const GLYPHS = {
      download: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 2.2v6.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="m5.1 6.2 2.9 2.9 2.9-2.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.2 12.2h9.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
      check: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m3.6 8.4 2.9 2.9 5.9-6.1" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      cross: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m4.4 4.4 7.2 7.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="m11.6 4.4-7.2 7.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    }

    /** Read one dictionary key; missing keys fall back to the key itself. */
    function translate(ctx, key, vars) {
      try {
        const value = ctx.locale.bind(NS)(key, vars)
        return typeof value === 'string' && value !== '' ? value : key
      } catch {
        return key
      }
    }

    /** The Chat flow container: rows, the running status and pending echoes live here. */
    const FLOW_SELECTOR = '[data-slot="conversation.chat.flow"], [data-chat-flow]'
    const RUNNING_SELECTOR = '[data-chat-running]'

    /** Pick the flow of the visible Session tab, so hidden tabs are skipped. */
    function flowElement() {
      let first = null
      for (const flow of document.querySelectorAll(FLOW_SELECTOR)) {
        if (first === null) first = flow
        const rect = flow.getBoundingClientRect()
        if (rect.width > 0 || rect.height > 0) return flow
      }
      return first
    }

    /**
     * One meter node in the flow, immediately before the running ("thinking")
     * row. React may rewrite the flow tail, so while a job exists a light tick
     * re-anchors the node. Neither the tick nor any request runs while idle.
     */
    function createFlowMeter(ctx) {
      const node = document.createElement('div')
      node.className = 'dsdm dsdm--flow'
      node.setAttribute('role', 'progressbar')
      node.setAttribute('aria-live', 'polite')
      node.setAttribute('aria-valuemin', '0')
      node.setAttribute('aria-valuemax', '100')

      const head = document.createElement('div')
      head.className = 'dsdm__head'
      const icon = document.createElement('span')
      icon.className = 'dsdm__icon'
      icon.setAttribute('aria-hidden', 'true')
      const verb = document.createElement('span')
      verb.className = 'dsdm__verb'
      const target = document.createElement('span')
      target.className = 'dsdm__target'
      const time = document.createElement('span')
      time.className = 'dsdm__time'
      head.append(icon, verb, target, time)

      const track = document.createElement('div')
      track.className = 'dsdm__track'
      const segment = document.createElement('span')
      segment.className = 'dsdm__segment'
      track.appendChild(segment)

      const bytes = document.createElement('div')
      bytes.className = 'dsdm__bytes'
      node.append(head, track, bytes)

      const state = { job: null, ticker: null, hold: null, retry: null, park: null, parking: false, following: false, disposed: false }

      const attach = () => {
        const flow = flowElement()
        const running = flow ? flow.querySelector(RUNNING_SELECTOR) : document.querySelector(RUNNING_SELECTOR)
        const parent = running ? running.parentNode : flow
        if (!parent) return
        if (node.parentNode !== parent || (running && node.nextSibling !== running)) parent.insertBefore(node, running)
      }
      const detach = () => { if (node.parentNode) node.parentNode.removeChild(node) }
      const cancelHold = () => { if (state.hold !== null) { window.clearTimeout(state.hold); state.hold = null } }
      const stopTicker = () => { if (state.ticker !== null) { window.clearInterval(state.ticker); state.ticker = null } }

      const apply = (job) => {
        const verbKey = job.active ? ACTIVE_VERBS[job.kind] : job.failed ? FAILED_VERBS[job.kind] : DONE_VERBS[job.kind]
        const verbText = translate(ctx, verbKey)
        const targetText = job.target ?? translate(ctx, 'fallback.' + (job.generic ?? (job.kind === 'install' ? 'package' : 'file')))
        const measured = job.active && job.total > 0
        const percent = measured ? Math.max(0, Math.min(100, (job.loaded / job.total) * 100)) : 0
        const elapsed = job.active ? Date.now() - job.startedAt : Math.max(0, job.finishedAt - job.startedAt)

        icon.innerHTML = job.active ? GLYPHS.download : job.failed ? GLYPHS.cross : GLYPHS.check
        verb.textContent = verbText
        target.textContent = targetText
        time.textContent = measured ? Math.round(percent) + '%' : elapsed > 0 ? formatElapsed(elapsed) : ''
        segment.className = 'dsdm__segment' + (job.active ? (measured ? ' dsdm__segment--fill' : '') : job.failed ? ' dsdm__segment--failed' : ' dsdm__segment--done')
        segment.style.width = measured ? percent.toFixed(1) + '%' : ''
        if (job.total > 0) {
          bytes.textContent = translate(ctx, 'bytes', { loaded: formatBytes(job.loaded), total: formatBytes(job.total) })
          bytes.style.display = ''
        } else {
          bytes.textContent = ''
          bytes.style.display = 'none'
        }
        node.setAttribute('aria-label', translate(ctx, 'aria', { verb: verbText, target: targetText }))
        if (measured) node.setAttribute('aria-valuenow', String(Math.round(percent)))
        else node.removeAttribute('aria-valuenow')
        if (job.active) node.removeAttribute('data-status')
        else node.setAttribute('data-status', job.failed ? 'failed' : 'ok')
      }

      const update = (data) => {
        if (state.job === null) return
        state.job.loaded = Number(data.loaded) || 0
        state.job.total = Number(data.total) || 0
        attach()
        apply(state.job)
      }

      const finish = (body) => {
        const job = state.job
        if (job === null) return
        job.active = false
        job.failed = body !== null && body.failed === true
        job.finishedAt = Date.now()
        update(body ?? {})
        cancelHold()
        state.hold = window.setTimeout(() => {
          state.hold = null
          state.job = null
          detach()
          stopTicker()
        }, HOLD_MS)
        park()
      }

      const start = (data) => {
        const call = String(data.call ?? '')
        if (state.job === null || state.job.call !== call) {
          cancelHold()
          const info = describeBashCommand(String(data.command ?? ''))
          state.job = {
            call,
            kind: info?.kind === 'install' ? 'install' : 'download',
            target: info?.target ?? null,
            generic: info?.generic ?? null,
            startedAt: Number(data.startedAt) || Date.now(),
            loaded: 0,
            total: 0,
            active: true,
            failed: false,
            finishedAt: 0,
          }
        }
        state.job.active = true
        update(data)
        if (state.ticker === null) state.ticker = window.setInterval(() => { if (state.disposed) return; if (state.job !== null) attach(); else stopTicker() }, TICK_MS)
        void follow()
      }

      const http = async (path, signal) => {
        const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin', signal })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.json()
      }
      const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))

      async function follow() {
        const job = state.job
        if (job === null || state.following) return
        state.following = true
        try {
          while (!state.disposed && state.job === job && job.active) {
            const body = await http(PROGRESS_PATH + '?call=' + encodeURIComponent(job.call)).catch(() => null)
            if (state.disposed || state.job !== job) return
            if (body === null) { await sleep(800); continue }
            if (body.active === true) { update(body); await sleep(POLL_MS) }
            else { finish(body); return }
          }
        } finally {
          state.following = false
        }
      }

      function park() {
        if (state.disposed || state.parking || (state.job !== null && state.job.active)) return
        state.parking = true
        const controller = new AbortController()
        state.park = controller
        http(PROGRESS_PATH + '?wait=1', controller.signal)
          .then((data) => {
            state.parking = false
            state.park = null
            if (state.disposed) return
            if (data && data.active === true) start(data)
            else park()
          })
          .catch(() => {
            state.parking = false
            state.park = null
            if (state.disposed) return
            state.retry = window.setTimeout(() => { state.retry = null; park() }, RETRY_MS)
          })
      }

      park()

      return () => {
        state.disposed = true
        stopTicker()
        cancelHold()
        if (state.retry !== null) window.clearTimeout(state.retry)
        state.park?.abort()
        detach()
        state.job = null
      }
    }

    return {
      inject: ['locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/dsh-download-meter'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => style.remove()
        }, 'download-meter: styles')

        ctx.effect(() => ctx.locale.register(NS, { zh: DICTIONARIES.zh, en: DICTIONARIES.en }), 'download-meter: dictionaries')

        ctx.effect(() => createFlowMeter(ctx), 'download-meter: flow meter')
      },
    }
  },
})