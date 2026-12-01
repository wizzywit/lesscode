import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { countNumstat } from '@parsimony/core'
import { type AgentConfig, type AgentRun, runAgent } from './agent.ts'
import { addedDependencies, missingFromRegistry, platformCovered, registryName, trustedScopes } from './deps.ts'
import { countClones, reuseHits, type RunMetrics, runTests } from './metrics.ts'
import { type BenchTask, loadTasks } from './task.ts'
import { captureDiff, prepareWorkspace } from './workspace.ts'

const exec = promisify(execFile)
const SETUP_TIMEOUT_MS = 600000
const DEFAULT_TIMEOUT_MINUTES = 30

export interface Variant {
  name: string
  setup?: string
}

export interface BenchConfig {
  tasksDir: string
  resultsDir: string
  agent: AgentConfig
  variants: Variant[]
}

export interface RunResult {
  taskId: string
  variant: string
  startedAt: string
  agent: AgentRun
  metrics: RunMetrics
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const emptyMetrics = (task: BenchTask): RunMetrics => ({
  testsPassed: false,
  size: countNumstat(''),
  netSourceLines: 0,
  duplicatedBlocksAdded: 0,
  reuseHits: 0,
  reuseExpected: task.expectedReuse.length,
  prCount: 1,
  dependenciesAdded: 0,
  dependenciesCoveredByPlatform: 0,
  dependenciesMissingFromRegistry: null,
  dependenciesMissingNames: null,
  dependenciesFailingVetting: null,
})

const failedAgent = (rawOutput: string): AgentRun => ({
  exitCode: null,
  timedOut: false,
  durationMs: 0,
  tokens: null,
  costUsd: null,
  rawOutput,
})

async function runSetup(cmd: string, cwd: string): Promise<void> {
  try {
    await exec('sh', ['-c', cmd], { cwd, timeout: SETUP_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 })
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? ''
    throw new Error(`${message(err)}\n${stderr}`)
  }
}

async function dependencyMetrics(
  dir: string,
  baseCommit: string,
): Promise<Pick<RunMetrics, 'dependenciesAdded' | 'dependenciesCoveredByPlatform' | 'dependenciesMissingFromRegistry' | 'dependenciesMissingNames'>> {
  const added = await addedDependencies(dir, baseCommit)
  const names = [...new Set(added.map((d) => d.name))]
  const scopes = await trustedScopes(dir, baseCommit)
  const checkable = [
    ...new Set(added.map((d) => registryName(d.name, d.spec)).filter((n): n is string => n !== null)),
  ].filter((n) => !scopes.some((s) => n.startsWith(`${s}/`)))
  const missing = await missingFromRegistry(checkable)
  return {
    dependenciesAdded: added.length,
    dependenciesCoveredByPlatform: platformCovered(names).length,
    dependenciesMissingFromRegistry: missing?.length ?? null,
    dependenciesMissingNames: missing,
  }
}

async function writeResult(
  runDir: string,
  result: RunResult,
  patch: string,
): Promise<void> {
  const stem = join(runDir, `${result.taskId}.${result.variant}`)
  await writeFile(`${stem}.json`, JSON.stringify(result, null, 2) + '\n')
  await writeFile(`${stem}.patch`, patch)
}

async function runOne(
  config: BenchConfig,
  task: BenchTask,
  variant: Variant,
  runDir: string,
  workspaceRoot: string,
): Promise<void> {
  const startedAt = new Date().toISOString()
  const base = { taskId: task.id, variant: variant.name, startedAt }
  let dir: string
  try {
    dir = await prepareWorkspace(task, variant.name, workspaceRoot)
  } catch (err) {
    await writeResult(
      runDir,
      { ...base, agent: failedAgent(message(err)), metrics: emptyMetrics(task) },
      '',
    )
    return
  }
  console.error(`workspace ${task.id}.${variant.name}: ${dir}`)

  try {
    if (task.setup) await runSetup(task.setup, dir)
    if (variant.setup) await runSetup(variant.setup, dir)
  } catch (err) {
    await writeResult(
      runDir,
      { ...base, agent: failedAgent(message(err)), metrics: emptyMetrics(task) },
      '',
    )
    return
  }

  let agent = failedAgent('')
  let metrics = emptyMetrics(task)
  let patch = ''
  const errors: string[] = []
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (err) {
      errors.push(message(err))
      return undefined
    }
  }
  const clonesBefore = await attempt(() => countClones(dir))
  const timeoutMs = (task.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES) * 60000
  try {
    agent = await runAgent(config.agent, task.prompt, dir, timeoutMs)
    const diff = await captureDiff(dir, task.commit)
    patch = diff.patch
    const size = countNumstat(diff.numstat)
    metrics = {
      ...metrics,
      size,
      netSourceLines: size.source.added - size.source.deleted,
      reuseHits: reuseHits(diff.patch, task.expectedReuse),
    }
    Object.assign(metrics, await attempt(() => dependencyMetrics(dir, task.commit)))
    const clonesAfter = await attempt(() => countClones(dir))
    metrics.duplicatedBlocksAdded =
      clonesBefore === undefined || clonesAfter === undefined ? null : clonesAfter - clonesBefore
    metrics.testsPassed = await runTests(task.test, dir)
  } catch (err) {
    errors.push(message(err))
  }
  if (errors.length) agent = { ...agent, rawOutput: `${agent.rawOutput}\n${errors.join('\n')}`.trim() }
  await writeResult(runDir, { ...base, agent, metrics }, patch)
}

export async function runBench(
  config: BenchConfig,
  filter: { task?: string; variant?: string } = {},
): Promise<string> {
  const tasks = (await loadTasks(config.tasksDir)).filter((t) => !filter.task || t.id === filter.task)
  const variants = config.variants.filter((v) => !filter.variant || v.name === filter.variant)
  const runId = new Date().toISOString().replace(/[:.]/g, '-')
  const runDir = resolve(config.resultsDir, runId)
  await mkdir(runDir, { recursive: true })
  const workspaceRoot = join(tmpdir(), 'parsimony-bench')
  await mkdir(workspaceRoot, { recursive: true })
  for (const task of tasks) {
    for (const variant of variants) await runOne(config, task, variant, runDir, workspaceRoot)
  }
  return runDir
}
