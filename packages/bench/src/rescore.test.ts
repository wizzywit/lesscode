import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rescoreRun } from './rescore.ts'
import { type BenchConfig, type RunResult, runBench } from './run.ts'
import { git as isolatedGit } from './exec.ts'

vi.mock('./deps.ts', async (original) => {
  const actual = await original<typeof import('./deps.ts')>()
  return { ...actual, missingFromRegistry: vi.fn(async () => [] as string[] | null) }
})

const run = promisify(execFile)
const FAKE = fileURLToPath(new URL('../test-fixtures/fake-agent.mjs', import.meta.url))
const GIT = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']

let base: string
let commit: string
let config: BenchConfig
const originalTmp = process.env.TMPDIR

async function writeTask(id: string, extra: Record<string, unknown>): Promise<void> {
  const dir = join(base, 'tasks', id)
  await mkdir(join(dir, 'held-out'), { recursive: true })
  await writeFile(join(dir, 'held-out', 'check.sh'), 'echo replayed; test -f agent-out.ts\n')
  await writeFile(
    join(dir, 'task.json'),
    JSON.stringify({
      id, repo: join(base, 'repo'), commit, prompt: 'do it', test: 'sh check.sh', expectedReuse: [], heldOut: ['check.sh'], ...extra,
    }),
  )
}

/** Runs the bench on a task without a held-out test command, then gives the task one. */
async function oldRun(id: string, mode: string, heldOutTest: string, extra: Record<string, unknown> = {}): Promise<string> {
  await writeTask(id, extra)
  config.agent = { command: [process.execPath, FAKE, mode] }
  const dir = await runBench(config, { task: id })
  await writeTask(id, { heldOutTest, ...extra })
  return dir
}

const read = async (dir: string, name: string): Promise<RunResult> =>
  JSON.parse(await readFile(join(dir, name), 'utf8')) as RunResult

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bench-rescore-'))
  process.env.TMPDIR = join(base, 'ws')
  await mkdir(process.env.TMPDIR)
  const repo = join(base, 'repo')
  await mkdir(repo)
  await isolatedGit(repo, [...GIT, 'init', '-q'])
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await writeFile(join(repo, 'geo.ts'), 'export function polygonArea(p: number[]): number { return 0 }\n')
  await isolatedGit(repo, [...GIT, 'add', '-A'])
  await isolatedGit(repo, [...GIT, 'commit', '-q', '-m', 'first'])
  commit = (await isolatedGit(repo, ['rev-parse', 'HEAD'])).trim()
  config = {
    tasksDir: join(base, 'tasks'),
    resultsDir: join(base, 'results'),
    agent: { command: [process.execPath, FAKE, 'edit'] },
    variants: [{ name: 'a' }],
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  process.env.TMPDIR = originalTmp
  await rm(base, { recursive: true, force: true })
})

describe('rescoreRun', () => {
  it('replays the saved patch and records whether the held-out tests alone pass', async () => {
    const dir = await oldRun('t1', 'edit', 'sh check.sh')
    const before = await read(dir, 't1.a.json')
    expect(before.metrics.heldOutPassed).toBeNull()

    const summary = await rescoreRun(config, dir)
    expect(summary).toEqual({ rescored: ['t1.a'], skipped: [], failed: [] })
    const after = await read(dir, 't1.a.json')
    expect(after.metrics.heldOutPassed).toBe(true)
    expect(after.tests.heldOut).toEqual([{ exitCode: 0, timedOut: false, durationMs: expect.any(Number), infra: false }])
    expect(after.rescore).toEqual({ at: expect.any(String), harnessCommit: before.harnessCommit, harnessDirty: expect.toSatisfy((v: unknown) => typeof v === 'boolean'), replayed: true })
    expect({ ...after.metrics, heldOutPassed: null }).toEqual(before.metrics)
    expect(await readFile(join(dir, 't1.a.held-out-test.log'), 'utf8')).toContain('replayed')
    expect(await readdir(join(base, 'ws', 'pcb-ws'))).toEqual([])
  })

  it('records a held-out failure when the replayed patch does not satisfy the tests', async () => {
    const dir = await oldRun('t2', 'edit', 'test -f missing-feature')
    await rescoreRun(config, dir)
    expect((await read(dir, 't2.a.json')).metrics.heldOutPassed).toBe(false)
  })

  it('records false for a failed agent without replaying it', async () => {
    const dir = await oldRun('t3', 'crash', 'sh check.sh')
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t3.a'])
    const after = await read(dir, 't3.a.json')
    expect(after.metrics.heldOutPassed).toBe(false)
    expect(after.tests.heldOut).toEqual([])
  })

  it('skips results that already have a held-out result, so it can run again', async () => {
    const dir = await oldRun('t4', 'edit', 'sh check.sh')
    await rescoreRun(config, dir)
    const first = await readFile(join(dir, 't4.a.json'), 'utf8')
    expect((await read(dir, 't4.a.json')).metrics.reuseHitsIndexed).toBe(0)
    expect((await rescoreRun(config, dir)).skipped).toEqual(['t4.a: nothing to add'])
    expect(await readFile(join(dir, 't4.a.json'), 'utf8')).toBe(first)
  })

  it('skips a task without a held-out test command when the result has the index reuse', async () => {
    await writeTask('t5', {})
    const dir = await runBench(config, { task: 't5' })
    expect((await read(dir, 't5.a.json')).metrics.reuseHitsIndexed).toBe(0)
    expect((await rescoreRun(config, dir)).skipped).toEqual(['t5.a: nothing to add'])
  })

  const REUSE = [{ symbol: 'polygonArea', from: 'geo.ts' }]
  const IMPORT = "import { polygonArea } from './geo'\nexport const y = polygonArea([])"

  /** Rewrites a result as one written before the index reuse existed. */
  async function dropIndexReuse(dir: string, name: string, change: (r: RunResult) => void = () => {}): Promise<RunResult> {
    const result = await read(dir, name)
    delete (result.metrics as Partial<RunResult['metrics']>).reuseHitsIndexed
    delete (result.metrics as Partial<RunResult['metrics']>).reuseWrapped
    delete (result.metrics as Partial<RunResult['metrics']>).reuseMoved
    change(result)
    await writeFile(join(dir, name), JSON.stringify(result))
    return result
  }

  it('adds the index reuse to a result that lacks it, for a task without a held-out test command', async () => {
    await writeTask('t16', { expectedReuse: REUSE })
    config.agent = { command: [process.execPath, FAKE, 'write-text', IMPORT] }
    const dir = await runBench(config, { task: 't16' })
    await dropIndexReuse(dir, 't16.a.json')
    expect(await rescoreRun(config, dir)).toEqual({ rescored: ['t16.a'], skipped: [], failed: [] })
    const after = await read(dir, 't16.a.json')
    expect(after.metrics).toMatchObject({ reuseHits: 1, reuseHitsIndexed: 1, reuseWrapped: 0, reuseMoved: 0, heldOutPassed: null })
    expect(after.rescore?.replayed).toBe(false)
    expect(await readdir(join(base, 'ws', 'pcb-ws'))).toEqual([])
  })

  it('adds the index reuse and keeps the held-out result the result already has', async () => {
    const dir = await oldRun('t17', 'write-text', 'sh check.sh', { expectedReuse: REUSE })
    await rescoreRun(config, dir)
    const before = await dropIndexReuse(dir, 't17.a.json', (r) => {
      r.metrics.heldOutPassed = false
    })
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t17.a'])
    const after = await read(dir, 't17.a.json')
    expect(after.metrics.heldOutPassed).toBe(false)
    expect(after.tests.heldOut).toEqual(before.tests.heldOut)
    expect(typeof after.metrics.reuseHitsIndexed).toBe('number')
  })

  it('runs setup again after the patch for the index alone only when the patch changes a manifest', async () => {
    const log = join(base, 'setup.log')
    await writeTask('t18', { setup: `echo ran >> '${log}'` })
    const plain = await runBench(config, { task: 't18' })
    config.agent = { command: [process.execPath, FAKE, 'edit-scripts'] }
    const manifest = await runBench(config, { task: 't18' })
    await dropIndexReuse(plain, 't18.a.json')
    await dropIndexReuse(manifest, 't18.a.json')
    await rm(log)
    await rescoreRun(config, plain)
    expect((await readFile(log, 'utf8')).trim().split('\n')).toHaveLength(1)
    await rm(log)
    await rescoreRun(config, manifest)
    expect((await readFile(log, 'utf8')).trim().split('\n')).toHaveLength(2)
  })

  it('recomputes only the index reuse with recomputeIndex, keeping the held-out result and every other metric', async () => {
    await writeTask('t22', { expectedReuse: REUSE, heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'write-text', IMPORT] }
    const dir = await runBench(config, { task: 't22' })
    const stale = await read(dir, 't22.a.json')
    expect(stale.metrics).toMatchObject({ reuseHitsIndexed: 1, heldOutPassed: true })
    stale.metrics = { ...stale.metrics, reuseHitsIndexed: 0, reuseWrapped: 3, reuseMoved: 2, reuseHits: 7, heldOutPassed: false }
    await writeFile(join(dir, 't22.a.json'), JSON.stringify(stale))
    const heldOutLog = await readFile(join(dir, 't22.a.held-out-test.log'), 'utf8')

    expect((await rescoreRun(config, dir)).skipped).toEqual(['t22.a: nothing to add'])
    expect(await rescoreRun(config, dir, { recomputeIndex: true })).toEqual({ rescored: ['t22.a'], skipped: [], failed: [] })
    const after = await read(dir, 't22.a.json')
    expect(after.metrics).toEqual({ ...stale.metrics, reuseHitsIndexed: 1, reuseWrapped: 0, reuseMoved: 0 })
    expect(after.tests).toEqual(stale.tests)
    expect(after.rescore?.replayed).toBe(false)
    expect(await readFile(join(dir, 't22.a.held-out-test.log'), 'utf8')).toBe(heldOutLog)
  })

  it('keeps an earlier held-out replay marked when recomputeIndex replays only the index', async () => {
    const dir = await oldRun('t24', 'write-text', 'sh check.sh', { expectedReuse: REUSE })
    await rescoreRun(config, dir)
    expect((await read(dir, 't24.a.json')).rescore?.replayed).toBe(true)
    await rescoreRun(config, dir, { recomputeIndex: true })
    expect((await read(dir, 't24.a.json')).rescore?.replayed).toBe(true)
  })

  it('leaves a failed agent alone with recomputeIndex', async () => {
    const dir = await oldRun('t23', 'crash', 'sh check.sh')
    await rescoreRun(config, dir)
    const first = await readFile(join(dir, 't23.a.json'), 'utf8')
    expect((await rescoreRun(config, dir, { recomputeIndex: true })).skipped).toEqual(['t23.a: nothing to add'])
    expect(await readFile(join(dir, 't23.a.json'), 'utf8')).toBe(first)
  })

  it('names a result whose task is not in the tasks folder', async () => {
    const dir = await oldRun('t20', 'edit', 'sh check.sh')
    await rm(join(base, 'tasks', 't20'), { recursive: true })
    expect((await rescoreRun(config, dir)).skipped).toEqual(['t20.a: the task is not in the tasks folder'])
  })

  it('drops the old index warning once the index reuse is filled in', async () => {
    await writeTask('t21', { expectedReuse: REUSE })
    config.agent = { command: [process.execPath, FAKE, 'write-text', IMPORT] }
    const dir = await runBench(config, { task: 't21' })
    await dropIndexReuse(dir, 't21.a.json', (r) => {
      r.warnings.push('index reuse failed: index boom', 'changed .gitignore')
    })
    await rescoreRun(config, dir)
    const after = await read(dir, 't21.a.json')
    expect(after.metrics.reuseHitsIndexed).toBe(1)
    expect(after.warnings).toEqual(['changed .gitignore'])
  })

  it('leaves the index reuse null for a failed agent without replaying it', async () => {
    const dir = await oldRun('t19', 'crash', 'sh check.sh')
    await dropIndexReuse(dir, 't19.a.json')
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t19.a'])
    const after = await read(dir, 't19.a.json')
    expect(after.metrics.heldOutPassed).toBe(false)
    expect(after.metrics.reuseHitsIndexed).toBeNull()
    expect(after.rescore?.replayed).toBe(false)
    expect((await rescoreRun(config, dir)).skipped).toEqual(['t19.a: nothing to add'])
  })

  it('leaves the result unchanged and keeps the workspace when the patch does not apply', async () => {
    const dir = await oldRun('t6', 'edit', 'sh check.sh')
    await writeFile(join(dir, 't6.a.patch'), 'diff --git a/nope.ts b/nope.ts\n--- a/nope.ts\n+++ b/nope.ts\n@@ -1 +1 @@\n-x\n+y\n')
    const before = await readFile(join(dir, 't6.a.json'), 'utf8')
    const summary = await rescoreRun(config, dir)
    expect(summary.failed).toHaveLength(1)
    expect(summary.failed[0]).toMatch(/^t6\.a: [\s\S]*workspace kept: /)
    expect(await readFile(join(dir, 't6.a.json'), 'utf8')).toBe(before)
  })

  it('runs the variant setup recorded in the result, not the one in the current config', async () => {
    config.variants = [{ name: 'a', setup: 'touch variant-ran' }]
    const dir = await oldRun('t7', 'edit', 'test -f variant-ran')
    config.variants = [{ name: 'other' }]
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t7.a'])
    expect((await read(dir, 't7.a.json')).metrics.heldOutPassed).toBe(true)
  })

  it('runs setup after applying the patch, so installs and builds see the final source', async () => {
    const setup = 'if test -f agent-out.ts; then touch setup-saw-patch; fi'
    const dir = await oldRun('t8', 'edit', 'test -f setup-saw-patch', { setup })
    await rescoreRun(config, dir)
    expect((await read(dir, 't8.a.json')).metrics.heldOutPassed).toBe(true)
  })

  it('creates the workspace root when it is missing', async () => {
    const dir = await oldRun('t9', 'edit', 'sh check.sh')
    await rm(join(base, 'ws', 'pcb-ws'), { recursive: true, force: true })
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t9.a'])
  })

  it('rescores a result whose held-out run gave no result, without adding to its infra retries', async () => {
    const dir = await oldRun('t10', 'edit', 'sh check.sh')
    await rescoreRun(config, dir)
    const scored = await read(dir, 't10.a.json')
    scored.metrics.heldOutPassed = null
    scored.infraRetries = 1
    await writeFile(join(dir, 't10.a.json'), JSON.stringify(scored))
    expect((await rescoreRun(config, dir)).rescored).toEqual(['t10.a'])
    const after = await read(dir, 't10.a.json')
    expect(after.metrics.heldOutPassed).toBe(true)
    expect(after.infraRetries).toBe(1)
  })

  it('skips a run whose diff was never captured instead of replaying an empty patch', async () => {
    const dir = await oldRun('t11', 'edit', 'sh check.sh')
    const result = await read(dir, 't11.a.json')
    result.status = 'measure-error'
    result.metrics.size = null
    await writeFile(join(dir, 't11.a.json'), JSON.stringify(result))
    expect((await rescoreRun(config, dir)).skipped).toEqual(['t11.a: the diff was not captured: nothing to replay'])
  })

  it('reports an unreadable result and goes on with the others', async () => {
    const dir = await oldRun('t12', 'edit', 'sh check.sh')
    await writeFile(join(dir, 'broken.a.json'), '{')
    const summary = await rescoreRun(config, dir)
    expect(summary.failed).toEqual([expect.stringMatching(/^broken\.a\.json: /)])
    expect(summary.rescored).toEqual(['t12.a'])
  })

  it('records whether the held-out result came from a replay', async () => {
    const replayedDir = await oldRun('t13', 'edit', 'sh check.sh')
    await rescoreRun(config, replayedDir)
    expect((await read(replayedDir, 't13.a.json')).rescore?.replayed).toBe(true)
    const failedDir = await oldRun('t14', 'crash', 'sh check.sh')
    await rescoreRun(config, failedDir)
    const failed = await read(failedDir, 't14.a.json')
    expect(failed.metrics.heldOutPassed).toBe(false)
    expect(failed.rescore?.replayed).toBe(false)
  })

  it('does not repeat a filter warning the result already has', async () => {
    await writeTask('t15', { heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit-near', 'check.sh'] }
    const dir = await runBench(config, { task: 't15' })
    const first = await read(dir, 't15.a.json')
    expect(first.warnings).toContain('held-out test filter also matches check.shx')
    first.metrics.heldOutPassed = null
    await writeFile(join(dir, 't15.a.json'), JSON.stringify(first))
    await rescoreRun(config, dir)
    const after = await read(dir, 't15.a.json')
    expect(after.warnings.filter((w) => w === 'held-out test filter also matches check.shx')).toHaveLength(1)
  })
})
