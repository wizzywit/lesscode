import { describe, expect, it } from 'vitest'
import type { TokenUsage } from './agent.ts'
import { renderMultiRunReport, renderReport } from './report.ts'
import type { RunResult, RunStatus } from './run.ts'

const line = (added: number, deleted: number) => ({ added, deleted })
function result(over: {
  task?: string
  variant?: string
  status?: RunStatus
  passed?: boolean
  base?: boolean | null
  added?: number
  deleted?: number
  docsAdded?: number
  dup?: number | null
  deps?: number | null
  covered?: number | null
  missing?: number | null
  hits?: number | null
  tokens?: TokenUsage | null
  cost?: number | null
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  isError?: boolean | null
  measured?: boolean
  warnings?: string[]
  heldOut?: number
  infraRetries?: number
  testTimedOut?: boolean
}): RunResult {
  const added = over.added ?? 10
  const deleted = over.deleted ?? 0
  const measured = over.measured ?? true
  return {
    taskId: over.task ?? 't',
    variant: over.variant ?? 'baseline',
    startedAt: '2026-12-01T00:00:00.000Z',
    status: over.status ?? 'ok',
    workspace: '/tmp/pcb-ws/ws-x/repo',
    agentVersion: '1.0.0',
    agent: {
      exitCode: over.exitCode === undefined ? 0 : over.exitCode,
      signal: over.signal ?? null,
      timedOut: over.timedOut ?? false,
      durationMs: 90_000,
      tokens: over.tokens === undefined ? { input: 100, output: 50, cacheRead: 0, cacheCreation: 0 } : over.tokens,
      costUsd: over.cost === undefined ? 0.5 : over.cost,
      isError: over.isError === undefined ? false : over.isError,
      subtype: 'success',
      numTurns: 3,
      modelUsage: null,
      apiErrorStatus: null,
      resultText: null,
      permissionDenials: null,
      rawOutput: '',
    },
    agentEnv: { stripped: [], anthropicApiKeyPresent: false },
    metrics: {
      testsPassed: over.passed ?? true,
      testCommandPassed: over.passed ?? true,
      testsPassedAtBase: over.base === undefined ? false : over.base,
      size: measured
        ? { source: line(added, deleted), test: line(4, 0), docs: line(over.docsAdded ?? 0, 0), excluded: line(0, 0), pureDeletion: false }
        : null,
      netSourceLines: measured ? added - deleted : null,
      duplicatedBlocksAdded: over.dup === undefined ? 0 : over.dup,
      dependenciesAdded: over.deps === undefined ? 0 : over.deps,
      dependenciesCoveredByPlatform: over.covered === undefined ? 0 : over.covered,
      dependenciesMissingFromRegistry: over.missing === undefined ? 0 : over.missing,
      dependenciesMissingNames: over.missing ? ['x'] : null,
      reuseHits: over.hits === undefined ? 1 : over.hits,
      reuseExpected: 2,
    },
    heldOutApplied: over.heldOut ?? 0,
    infraRetries: over.infraRetries ?? 0,
    tests: {
      base: [{ exitCode: 1, timedOut: false, durationMs: 1000, infra: false }],
      final: [{ exitCode: over.testTimedOut ? null : 0, timedOut: over.testTimedOut ?? false, durationMs: 1000, infra: false }],
    },
    warnings: over.warnings ?? [],
    errors: [],
  }
}

const failed = (over: Parameters<typeof result>[0] = {}): RunResult =>
  result({ status: 'agent-failed', passed: false, exitCode: 1, ...over })

describe('renderReport', () => {
  it('shows the per-variant pass rate over all runs with a footnote', () => {
    const md = renderReport([result({ task: 'a', passed: true }), failed({ task: 'b' })])
    expect(md).toMatch(/Pass rate \| 50% \|/)
    expect(md).toContain('Pass rate counts every run')
  })

  it('excludes infra-error runs from the pass rate, medians and sums and shows them as excluded', () => {
    const md = renderReport([
      result({ task: 'a', passed: true, added: 10 }),
      result({ task: 'b', passed: false, added: 30 }),
      result({ task: 'c', status: 'infra-error', passed: false, added: 500, infraRetries: 1 }),
    ])
    expect(md).toMatch(/Pass rate \| 50% \(1 excluded\) \|/)
    expect(md).toMatch(/Median source lines changed \| 20 \(1 excluded\) \|/)
    expect(md).toContain('| c | baseline | infra-error (excluded) | no |')
    expect(md).toMatch(/Runs \| 3 \(1 not ok\) \|/)
    expect(md).toContain('Pass rate counts every run except infra-error runs')
  })

  it('shows n/a as pass rate when every run is an infra-error', () => {
    const md = renderReport([result({ status: 'infra-error', passed: false })])
    expect(md).toMatch(/Pass rate \| n\/a \(1 excluded\) \|/)
  })

  it('has a row per task and variant with status, reuse and cost', () => {
    const md = renderReport([result({ task: 'a' }), result({ task: 'a', variant: 'v2' })])
    expect(md).toContain('| a | baseline | ok | yes |')
    expect(md).toContain('| a | v2 | ok | yes |')
    expect(md).toContain('1/2')
    expect(md).toContain('$0.50')
    expect(md).toContain('1m 30s')
  })

  it('folds timeout, exit code and is_error into the status column', () => {
    const md = renderReport([
      failed({ task: 'a', exitCode: null, timedOut: true }),
      failed({ task: 'b', exitCode: 3 }),
      failed({ task: 'c', exitCode: 0, isError: true }),
      failed({ task: 'd', exitCode: null }),
      result({ task: 'e', status: 'setup-failed', passed: false, measured: false }),
      failed({ task: 'f', exitCode: null, signal: 'SIGKILL' }),
    ])
    expect(md).toContain('| a | baseline | agent-failed (timeout) |')
    expect(md).toContain('| b | baseline | agent-failed (exit 3) |')
    expect(md).toContain('| c | baseline | agent-failed (is_error) |')
    expect(md).toContain('| d | baseline | agent-failed (did not start) |')
    expect(md).toContain('| e | baseline | setup-failed |')
    expect(md).toContain('| f | baseline | agent-failed (killed by signal SIGKILL) |')
  })

  it('shows test timeout in the status when the final test run timed out', () => {
    const md = renderReport([
      result({ task: 'a', passed: false, testTimedOut: true }),
      failed({ task: 'b', exitCode: 3, testTimedOut: true }),
      { ...result({ task: 'c' }), tests: undefined } as unknown as RunResult,
    ])
    expect(md).toContain('| a | baseline | ok, test timeout | no |')
    expect(md).toContain('| b | baseline | agent-failed (exit 3), test timeout | no |')
    expect(md).toContain('| c | baseline | ok | yes |')
  })

  it('shows docs lines per row and sums them per variant', () => {
    const md = renderReport([
      result({ task: 'a', docsAdded: 5 }),
      result({ task: 'b', docsAdded: 2 }),
      result({ task: 'c', status: 'setup-failed', passed: false, measured: false }),
    ])
    expect(md).toContain('| Test lines | Docs +/- |')
    expect(md).toContain('| +4/-0 | +5/-0 |')
    expect(md).toMatch(/\| c \|.*\| n\/a \| n\/a \|/)
    expect(md).toContain('| Docs lines changed | 7 (1 excluded) |')
  })

  it('marks tasks whose tests already pass at base', () => {
    const md = renderReport([result({ task: 'a', base: true }), result({ task: 'b', base: null })])
    expect(md).toMatch(/\| a \| baseline \| ok \| yes \| yes \|/)
    expect(md).toMatch(/\| b \| baseline \| ok \| yes \| n\/a \|/)
    expect(md).toMatch(/Tests already passing at base \| 1 \|/)
  })

  it('counts tasks with held-out tests that fail at base per variant', () => {
    const md = renderReport([
      result({ task: 'a', base: false, heldOut: 1 }),
      result({ task: 'a', base: false, heldOut: 1 }),
      result({ task: 'b', base: true, heldOut: 2 }),
      result({ task: 'c', base: false, heldOut: 0 }),
      result({ task: 'd', base: null, heldOut: 1 }),
      result({ task: 'e', variant: 'v2', base: false, heldOut: 1 }),
    ])
    expect(md).toContain('| Base tests pass |')
    expect(md).toMatch(/### baseline[\s\S]*Tasks with fail-to-pass tests \| 1 \|[\s\S]*### v2/)
    expect(md).toMatch(/### v2[\s\S]*Tasks with fail-to-pass tests \| 1 \|/)
  })

  it('reads results written before held-out tests existed', () => {
    const old = result({ task: 'a' }) as Partial<RunResult>
    delete old.heldOutApplied
    expect(renderReport([old as RunResult])).toMatch(/Tasks with fail-to-pass tests \| 0 \|/)
  })

  it('shows source size as additions plus deletions per row and per variant', () => {
    const md = renderReport([result({ added: 3, deleted: 2 }), result({ added: 7, deleted: 0 })])
    expect(md).toContain('| +3/-2 | 5 | 1 |')
    expect(md).toMatch(/Median source lines changed \| 6 \|/)
  })

  it('excludes non-ok runs from medians and sums and says how many', () => {
    const md = renderReport([
      result({ added: 10, dup: 1, hits: 1 }),
      result({ added: 20, dup: 2, hits: 0 }),
      failed({ added: 1000, dup: 50, hits: 2 }),
    ])
    expect(md).toMatch(/Median net source lines \| 15 \(1 excluded\) \|/)
    expect(md).toMatch(/Duplicated blocks added \| 3 \(1 excluded\) \|/)
    expect(md).toMatch(/Reuse hits \| 1\/4 \(1 excluded\) \|/)
    expect(md).toMatch(/Runs \| 3 \(1 not ok\) \|/)
  })

  it('uses the average of the two middle values for an even median', () => {
    const md = renderReport([result({ added: 10 }), result({ added: 20 }), result({ added: 100 }), result({ added: 40 })])
    expect(md).toMatch(/Median net source lines \| 30 \|/)
  })

  it('shows n/a for missing tokens and cost', () => {
    const md = renderReport([result({ tokens: null, cost: null })])
    expect(md).toMatch(/Median tokens \| n\/a \(1 excluded\) \|/)
    expect(md).toMatch(/Median cost \| n\/a \(1 excluded\) \|/)
  })

  it('counts cache tokens in the token total and shows the median cost', () => {
    const md = renderReport([result({ tokens: { input: 100, output: 50, cacheRead: 1000, cacheCreation: 200 }, cost: 0.25 })])
    expect(md).toContain('| 1350 | $0.25 |')
    expect(md).toMatch(/Median tokens \| 1350 \|/)
    expect(md).toMatch(/Median cost \| \$0.25 \|/)
  })

  it('shows n/a for a run that was not measured', () => {
    const md = renderReport([result({ task: 'a', status: 'workspace-failed', passed: false, measured: false, dup: null, deps: null, covered: null, missing: null, hits: null })])
    expect(md).toMatch(/\| a \| baseline \| workspace-failed \| no \| no \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a\/2 \|/)
    expect(md).toMatch(/Median net source lines \| n\/a \(1 excluded\) \|/)
  })

  it('shows n/a for a failed clone count and marks the partial sum', () => {
    const md = renderReport([result({ task: 'a', dup: null }), result({ task: 'b', dup: 3 })])
    expect(md).toMatch(/Duplicated blocks added \| 3 \(1 excluded\) \|/)
  })

  it('shows n/a when no clone count succeeded', () => {
    expect(renderReport([result({ dup: null })])).toMatch(/Duplicated blocks added \| n\/a \(1 excluded\) \|/)
  })

  it('has dependency columns and per-variant sums', () => {
    const md = renderReport([
      result({ deps: 2, covered: 1, missing: 1 }),
      result({ deps: 3, covered: 0, missing: null }),
    ])
    expect(md).toContain('Deps +')
    expect(md).toContain('Platform-covered')
    expect(md).toMatch(/Dependencies added \| 5 \|/)
    expect(md).toMatch(/Dependencies covered by platform \| 1 \|/)
    expect(md).toMatch(/Dependencies missing from registry \| 1 \(1 excluded\) \|/)
  })

  it('counts warnings per row and notes that reuse is a proxy', () => {
    const md = renderReport([result({ warnings: ['changed .gitignore', 'added jscpd:ignore in a.ts'] })])
    expect(md).toMatch(/\| 2 \|$/m)
    expect(md).toContain('Reuse = proxy: expected helpers newly referenced in source.')
  })
})

describe('renderMultiRunReport', () => {
  const runs = [
    { run: 'r1', results: [result({ task: 'a', added: 10, dup: 1, hits: 1, cost: 0.2 }), result({ task: 'b' })] },
    { run: 'r2', results: [result({ task: 'a', added: 20, dup: 3, hits: 2, cost: 0.4 }), failed({ task: 'b' })] },
    { run: 'r3', results: [failed({ task: 'a', added: 1000, dup: 50, hits: 0, cost: 9 })] },
  ]

  it('keeps one row per run with the run name first', () => {
    const md = renderMultiRunReport(runs)
    expect(md).toContain('| Run | Task | Variant | Status |')
    expect(md).toContain('| r1 | a | baseline | ok |')
    expect(md).toContain('| r2 | b | baseline | agent-failed (exit 1) |')
    expect(md).toContain('| r3 | a | baseline | agent-failed (exit 1) |')
  })

  it('summarizes each task and variant across runs', () => {
    const md = renderMultiRunReport(runs)
    expect(md).toContain('## Per task, across runs')
    expect(md).toContain(
      '| Task | Variant | Runs | Pass rate | Infra-error runs | Median source changed | Median duplicates | Reuse hit rate | Median cost |',
    )
    expect(md).toContain('| a | baseline | 3 | 67% | 0 | 15 (1 excluded) | 2 (1 excluded) | 3/4 (75%) (1 excluded) | $0.30 (1 excluded) |')
    expect(md).toContain('| b | baseline | 2 | 50% | 0 |')
  })

  it('counts infra-error runs and infra retries per variant and per task', () => {
    const md = renderMultiRunReport([
      {
        run: 'r1',
        results: [
          result({ task: 'a', status: 'infra-error', passed: false, infraRetries: 1 }),
          result({ task: 'a', infraRetries: 2 }),
          { ...result({ task: 'a' }), infraRetries: undefined } as unknown as RunResult,
        ],
      },
    ])
    expect(md).toMatch(/Infra-error runs \| 1 \|/)
    expect(md).toMatch(/Infra retries \| 3 \|/)
    expect(md).toContain('| Task | Variant | Runs | Pass rate | Infra-error runs |')
    expect(md).toContain('| a | baseline | 3 | 100% (1 excluded) | 1 |')
  })

  it('computes the totals per variant over all runs', () => {
    const md = renderMultiRunReport(runs)
    expect(md).toMatch(/Runs \| 5 \(2 not ok\) \|/)
    expect(md).toMatch(/Pass rate \| 60% \|/)
  })
})
