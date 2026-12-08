// Extracts the detection block from the shipped client.js and exercises the
// Host command parser independently.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '../client.js'), 'utf8')
const start = source.indexOf('    /** Options that consume the following token, per command family. */')
const end = source.indexOf('    /* Glyphs are static markup')
if (start < 0 || end < 0) throw new Error('detection block markers not found')
const factory = new Function(source.slice(start, end)
  + '\nreturn { describeBashCommand, formatElapsed, formatBytes }')
const client = factory()

let failures = 0
const expect = (ok, label, detail) => {
  if (ok) return
  failures += 1
  console.log('FAIL', label, detail)
}

const cases = [
  ['curl -L -o model.bin https://example.com/files/model.bin', 'download', 'model.bin'],
  ['curl -sSL https://get.docker.com | sh', 'download', 'get.docker.com'],
  ['wget https://huggingface.co/foo/bar/resolve/main/config.json', 'download', 'config.json'],
  ['git clone https://github.com/deepseek-ai/DeepSeek-V3.git', 'download', 'DeepSeek-V3'],
  ['git clone git@github.com:foo/bar.git && cd bar', 'download', 'bar'],
  ['git clone --depth 1 https://example.com/org/repo.git', 'download', 'repo'],
  ['git clone -b main https://example.com/org/repo.git', 'download', 'repo'],
  ['cd /tmp && pnpm install', 'install', 'package'],
  ['pnpm add -D typescript', 'install', 'typescript'],
  ['npm install --registry https://registry.npmjs.org react', 'install', 'react'],
  ['python3 -m pip install -r requirements.txt', 'install', 'requirements.txt'],
  ['brew install ffmpeg', 'install', 'ffmpeg'],
  ['docker pull nvidia/cuda:12.4', 'download', 'nvidia/cuda:12.4'],
  ['docker pull --platform linux/arm64 nginx:latest', 'download', 'nginx:latest'],
  ['hf download meta-llama/Llama-3-8B', 'download', 'meta-llama/Llama-3-8B'],
  ['gh release download v1.2.3 -R foo/bar', 'download', 'bar'],
  ['sudo -u me env A=1 curl -o /tmp/x.zip https://example.com/x.zip', 'download', 'x.zip'],
  ['ls -la && git status', null, null],
  ['npm run build', null, null],
  ['echo "curl is a tool"', null, null],
]
for (const [command, kind, target] of cases) {
  const got = client.describeBashCommand(command)
  const okKind = (got && got.kind) || null
  const okTarget = got ? (got.target || got.generic || null) : null
  expect(okKind === kind && (target === null || okTarget === target), JSON.stringify(command), JSON.stringify(got))
}

expect(client.formatElapsed(420) === '0.4s', 'elapsed 420ms', client.formatElapsed(420))
expect(client.formatElapsed(65000) === '1m 5s', 'elapsed 65s', client.formatElapsed(65000))
expect(client.formatBytes(1536) === '1.5 KB', 'bytes 1536', client.formatBytes(1536))
expect(client.formatBytes(8 * 1024 * 1024) === '8.0 MB', 'bytes 8MB', client.formatBytes(8 * 1024 * 1024))

// The Host parser resolves the file curl/wget writes; the caller resolves cwd.
const { parseDownloadCommand } = await import(pathToFileURL(join(here, '../index.js')).href)
const parserCases = [
  ['curl -L -o model.bin https://example.com/model.bin', 'model.bin'],
  ['curl -O https://example.com/files/model.gguf?token=1', 'model.gguf'],
  ['curl -sSL https://get.docker.com | sh', null],
  ['curl -o - https://example.com/stream', null],
  ['wget -O /tmp/x.zip https://example.com/x.zip', '/tmp/x.zip'],
  ['wget --output-document=data.tar.gz https://example.com/data.tar.gz', 'data.tar.gz'],
  ['wget https://example.com/pkg/file.tar.gz', 'file.tar.gz'],
  ['sudo curl -o out.bin https://example.com/o.bin', 'out.bin'],
  ['curl --output-dir /tmp/dl -O https://example.com/a.bin', resolve('/tmp/dl', 'a.bin')],
  ['git clone https://github.com/a/b.git', null],
]
for (const [command, expected] of parserCases) {
  const got = parseDownloadCommand(command)
  expect((got && got.path) === expected, JSON.stringify(command), JSON.stringify(got))
}

console.log(failures === 0 ? 'all checks passed' : failures + ' failing checks')
process.exitCode = failures === 0 ? 0 : 1
