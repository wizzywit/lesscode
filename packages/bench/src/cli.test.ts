import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NO_RESULT } from './agent.ts'
import type { RunResult } from './run.ts'

const run = promisify(execFile)
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))

const result = (taskId: string): RunResult => ({
  taskId,
  variant: 'baseline',
  startedAt: '2026-12-01T00:00:00.000Z',
  status: 'ok',
  infraRetries: 0,
  tests: { base: [], final: [] },
  workspace: null,
  agentVersion: null,
  agentRan: true,
  model: null,
  agentCommand: ['claude'],
  variantSetup: null,
  harnessCommit: null,
  harnessDirty: false,
  agent: { exitCode: 0, signal: null, timedOut: false, durationMs: 1000, ...NO_RESULT, rawOutput: '' },
  agentEnv: { stripped: [], anthropicApiKeyPresent: false },
  metrics: {
    testsPassed: true,
    testCommandPassed: true,
    testsPassedAtBase: false,
    heldOutPassed: null,
    size: null,
    netSourceLines: null,
    duplicatedBlocksAdded: null,
    reuseHits: null,
    reuseHitsIndexed: null,
    reuseWrapped: null,
    reuseMoved: null,
    reuseExpected: 0,
    dependenciesAdded: null,
    dependenciesCoveredByPlatform: null,
    dependenciesMissingFromRegistry: null,
    dependenciesMissingNames: null,
  },
  heldOutApplied: 0,
  warnings: [],
  errors: [],
})

let base: string
const runDir = async (name: string, tasks: string[]): Promise<string> => {
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  for (const t of tasks) await writeFile(join(dir, `${t}.baseline.json`), JSON.stringify(result(t)))
  return dir
}
const cli = async (...args: string[]): Promise<string> => (await run(process.execPath, [CLI, ...args], { cwd: base })).stdout

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bench-cli-'))
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('bench run', () => {
  it('runs the reference solutions with --reference', { timeout: 30_000 }, async () => {
    const git = (...args: string[]) =>
      run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: join(base, 'repo') })
    await mkdir(join(base, 'repo'))
    await git('init', '-q')
    await writeFile(join(base, 'repo', 'a.txt'), 'one\n')
    await git('add', '-A')
    await git('commit', '-q', '-m', 'first')
    const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
    await mkdir(join(base, 'tasks', 'x1'), { recursive: true })
    const task = { id: 'x1', repo: join(base, 'repo'), commit, prompt: 'p', test: 'test -f b.txt', expectedReuse: [] }
    await writeFile(join(base, 'tasks', 'x1', 'task.json'), JSON.stringify(task))
    await writeFile(
      join(base, 'tasks', 'x1', 'reference.patch'),
      'diff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+two\n',
    )
    const config = { tasksDir: 'tasks', resultsDir: 'results', agent: { command: ['no-such-agent'] }, variants: [{ name: 'baseline' }] }
    await writeFile(join(base, 'bench.json'), JSON.stringify(config))
    const out = await run(process.execPath, [CLI, 'run', '--reference', '--config', 'bench.json'], {
      cwd: base,
      env: { ...process.env, TMPDIR: base },
    })
    const dir = out.stdout.trim()
    expect(dir).toMatch(/-reference$/)
    const result = JSON.parse(await readFile(join(dir, 'x1.baseline.json'), 'utf8')) as RunResult
    expect(result.status).toBe('ok')
    expect(result.metrics.testsPassed).toBe(true)
    expect(out.stderr).toContain('x1 baseline ok yes n/a')
  })
})

describe('bench recall', () => {
  const setup = async (): Promise<void> => {
    const git = (...args: string[]) =>
      run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: join(base, 'repo') })
    await mkdir(join(base, 'repo'))
    await git('init', '-q')
    await writeFile(join(base, 'repo', 'geo.ts'), '/** Area of a polygon. */\nexport function polygonArea(): number { return 0 }\n')
    await git('add', '-A')
    await git('commit', '-q', '-m', 'first')
    const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
    for (const id of ['x1', 'x2']) {
      await mkdir(join(base, 'tasks', id), { recursive: true })
      const task = {
        id, repo: join(base, 'repo'), commit, prompt: 'find the polygon area', test: 'true',
        setup: id === 'x2' ? 'false' : 'true', expectedReuse: [{ symbol: 'polygonArea', from: 'geo.ts' }],
      }
      await writeFile(join(base, 'tasks', id, 'task.json'), JSON.stringify(task))
    }
    const config = { tasksDir: 'tasks', resultsDir: 'results', agent: { command: ['no-such-agent'] }, variants: [{ name: 'baseline' }] }
    await writeFile(join(base, 'bench.json'), JSON.stringify(config))
  }

  it('probes a task, prints the Markdown and writes recall.json and recall.md', { timeout: 30_000 }, async () => {
    await setup()
    const out = await cli('recall', '--task', 'x1', '--config', 'bench.json')
    expect(out).toContain('| all entries | prompt | 1 | 1/1 | 1/1 | 1/1 |')
    expect(out).toContain('| x1 | polygonArea | symbol | 1 | 1 | polygonArea | polygonArea |')
    const [dir] = (await readdir(join(base, 'results'))).filter((d) => d.startsWith('recall-'))
    expect(await readFile(join(base, 'results', dir, 'recall.md'), 'utf8')).toBe(out)
    const json = JSON.parse(await readFile(join(base, 'results', dir, 'recall.json'), 'utf8'))
    expect(json.entries).toHaveLength(1)
    expect(json.totals.all.prompt).toEqual({ n: 1, at1: 1, at5: 1, at10: 1 })
  })

  it('reports a task whose setup fails and goes on; --out also writes the Markdown there', { timeout: 30_000 }, async () => {
    await setup()
    const file = join(base, 'out.md')
    const out = await cli('recall', '--out', file, '--config', 'bench.json')
    expect(out).toContain('x2: failed:')
    expect(out).toContain('| x1 | polygonArea | symbol | 1 | 1 |')
    expect(await readFile(file, 'utf8')).toBe(out)
  })

  it('names the valid tasks for an unknown --task', async () => {
    await setup()
    await expect(cli('recall', '--task', 'nope', '--config', 'bench.json')).rejects.toThrow(/valid task ids: x1, x2/)
  })
})

describe('bench recall --declarations', () => {
  const setup = async (): Promise<void> => {
    const git = (...args: string[]) =>
      run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: join(base, 'repo') })
    await mkdir(join(base, 'repo'))
    await git('init', '-q')
    await writeFile(join(base, 'repo', 'geo.ts'), 'export function polygonArea(points: number[]): number { return 0 }\n')
    await git('add', '-A')
    await git('commit', '-q', '-m', 'first')
    const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
    await writeFile(join(base, 'repo', 'area.ts'), 'export function polygonAreaOf(points: number[]): number { return 1 }\n')
    await git('add', '-A')
    const patch = (await git('diff', '--cached', '--no-renames')).stdout
    await mkdir(join(base, 'tasks', 'x1'), { recursive: true })
    const task = { id: 'x1', repo: join(base, 'repo'), commit, prompt: 'p', test: 'true', expectedReuse: [{ symbol: 'polygonArea', from: 'geo.ts' }] }
    await writeFile(join(base, 'tasks', 'x1', 'task.json'), JSON.stringify(task))
    await mkdir(join(base, 'rounds', 'r3'), { recursive: true })
    await writeFile(join(base, 'rounds', 'r3', 'x1.baseline.json'), '{}')
    for (const [round, text] of [['r1', patch], ['r2', '']]) {
      await mkdir(join(base, 'rounds', round), { recursive: true })
      await writeFile(join(base, 'rounds', round, 'x1.baseline.json'), '{}')
      await writeFile(join(base, 'rounds', round, 'x1.baseline.patch'), text)
    }
    const config = { tasksDir: 'tasks', resultsDir: 'results', agent: { command: ['no-such-agent'] }, variants: [{ name: 'baseline' }] }
    await writeFile(join(base, 'bench.json'), JSON.stringify(config))
  }
  const probe = (...extra: string[]) =>
    cli('recall', '--declarations', '--task', 'x1', '--runs', 'rounds/r1', '--runs', 'rounds/r2', '--runs', 'rounds/r3', '--config', 'bench.json', ...extra)

  it('probes the declarations of saved runs, prints the Markdown and writes recall-decl.json and recall-decl.md', { timeout: 30_000 }, async () => {
    await setup()
    const out = await probe()
    expect(out).toContain('| signature | 1 | 1/1 | 1/1 | 1/1 |')
    expect(out).toContain('| x1 | r1 | 1: polygonAreaOf | polygonArea | 1 | 1 | polygonAreaOf | polygonArea | polygonAreaOf | polygonArea |')
    expect(out).toContain('| x1 | r2 | no patch |')
    expect(out).toContain('| x1 | r3 | no patch |')
    const [dir] = (await readdir(join(base, 'results'))).filter((d) => d.startsWith('recall-decl-'))
    expect(await readFile(join(base, 'results', dir, 'recall-decl.md'), 'utf8')).toBe(out)
    const json = JSON.parse(await readFile(join(base, 'results', dir, 'recall-decl.json'), 'utf8'))
    expect(json.runs).toHaveLength(3)
    expect(json.totals.signature).toEqual({ n: 1, at1: 1, at5: 1, at10: 1 })
  })

  it('--out also writes the Markdown there and leaves the run directories unchanged', { timeout: 30_000 }, async () => {
    await setup()
    const file = join(base, 'out.md')
    const out = await probe('--out', file)
    expect(await readFile(file, 'utf8')).toBe(out)
    expect(await readdir(join(base, 'rounds', 'r1'))).toEqual(['x1.baseline.json', 'x1.baseline.patch'])
  })

  it('rejects --runs without --declarations with a usage error', async () => {
    await setup()
    await expect(cli('recall', '--runs', 'rounds/r1', '--config', 'bench.json')).rejects.toMatchObject({
      stderr: expect.stringContaining('--runs needs --declarations'),
    })
  })

  it('names the valid tasks for an unknown --task', async () => {
    await setup()
    await expect(cli('recall', '--declarations', '--task', 'nope', '--config', 'bench.json')).rejects.toThrow(/valid task ids: x1/)
  })
})

describe('bench report', () => {
  it('writes report.md into a single run directory and prints it', async () => {
    const dir = await runDir('r1', ['a'])
    const out = await cli('report', dir)
    expect(out).toContain('| a | baseline | ok |')
    expect(out).not.toContain('Per task, across runs')
    expect(await readFile(join(dir, 'report.md'), 'utf8')).toBe(out.slice(0, -1))
  })

  it('reads every run directory and only prints when there are several', async () => {
    const r1 = await runDir('r1', ['a'])
    const r2 = await runDir('r2', ['a', 'b'])
    const out = await cli('report', r1, r2)
    expect(out).toContain('| r1 | a | baseline | ok |')
    expect(out).toContain('| r2 | b | baseline | ok |')
    expect(out).toContain('| a | baseline | 2 | 100% |')
    expect(await readdir(r1)).not.toContain('report.md')
    expect(await readdir(r2)).not.toContain('report.md')
  })

  it('writes to --out', async () => {
    const r1 = await runDir('r1', ['a'])
    const r2 = await runDir('r2', ['a'])
    const file = join(base, 'combined.md')
    const out = await cli('report', r1, r2, '--out', file)
    expect(await readFile(file, 'utf8')).toBe(out.slice(0, -1))
    expect(await readdir(r1)).not.toContain('report.md')
  })

  it('skips a report.md that is already in the run directory', async () => {
    const dir = await runDir('r1', ['a'])
    await cli('report', dir)
    expect(await cli('report', dir)).toContain('| a | baseline | ok |')
  })

  it('rejects the same run directory given twice', async () => {
    const dir = await runDir('r1', ['a'])
    await expect(cli('report', dir, join(base, 'x', '..', 'r1'))).rejects.toThrow(/r1.*more than once/)
  })

  it('names runs by their relative path when two share a name', async () => {
    const a = await runDir(join('one', 'r1'), ['a'])
    const b = await runDir(join('two', 'r1'), ['a'])
    const c = await runDir('r3', ['a'])
    const out = await cli('report', a, b, c)
    expect(out).toContain('| one/r1 | a | baseline | ok |')
    expect(out).toContain('| two/r1 | a | baseline | ok |')
    expect(out).toContain('| r3 | a | baseline | ok |')
  })

  it('rescores the given run directories and lists what it skipped', async () => {
    const dir = await runDir('r1', ['a'])
    await mkdir(join(base, 'tasks', 'a'), { recursive: true })
    await writeFile(
      join(base, 'tasks', 'a', 'task.json'),
      JSON.stringify({ id: 'a', repo: '/r', commit: '0123456789abcdef0123456789abcdef01234567', prompt: 'p', test: 't', expectedReuse: [] }),
    )
    await writeFile(
      join(base, 'bench.config.json'),
      JSON.stringify({ tasksDir: 'tasks', resultsDir: 'results', agent: { command: ['claude'] }, variants: [{ name: 'baseline' }] }),
    )
    const out = await cli('rescore', dir)
    expect(out).toContain('r1: 0 rescored, 1 skipped, 0 failed')
    expect(out).toContain('skipped a.baseline: the diff was not captured: nothing to replay')
  })

  it('recomputes the index reuse of results that have it with --recompute-index', async () => {
    const dir = await runDir('r1', ['a'])
    const stored = JSON.parse(await readFile(join(dir, 'a.baseline.json'), 'utf8')) as RunResult
    stored.metrics.reuseHitsIndexed = 0
    await writeFile(join(dir, 'a.baseline.json'), JSON.stringify(stored))
    await mkdir(join(base, 'tasks', 'a'), { recursive: true })
    await writeFile(
      join(base, 'tasks', 'a', 'task.json'),
      JSON.stringify({ id: 'a', repo: '/r', commit: '0123456789abcdef0123456789abcdef01234567', prompt: 'p', test: 't', expectedReuse: [] }),
    )
    await writeFile(
      join(base, 'bench.config.json'),
      JSON.stringify({ tasksDir: 'tasks', resultsDir: 'results', agent: { command: ['claude'] }, variants: [{ name: 'baseline' }] }),
    )
    expect(await cli('rescore', dir)).toContain('skipped a.baseline: nothing to add')
    expect(await cli('rescore', dir, '--recompute-index')).toContain('skipped a.baseline: the diff was not captured: nothing to replay')
  })
})
