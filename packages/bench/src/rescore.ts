import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BenchConfig } from './config.ts'
import { git, message } from './exec.ts'
import { type SymbolIndex, updateIndex } from '@lesscode/core'
import { parsePatch } from './metrics.ts'
import {
  addFilterWarnings, agentFailed, harnessCommit, harnessDirty, measureReuse, type RunResult, runHeldOutTests, runSetup, symbolCaches,
} from './run.ts'
import { type BenchTask, loadTasks } from './task.ts'
import { overwriteHeldOut, prepareWorkspace } from './workspace.ts'

export interface RescoreSummary {
  rescored: string[]
  /** `<task>.<variant>: reason` for results left as they were on purpose. */
  skipped: string[]
  /** `<task>.<variant>: reason` for results that could not be rescored; their files are unchanged. */
  failed: string[]
}

/** Results with no agent outcome to replay. */
const NOT_REPLAYABLE = new Set(['workspace-failed', 'setup-failed', 'infra-error', 'agent-infra-error'])

async function writeAtomically(file: string, text: string): Promise<void> {
  await writeFile(`${file}.tmp`, text)
  await rename(`${file}.tmp`, file)
}

/** Files whose change makes the replay install again before the final index is built. */
const MANIFESTS = new Set(['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json'])

const changesManifest = (patch: string): boolean =>
  parsePatch(patch).some((f) => MANIFESTS.has(f.path.split('/').at(-1) ?? f.path))

/**
 * Adds the metrics a result lacks: the held-out test result, when the task has a held-out test
 * command, and the index reuse. Replays only what they need in a fresh workspace: setup on the
 * base checkout and the base index (index reuse), the saved patch, setup again after the patch
 * (held-out result, or a patch that changes a manifest or lockfile, so installs, generated clients
 * and builds match the agent's final source; gitignored output is not in the patch), the final
 * index, and the held-out test command. Returns the reason when the result is skipped; throws
 * when replaying fails.
 */
async function rescoreOne(
  task: BenchTask | undefined, result: RunResult, stem: string, runDir: string, root: string, options: RescoreOptions,
): Promise<string | null> {
  const failedAgent = agentFailed(result.agent)
  const needHeldOut = !options.recomputeIndex && !!task?.heldOutTest && result.metrics.heldOutPassed == null
  const needIndex = !!task && !failedAgent && (options.recomputeIndex || result.metrics.reuseHitsIndexed == null)
  if (!task) return 'the task is not in the tasks folder'
  if (!needHeldOut && !needIndex) return 'nothing to add'
  if (result.agentRan === false || NOT_REPLAYABLE.has(result.status)) return `status ${result.status}: nothing to replay`

  // marks a held-out result computed from the saved patch, in this rescore or an earlier one
  const replayed = result.rescore?.replayed === true || (needHeldOut && !failedAgent)
  if (options.recomputeIndex) {
    result.metrics.reuseHitsIndexed = null
    result.metrics.reuseWrapped = null
    result.metrics.reuseMoved = null
  }
  result.metrics.reuseHitsIndexed ??= null
  result.metrics.reuseWrapped ??= null
  result.metrics.reuseMoved ??= null
  if (failedAgent) {
    result.metrics.heldOutPassed = false
  } else {
    if (result.metrics.size === null) return 'the diff was not captured: nothing to replay'
    const patch = await readFile(`${stem}.patch`, 'utf8')
    const { dir, home } = await prepareWorkspace(task, root)
    const infraRetries = result.infraRetries
    const setup = async (): Promise<void> => {
      if (task.setup) await runSetup(task.setup, dir)
      if (result.variantSetup) await runSetup(result.variantSetup, dir)
    }
    try {
      let baseIndex: SymbolIndex | null = null
      if (needIndex) {
        await setup()
        baseIndex = await updateIndex(dir, { cacheFile: symbolCaches(home).base })
      }
      if (patch) {
        const file = join(home, 'replay.patch')
        await writeFile(file, patch)
        await git(dir, ['apply', file])
      }
      if (needHeldOut || (needIndex && changesManifest(patch))) await setup()
      if (baseIndex) await measureReuse(baseIndex, dir, home, patch, task, result)
      if (needHeldOut) {
        await overwriteHeldOut(dir, task)
        await addFilterWarnings(task, dir, result)
        await runHeldOutTests(task, dir, runDir, result, patch)
      }
    } catch (err) {
      throw new Error(`${message(err)} (workspace kept: ${dir})`)
    }
    result.infraRetries = infraRetries
    await rm(home, { recursive: true, force: true })
  }
  result.rescore = { at: new Date().toISOString(), harnessCommit: await harnessCommit(), harnessDirty: await harnessDirty(), replayed }
  await writeAtomically(`${stem}.json`, JSON.stringify(result, null, 2) + '\n')
  return null
}

export interface RescoreOptions {
  /**
   * Clears and recomputes the index reuse (`reuseHitsIndexed`, `reuseWrapped`, `reuseMoved`) of every
   * replayable result, after the metric's rules change; adds no held-out result and changes no other metric.
   */
  recomputeIndex?: boolean
}

/**
 * Adds the held-out test result and the index reuse to every result in a run directory that lacks
 * them, by replaying the saved patch on the pinned commit. Costs no tokens; results that have both
 * are skipped, so an interrupted rescore can be run again.
 */
export async function rescoreRun(config: BenchConfig, runDir: string, options: RescoreOptions = {}): Promise<RescoreSummary> {
  const tasks = new Map((await loadTasks(config.tasksDir)).map((t) => [t.id, t]))
  const root = join(tmpdir(), 'pcb-ws')
  await mkdir(root, { recursive: true })
  const summary: RescoreSummary = { rescored: [], skipped: [], failed: [] }
  const files = (await readdir(runDir)).filter((f) => f.endsWith('.json')).sort()
  for (const file of files) {
    const stem = join(runDir, file.slice(0, -'.json'.length))
    let name = file
    try {
      const result = JSON.parse(await readFile(`${stem}.json`, 'utf8')) as RunResult
      name = `${result.taskId}.${result.variant}`
      const skipped = await rescoreOne(tasks.get(result.taskId), result, stem, runDir, root, options)
      if (skipped === null) {
        summary.rescored.push(name)
        const { heldOutPassed, reuseHitsIndexed, reuseExpected } = result.metrics
        const outcome = heldOutPassed === null ? 'n/a' : heldOutPassed ? 'yes' : 'no'
        console.error(`rescored ${name}: held-out tests pass ${outcome}, index reuse ${reuseHitsIndexed ?? 'n/a'}/${reuseExpected}`)
      } else {
        summary.skipped.push(`${name}: ${skipped}`)
      }
    } catch (err) {
      summary.failed.push(`${name}: ${message(err)}`)
      console.error(`could not rescore ${name}: ${message(err)}`)
    }
  }
  return summary
}
