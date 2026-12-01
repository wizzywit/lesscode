import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { missingFromRegistry } from './deps.ts'
import { countClones, runTests } from './metrics.ts'
import { runBench, type BenchConfig, type RunResult } from './run.ts'

vi.mock('./metrics.ts', async (original) => {
  const actual = await original<typeof import('./metrics.ts')>()
  return { ...actual, countClones: vi.fn(actual.countClones), runTests: vi.fn(actual.runTests) }
})

vi.mock('./deps.ts', async (original) => {
  const actual = await original<typeof import('./deps.ts')>()
  return { ...actual, missingFromRegistry: vi.fn(async () => [] as string[] | null) }
})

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
    expect(result.agent.rawOutput).toContain('setup "exit 1" exited with 1')
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.size.source.added).toBe(0)
  })

  it('continues with the next task when a workspace cannot be prepared', async () => {
    const commit = 'a'.repeat(40)
    await writeTask('t0', {}, commit, join(base, 'no-such-repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { variant: 'a' })
    const bad = await read(dir, 't0.a.json')
    expect(bad.agent.exitCode).toBeNull()
    expect(bad.agent.rawOutput).not.toBe('')
    expect(bad.metrics.testsPassed).toBe(false)
    const good = await read(dir, 't1.a.json')
    expect(good.agent.exitCode).toBe(0)
    expect(good.metrics.size.source.added).toBe(1)
  })

  it('keeps the size data when a later measurement fails', async () => {
    vi.mocked(countClones).mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('jscpd boom'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.metrics.size.source.added).toBe(1)
    expect(result.metrics.netSourceLines).toBe(1)
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.metrics.duplicatedBlocksAdded).toBeNull()
    expect(result.agent.rawOutput).toContain('jscpd boom')
  })

  it('counts clones before it runs the tests', async () => {
    const order: string[] = []
    vi.mocked(countClones).mockImplementation(async () => {
      order.push('clones')
      return 0
    })
    vi.mocked(runTests).mockImplementationOnce(async () => {
      order.push('tests')
      return true
    })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    await runBench(config, { task: 't1', variant: 'a' })
    expect(order).toEqual(['clones', 'clones', 'tests'])
    vi.mocked(countClones).mockReset()
  })

  it('records dependency metrics and skips trusted scopes in the registry check', async () => {
    const repo = join(base, 'repo')
    await writeFile(join(repo, '.npmrc'), '@acme:registry=https://npm.acme.test/\n')
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-q', '-m', 'npmrc')
    await writeTask('t3', {}, await git(repo, 'rev-parse', 'HEAD'), repo)
    vi.mocked(missingFromRegistry).mockResolvedValueOnce(['@x/y'])
    config.agent = { command: [process.execPath, FAKE, 'edit-dep'] }
    const dir = await runBench(config, { task: 't3', variant: 'a' })
    const { metrics } = await read(dir, 't3.a.json')
    expect(vi.mocked(missingFromRegistry).mock.calls.at(-1)?.[0]).toEqual(['left-pad', '@x/y'])
    expect(metrics.dependenciesAdded).toBe(3)
    expect(metrics.dependenciesCoveredByPlatform).toBe(1)
    expect(metrics.dependenciesMissingFromRegistry).toBe(1)
    expect(metrics.dependenciesMissingNames).toEqual(['@x/y'])
    expect(metrics.dependenciesFailingVetting).toBeNull()
  })

  it('records null when the registry check fails', async () => {
    vi.mocked(missingFromRegistry).mockResolvedValueOnce(null)
    config.agent = { command: [process.execPath, FAKE, 'edit-dep'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const { metrics } = await read(dir, 't1.a.json')
    expect(metrics.dependenciesAdded).toBe(3)
    expect(metrics.dependenciesMissingFromRegistry).toBeNull()
    expect(metrics.dependenciesMissingNames).toBeNull()
  })
})
