import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runBench, type BenchConfig, type RunResult } from './run.ts'

const run = promisify(execFile)
const FAKE = fileURLToPath(new URL('../test-fixtures/fake-agent.mjs', import.meta.url))
const GIT = [
  '-c', 'user.name=test',
  '-c', 'user.email=test@example.com',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
]
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', [...GIT, ...args], { cwd })).stdout.trim()

let base: string
let config: BenchConfig
const originalTmp = process.env.TMPDIR

async function writeTask(id: string, extra: Record<string, unknown>, commit: string, repo: string): Promise<void> {
  const dir = join(base, 'tasks', id)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'task.json'),
    JSON.stringify({ id, repo, commit, prompt: 'do it', test: 'true', expectedReuse: [], ...extra }),
  )
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bench-run-'))
  process.env.TMPDIR = join(base, 'ws')
  await mkdir(process.env.TMPDIR)
  const repo = join(base, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-q')
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'first')
  const commit = await git(repo, 'rev-parse', 'HEAD')
  await writeTask('t1', { timeoutMinutes: 0.02 }, commit, repo)
  await writeTask('t2', { setup: 'exit 1' }, commit, repo)
  config = {
    tasksDir: join(base, 'tasks'),
    resultsDir: join(base, 'results'),
    agent: { command: [process.execPath, FAKE, 'edit-sleep'] },
    variants: [{ name: 'a' }, { name: 'b' }],
  }
})

afterEach(async () => {
  process.env.TMPDIR = originalTmp
  await rm(base, { recursive: true, force: true })
})

const read = async (dir: string, name: string): Promise<RunResult> =>
  JSON.parse(await readFile(join(dir, name), 'utf8')) as RunResult

describe('runBench', () => {
  it('records a result even when the agent times out', async () => {
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.agent.timedOut).toBe(true)
    expect(result.metrics.size.source.added).toBeGreaterThan(0)
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.metrics.netSourceLines).toBe(1)
    expect(result.metrics.prCount).toBe(1)
    expect(await readFile(join(dir, 't1.a.patch'), 'utf8')).toContain('agent-out.ts')
  })

  it('runs each variant in its own workspace', async () => {
    const dir = await runBench(config, { task: 't1' })
    expect((await readdir(dir)).sort()).toEqual(['t1.a.json', 't1.a.patch', 't1.b.json', 't1.b.patch'])
    expect((await readdir(join(process.env.TMPDIR!, 'parsimony-bench'))).length).toBe(2)
  })

  it('writes a result without running the agent when setup fails', async () => {
    const dir = await runBench(config, { task: 't2', variant: 'a' })
    const result = await read(dir, 't2.a.json')
    expect(result.agent).toMatchObject({ exitCode: null, timedOut: false, durationMs: 0, tokens: null, costUsd: null })
    expect(result.agent.rawOutput).toContain('Command failed')
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.size.source.added).toBe(0)
  })
})
