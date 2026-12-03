import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addedDependencies, missingFromRegistry } from './deps.ts'
import { countClones, runTests } from './metrics.ts'
import { agentCommandFor, harnessDirty, runBench, type BenchConfig, type RunResult } from './run.ts'
import { captureDiff } from './workspace.ts'
import { updateIndex } from '@lesscode/core'
import { git as isolatedGit } from './exec.ts'

vi.mock('./metrics.ts', async (original) => {
  const actual = await original<typeof import('./metrics.ts')>()
  return { ...actual, countClones: vi.fn(actual.countClones), runTests: vi.fn(actual.runTests) }
})

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, realpath: vi.fn(actual.realpath) }
})

vi.mock('./deps.ts', async (original) => {
  const actual = await original<typeof import('./deps.ts')>()
  return {
    ...actual,
    addedDependencies: vi.fn(actual.addedDependencies),
    missingFromRegistry: vi.fn(async () => [] as string[] | null),
  }
})

vi.mock('@lesscode/core', async (original) => {
  const actual = await original<typeof import('@lesscode/core')>()
  return { ...actual, updateIndex: vi.fn(actual.updateIndex) }
})

vi.mock('./workspace.ts', async (original) => {
  const actual = await original<typeof import('./workspace.ts')>()
  return { ...actual, captureDiff: vi.fn(actual.captureDiff) }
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
  (await isolatedGit(cwd, [...GIT, ...args])).trim()

let base: string
let commit: string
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

async function writeHeldOutTask(
  id: string,
  files: Record<string, string>,
  extra: Record<string, unknown>,
  repo = join(base, 'repo'),
): Promise<string> {
  await writeTask(id, { heldOut: Object.keys(files), ...extra }, commit, repo)
  for (const [path, content] of Object.entries(files)) {
    const file = join(base, 'tasks', id, 'held-out', path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  return join(base, 'tasks', id, 'held-out')
}

const VITEST = fileURLToPath(new URL('../../../node_modules/vitest', import.meta.url))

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
  commit = await git(repo, 'rev-parse', 'HEAD')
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

const nulls = {
  size: null,
  netSourceLines: null,
  duplicatedBlocksAdded: null,
  reuseHits: null,
  dependenciesAdded: null,
  dependenciesCoveredByPlatform: null,
  dependenciesMissingFromRegistry: null,
  testsPassed: false,
  testCommandPassed: null,
  testsPassedAtBase: null,
  heldOutPassed: null,
}

const fn = (name: string): string =>
  `export function ${name}(a: number[]) {\n` +
  Array.from(
    { length: 14 },
    (_, i) => `  const v${i} = a.map((x) => x * ${i}).filter((x) => x > ${i})\n  console.log(v${i}, 'item ${i}')\n`,
  ).join('') +
  '  return a\n}\n'

describe('runBench', () => {
  it('takes the variant order from the task index in the full task list, not the filtered one', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await runBench(config, { task: 't2' })
      const order = spy.mock.calls.map((c) => String(c[0]).match(/^workspace t2\.(\w+):/)?.[1]).filter(Boolean)
      expect(order).toEqual(['b', 'a'])
    } finally {
      spy.mockRestore()
    }
  })

  it('records a timed-out run as a failed attempt with its measurements', async () => {
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.agent.timedOut).toBe(true)
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(result.metrics.size?.source.added).toBeGreaterThan(0)
    expect(result.metrics.netSourceLines).toBe(1)
    expect(await readFile(join(dir, 't1.a.patch'), 'utf8')).toContain('agent-out.ts')
  })

  it('does not count a crashed agent as passed', async () => {
    config.agent = { command: [process.execPath, FAKE, 'crash'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.agent.exitCode).toBe(3)
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(true)
  })

  it('does not count an is_error result as passed', async () => {
    config.agent = { command: [process.execPath, FAKE, 'json-error'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.agent.exitCode).toBe(0)
    expect(result.agent.isError).toBe(true)
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.testsPassed).toBe(false)
  })

  it('does not count an agent that cannot start as passed', async () => {
    config.agent = { command: [join(base, 'no-such-agent')] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.agent.exitCode).toBeNull()
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.testsPassed).toBe(false)
  })

  it('passes a run whose agent succeeds and whose tests pass', async () => {
    config.agent = { command: [process.execPath, FAKE, 'json'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('ok')
    expect(result.agentRan).toBe(true)
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(result.metrics.testsPassedAtBase).toBe(true)
    expect(result.warnings).toEqual([])
    expect(result.errors).toEqual([])
  })

  it('counts docs apart from source', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit-docs'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.metrics.size?.docs).toEqual({ added: 3, deleted: 0 })
    expect(result.metrics.size?.source).toEqual({ added: 1, deleted: 0 })
    expect(result.metrics.netSourceLines).toBe(1)
  })

  it('records whether the tests already pass at base', async () => {
    await writeTask('t5', { test: 'test -f agent-out.ts' }, commit, join(base, 'repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't5', variant: 'a' }), 't5.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(result.metrics.testsPassed).toBe(true)
  })

  it('does not count files the base test run leaves behind', async () => {
    await writeTask('t6', { test: 'echo "export const y = 2" > artifact.ts' }, commit, join(base, 'repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't6', variant: 'a' })
    const result = await read(dir, 't6.a.json')
    expect(result.metrics.size?.source.added).toBe(1)
    expect(await readFile(join(dir, 't6.a.patch'), 'utf8')).not.toContain('artifact.ts')
  })

  it('runs each variant in its own neutral workspace', { timeout: 30_000 }, async () => {
    config.keepWorkspaces = true
    config.variants = [{ name: 'with-lesscode' }, { name: 'b' }]
    const dir = await runBench(config, { task: 't1' })
    expect((await readdir(dir)).sort()).toEqual([
      't1.b.base-test.log', 't1.b.final-test.log', 't1.b.json', 't1.b.patch',
      't1.with-lesscode.base-test.log', 't1.with-lesscode.final-test.log', 't1.with-lesscode.json', 't1.with-lesscode.patch',
    ])
    expect((await readdir(join(process.env.TMPDIR!, 'pcb-ws'))).length).toBe(2)
    const { workspace } = await read(dir, 't1.with-lesscode.json')
    expect(workspace).not.toBeNull()
    const path = relative(process.env.TMPDIR!, workspace!)
    expect(path).not.toMatch(/lesscode|bench/)
    expect(basename(workspace!)).toBe('repo')
    expect(basename(dirname(workspace!))).toMatch(/^ws-/)
  })

  it('writes a result without running the agent when setup fails', async () => {
    const dir = await runBench(config, { task: 't2', variant: 'a' })
    const result = await read(dir, 't2.a.json')
    expect(result.status).toBe('setup-failed')
    expect(result.agentRan).toBe(false)
    expect(result.agent).toMatchObject({ exitCode: null, timedOut: false, durationMs: 0, tokens: null, costUsd: null })
    expect(result.errors.join('\n')).toContain('setup "exit 1" exited with 1')
    expect(result.metrics).toMatchObject(nulls)
  })

  it('continues with the next task when a workspace cannot be prepared', async () => {
    await writeTask('t0', {}, 'a'.repeat(40), join(base, 'no-such-repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { variant: 'a' })
    const bad = await read(dir, 't0.a.json')
    expect(bad.status).toBe('workspace-failed')
    expect(bad.workspace).toBeNull()
    expect(bad.agent.exitCode).toBeNull()
    expect(bad.errors).not.toEqual([])
    expect(bad.metrics).toMatchObject(nulls)
    const good = await read(dir, 't1.a.json')
    expect(good.agent.exitCode).toBe(0)
    expect(good.metrics.size?.source.added).toBe(1)
  })

  it('keeps the size data when a later measurement fails', async () => {
    vi.mocked(countClones).mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('jscpd boom'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.metrics.size?.source.added).toBe(1)
    expect(result.metrics.netSourceLines).toBe(1)
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.metrics.duplicatedBlocksAdded).toBeNull()
    expect(result.errors.join('\n')).toContain('jscpd boom')
  })

  it('counts reuse from the symbol index, with both index caches outside the checkout', async () => {
    const repo = join(base, 'geo-repo')
    await mkdir(join(repo, 'src'), { recursive: true })
    await git(repo, 'init', '-q')
    await writeFile(join(repo, 'src', 'geo.ts'), 'export function polygonArea(p: number[]): number { return 0 }\n')
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-q', '-m', 'first')
    const geoCommit = await git(repo, 'rev-parse', 'HEAD')
    await writeTask('geo', { expectedReuse: [{ symbol: 'polygonArea', from: 'src/geo.ts' }] }, geoCommit, repo)
    config.keepWorkspaces = true
    config.agent = { command: [process.execPath, FAKE, 'write-text', "import { polygonArea } from './src/geo'\nexport const y = polygonArea([])"] }
    const result = await read(await runBench(config, { task: 'geo', variant: 'a' }), 'geo.a.json')
    expect(result.status).toBe('ok')
    expect(result.metrics).toMatchObject({ reuseHits: 1, reuseHitsIndexed: 1, reuseWrapped: 0, reuseMoved: 0 })
    const home = dirname(result.workspace!)
    expect((await readdir(home)).filter((f) => f.startsWith('symbols-')).sort()).toEqual(['symbols-base.json', 'symbols-final.json'])
    expect(await readdir(result.workspace!)).not.toContain('symbols-base.json')
  })

  it('leaves the index reuse null for a failed agent, as rescore does', async () => {
    vi.mocked(updateIndex).mockClear()
    config.agent = { command: [process.execPath, FAKE, 'crash'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.reuseHits).not.toBeNull()
    expect(result.metrics.reuseHitsIndexed).toBeNull()
    expect(result.metrics.reuseWrapped).toBeNull()
    expect(result.metrics.reuseMoved).toBeNull()
    expect(vi.mocked(updateIndex)).toHaveBeenCalledTimes(1)
  })

  it('leaves the index reuse null with a warning when the base index fails, without changing the status', async () => {
    vi.mocked(updateIndex).mockClear()
    vi.mocked(updateIndex).mockRejectedValueOnce(new Error('index boom'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('ok')
    expect(result.metrics.reuseHitsIndexed).toBeNull()
    expect(result.metrics.reuseWrapped).toBeNull()
    expect(result.warnings).toContain('index reuse failed: index boom')
    expect(vi.mocked(updateIndex)).toHaveBeenCalledTimes(1)
  })

  it('records null size, reuse and dependency metrics when the diff cannot be captured', async () => {
    vi.mocked(captureDiff).mockRejectedValueOnce(new Error('diff boom'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.errors.join('\n')).toContain('diff boom')
    expect(result.metrics).toMatchObject({
      size: null,
      netSourceLines: null,
      reuseHits: null,
      dependenciesAdded: null,
      dependenciesCoveredByPlatform: null,
      dependenciesMissingFromRegistry: null,
    })
  })

  it('records null dependency metrics when they cannot be measured', async () => {
    vi.mocked(addedDependencies).mockRejectedValueOnce(new Error('deps boom'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.metrics.dependenciesAdded).toBeNull()
    expect(result.metrics.dependenciesCoveredByPlatform).toBeNull()
    expect(result.metrics.size?.source.added).toBe(1)
  })

  it('counts clones at base after the base test run', async () => {
    const order: string[] = []
    vi.mocked(countClones).mockImplementation(async () => {
      order.push('clones')
      return 0
    })
    vi.mocked(runTests).mockImplementation(async () => {
      order.push('tests')
      return { passed: true, output: '', exitCode: 0, timedOut: false, durationMs: 1 }
    })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    try {
      await runBench(config, { task: 't1', variant: 'a' })
    } finally {
      vi.mocked(countClones).mockReset()
      vi.mocked(runTests).mockReset()
    }
    expect(order).toEqual(['tests', 'clones', 'clones', 'tests'])
  })

  it('does not count a clone the base test run leaves behind', { timeout: 30_000 }, async () => {
    const repo = join(base, 'clone-repo')
    await mkdir(repo)
    await git(repo, 'init', '-q')
    await writeFile(join(repo, 'a.ts'), fn('f'))
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-q', '-m', 'first')
    await writeTask('t8', { test: 'cp a.ts artifact.ts' }, await git(repo, 'rev-parse', 'HEAD'), repo)
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't8', variant: 'a' }), 't8.a.json')
    expect(result.metrics.duplicatedBlocksAdded).toBe(0)
  })

  it('writes a measure-error result when .git/info cannot be read before the agent', async () => {
    await writeTask('t9', { setup: 'echo x > .git/info/locked && chmod 000 .git/info/locked' }, commit, join(base, 'repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't9', variant: 'a' }), 't9.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.errors.join('\n')).toContain('EACCES')
    expect(result.agent.exitCode).toBeNull()
  })

  it('writes a measure-error result when .git/info cannot be read after the agent', async () => {
    config.agent = { command: [process.execPath, FAKE, 'lock-info'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.agent.exitCode).toBe(0)
    expect(result.errors.join('\n')).toContain('EACCES')
    expect(result.metrics.size?.source.added).toBe(1)
  })

  it('measures files the agent hides with .git/info/exclude and restores it', async () => {
    config.keepWorkspaces = true
    config.agent = { command: [process.execPath, FAKE, 'hide'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.metrics.size?.source.added).toBe(1)
    expect(await readFile(join(dir, 't1.a.patch'), 'utf8')).toContain('agent-out.ts')
    expect(result.warnings.join('\n')).toContain('.git/info')
    expect(await readFile(join(result.workspace!, '.git', 'info', 'exclude'), 'utf8')).not.toContain('agent-out.ts')
  })

  it('counts a clone the agent hides with .git/info/exclude', { timeout: 30_000 }, async () => {
    const repo = join(base, 'clone-repo')
    await mkdir(repo)
    await git(repo, 'init', '-q')
    await writeFile(join(repo, 'a.ts'), fn('f'))
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-q', '-m', 'first')
    await writeTask('t7', {}, await git(repo, 'rev-parse', 'HEAD'), repo)
    config.agent = { command: [process.execPath, FAKE, 'hide-clone'] }
    const result = await read(await runBench(config, { task: 't7', variant: 'a' }), 't7.a.json')
    expect(result.metrics.duplicatedBlocksAdded).toBe(1)
  })

  it('records the agent version once per run and passes the configured model', async () => {
    config.agent = { command: [process.execPath, FAKE, 'argv'] }
    config.model = 'test-model'
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.agentVersion).toBe(process.version)
    expect(result.agent.rawOutput).toContain('["--model","test-model","do it"]')
  })

  it('does not pass a model when none is configured', async () => {
    config.agent = { command: [process.execPath, FAKE, 'argv'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.agent.rawOutput).toContain('["do it"]')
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
  })

  it('counts a dependency added to two manifests once', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit-dep-twice'] }
    const { metrics } = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(metrics.dependenciesAdded).toBe(1)
  })

  it('warns when the agent changes the scripts of a package.json', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit-scripts'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.warnings).toContain('changed scripts in package.json')
  })

  it('does not warn about scripts when only dependencies change', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit-dep'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.warnings.join('\n')).not.toContain('scripts')
  })

  it('restores .git/config before measuring and warns', async () => {
    config.keepWorkspaces = true
    config.agent = { command: [process.execPath, FAKE, 'edit-git-config'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.warnings).toContain('changed .git/config (restored before measuring)')
    expect(await readFile(join(result.workspace!, '.git', 'config'), 'utf8')).not.toContain('elsewhere')
    expect(result.metrics.size?.source.added).toBe(1)
  })

  describe('agentCommandFor', () => {
    it('adds read and edit denies for the harness checkout to an existing --disallowedTools list', () => {
      expect(agentCommandFor(['claude', '-p', '--disallowedTools', 'WebFetch,WebSearch', '--model', 'm'], '/h/repo')).toEqual([
        'claude', '-p', '--disallowedTools', 'WebFetch,WebSearch,Read(//h/repo/**),Edit(//h/repo/**)', '--model', 'm',
      ])
    })

    it('adds a --disallowedTools flag when there is none', () => {
      expect(agentCommandFor(['/usr/local/bin/claude', '-p'], '/h/repo')).toEqual([
        '/usr/local/bin/claude', '-p', '--disallowedTools', 'Read(//h/repo/**),Edit(//h/repo/**)',
      ])
    })

    it('leaves a command that is not claude unchanged', () => {
      expect(agentCommandFor(['node', 'agent.mjs'], '/h/repo')).toEqual(['node', 'agent.mjs'])
    })
  })

  it('warns when the agent patch mentions the harness checkout or its task files', async () => {
    const root = (await isolatedGit(dirname(FAKE), ['rev-parse', '--show-toplevel'])).trim()
    config.agent = { command: [process.execPath, FAKE, 'write-text', `// see ${root}/bench/tasks/x/held-out/a.test.ts`] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.warnings).toContain("the agent's patch mentions the harness checkout or a task's held-out or reference files")
  })

  it('does not warn about the harness checkout for an ordinary patch', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.warnings.filter((w) => w.includes('harness checkout'))).toEqual([])
  })

  it('records the model, agent command, variant setup and harness commit', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    config.model = 'test-model'
    config.variants = [{ name: 'a', setup: 'true' }]
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.model).toBe('test-model')
    expect(result.agentCommand).toEqual([process.execPath, FAKE, 'edit', '--model', 'test-model'])
    expect(result.variantSetup).toBe('true')
    expect(result.harnessCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(typeof result.harnessDirty).toBe('boolean')
  })

  it('records null model and variant setup when none is configured', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.model).toBeNull()
    expect(result.variantSetup).toBeNull()
  })

  it('records null when the registry check fails', async () => {
    vi.mocked(missingFromRegistry).mockResolvedValueOnce(null)
    config.agent = { command: [process.execPath, FAKE, 'edit-dep'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const { metrics, status } = await read(dir, 't1.a.json')
    expect(status).toBe('ok')
    expect(metrics.dependenciesAdded).toBe(3)
    expect(metrics.dependenciesMissingFromRegistry).toBeNull()
    expect(metrics.dependenciesMissingNames).toBeNull()
  })

  it('records no held-out files for a task without them', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.heldOutApplied).toBe(0)
    expect(result.warnings).toEqual([])
  })

  it('runs a held-out test that fails at base and passes after the agent', async () => {
    await writeHeldOutTask('t10', { 'check.sh': 'test -f agent-out.ts\n' }, { test: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't10', variant: 'a' })
    const result = await read(dir, 't10.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.heldOutApplied).toBe(1)
    expect(result.warnings).toEqual([])
    expect(result.metrics.size?.source).toEqual({ added: 1, deleted: 0 })
    expect(await readFile(join(dir, 't10.a.patch'), 'utf8')).not.toContain('check.sh')
  })

  it('runs the held-out test command on its own and records it apart from the full test command', async () => {
    await writeHeldOutTask(
      't10h',
      { 'check.sh': 'echo hidden-run; test -f agent-out.ts\n' },
      { test: 'sh check.sh && exit 1', heldOutTest: 'sh check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't10h', variant: 'a' })
    const result = await read(dir, 't10h.a.json')
    expect(result.metrics.testCommandPassed).toBe(false)
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.heldOutPassed).toBe(true)
    expect(result.tests.heldOut).toEqual([{ exitCode: 0, timedOut: false, durationMs: expect.any(Number), infra: false }])
    expect(await readFile(join(dir, 't10h.a.held-out-test.log'), 'utf8')).toContain('hidden-run')
  })

  it('records a failing held-out test command', async () => {
    await writeHeldOutTask('t10i', { 'check.sh': 'test -f missing-feature\n' }, { test: 'true', heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't10i', variant: 'a' }), 't10i.a.json')
    expect(result.metrics.testsPassed).toBe(true)
    expect(result.metrics.heldOutPassed).toBe(false)
  })

  it('does not count held-out tests as passed when the agent failed', async () => {
    await writeHeldOutTask('t10j', { 'check.sh': 'true\n' }, { test: 'true', heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'crash'] }
    const result = await read(await runBench(config, { task: 't10j', variant: 'a' }), 't10j.a.json')
    expect(result.status).toBe('agent-failed')
    expect(result.metrics.heldOutPassed).toBe(false)
    expect(result.tests.heldOut).toHaveLength(1)
  })

  it('records no held-out result when the held-out test run fails with an infrastructure error twice', async () => {
    const ports = 'echo "Timed out after 60 seconds waiting for container ports to be bound" >&2; exit 1'
    await writeHeldOutTask('t10l', { 'check.sh': 'true\n' }, { test: 'true', heldOutTest: ports })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't10l', variant: 'a' }), 't10l.a.json')
    expect(result.metrics.heldOutPassed).toBeNull()
    expect(result.tests.heldOut).toHaveLength(2)
    expect(result.infraRetries).toBe(1)
    expect(result.warnings.join('\n')).toContain('held-out test run failed with a container or Docker error')
  })

  it('records null held-out results when the task has no held-out test command', async () => {
    await writeHeldOutTask('t10k', { 'check.sh': 'test -f agent-out.ts\n' }, { test: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't10k', variant: 'a' })
    const result = await read(dir, 't10k.a.json')
    expect(result.metrics.heldOutPassed).toBeNull()
    expect(result.tests.heldOut).toEqual([])
    expect(await readdir(dir)).not.toContain('t10k.a.held-out-test.log')
  })

  it('hides held-out files from the agent and does not count what it writes there', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask('t11', { 'tests/check.sh': 'test -f agent-out.ts\n' }, { test: 'sh tests/check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'probe-held-out'] }
    const dir = await runBench(config, { task: 't11', variant: 'a' })
    const result = await read(dir, 't11.a.json')
    const patch = await readFile(join(dir, 't11.a.patch'), 'utf8')
    expect(patch).toContain('saw = false')
    expect(patch).not.toContain('check.sh')
    expect(result.metrics.size?.source).toEqual({ added: 1, deleted: 0 })
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(await readFile(join(result.workspace!, 'tests', 'check.sh'), 'utf8')).toBe('test -f agent-out.ts\n')
    expect(result.warnings.join('\n')).toContain('tests/check.sh')
  })

  it('clears test-runner caches after the base test run so the agent cannot read them', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask(
      't11c',
      { 'tests/check.sh': 'mkdir -p node_modules/.vite/vitest/x && echo {} > node_modules/.vite/vitest/x/results.json\nexit 1\n' },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'probe-cache'] }
    const dir = await runBench(config, { task: 't11c', variant: 'a' })
    const patch = await readFile(join(dir, 't11c.a.patch'), 'utf8')
    expect(patch).toContain('sawCache = false')
  })

  it('clears the vitest results file kept directly in node_modules/.vite', async () => {
    await writeHeldOutTask(
      't11r',
      { 'tests/check.sh': 'mkdir -p node_modules/.vite && echo check.sh > node_modules/.vite/results.json\nexit 1\n' },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'probe-root-cache'] }
    const dir = await runBench(config, { task: 't11r', variant: 'a' })
    expect(await readFile(join(dir, 't11r.a.patch'), 'utf8')).toContain('sawCache = false')
  })

  it('stops before the agent when the test caches cannot be cleared', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask(
      't11d',
      { 'tests/check.sh': 'mkdir -p node_modules/.vite/vitest/x && echo {} > node_modules/.vite/vitest/x/results.json\nchmod 000 node_modules/.vite/vitest\nexit 1\n' },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    let ws: string | undefined
    try {
      const dir = await runBench(config, { task: 't11d', variant: 'a' })
      const result = await read(dir, 't11d.a.json')
      ws = result.workspace ?? undefined
      expect(result.status).toBe('measure-error')
      expect(result.agent.exitCode).toBeNull()
      await expect(stat(join(ws!, 'agent-out.ts'))).rejects.toThrow()
    } finally {
      if (ws) await chmod(join(ws, 'node_modules/.vite/vitest'), 0o755).catch(() => {})
    }
  })

  it('stops before the agent when a cache path cannot be inspected (lstat error other than ENOENT)', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask(
      't11f',
      { 'tests/check.sh': 'mkdir -p node_modules/.vite/vitest\nchmod 000 node_modules/.vite\nexit 1\n' },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    let ws: string | undefined
    try {
      const dir = await runBench(config, { task: 't11f', variant: 'a' })
      const result = await read(dir, 't11f.a.json')
      ws = result.workspace ?? undefined
      expect(result.status).toBe('measure-error')
      expect(result.agent.exitCode).toBeNull()
      expect(result.errors.join('\n')).toMatch(/EACCES/)
      await expect(stat(join(ws!, 'agent-out.ts'))).rejects.toThrow()
    } finally {
      if (ws) await chmod(join(ws, 'node_modules/.vite'), 0o755).catch(() => {})
    }
  })

  it('skips and warns when the cache path itself resolves outside the workspace', async () => {
    config.keepWorkspaces = true
    const outside = await mkdtemp(join(originalTmp ?? '/tmp', 'bench-outside-'))
    await writeFile(join(outside, 'keep.txt'), 'keep')
    await writeHeldOutTask(
      't11g',
      { 'tests/check.sh': `mkdir -p node_modules/.vite && ln -s ${outside} node_modules/.vite/vitest\nexit 1\n` },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    try {
      const dir = await runBench(config, { task: 't11g', variant: 'a' })
      const result = await read(dir, 't11g.a.json')
      expect(result.status).toBe('ok')
      expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
      expect(result.warnings.join('\n')).toContain('node_modules/.vite/vitest: resolves outside the workspace')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('stops before the agent when realpath of a cache path fails with an error other than ENOENT', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask(
      't11h',
      { 'tests/check.sh': 'mkdir -p node_modules/.vite/vitest\nexit 1\n' },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(realpath).mockImplementation((async (path: string, ...rest: []) => {
      if (String(path).endsWith('node_modules/.vite/vitest')) {
        throw Object.assign(new Error('EACCES: permission denied, realpath'), { code: 'EACCES' })
      }
      return actual.realpath(path, ...rest)
    }) as typeof realpath)
    try {
      const result = await read(await runBench(config, { task: 't11h', variant: 'a' }), 't11h.a.json')
      expect(result.status).toBe('measure-error')
      expect(result.agent.exitCode).toBeNull()
      expect(result.errors.join('\n')).toMatch(/EACCES/)
    } finally {
      vi.mocked(realpath).mockReset()
      vi.mocked(realpath).mockImplementation(actual.realpath)
    }
  })

  it('proceeds to the agent when there are no test caches at all', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('ok')
    expect(result.agent.exitCode).toBe(0)
    expect(result.warnings.join('\n')).not.toContain('test cache not cleared')
  })

  it('does not follow a symlinked cache parent out of the workspace', async () => {
    config.keepWorkspaces = true
    const outside = await mkdtemp(join(originalTmp ?? '/tmp', 'bench-outside-'))
    await mkdir(join(outside, 'vitest'), { recursive: true })
    await writeFile(join(outside, 'vitest', 'keep.txt'), 'keep')
    await writeHeldOutTask(
      't11e',
      { 'tests/check.sh': `mkdir -p node_modules && ln -s ${outside} node_modules/.vite\nexit 1\n` },
      { test: 'sh tests/check.sh' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    try {
      const dir = await runBench(config, { task: 't11e', variant: 'a' })
      const result = await read(dir, 't11e.a.json')
      expect(await readFile(join(outside, 'vitest', 'keep.txt'), 'utf8')).toBe('keep')
      expect(result.warnings.join('\n')).toContain('symlink')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('restores a held-out path to its base content before the agent', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask('t12', { 'a.txt': 'held\n' }, { test: 'grep -q held a.txt' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't12', variant: 'a' })
    const result = await read(dir, 't12.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(true)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect(await readFile(join(dir, 't12.a.patch'), 'utf8')).not.toContain('a.txt')
    expect(await readFile(join(result.workspace!, 'a.txt'), 'utf8')).toBe('held\n')
  })

  it('warns when held-out tests already pass at base', async () => {
    await writeHeldOutTask('t13', { 'check.sh': 'true\n' }, { test: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't13', variant: 'a' }), 't13.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(true)
    expect(result.warnings).toContain('held-out tests already pass at base: task is not fail-to-pass')
  })

  it('deletes the workspace of an ok run and keeps its patch and result', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const dir = await runBench(config, { task: 't1', variant: 'a' })
    const result = await read(dir, 't1.a.json')
    expect(result.status).toBe('ok')
    expect(result.workspace).toBeNull()
    expect(await readdir(join(process.env.TMPDIR!, 'pcb-ws'))).toEqual([])
    expect(await readFile(join(dir, 't1.a.patch'), 'utf8')).toContain('agent-out.ts')
  })

  it('keeps the workspace of a failed run and prints its path', async () => {
    const logged: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')))
    config.agent = { command: [process.execPath, FAKE, 'crash'] }
    try {
      const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
      expect(result.status).toBe('agent-failed')
      expect(await readFile(join(result.workspace!, 'a.txt'), 'utf8')).toBe('one\n')
      const kept = logged.find((l) => l.startsWith('kept workspace'))
      expect(kept).toContain(result.workspace!)
      expect(kept).toContain('agent-failed')
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps every workspace when keepWorkspaces is set', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    config.keepWorkspaces = true
    const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(result.status).toBe('ok')
    expect(await readFile(join(result.workspace!, 'agent-out.ts'), 'utf8')).toContain('x = 1')
  })

  it('does not pass a run whose held-out files could not be written back', async () => {
    await writeHeldOutTask('t14', { 'tests/check.sh': 'test -f missing-feature\n' }, { test: 'sh tests/check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'lock-held-out'] }
    const result = await read(await runBench(config, { task: 't14', variant: 'a' }), 't14.a.json')
    await chmod(join(result.workspace!, 'tests'), 0o755)
    expect(result.status).toBe('measure-error')
    expect(result.metrics.testsPassed).toBe(false)
    expect(result.metrics.testCommandPassed).toBeNull()
  })

  it('runs the tests with CI=true so a missing snapshot fails and is not written', { timeout: 60_000 }, async () => {
    const setup = `mkdir node_modules && ln -s '${VITEST}' node_modules/vitest`
    await writeHeldOutTask(
      't15',
      { 'snap.test.ts': "import { expect, test } from 'vitest'\ntest('s', () => { expect({ a: 1 }).toMatchSnapshot() })\n" },
      { setup, test: 'node node_modules/vitest/vitest.mjs run' },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    config.keepWorkspaces = true
    const result = await read(await runBench(config, { task: 't15', variant: 'a' }), 't15.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(false)
    expect(await readdir(result.workspace!)).not.toContain('__snapshots__')
  })

  it('keeps the mode of an executable held-out test', async () => {
    const heldOut = await writeHeldOutTask('t16', { 'tests/check.sh': '#!/bin/sh\ntest -f agent-out.ts\n' }, { test: './tests/check.sh' })
    await chmod(join(heldOut, 'tests', 'check.sh'), 0o755)
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    config.keepWorkspaces = true
    const result = await read(await runBench(config, { task: 't16', variant: 'a' }), 't16.a.json')
    expect(result.metrics.testsPassedAtBase).toBe(false)
    expect(result.metrics.testCommandPassed).toBe(true)
    expect((await stat(join(result.workspace!, 'tests', 'check.sh'))).mode & 0o777).toBe(0o755)
  })

  it('deletes only its own workspace when the repo path ends in /.', async () => {
    await writeTask('t17', {}, commit, `${join(base, 'repo')}/.`)
    const root = join(process.env.TMPDIR!, 'pcb-ws')
    await mkdir(join(root, 'ws-kept', 'repo'), { recursive: true })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't17', variant: 'a' }), 't17.a.json')
    expect(result.status).toBe('ok')
    expect(await readdir(root)).toEqual(['ws-kept'])
  })

  describe('harnessDirty', () => {
    it('is false for a clean checkout and true once a tracked file changes or an untracked one appears', async () => {
      const repo = join(base, 'repo')
      expect(await harnessDirty(repo)).toBe(false)
      await writeFile(join(repo, 'a.txt'), 'two\n')
      expect(await harnessDirty(repo)).toBe(true)
      await git(repo, 'checkout', '-q', '--', 'a.txt')
      expect(await harnessDirty(repo)).toBe(false)
      await writeFile(join(repo, 'new.txt'), 'x\n')
      expect(await harnessDirty(repo)).toBe(true)
    })

    it('ignores bench-results and editor files', async () => {
      const repo = join(base, 'repo')
      await mkdir(join(repo, 'bench-results', 'r1'), { recursive: true })
      await writeFile(join(repo, 'bench-results', 'r1', 'x.json'), '{}')
      await writeFile(join(repo, '.DS_Store'), 'x')
      await mkdir(join(repo, '.idea'))
      await writeFile(join(repo, '.idea', 'a.xml'), 'x')
      expect(await harnessDirty(repo)).toBe(false)
    })

    it('is null outside a git checkout', async () => {
      const plain = join(base, 'plain')
      await mkdir(plain)
      expect(await harnessDirty(plain)).toBeNull()
    })
  })

  describe('ignored files', () => {
    const OLD = 'touch -t 202001010000'
    const ignoringTask = async (id: string, setup: string): Promise<void> => {
      const repo = join(base, `repo-${id}`)
      await mkdir(repo)
      await git(repo, 'init', '-q')
      await writeFile(join(repo, 'a.txt'), 'one\n')
      await writeFile(join(repo, '.gitignore'), 'dist/\nnode_modules/\n')
      await git(repo, 'add', '-A')
      await git(repo, 'commit', '-q', '-m', 'first')
      await writeTask(id, { setup }, await git(repo, 'rev-parse', 'HEAD'), repo)
    }
    const OLD_FILES = `mkdir -p dist node_modules/pkg && echo old > dist/old.js && echo old > node_modules/pkg/index.d.ts && ` +
      `${OLD} dist/old.js node_modules/pkg/index.d.ts dist node_modules/pkg node_modules`

    it('warns about a git-ignored file the agent changed', async () => {
      await ignoringTask('i1', OLD_FILES)
      config.agent = { command: [process.execPath, FAKE, 'edit-ignored'] }
      const result = await read(await runBench(config, { task: 'i1', variant: 'a' }), 'i1.a.json')
      expect(result.status).toBe('ok')
      expect(result.warnings).toContain('agent changed an ignored file: dist/x.js')
      expect(result.warnings.filter((w) => w.startsWith('agent changed an ignored file: '))).toHaveLength(1)
    })

    it('does not warn when the agent changed nothing that is ignored', async () => {
      await ignoringTask('i2', OLD_FILES)
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 'i2', variant: 'a' }), 'i2.a.json')
      expect(result.status).toBe('ok')
      expect(result.warnings.filter((w) => w.includes('ignored'))).toEqual([])
    })

    it('warns when the agent rewrites a node_modules/.bin script', async () => {
      const bin = `mkdir -p node_modules/.bin && printf '#!/bin/sh\\nexec real "$@"\\n' > node_modules/.bin/vitest && ` +
        `${OLD} node_modules/.bin/vitest node_modules/.bin`
      await ignoringTask('i3b', `${OLD_FILES} && ${bin}`)
      config.agent = { command: [process.execPath, FAKE, 'stub-bin'] }
      const result = await read(await runBench(config, { task: 'i3b', variant: 'a' }), 'i3b.a.json')
      expect(result.status).toBe('ok')
      expect(result.warnings).toContain('agent changed an ignored file: node_modules/.bin')
    })

    it('warns about an edited node_modules package without walking node_modules', async () => {
      await ignoringTask('i3', OLD_FILES)
      config.agent = { command: [process.execPath, FAKE, 'patch-package'] }
      const result = await read(await runBench(config, { task: 'i3', variant: 'a' }), 'i3.a.json')
      expect(result.warnings).toContain('agent changed an ignored file: node_modules/pkg')
      expect(result.warnings.filter((w) => w.includes('ignored'))).toHaveLength(1)
    })

    it('lists 20 ignored files and counts the rest', async () => {
      await ignoringTask('i4', OLD_FILES)
      config.agent = { command: [process.execPath, FAKE, 'edit-ignored-many'] }
      const result = await read(await runBench(config, { task: 'i4', variant: 'a' }), 'i4.a.json')
      expect(result.warnings.filter((w) => w.startsWith('agent changed an ignored file: '))).toHaveLength(20)
      expect(result.warnings).toContain('… and 5 more ignored files')
    })

    it('keeps the status ok when an ignored directory cannot be read', async () => {
      await ignoringTask('i5', OLD_FILES)
      config.keepWorkspaces = true
      config.agent = { command: [process.execPath, FAKE, 'lock-ignored'] }
      const result = await read(await runBench(config, { task: 'i5', variant: 'a' }), 'i5.a.json')
      await chmod(join(result.workspace!, 'dist', 'inner'), 0o755)
      expect(result.status).toBe('ok')
      expect(result.warnings).toContain('agent changed an ignored file: dist/x.js')
    })

    it('warns about a new .gitignore that ignores itself and the files it hides', async () => {
      await ignoringTask('i6', OLD_FILES)
      config.agent = { command: [process.execPath, FAKE, 'ignore-all'] }
      const result = await read(await runBench(config, { task: 'i6', variant: 'a' }), 'i6.a.json')
      expect(result.metrics.size?.source.added).toBe(1)
      expect(result.warnings).toContain('agent changed an ignored file: sub/hidden.ts')
      expect(result.warnings).toContain('changed sub/.gitignore')
    })
  })

  describe('selection and order', () => {
    it('rejects a task filter that matches nothing and lists the task ids', async () => {
      await expect(runBench(config, { task: 'nope' })).rejects.toThrow('no task "nope"; valid task ids: t1, t2')
    })

    it('rejects a variant filter that matches nothing and lists the variant names', async () => {
      await expect(runBench(config, { variant: 'zz' })).rejects.toThrow('no variant "zz"; valid variants: a, b')
    })

    it('alternates the variant order from one task to the next', { timeout: 30_000 }, async () => {
      const logged: string[] = []
      const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      try {
        await runBench(config)
      } finally {
        spy.mockRestore()
      }
      const finished = logged.filter((l) => /^t\d [ab] /.test(l)).map((l) => l.split(' ').slice(0, 2).join(' '))
      expect(finished).toEqual(['t1 a', 't1 b', 't2 b', 't2 a'])
    })
  })

  describe('reference mode', () => {
    const PATCH = [
      'diff --git a/agent-out.ts b/agent-out.ts',
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/agent-out.ts',
      '@@ -0,0 +1 @@',
      '+export const x = 1',
      '',
    ].join('\n')

    it('applies the reference patch instead of running the agent', async () => {
      await writeHeldOutTask('t50', { 'check.sh': 'test -f agent-out.ts\n' }, { test: 'sh check.sh' })
      await writeFile(join(base, 'tasks', 't50', 'reference.patch'), PATCH)
      config.agent = { command: [join(base, 'no-such-agent')] }
      const dir = await runBench(config, { task: 't50', variant: 'a', reference: true })
      expect(basename(dir)).toMatch(/-reference$/)
      const result = await read(dir, 't50.a.json')
      expect(result.status).toBe('ok')
      expect(result.metrics.testsPassedAtBase).toBe(false)
      expect(result.metrics.testsPassed).toBe(true)
      expect(result.agentCommand).toEqual(['git', 'apply', join(base, 'tasks', 't50', 'reference.patch')])
      expect(result.agentVersion).toBe('reference')
      expect(result.agent.tokens).toBeNull()
      expect(await readFile(join(dir, 't50.a.patch'), 'utf8')).toContain('agent-out.ts')
    })

    it('fails the run when the reference patch does not apply', async () => {
      await writeTask('t51', {}, commit, join(base, 'repo'))
      await writeFile(join(base, 'tasks', 't51', 'reference.patch'), PATCH.replace('/dev/null', 'a/missing.ts').replace('new file mode 100644\n', ''))
      const result = await read(await runBench(config, { task: 't51', variant: 'a', reference: true }), 't51.a.json')
      expect(result.status).toBe('agent-failed')
      expect(result.metrics.testsPassed).toBe(false)
      expect(result.agent.rawOutput).toContain('apply')
    })
  })

  describe('agent infrastructure errors', () => {
    it('records a rate-limited agent as agent-infra-error', async () => {
      config.agent = { command: [process.execPath, FAKE, 'rate-limit'] }
      const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
      expect(result.status).toBe('agent-infra-error')
      expect(result.metrics.testsPassed).toBe(false)
    })

    it('stops the bench after three agent-infra-error runs in a row', { timeout: 30_000 }, async () => {
      for (const id of ['t40', 't41', 't42', 't43']) await writeTask(id, {}, commit, join(base, 'repo'))
      await rm(join(base, 'tasks', 't1'), { recursive: true })
      await rm(join(base, 'tasks', 't2'), { recursive: true })
      config.agent = { command: [process.execPath, FAKE, 'rate-limit'] }
      await expect(runBench(config, { variant: 'a' })).rejects.toThrow(/3 runs in a row.*agent-infra-error/)
      const [dir] = await readdir(config.resultsDir)
      expect((await readdir(join(config.resultsDir, dir))).filter((f) => f.endsWith('.json')).sort()).toEqual([
        't40.a.json', 't41.a.json', 't42.a.json',
      ])
    })

    it('prints one line per finished run', async () => {
      const logged: string[] = []
      const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')))
      config.agent = { command: [process.execPath, FAKE, 'json'] }
      try {
        await runBench(config, { task: 't1', variant: 'a' })
      } finally {
        spy.mockRestore()
      }
      expect(logged).toContain('t1 a ok yes $0.01')
    })

    it('strips model and endpoint variables from the agent environment and records their names', async () => {
      process.env.MAX_THINKING_TOKENS = '1'
      config.agent = { command: [process.execPath, FAKE, 'env'] }
      try {
        const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
        expect(result.agentEnv.stripped).toContain('MAX_THINKING_TOKENS')
        expect(result.agentEnv.anthropicApiKeyPresent).toBe(process.env.ANTHROPIC_API_KEY !== undefined)
        expect(result.agent.rawOutput).not.toContain('MAX_THINKING_TOKENS')
      } finally {
        delete process.env.MAX_THINKING_TOKENS
      }
    })
  })

  describe('test run records', () => {
    it('records each test run and writes the base and final test output next to the patch', async () => {
      await writeTask('t30', { test: 'echo "run in $TZ"; test -f agent-out.ts' }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const dir = await runBench(config, { task: 't30', variant: 'a' })
      const result = await read(dir, 't30.a.json')
      expect(result.tests.base).toEqual([{ exitCode: 1, timedOut: false, durationMs: expect.any(Number), infra: false }])
      expect(result.tests.final).toEqual([{ exitCode: 0, timedOut: false, durationMs: expect.any(Number), infra: false }])
      expect(await readFile(join(dir, 't30.a.base-test.log'), 'utf8')).toContain('run in UTC')
      expect(await readFile(join(dir, 't30.a.final-test.log'), 'utf8')).toContain('run in UTC')
    })

    it('writes the base test log only after the agent has finished', async () => {
      await writeTask('t33', { test: 'echo base-output; exit 1' }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'list-logs', config.resultsDir] }
      const dir = await runBench(config, { task: 't33', variant: 'a' })
      const seen = await readFile(join(dir, 't33.a.patch'), 'utf8')
      expect(seen).toContain('export const logs = []')
      expect(await readFile(join(dir, 't33.a.base-test.log'), 'utf8')).toContain('base-output')
    })

    it('writes the base test log when the run stops before the agent', async () => {
      const ports = 'echo "Timed out after 60 seconds waiting for container ports to be bound" >&2; exit 1'
      await writeTask('t34', { test: ports }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const dir = await runBench(config, { task: 't34', variant: 'a' })
      const result = await read(dir, 't34.a.json')
      expect(result.status).toBe('infra-error')
      expect(result.agentRan).toBe(false)
      expect(await readFile(join(dir, 't34.a.base-test.log'), 'utf8')).toContain('container ports')
    })

    it('records the retry of a test run that failed with an infrastructure error', async () => {
      const ports = 'echo "Timed out after 60 seconds waiting for container ports to be bound" >&2; exit 1'
      await writeTask('t31', { test: `if [ -f marker ]; then echo second; exit 0; else touch marker; ${ports}; fi` }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const dir = await runBench(config, { task: 't31', variant: 'a' })
      const result = await read(dir, 't31.a.json')
      expect(result.tests.base.map((t) => [t.exitCode, t.infra])).toEqual([[1, true], [0, false]])
      const log = await readFile(join(dir, 't31.a.base-test.log'), 'utf8')
      expect(log).toContain('container ports')
      expect(log).toContain('second')
    })

    it('keeps only the last megabyte of a test log', async () => {
      await writeTask('t32', { test: "head -c 1500000 /dev/zero | tr '\\0' a; echo; echo THE-END" }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const dir = await runBench(config, { task: 't32', variant: 'a' })
      const log = await readFile(join(dir, 't32.a.final-test.log'))
      expect(log.length).toBeLessThanOrEqual(1024 * 1024)
      expect(log.toString('utf8')).toContain('THE-END')
    })

    it('records a final test run that timed out', async () => {
      vi.mocked(runTests)
        .mockResolvedValueOnce({ passed: true, output: '', exitCode: 0, timedOut: false, durationMs: 5 })
        .mockResolvedValueOnce({ passed: false, output: 'slow', exitCode: null, timedOut: true, durationMs: 600000 })
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
      expect(result.tests.final).toEqual([{ exitCode: null, timedOut: true, durationMs: 600000, infra: false }])
      expect(result.metrics.testsPassed).toBe(false)
    })
  })

  describe('infrastructure failures', () => {
    const PORTS = 'echo "Timed out after 60 seconds waiting for container ports to be bound" >&2; exit 1'

    it('retries an infra failure once and records an ok run with infraRetries 1', async () => {
      await writeTask('t20', { test: `if [ -f marker ]; then exit 0; else touch marker; ${PORTS}; fi` }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 't20', variant: 'a' }), 't20.a.json')
      expect(result.status).toBe('ok')
      expect(result.infraRetries).toBe(1)
      expect(result.metrics.testsPassedAtBase).toBe(true)
      expect(result.metrics.testsPassed).toBe(true)
    })

    it('records infra-error when the retry of the final run also fails with infra', async () => {
      await writeTask(
        't21',
        { test: `echo x >> count; if [ "$(wc -l < count)" -le 1 ]; then exit 0; else ${PORTS}; fi` },
        commit,
        join(base, 'repo'),
      )
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 't21', variant: 'a' }), 't21.a.json')
      expect(result.status).toBe('infra-error')
      expect(result.infraRetries).toBe(1)
      expect(result.metrics.testsPassed).toBe(false)
      expect(result.agent.exitCode).toBe(0)
    })

    it('records infra-error and skips the agent when the base run fails with infra twice', async () => {
      await writeTask('t22', { test: PORTS }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 't22', variant: 'a' }), 't22.a.json')
      expect(result.status).toBe('infra-error')
      expect(result.infraRetries).toBe(1)
      expect(result.metrics.testsPassed).toBe(false)
      expect(result.agent.exitCode).toBeNull()
    })

    it('treats an infra pattern in the agent patch as a test failure', async () => {
      await writeTask(
        't24',
        { test: 'if [ -f docker.test.ts ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; else exit 0; fi' },
        commit,
        join(base, 'repo'),
      )
      config.agent = { command: [process.execPath, FAKE, 'edit-docker-test'] }
      const result = await read(await runBench(config, { task: 't24', variant: 'a' }), 't24.a.json')
      expect(result.status).toBe('ok')
      expect(result.metrics.testsPassed).toBe(false)
      expect(result.warnings).toContain("infra pattern found in the agent's patch; treated as a test failure")
    })

    it('keeps agent-failed when the agent fails and the final run fails with infra twice', async () => {
      await writeTask(
        't25',
        { test: `echo x >> count; if [ "$(wc -l < count)" -le 1 ]; then exit 0; else ${PORTS}; fi` },
        commit,
        join(base, 'repo'),
      )
      config.agent = { command: [process.execPath, FAKE, 'crash'] }
      const result = await read(await runBench(config, { task: 't25', variant: 'a' }), 't25.a.json')
      expect(result.agent.exitCode).toBe(3)
      expect(result.status).toBe('agent-failed')
      expect(result.infraRetries).toBe(1)
    })

    it('does not retry an ordinary assertion failure', async () => {
      await writeTask('t23', { test: 'echo x >> calls; echo "AssertionError: nope" >&2; exit 1' }, commit, join(base, 'repo'))
      config.agent = { command: [process.execPath, FAKE, 'edit'] }
      const result = await read(await runBench(config, { task: 't23', variant: 'a' }), 't23.a.json')
      expect(result.infraRetries).toBe(0)
      expect(result.status).toBe('ok')
      expect(result.metrics.testsPassed).toBe(false)
    })
  })
})

describe('open items', () => {
  const PORTS_CMD = 'if [ -f docker.test.ts ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi'

  for (const phase of ['base', 'final'] as const) {
    it(`writes the result and goes on to the next task when the ${phase} test log cannot be written`, async () => {
      config.agent = { command: [process.execPath, FAKE, 'block-log', config.resultsDir, `t1.a.${phase}-test.log`] }
      config.variants = [{ name: 'a' }]
      const dir = await runBench(config)
      const result = await read(dir, 't1.a.json')
      expect(result.status).toBe('measure-error')
      expect(result.errors.join('\n')).toMatch(/EISDIR|illegal operation on a directory/)
      expect(result.metrics.size?.source.added).toBe(1)
      expect((await read(dir, 't2.a.json')).status).toBe('setup-failed')
    })
  }

  it('writes the result when the held-out test log cannot be written', async () => {
    await writeHeldOutTask('t30', { 'check.sh': 'true\n' }, { test: 'true', heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'block-log', config.resultsDir, 't30.a.held-out-test.log'] }
    const result = await read(await runBench(config, { task: 't30', variant: 'a' }), 't30.a.json')
    expect(result.status).toBe('measure-error')
    expect(result.metrics.heldOutPassed).toBe(true)
  })

  it('warns about a file the base test run left that names a held-out test', async () => {
    await writeHeldOutTask('t31', { 'tests/zebra.sh': 'true\n' }, { test: 'echo "ran zebra.sh" > report.txt; echo unrelated > other.txt' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't31', variant: 'a' }), 't31.a.json')
    expect(result.warnings).toContain('base test run left a file that names a held-out test: report.txt')
    expect(result.warnings.filter((w) => w.includes('other.txt'))).toEqual([])
    expect(result.status).toBe('ok')
  })

  it('warns about a base-run file whose path names a held-out test', async () => {
    await writeHeldOutTask('t36', { 'tests/zebra.sh': 'true\n' }, { test: 'echo unrelated > zebra-report.txt' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't36', variant: 'a' }), 't36.a.json')
    expect(result.warnings).toContain('base test run left a file that names a held-out test: zebra-report.txt')
  })

  it('scans the node_modules cache folders the cache clearing leaves, and no other node_modules folder', async () => {
    await writeHeldOutTask(
      't38',
      { 'tests/zebra.sh': 'true\n' },
      {
        test:
          'mkdir -p node_modules/.cache/other node_modules/.vite/other node_modules/.tmp node_modules/pkg ' +
          '&& echo "ran zebra.sh" > node_modules/.cache/other/x ' +
          '&& echo "ran zebra.sh" > node_modules/.vite/other/y ' +
          '&& echo "ran zebra.sh" > node_modules/.tmp/z ' +
          '&& echo "ran zebra.sh" > node_modules/pkg/w',
      },
    )
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't38', variant: 'a' }), 't38.a.json')
    const leaks = result.warnings.filter((w) => w.startsWith('base test run left a file'))
    expect(leaks.map((w) => w.split(': ')[1]).sort()).toEqual([
      'node_modules/.cache/other/x', 'node_modules/.tmp/z', 'node_modules/.vite/other/y',
    ])
    expect(result.status).toBe('ok')
  })

  it('goes on with an ok run when the base test run leaves a directory the scan cannot read', async () => {
    config.keepWorkspaces = true
    await writeHeldOutTask('t37', { 'tests/zebra.sh': 'true\n' }, { test: 'mkdir locked && chmod 000 locked' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't37', variant: 'a' }), 't37.a.json')
    await chmod(join(result.workspace!, 'locked'), 0o755)
    expect(result.status).toBe('ok')
    expect(result.errors).toEqual([])
    expect(result.agentRan).toBe(true)
  })

  it('does not warn about base-run files for a task without held-out files', async () => {
    await writeTask('t32', { test: 'echo "ran zebra.sh" > report.txt' }, commit, join(base, 'repo'))
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't32', variant: 'a' }), 't32.a.json')
    expect(result.warnings).toEqual([])
  })

  it('treats an infra pattern in the agent patch as a failed held-out run too', async () => {
    await writeHeldOutTask('t33', { 'check.sh': 'true\n' }, { test: 'true', heldOutTest: PORTS_CMD })
    config.agent = { command: [process.execPath, FAKE, 'edit-docker-test'] }
    const result = await read(await runBench(config, { task: 't33', variant: 'a' }), 't33.a.json')
    expect(result.metrics.heldOutPassed).toBe(false)
    expect(result.warnings).toContain("infra pattern found in the agent's patch; held-out result treated as a failure")
  })

  it('warns when the held-out test filter also matches a file the agent added', async () => {
    await writeHeldOutTask('t34', { 'tests/Check.test.sh': 'true\n' }, { test: 'true', heldOutTest: 'sh tests/Check.test.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit-near', 'tests/check.test.sh'] }
    const result = await read(await runBench(config, { task: 't34', variant: 'a' }), 't34.a.json')
    expect(result.warnings).toContain('held-out test filter also matches tests/check.test.shx')
  })

  it('keeps the run ok and warns when the held-out filter check fails', async () => {
    await writeHeldOutTask('t34b', { 'check.sh': 'test -f agent-out.ts\n' }, { test: 'sh check.sh', heldOutTest: 'sh check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit-corrupt-index'] }
    const result = await read(await runBench(config, { task: 't34b', variant: 'a' }), 't34b.a.json')
    expect(result.status).toBe('ok')
    expect(result.errors).toEqual([])
    expect(result.warnings.some((w) => w.startsWith('held-out filter check failed: '))).toBe(true)
  })

  it('does not warn about the filter when the agent adds nothing near the held-out file', async () => {
    await writeHeldOutTask('t35', { 'tests/check.sh': 'test -f agent-out.ts\n' }, { test: 'sh tests/check.sh', heldOutTest: 'sh tests/check.sh' })
    config.agent = { command: [process.execPath, FAKE, 'edit'] }
    const result = await read(await runBench(config, { task: 't35', variant: 'a' }), 't35.a.json')
    expect(result.warnings).toEqual([])
  })

  it('checks platform coverage against the real package of an npm alias', async () => {
    config.agent = { command: [process.execPath, FAKE, 'edit-dep-alias'] }
    const { metrics } = await read(await runBench(config, { task: 't1', variant: 'a' }), 't1.a.json')
    expect(metrics.dependenciesAdded).toBe(1)
    expect(metrics.dependenciesCoveredByPlatform).toBe(1)
  })
})
