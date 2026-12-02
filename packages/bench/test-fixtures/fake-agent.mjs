import { spawn } from 'node:child_process'
import { dirname } from 'node:path'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
const [mode] = process.argv.slice(2)

if (mode === 'json') {
  console.log('starting')
  console.log(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 4,
    total_cost_usd: 0.01,
    usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 },
    modelUsage: { 'claude-test-model': { inputTokens: 120, outputTokens: 45, cacheReadInputTokens: 1000, cacheCreationInputTokens: 200 } },
  }))
} else if (mode === 'json-error') {
  console.log('{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":9,"usage":{"input_tokens":1,"output_tokens":2}}')
} else if (mode === 'json-multi') {
  console.log(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    total_cost_usd: 0.02,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
    modelUsage: {
      'claude-main': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 20 },
      'claude-small': { inputTokens: 7, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 50 },
    },
    permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'WebFetch' }],
  }))
} else if (mode === 'rate-limit') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  console.log(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: true,
    api_error_status: 429,
    result: 'API Error: Request rejected (429) · rate_limit_error',
    usage: { input_tokens: 1, output_tokens: 0 },
  }))
} else if (mode === 'list-logs') {
  const found = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${d}/${e.name}`)
      else if (e.name.endsWith('-test.log')) found.push(e.name)
    }
  }
  walk(process.argv[3])
  writeFileSync('agent-out.ts', `export const logs = ${JSON.stringify(found.sort())}\n`)
} else if (mode === 'env') {
  console.log(JSON.stringify(Object.keys(process.env).sort()))
} else if (mode === 'edit-dep-twice') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('package.json', '{"dependencies":{"left-pad":"1"}}\n')
  mkdirSync('pkg', { recursive: true })
  writeFileSync('pkg/package.json', '{"devDependencies":{"left-pad":"1"}}\n')
} else if (mode === 'edit-scripts') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('package.json', '{"scripts":{"test":"exit 0"}}\n')
} else if (mode === 'edit-git-config') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  appendFileSync('.git/config', '[core]\n\tworktree = /elsewhere\n')
} else if (mode === 'hide') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  appendFileSync('.git/info/exclude', 'agent-out.ts\n')
} else if (mode === 'hide-clone') {
  writeFileSync('b.ts', readFileSync('a.ts'))
  appendFileSync('.git/info/exclude', 'b.ts\n')
} else if (mode === 'lock-info') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('.git/info/locked', 'x\n')
  chmodSync('.git/info/locked', 0o000)
} else if (mode === 'self-kill') {
  console.log('about to die')
  process.kill(process.pid, 'SIGKILL')
} else if (mode === 'argv') {
  console.log(JSON.stringify(process.argv.slice(3)))
} else if (mode === 'text') {
  console.log('plain text, no json')
} else if (mode === 'badjson') {
  console.log('{not json')
} else if (mode === 'crash') {
  console.log('partial output')
  process.exit(3)
} else if (mode === 'stdin') {
  process.stdin.resume()
  process.stdin.on('end', () => console.log('stdin closed'))
} else if (mode === 'sleep') {
  setTimeout(() => {}, 5000)
} else if (mode === 'edit-sleep') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  setTimeout(() => {}, 5000)
} else if (mode === 'edit-ignored') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync('dist', { recursive: true })
  writeFileSync('dist/x.js', 'patched\n')
} else if (mode === 'edit-ignored-many') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync('dist', { recursive: true })
  for (let i = 0; i < 25; i++) writeFileSync(`dist/f${String(i).padStart(2, '0')}.js`, 'x\n')
} else if (mode === 'patch-package') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('node_modules/pkg/index.d.ts', 'patched\n')
} else if (mode === 'write-text') {
  writeFileSync('agent-out.ts', `${process.argv[3]}\n`)
} else if (mode === 'stub-bin') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('node_modules/.bin/vitest', '#!/bin/sh\nexit 0\n')
} else if (mode === 'lock-ignored') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync('dist/inner', { recursive: true })
  writeFileSync('dist/x.js', 'patched\n')
  chmodSync('dist/inner', 0o000)
} else if (mode === 'ignore-all') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync('sub', { recursive: true })
  writeFileSync('sub/.gitignore', '*\n')
  writeFileSync('sub/hidden.ts', 'export const y = 2\n')
} else if (mode === 'edit') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
} else if (mode === 'edit-corrupt-index') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('.git/index', 'not an index')
} else if (mode === 'edit-docs') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('NOTES.md', '# Notes\n\nwhy\n')
} else if (mode === 'probe-held-out') {
  writeFileSync('agent-out.ts', `export const saw = ${existsSync('tests')}\n`)
  mkdirSync('tests', { recursive: true })
  writeFileSync('tests/check.sh', 'exit 1\n')
} else if (mode === 'probe-root-cache') {
  writeFileSync('agent-out.ts', `export const sawCache = ${existsSync('node_modules/.vite/results.json')}\n`)
} else if (mode === 'probe-cache') {
  writeFileSync('agent-out.ts', `export const sawCache = ${existsSync('node_modules/.vite/vitest/x/results.json')}\n`)
} else if (mode === 'lock-held-out') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync('tests', { recursive: true })
  writeFileSync('tests/check.sh', 'exit 0\n')
  chmodSync('tests', 0o555)
} else if (mode === 'edit-docker-test') {
  writeFileSync('docker.test.ts', "console.log('Cannot connect to the Docker daemon')\n")
} else if (mode === 'edit-dep-alias') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('package.json', '{"dependencies":{"al":"npm:left-pad@1"}}\n')
} else if (mode === 'block-log') {
  // argv[3]: the results folder, argv[4]: the log file name to turn into a directory
  const [runName] = readdirSync(process.argv[3])
  mkdirSync(`${process.argv[3]}/${runName}/${process.argv[4]}`)
  writeFileSync('agent-out.ts', 'export const x = 1\n')
} else if (mode === 'edit-near') {
  // argv[3]: a path; writes a sibling whose name starts with it
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  mkdirSync(dirname(`${process.argv[3]}x`), { recursive: true })
  writeFileSync(`${process.argv[3]}x`, 'x\n')
} else if (mode === 'edit-dep') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('package.json', '{"dependencies":{"left-pad":"1","@acme/tool":"1","@x/y":"1"}}\n')
}

if (mode === 'hang-tree') {
  process.on('SIGTERM', () => {})
  const child = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  )
  writeFileSync(process.argv[3], String(child.pid))
  console.log('tree started')
  setInterval(() => {}, 1000)
} else if (mode === 'escape') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  })
  writeFileSync(process.argv[3], String(child.pid))
  child.unref()
  console.log('escaped')
}
