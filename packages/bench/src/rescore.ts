import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BenchConfig } from './config.ts'
import { git, message } from './exec.ts'
import { addWarning, agentFailed, harnessCommit, heldOutFilterMatches, type RunResult, runHeldOutTests, runSetup } from './run.ts'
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

/** Like the live run: a failed check is a warning, and a warning the result already has is not repeated. */
async function addFilterWarnings(task: BenchTask, dir: string, result: RunResult): Promise<void> {
  let warnings: string[]
  try {
    warnings = (await heldOutFilterMatches(task, dir)).map((path) => `held-out test filter also matches ${path}`)
  } catch (err) {
    warnings = [`held-out filter check failed: ${message(err)}`]
  }
  for (const warning of warnings) addWarning(result, warning)
}

/**
 * Replays the saved patch of one result in a fresh workspace and runs the task's held-out test
 * command. Setup runs after the patch is applied, so dependencies, generated clients and builds
 * match the agent's final source, as they would for anything the agent installed or rebuilt
 * (gitignored output is not in the patch). Returns the reason when the result is skipped; throws
 * when replaying fails.
 */
async function rescoreOne(task: BenchTask | undefined, result: RunResult, stem: string, runDir: string, root: string): Promise<string | null> {
  if (!task?.heldOutTest) return 'the task has no heldOutTest'
  if (result.metrics.heldOutPassed != null) return 'already has a held-out result'
  if (result.agentRan === false || NOT_REPLAYABLE.has(result.status)) return `status ${result.status}: nothing to replay`

  let replayed = false
  if (agentFailed(result.agent)) {
    result.metrics.heldOutPassed = false
  } else {
    replayed = true
    if (result.metrics.size === null) return 'the diff was not captured: nothing to replay'
    const patch = await readFile(`${stem}.patch`, 'utf8')
    const { dir, home } = await prepareWorkspace(task, root)
    const infraRetries = result.infraRetries
    try {
      if (patch) {
        const file = join(home, 'replay.patch')
        await writeFile(file, patch)
        await git(dir, ['apply', file])
      }
      if (task.setup) await runSetup(task.setup, dir)
      if (result.variantSetup) await runSetup(result.variantSetup, dir)
      await overwriteHeldOut(dir, task)
      await addFilterWarnings(task, dir, result)
      await runHeldOutTests(task, dir, runDir, result, patch)
    } catch (err) {
      throw new Error(`${message(err)} (workspace kept: ${dir})`)
    }
    result.infraRetries = infraRetries
    await rm(home, { recursive: true, force: true })
  }
  result.rescore = { at: new Date().toISOString(), harnessCommit: await harnessCommit(), replayed }
  await writeAtomically(`${stem}.json`, JSON.stringify(result, null, 2) + '\n')
  return null
}

/**
 * Adds the held-out test result to every result in a run directory that lacks one, by replaying
 * the saved patch on the pinned commit. Costs no tokens; results that already have one are
 * skipped, so an interrupted rescore can be run again.
 */
export async function rescoreRun(config: BenchConfig, runDir: string): Promise<RescoreSummary> {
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
      const skipped = await rescoreOne(tasks.get(result.taskId), result, stem, runDir, root)
      if (skipped === null) {
        summary.rescored.push(name)
        const outcome = result.metrics.heldOutPassed === null ? 'n/a' : result.metrics.heldOutPassed ? 'yes' : 'no'
        console.error(`rescored ${name}: held-out tests pass ${outcome}`)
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
