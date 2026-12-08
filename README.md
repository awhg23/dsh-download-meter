<div align="center">

<img src="icon.svg" width="96" alt="Download Meter" />

# Download Meter

**A Claude-style download progress bar for the DeepSeek Harness chat flow — real bytes, right above the “thinking” row.**

[![version](https://img.shields.io/badge/version-1.2.0-d97757)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![platform](https://img.shields.io/badge/platform-web-blue)](#requirements)
[![tests](https://img.shields.io/badge/tests-passing-brightgreen)](#development)

[English](README.md) · [简体中文](README.zh.md)

</div>

---

```
  ✓  Downloading  model.safetensors                    62%
     ██████████████████████░░░░░░░░░░░
     12.4 MB / 19.9 MB

  ●  Thinking…                                    (the row below)
```

While a task downloads something with `curl`, `wget`, `git clone`, `pnpm add` or `docker pull`, a slim amber bar appears **directly above the running/thinking indicator** of the conversation, follows the bytes actually written to disk, then shows `✓` or `×` and stays for ten seconds.

## Features

- **Real progress** — the Host half watches the file `curl`/`wget` is writing (`statSync` every 250 ms) and probes its total size (`HEAD` → ranged `GET` → plain `GET`). The bar renders a true percentage and `downloaded / total`, never a made-up number.
- **Claude-style visuals** — thin rounded track, warm terracotta sweep, soft glow, success/failure glyphs; follows the Claude style skin's custom accent when that skin is installed, and the host's light/dark tokens otherwise.
- **Skin-proof placement** — the bar is a plain DOM element inserted next to the `[data-chat-running]` row instead of a Chat row, so no theme or skin can filter it out as an unknown row kind.
- **Zero cost while idle** — the browser keeps exactly one long-poll request parked and starts no timers. A new download wakes it in ~40 ms.
- **Honest outcomes** — a settled call is not assumed to be a success: `×` appears when the tool result is an error, was denied, or was stopped.
- **No configuration** — install it and forget it. One bar at a time; a newer download takes it over.

## Supported commands

| Family | Examples | Progress |
| --- | --- | --- |
| Shell downloads | `curl -o file URL`, `wget -O file URL`, `aria2c`, `axel`, `yt-dlp`, `youtube-dl` | real percentage + bytes |
| Repositories | `git clone`, `git pull`, `git fetch`, `gh repo clone`, `gh release download` | determinate sweep |
| Package installs | `npm`/`pnpm`/`yarn`/`bun install\|add`, `pip install`, `uv`, `poetry`, `brew`, `port`, `conda`, `mamba`, `cargo`, `gem`, `go install\|get`, `npx … install` | determinate sweep |
| Images & models | `docker pull`, `podman pull`, `ollama pull`, `hf download`, `huggingface-cli download` | determinate sweep |

`web_fetch` is intentionally ignored: page reads are not downloads and would flash the bar constantly.

## Install

Requires a DeepSeek Harness build with client-bundle support (`dsh.bundle` + `dsh.client`), tested on **0.2.2-rc.5 (desktop)**.

1. In DSH, install the bundle from this directory:

   ```text
   plugin_manager install_bundle target="/absolute/path/to/dsh-download-meter"
   ```

   Or use **Plugins → Add plugin** and pick the directory.

2. Refresh the window (`⌘R`) once, so the client half is loaded.

The bundle is linked, not copied: edits apply after a page refresh, and a Host-half change needs a plugin reload (toggle it off/on in **Plugins**).

## Usage

Just ask the agent to download something:

> Download https://proof.ovh.net/files/10Mb.dat to `~/Downloads/demo.bin`

The bar appears above the thinking row, counts the bytes, then reports `✓` for about ten seconds.

## How it works

```
Host half (dsh-download-meter/index.js)
  session/event  ──▶  bash tool/call ──▶ parseDownloadCommand()
                                      └─ statSync(file) every 250ms
                                      └─ probeTotal(url): HEAD → Range: bytes=0-0 → GET (body cancelled)
  HTTP  GET /dsh-download-meter/progress
        ?wait=1   → parks the response until a download starts (25s timeout)
        ?call=ID  → current bytes / total / done / failed

Client half (dsh-download-meter/client.js)
  one parked ?wait=1  ──▶ wake on start ──▶ poll ?call=ID twice a second
                                        └─ paint the node above [data-chat-running]
```

The Host half only measures files the session itself is downloading. It keeps numbers in memory for the life of the call, writes nothing to disk, and never sends data off the machine.

## Limitations

- Detection is a command-line heuristic. An exotic downloader, a download hidden inside a script, or a redirected transfer may not be recognized.
- Byte progress needs a file on disk and a server that reports its size. Streams to stdout, `chunked` responses without `content-length`, and `git`/`npm`/`docker` transfers stay on the indeterminate sweep.
- Background jobs started with `run_in_background` are not tracked after the tool call returns.
- One bar at a time: concurrent transfers share the bar, the newest one wins.
- The timer stops at the settled state; a page reload while a download runs will show the bar again on the first progress poll.

## Development

```
dsh-download-meter/
├── index.js          Host half: event watcher, file sampler, size probe, HTTP endpoint
├── client.js         Client half: long-poll watcher and DOM meter (no React)
├── locale/{en,zh}.json  Plugin Manager metadata
├── icon.svg
├── test/
│   ├── detect.test.mjs   Command detection + label formatting
│   ├── flow.test.mjs     Client state machine against a fake DOM and clock
│   └── host.test.mjs     Parked waits, wake-up, timeout and call lookups
└── README.md / README.zh.md / LICENSE
```

```sh
npm test        # all three suites, no dependencies
```

## License

[MIT](LICENSE) © 2026 Download Meter contributors.