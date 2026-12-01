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
  workspace: null,
  agentVersion: null,
  agent: { exitCode: 0, signal: null, timedOut: false, durationMs: 1000, ...NO_RESULT, rawOutput: '' },
  metrics: {
    testsPassed: true,
    testCommandPassed: true,
    testsPassedAtBase: false,
    size: null,
    netSourceLines: null,
    duplicatedBlocksAdded: null,
    reuseHits: null,
    reuseExpected: 0,
    prCount: 1,
    dependenciesAdded: null,
    dependenciesCoveredByPlatform: null,
    dependenciesMissingFromRegistry: null,
    dependenciesMissingNames: null,
    dependenciesFailingVetting: null,
  },
  heldOutApplied: 0,
  warnings: [],
  errors: [],
})

let base: string
const runDir = async (name: string, tasks: string[]): Promise<string> => {
  const dir = join(base, name)
  await mkdir(dir)
  for (const t of tasks) await writeFile(join(dir, `${t}.baseline.json`), JSON.stringify(result(t)))
  return dir
}
const cli = async (...args: string[]): Promise<string> => (await run(process.execPath, [CLI, ...args])).stdout

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bench-cli-'))
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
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
})
