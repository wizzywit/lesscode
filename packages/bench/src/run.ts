import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { countNumstat, platformCovered, type SymbolIndex, updateIndex } from '@lesscode/core'
import {
  type AgentConfig, type AgentEnvironment, type AgentRun, agentEnvironment, isAgentInfraError, NO_RESULT, runAgent,
} from './agent.ts'
import type { BenchConfig, Variant } from './config.ts'
import { addedDependencies, changedScripts, missingFromRegistry, registryName, trustedScopes } from './deps.ts'
import { exec, failure, git, message, sh, succeeded } from './exec.ts'
import { ignoredChanges, ignoredWarnings } from './ignored.ts'
import {
  countClones, diffWarnings, hasInfraPattern, isInfraFailure, reuseHits, type RunMetrics, runTests, type TestRun,
} from './metrics.ts'
import { INDEX_WARNING, measureIndexedReuse } from './reuse.ts'
import { type BenchTask, loadTasks } from './task.ts'
import {
  applyHeldOut, captureDiff, guardGitConfig, guardGitInfo, overwriteHeldOut, prepareWorkspace, restorePaths, type SavedPaths, snapshotTree,
} from './workspace.ts'

export type { BenchConfig, Variant } from './config.ts'

const SETUP_TIMEOUT_MS = 600000
const VERSION_TIMEOUT_MS = 30000

/**
 * `agent-failed`: the agent could not start, exited non-zero, timed out or reported an error.
 * `agent-infra-error`: the agent reported an API error (rate or usage limit, overload, server or
 * authentication error); the run says nothing about the agent.
 * `measure-error`: the agent finished but a measurement failed; see `errors`.
 * `infra-error`: a test run failed with a container or Docker error twice; the run says nothing about the agent.
 */
export type RunStatus =
  | 'ok' | 'workspace-failed' | 'setup-failed' | 'agent-failed' | 'agent-infra-error' | 'measure-error' | 'infra-error'

/** One run of the task's test command. `infra`: it failed with a container or Docker error. */
export interface TestRecord {
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  infra: boolean
}

export interface RunResult {
  taskId: string
  variant: string
  startedAt: string
  status: RunStatus
  workspace: string | null
  agentVersion: string | null
  /** The configured model, passed as `--model`. */
  model: string | null
  /** The agent command as run, without the prompt. */
  agentCommand: string[]
  variantSetup: string | null
  /** The lesscode commit the harness ran from, or null when it is not a git checkout. */
  harnessCommit: string | null
  /** The checkout had uncommitted changes (bench-results/ and editor files aside), or null when it is not a git checkout. */
  harnessDirty: boolean | null
  /** The agent was started; false when the run stopped before it. */
  agentRan: boolean
  agent: AgentRun
  /** Variables removed from the agent's environment (names only) and whether an API key was set. */
  agentEnv: Omit<AgentEnvironment, 'env'>
  metrics: RunMetrics
  /** Held-out files written for the final test run; 0 when the task has none. */
  heldOutApplied: number
  /** Test runs repeated because they failed with an infrastructure error. */
  infraRetries: number
  /**
   * Every test command run before and after the agent, retries included. `heldOut`: the task's
   * held-out test command alone; absent in results written before it existed.
   */
  tests: { base: TestRecord[]; final: TestRecord[]; heldOut?: TestRecord[] }
  /** Changes that can hide work from the metrics or change what the tests check. */
  warnings: string[]
  /** Errors from the harness itself: workspace, setup and measurement failures. */
  errors: string[]
  /** Set by `bench rescore`; `replayed`: a held-out result was computed from a replay of the saved patch (in this or an earlier rescore), not from a failed agent or an index-only replay. */
  rescore?: { at: string; harnessCommit: string | null; harnessDirty: boolean | null; replayed: boolean }
}

const TEST_CACHES = ['node_modules/.vite/vitest', 'node_modules/.vite/results.json', 'node_modules/.vitest', 'node_modules/.cache/jest', '.jest-cache']

/** Test runners record the test paths they ran; the agent must not read them. Returns warnings for skipped paths. */
async function clearTestCaches(dir: string): Promise<string[]> {
  const warnings: string[] = []
  const root = await realpath(dir)
  for (const path of TEST_CACHES) {
    const parts = path.split('/')
    let current = dir
    let skip: string | null = null
    for (const part of parts) {
      current = join(current, part)
      const info = await lstat(current).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      })
      if (!info) { skip = ''; break }
      if (info.isSymbolicLink() && current !== join(dir, path)) { skip = `${path}: a parent is a symlink`; break }
    }
    if (skip === '') continue
    if (skip === null) {
      const real = await realpath(join(dir, path)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      })
      if (real === null || !real.startsWith(root + sep)) skip = `${path}: resolves outside the workspace`
    }
    if (skip) { warnings.push(`test cache not cleared (symlink safety): ${skip}`); continue }
    await rm(join(dir, path), { recursive: true, force: true })
  }
  return warnings
}

const LEAK_SCAN_MAX_BYTES = 8 * 1024 * 1024
/** The only folders of the root `node_modules` the leak scan enters: tool caches that the cache clearing leaves in place. */
const LEAK_SCAN_NODE_MODULES = ['.cache', '.tmp', '.vite']

/**
 * Files the base test run wrote or changed (modified at or after `since`, outside `.git`, and
 * outside `node_modules` except its `.cache`, `.tmp` and `.vite` folders) whose path or content
 * names a held-out test file by its name without extension. The agent can read them. Held-out
 * files themselves are skipped.
 */
export async function baseRunLeaks(dir: string, since: number, heldOut: string[]): Promise<string[]> {
  const names = [...new Set(heldOut.map((p) => parse(p).name).filter(Boolean))]
  const own = new Set(heldOut)
  const leaks: string[] = []
  // An entry the scan cannot read or stat is skipped: the scan only warns and must never stop a run.
  const walk = async (current: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
        continue
      }
      const rel = relative(dir, path).split(sep).join('/')
      if (!entry.isFile() || own.has(rel)) continue
      try {
        const info = await stat(path)
        if (info.mtimeMs < since || info.size > LEAK_SCAN_MAX_BYTES) continue
        const text = names.some((name) => rel.includes(name)) ? null : (await readFile(path)).toString('latin1')
        if (text === null || names.some((name) => text.includes(name))) leaks.push(rel)
      } catch {
        continue
      }
    }
  }
  await walk(dir)
  for (const folder of LEAK_SCAN_NODE_MODULES) await walk(join(dir, 'node_modules', folder))
  return leaks.sort()
}

const emptyMetrics = (task: BenchTask): RunMetrics => ({
  testsPassed: false,
  testCommandPassed: null,
  testsPassedAtBase: null,
  heldOutPassed: null,
  size: null,
  netSourceLines: null,
  duplicatedBlocksAdded: null,
  reuseHits: null,
  reuseHitsIndexed: null,
  reuseWrapped: null,
  reuseMoved: null,
  reuseExpected: task.expectedReuse.length,
  dependenciesAdded: null,
  dependenciesCoveredByPlatform: null,
  dependenciesMissingFromRegistry: null,
  dependenciesMissingNames: null,
})

const notRun: AgentRun = { exitCode: null, signal: null, timedOut: false, durationMs: 0, ...NO_RESULT, rawOutput: '' }

export const agentFailed = (agent: AgentRun): boolean =>
  agent.exitCode !== 0 || agent.timedOut || agent.isError === true

interface CheckedTests {
  passed: boolean
  /** Both tries failed with an infrastructure error. */
  infraError: boolean
  retries: number
  records: TestRecord[]
  /** The output of every try, for the test log. */
  log: string
}

/** Runs the test command; a run that fails with an infrastructure error is repeated once. */
async function runTestsRetrying(cmd: string, cwd: string): Promise<CheckedTests> {
  const records: TestRecord[] = []
  const logs: string[] = []
  let last: TestRun | undefined
  for (let attempt = 1; attempt <= 2; attempt++) {
    last = await runTests(cmd, cwd)
    const infra = isInfraFailure(last)
    records.push({ exitCode: last.exitCode, timedOut: last.timedOut, durationMs: last.durationMs, infra })
    const outcome = last.timedOut ? 'timed out' : `exit ${last.exitCode}`
    logs.push(`=== test run ${attempt}: ${outcome}, ${last.durationMs} ms${infra ? ', infrastructure error' : ''} ===\n${last.output}`)
    if (!infra) break
  }
  return {
    passed: last!.passed,
    infraError: records.at(-1)!.infra,
    retries: records.length - 1,
    records,
    log: logs.join('\n'),
  }
}

/** Adds a warning the result does not have yet; a rescore runs the held-out checks again. */
export function addWarning(result: RunResult, warning: string): void {
  if (!result.warnings.includes(warning)) result.warnings.push(warning)
}

const LOG_LIMIT_BYTES = 1024 * 1024

/** Writes a test log, keeping its last megabyte when it is longer. */
async function writeTestLog(runDir: string, result: RunResult, phase: 'base' | 'final' | 'held-out', log: string): Promise<void> {
  let bytes = Buffer.from(log, 'utf8')
  if (bytes.length > LOG_LIMIT_BYTES) {
    const note = Buffer.from(`[log truncated: first ${bytes.length - LOG_LIMIT_BYTES} bytes and this line dropped]\n`)
    bytes = Buffer.concat([note, bytes.subarray(bytes.length - LOG_LIMIT_BYTES + note.length)])
  }
  await writeFile(`${resultStem(runDir, result)}.${phase}-test.log`, bytes)
}

/**
 * Held-out test commands pass the held-out paths as filters, and a filter matches by substring: a
 * file the agent added next to a held-out file also runs in the held-out-only run. Returns the
 * paths in the workspace that contain a held-out path but are not one.
 */
export async function heldOutFilterMatches(task: BenchTask, dir: string): Promise<string[]> {
  if (!task.heldOutTest || !task.heldOut?.length) return []
  const listed = await git(dir, ['ls-files', '-z', '-co', '--exclude-standard'])
  const held = task.heldOut.map((p) => p.toLowerCase())
  return listed
    .split('\0')
    .filter((path) => path && !task.heldOut!.includes(path) && held.some((h) => path.toLowerCase().includes(h)))
}

/** Warns about filter matches; a failed check is a warning too, so it never changes the run's status. */
export async function addFilterWarnings(task: BenchTask, dir: string, result: RunResult): Promise<void> {
  let warnings: string[]
  try {
    warnings = (await heldOutFilterMatches(task, dir)).map((path) => `held-out test filter also matches ${path}`)
  } catch (err) {
    warnings = [`held-out filter check failed: ${message(err)}`]
  }
  for (const warning of warnings) addWarning(result, warning)
}

/**
 * Runs the task's held-out test command, when it has one, and records whether the held-out tests
 * alone pass: the feature works, whatever the full test command says about the rest of the change.
 * A double infrastructure error is a failure when the agent's patch contains an infrastructure
 * failure message, as in the final run.
 */
export async function runHeldOutTests(task: BenchTask, dir: string, runDir: string, result: RunResult, patch = ''): Promise<void> {
  if (!task.heldOutTest) return
  const hidden = await runTestsRetrying(task.heldOutTest, dir)
  result.infraRetries += hidden.retries
  result.tests.heldOut = hidden.records
  if (hidden.infraError && hasInfraPattern(patch)) {
    result.metrics.heldOutPassed = false
    addWarning(result, "infra pattern found in the agent's patch; held-out result treated as a failure")
  } else if (hidden.infraError) {
    result.metrics.heldOutPassed = null
    addWarning(result, 'the held-out test run failed with a container or Docker error twice: no held-out result')
  } else {
    result.metrics.heldOutPassed = !agentFailed(result.agent) && hidden.passed
  }
  await writeTestLog(runDir, result, 'held-out', hidden.log)
}

export async function runSetup(cmd: string, cwd: string): Promise<void> {
  const result = await sh(cmd, cwd, SETUP_TIMEOUT_MS)
  if (!succeeded(result)) throw new Error(failure(`setup "${cmd}"`, result))
}

async function agentVersion(command: string[]): Promise<string | null> {
  const result = await exec(command[0], ['--version'], { timeoutMs: VERSION_TIMEOUT_MS })
  return succeeded(result) ? result.stdout.trim() || null : null
}

const HARNESS_DIR = fileURLToPath(new URL('.', import.meta.url))

/** The top folder of the checkout this harness runs from, which holds the tasks' held-out and reference files. */
export async function harnessRoot(dir = HARNESS_DIR): Promise<string> {
  try {
    return (await git(dir, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    return resolve(dir, '../../..')
  }
}

/**
 * For a `claude` agent, denies reading or editing the harness checkout, which holds every task's
 * held-out tests and reference solution: the agent may run shell commands, so it must not be able
 * to open them. Other agent commands are returned unchanged.
 */
export function agentCommandFor(command: string[], root: string): string[] {
  if (basename(command[0] ?? '') !== 'claude') return command
  const rules = `Read(/${root}/**),Edit(/${root}/**)`
  const flag = command.findIndex((a) => a === '--disallowedTools' || a === '--disallowed-tools')
  if (flag === -1 || flag + 1 >= command.length) return [...command, '--disallowedTools', rules]
  return command.map((a, i) => (i === flag + 1 ? `${a},${rules}` : a))
}

/** Whether a patch names the harness checkout or a task's held-out or reference files. */
const mentionsHarness = (patch: string, root: string): boolean =>
  patch.includes(root) || /\bheld-out\/|\breference\.patch\b/.test(patch)

/** The commit of the lesscode checkout this harness runs from. */
export async function harnessCommit(dir = HARNESS_DIR): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', 'HEAD'])).trim() || null
  } catch {
    return null
  }
}

/** Paths that do not count as a change to the harness: the results folder and editor files. */
const NOT_HARNESS = [':(top,exclude)bench-results', ':(top,exclude,glob)**/.idea/**', ':(top,exclude,glob)**/.DS_Store']

/**
 * Whether the lesscode checkout has uncommitted changes, untracked files included. Held-out files
 * and harness code are read from disk, so a dirty checkout makes the commit id an incomplete
 * record. Null when the folder is not a git checkout.
 */
export async function harnessDirty(dir = HARNESS_DIR): Promise<boolean | null> {
  try {
    const status = await git(dir, ['status', '--porcelain', '--', ':/', ...NOT_HARNESS])
    return status.trim() !== ''
  } catch {
    return null
  }
}

async function dependencyMetrics(
  dir: string,
  base: string,
): Promise<Pick<RunMetrics, 'dependenciesAdded' | 'dependenciesCoveredByPlatform' | 'dependenciesMissingFromRegistry' | 'dependenciesMissingNames'>> {
  const added = await addedDependencies(dir, base)
  const names = [...new Set(added.map((d) => d.name))]
  const scopes = await trustedScopes(dir, base)
  const checkable = [
    ...new Set(added.map((d) => registryName(d.name, d.spec)).filter((n): n is string => n !== null)),
  ].filter((n) => !scopes.some((s) => n.startsWith(`${s}/`)))
  const missing = await missingFromRegistry(checkable)
  return {
    dependenciesAdded: names.length,
    dependenciesCoveredByPlatform: platformCovered([...new Set(added.map((d) => registryName(d.name, d.spec) ?? d.name))]).length,
    dependenciesMissingFromRegistry: missing?.length ?? null,
    dependenciesMissingNames: missing,
  }
}

/** Index caches of a workspace, beside the checkout so the agent's diff never holds them. */
export const symbolCaches = (home: string): { base: string; final: string } => ({
  base: join(home, 'symbols-base.json'),
  final: join(home, 'symbols-final.json'),
})

/** The symbol index before the agent; a failure leaves the index reuse unmeasured with a warning. */
export async function buildBaseIndex(dir: string, cacheFile: string, result: RunResult): Promise<SymbolIndex | null> {
  try {
    return await updateIndex(dir, { cacheFile })
  } catch (err) {
    addWarning(result, `${INDEX_WARNING}${message(err)}`)
    return null
  }
}

/**
 * Builds the final index incrementally from the base cache and records the index reuse, replacing
 * the warning of an earlier failed attempt.
 */
export async function measureReuse(
  baseIndex: SymbolIndex, dir: string, home: string, patch: string, task: BenchTask, result: RunResult,
): Promise<void> {
  const caches = symbolCaches(home)
  await copyFile(caches.base, caches.final).catch(() => undefined)
  const reuse = await measureIndexedReuse({ baseIndex, dir, cacheFile: caches.final, patch, expected: task.expectedReuse })
  result.metrics.reuseHitsIndexed = reuse.hits
  result.metrics.reuseWrapped = reuse.wrapped
  result.metrics.reuseMoved = reuse.moved
  result.warnings = result.warnings.filter((w) => !w.startsWith(INDEX_WARNING))
  if (reuse.warning) addWarning(result, reuse.warning)
}

const resultStem = (runDir: string, result: RunResult): string => join(runDir, `${result.taskId}.${result.variant}`)

async function writeResult(runDir: string, result: RunResult, patch: string | null): Promise<void> {
  const stem = resultStem(runDir, result)
  await writeFile(`${stem}.json`, JSON.stringify(result, null, 2) + '\n')
  if (patch !== null) await writeFile(`${stem}.patch`, patch)
}

/** Applies the task's reference solution in place of an agent; a patch that does not apply is a failed run. */
async function applyReference(patch: string, dir: string): Promise<AgentRun> {
  const start = Date.now()
  try {
    await git(dir, ['apply', patch])
    return { ...notRun, exitCode: 0, isError: false, durationMs: Date.now() - start }
  } catch (err) {
    return { ...notRun, exitCode: 1, durationMs: Date.now() - start, rawOutput: message(err) }
  }
}

interface RunContext {
  agent: AgentConfig
  /** The harness checkout; a patch that names it gets a warning. */
  harnessRoot: string
  /** In reference mode, the folder that holds each task's `reference.patch`; null otherwise. */
  referenceTasksDir: string | null
  model: string | null
  harnessCommit: string | null
  harnessDirty: boolean | null
  agentEnv: AgentEnvironment
  agentVersion: string | null
  runDir: string
  workspaceRoot: string
}

interface Outcome {
  result: RunResult
  /** The directory that holds the workspace, once one was made. */
  home: string | null
}

async function runOne(ctx: RunContext, task: BenchTask, variant: Variant): Promise<Outcome> {
  const reference = ctx.referenceTasksDir === null ? null : resolve(ctx.referenceTasksDir, task.id, 'reference.patch')
  const result: RunResult = {
    taskId: task.id,
    variant: variant.name,
    startedAt: new Date().toISOString(),
    status: 'ok',
    workspace: null,
    agentVersion: ctx.agentVersion,
    model: ctx.model,
    agentCommand: reference === null ? ctx.agent.command : ['git', 'apply', reference],
    variantSetup: variant.setup ?? null,
    harnessCommit: ctx.harnessCommit,
    harnessDirty: ctx.harnessDirty,
    agentRan: false,
    agent: notRun,
    agentEnv: { stripped: ctx.agentEnv.stripped, anthropicApiKeyPresent: ctx.agentEnv.anthropicApiKeyPresent },
    metrics: emptyMetrics(task),
    heldOutApplied: 0,
    infraRetries: 0,
    tests: { base: [], final: [], heldOut: [] },
    warnings: [],
    errors: [],
  }
  let home: string | null = null
  /** The base test output, held in memory until the agent has finished: no held-out output is on disk while it runs. */
  let baseLog: string | null = null
  const stop = async (status: RunStatus, err: unknown): Promise<Outcome> => {
    result.status = status
    result.errors.push(message(err))
    if (baseLog !== null) {
      try {
        await writeTestLog(ctx.runDir, result, 'base', baseLog)
      } catch (logErr) {
        result.errors.push(message(logErr))
      }
    }
    await writeResult(ctx.runDir, result, '')
    return { result, home }
  }

  let dir: string
  let workspaceHome: string
  try {
    const workspace = await prepareWorkspace(task, ctx.workspaceRoot)
    dir = workspace.dir
    home = workspace.home
    workspaceHome = workspace.home
  } catch (err) {
    return stop('workspace-failed', err)
  }
  result.workspace = dir
  console.error(`workspace ${task.id}.${variant.name}: ${dir}`)

  let heldOutBase: SavedPaths
  try {
    if (task.setup) await runSetup(task.setup, dir)
    if (variant.setup) await runSetup(variant.setup, dir)
    heldOutBase = await applyHeldOut(dir, task)
  } catch (err) {
    return stop('setup-failed', err)
  }

  const { metrics, errors } = result
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (err) {
      errors.push(message(err))
      return undefined
    }
  }

  const baseStarted = Date.now() - 1000
  const atBase = await runTestsRetrying(task.test, dir)
  result.infraRetries += atBase.retries
  result.tests.base = atBase.records
  baseLog = atBase.log
  if (atBase.infraError) {
    return stop('infra-error', 'the base test run failed with a container or Docker error twice: the agent was not run')
  }
  metrics.testsPassedAtBase = atBase.passed
  if (task.heldOut?.length && metrics.testsPassedAtBase) {
    result.warnings.push('held-out tests already pass at base: task is not fail-to-pass')
  }
  const cacheWarnings = await attempt(() => clearTestCaches(dir))
  if (cacheWarnings === undefined) return stop('measure-error', 'could not clear the test-runner caches before the agent')
  result.warnings.push(...cacheWarnings)
  if (task.heldOut?.length) {
    try {
      for (const path of await baseRunLeaks(dir, baseStarted, task.heldOut)) {
        result.warnings.push(`base test run left a file that names a held-out test: ${path}`)
      }
    } catch (err) {
      result.warnings.push(`leak scan incomplete: ${message(err)}`)
    }
  }
  if ((await attempt(() => restorePaths(dir, heldOutBase))) === undefined) {
    return stop('measure-error', 'could not remove the held-out files before the agent')
  }
  const base = await attempt(() => snapshotTree(dir))
  const baseIndex = base === undefined ? undefined : await buildBaseIndex(dir, symbolCaches(workspaceHome).base, result)
  const clonesBefore = await attempt(() => countClones(dir))
  if (base === undefined) return stop('measure-error', 'could not record the workspace before the agent')
  const restoreGitInfo = await attempt(() => guardGitInfo(dir))
  if (restoreGitInfo === undefined) return stop('measure-error', 'could not save .git/info before the agent')
  const restoreGitConfig = await attempt(() => guardGitConfig(dir))
  if (restoreGitConfig === undefined) return stop('measure-error', 'could not save .git/config before the agent')

  const agentStarted = Date.now() - 1000
  result.agentRan = true
  result.agent = reference === null
    ? await runAgent(ctx.agent, task.prompt, dir, task.timeoutMinutes * 60000, undefined, ctx.agentEnv.env)
    : await applyReference(reference, dir)

  await attempt(() => writeTestLog(ctx.runDir, result, 'base', baseLog!))
  baseLog = null
  if (await attempt(restoreGitInfo)) result.warnings.push('changed .git/info (restored before measuring)')
  if (await attempt(restoreGitConfig)) result.warnings.push('changed .git/config (restored before measuring)')
  const agentWrote = await attempt(() => restorePaths(dir, heldOutBase))
  for (const path of agentWrote ?? []) {
    result.warnings.push(`wrote to held-out path ${path} (not counted; replaced by the held-out file)`)
  }
  let patch = ''
  const diff = await attempt(() => captureDiff(dir, base))
  if (diff) {
    patch = diff.patch
    const size = countNumstat(diff.numstat)
    metrics.size = size
    metrics.netSourceLines = size.source.added - size.source.deleted
    metrics.reuseHits = reuseHits(diff.patch, task.expectedReuse)
    if (baseIndex && !agentFailed(result.agent)) await measureReuse(baseIndex, dir, workspaceHome, diff.patch, task, result)
    result.warnings.push(...diffWarnings(diff.patch))
    if (mentionsHarness(diff.patch, ctx.harnessRoot)) {
      result.warnings.push("the agent's patch mentions the harness checkout or a task's held-out or reference files")
    }
    for (const path of (await attempt(() => changedScripts(dir, base))) ?? []) result.warnings.push(`changed scripts in ${path}`)
    Object.assign(metrics, await attempt(() => dependencyMetrics(dir, base)))
  }
  try {
    for (const warning of ignoredWarnings(await ignoredChanges(dir, agentStarted))) addWarning(result, warning)
  } catch (err) {
    result.warnings.push(`ignored-file scan incomplete: ${message(err)}`)
  }
  const clonesAfter = await attempt(() => countClones(dir))
  if (clonesBefore !== undefined && clonesAfter !== undefined) {
    metrics.duplicatedBlocksAdded = clonesAfter - clonesBefore
  }
  let infraError = false
  result.heldOutApplied = (await attempt(() => overwriteHeldOut(dir, task))) ?? 0
  const heldOutCount = task.heldOut?.length ?? 0
  if (heldOutCount && (agentWrote === undefined || result.heldOutApplied !== heldOutCount)) {
    errors.push('held-out files could not be written back: the final test run was skipped')
  } else {
    await addFilterWarnings(task, dir, result)
    const final = await runTestsRetrying(task.test, dir)
    result.infraRetries += final.retries
    result.tests.final = final.records
    await attempt(() => writeTestLog(ctx.runDir, result, 'final', final.log))
    metrics.testCommandPassed = final.passed
    metrics.testsPassed = !agentFailed(result.agent) && final.passed
    infraError = final.infraError
    if (infraError && hasInfraPattern(patch)) {
      infraError = false
      result.warnings.push("infra pattern found in the agent's patch; treated as a test failure")
    }
    await attempt(() => runHeldOutTests(task, dir, ctx.runDir, result, patch))
  }

  if (isAgentInfraError(result.agent)) result.status = 'agent-infra-error'
  else if (agentFailed(result.agent)) result.status = 'agent-failed'
  else if (infraError) result.status = 'infra-error'
  else if (errors.length) result.status = 'measure-error'
  await writeResult(ctx.runDir, result, patch)
  return { result, home }
}

/** The bench stops after this many agent-infra-error runs in a row. */
const AGENT_INFRA_STREAK_LIMIT = 3

/** `<task> <variant> <status> <testsPassed> <cost>` */
function progressLine({ taskId, variant, status, metrics, agent }: RunResult): string {
  const cost = agent.costUsd === null ? 'n/a' : `$${agent.costUsd.toFixed(2)}`
  return `${taskId} ${variant} ${status} ${metrics.testsPassed ? 'yes' : 'no'} ${cost}`
}

/**
 * Deletes the workspace of an ok run and rewrites its result without the workspace path; a run
 * that is not ok keeps it for inspection.
 */
async function cleanUp({ result, home }: Outcome, keep: boolean, runDir: string): Promise<void> {
  if (home === null) return
  const name = `${result.taskId}.${result.variant}`
  if (result.status !== 'ok') {
    console.error(`kept workspace ${name} (${result.status}): ${result.workspace}`)
    return
  }
  if (keep) return
  try {
    await rm(home, { recursive: true, force: true })
  } catch (err) {
    console.error(`could not delete workspace ${name}: ${message(err)}`)
    return
  }
  result.workspace = null
  await writeResult(runDir, result, null)
}

export interface RunOptions {
  task?: string
  variant?: string
  /** Applies each task's `reference.patch` instead of running the agent; costs no tokens. */
  reference?: boolean
}

/**
 * Runs every selected task with every selected variant. The variant order alternates from one
 * task to the next, so prompt-cache warmth does not favour one variant.
 */
export async function runBench(config: BenchConfig, options: RunOptions = {}): Promise<string> {
  const allTasks = await loadTasks(config.tasksDir)
  const tasks = allTasks.filter((t) => !options.task || t.id === options.task)
  if (!tasks.length) {
    throw new Error(`no task "${options.task}"; valid task ids: ${allTasks.map((t) => t.id).join(', ')}`)
  }
  const variants = config.variants.filter((v) => !options.variant || v.name === options.variant)
  if (!variants.length) {
    throw new Error(`no variant "${options.variant}"; valid variants: ${config.variants.map((v) => v.name).join(', ')}`)
  }
  const reference = options.reference === true
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + (reference ? '-reference' : '')
  const runDir = resolve(config.resultsDir, runId)
  await mkdir(runDir, { recursive: true })
  const workspaceRoot = join(tmpdir(), 'pcb-ws')
  await mkdir(workspaceRoot, { recursive: true })
  const root = await harnessRoot()
  const configured = config.model ? [...config.agent.command, '--model', config.model] : config.agent.command
  const command = agentCommandFor(configured, root)
  const ctx: RunContext = {
    agent: { command },
    harnessRoot: root,
    referenceTasksDir: reference ? config.tasksDir : null,
    model: reference ? null : config.model ?? null,
    harnessCommit: await harnessCommit(),
    harnessDirty: await harnessDirty(),
    agentEnv: agentEnvironment(),
    agentVersion: reference ? 'reference' : await agentVersion(config.agent.command),
    runDir,
    workspaceRoot,
  }
  let infraStreak = 0
  for (const task of tasks) {
    // The parity comes from the task's place in the full sorted list, so a task's order is fixed by its id.
    for (const variant of allTasks.indexOf(task) % 2 ? [...variants].reverse() : variants) {
      const outcome = await runOne(ctx, task, variant)
      await cleanUp(outcome, config.keepWorkspaces === true, runDir)
      console.error(progressLine(outcome.result))
      infraStreak = outcome.result.status === 'agent-infra-error' ? infraStreak + 1 : 0
      if (infraStreak >= AGENT_INFRA_STREAK_LIMIT) {
        throw new Error(
          `stopped: ${infraStreak} runs in a row ended with agent-infra-error (rate or usage limit, overload, ` +
            `server or authentication error from the agent's API); last error: ${outcome.result.agent.resultText ?? 'unknown'}. ` +
            `Results so far are in ${runDir}`,
        )
      }
    }
  }
  return runDir
}
