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
  /** The held-out test result; null when there is none. */
  hidden?: boolean | null
  base?: boolean | null
  added?: number
  deleted?: number
  docsAdded?: number
  dup?: number | null
  deps?: number | null
  covered?: number | null
  missing?: number | null
  hits?: number | null
  /** The index reuse; null by default. */
  indexed?: number | null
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
  agentRan?: boolean
  agentVersion?: string | null
  dirty?: boolean | null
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
    agentVersion: over.agentVersion === undefined ? '1.0.0' : over.agentVersion,
    agentRan: over.agentRan ?? !['workspace-failed', 'setup-failed'].includes(over.status ?? 'ok'),
    model: null,
    agentCommand: ['claude'],
    variantSetup: null,
    harnessCommit: null,
    harnessDirty: over.dirty === undefined ? false : over.dirty,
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
      heldOutPassed: over.hidden ?? null,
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
      reuseHitsIndexed: over.indexed ?? null,
      reuseWrapped: over.indexed == null ? null : 0,
      reuseMoved: over.indexed == null ? null : 0,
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
  it('shows the full check and the hidden tests apart per row', () => {
    const md = renderReport([result({ task: 'a', passed: false, hidden: true }), result({ task: 'b' })])
    expect(md).toContain('| Task | Variant | Status | Full check | Hidden tests | Base tests pass |')
    expect(md).toContain('| a | baseline | ok | no | yes | no |')
    expect(md).toContain('| b | baseline | ok | yes | n/a | no |')
  })

  it('shows the hidden-test pass rate over the runs that have a hidden-test result', () => {
    const md = renderReport([
      result({ task: 'a', passed: false, hidden: true }),
      result({ task: 'b', passed: false, hidden: false }),
      result({ task: 'c', passed: true, hidden: true }),
      result({ task: 'd', passed: true }),
    ])
    expect(md).toMatch(/\| Full-check pass rate \| 50% \|/)
    expect(md).toMatch(/\| Hidden-test pass rate \| 67% \(1 excluded\) \|/)
    expect(md).toContain('Hidden-test pass rate: the held-out tests alone')
  })

  it('counts a run as passing when its hidden tests pass, whatever the full check says', () => {
    const md = renderReport([
      result({ task: 'a', passed: false, hidden: true, added: 10 }),
      result({ task: 'b', passed: true, hidden: false, added: 100 }),
      result({ task: 'c', passed: true, added: 30 }),
    ])
    expect(md).toContain('| Runs counted | 3 | 2 |')
    expect(md).toContain('| Median source lines changed | 30 | 20 (1 excluded) |')
  })

  it('marks a replayed held-out result with * and explains the mark', () => {
    const replayed = { ...result({ task: 'a', passed: false, hidden: true }), rescore: { at: '2026-12-02T00:00:00.000Z', harnessCommit: null, harnessDirty: false, replayed: true } }
    const md = renderReport([replayed, result({ task: 'b', passed: true, hidden: false })])
    expect(md).toMatch(/\| a \| baseline \| ok \| no \| yes\* \|/)
    expect(md).toMatch(/\| b \| baseline \| ok \| yes \| no \|/)
    expect(md).toContain('`*` = held-out result computed by `bench rescore` from the saved patch (setup runs after the patch)')
  })

  it('leaves a rescored value without a replay unmarked', () => {
    const notReplayed = { ...result({ task: 'a', passed: false, hidden: false }), rescore: { at: '2026-12-02T00:00:00.000Z', harnessCommit: null, harnessDirty: false, replayed: false } }
    const md = renderReport([notReplayed])
    expect(md).toMatch(/\| a \| baseline \| ok \| no \| no \|/)
    expect(md).not.toContain('`*`')
  })

  it('warns once per run directory that has results from a dirty harness checkout', () => {
    const md = renderMultiRunReport([
      { run: 'r1', results: [result({ task: 'a', dirty: true }), result({ task: 'b', dirty: true })] },
      { run: 'r2', results: [result({ task: 'a', dirty: false }), result({ task: 'b', dirty: null })] },
      { run: 'r3', results: [{ ...result({ task: 'a' }), rescore: { at: '2026-12-02T00:00:00.000Z', harnessCommit: null, harnessDirty: true, replayed: true } }] },
    ])
    expect(md.split('\n').filter((l) => l.includes('uncommitted'))).toEqual([
      'Warning: uncommitted changes in the harness checkout in run r1: 2 of 2 results',
      'Warning: uncommitted changes in the harness checkout in run r3: 1 of 1 results',
    ])
  })

  it('warns about a dirty harness checkout in a single-run report and not for clean or unrecorded ones', () => {
    expect(renderReport([result({ dirty: true }), result({ dirty: false })])).toContain(
      'Warning: uncommitted changes in the harness checkout in this run: 1 of 2 results',
    )
    expect(renderReport([result({ dirty: false }), result({ dirty: null })])).not.toContain('uncommitted')
  })

  it('marks no result with * when none was replayed', () => {
    expect(renderReport([result({ hidden: true })])).not.toContain('`*`')
  })

  it('states the full-check fallback in the per-task footnote like the variant footnote', () => {
    const md = renderMultiRunReport([{ run: 'r1', results: [result({ task: 'a' })] }])
    expect(md).toContain('Passing runs: the ok runs whose hidden tests passed (the full check, for runs without a held-out result)')
    expect(md.match(/the full check, for runs without a held-out result/g)).toHaveLength(2)
  })

  it('shows the per-variant pass rate over all runs with a footnote', () => {
    const md = renderReport([result({ task: 'a', passed: true }), failed({ task: 'b' })])
    expect(md).toMatch(/Full-check pass rate \| 50% \|/)
    expect(md).toContain('Pass rates count every run')
  })

  it('excludes infra-error runs from the pass rate, medians and sums and shows them as excluded', () => {
    const md = renderReport([
      result({ task: 'a', passed: true, added: 10 }),
      result({ task: 'b', passed: false, added: 30 }),
      result({ task: 'c', status: 'infra-error', passed: false, added: 500, infraRetries: 1 }),
    ])
    expect(md).toMatch(/Full-check pass rate \| 50% \(1 excluded\) \|/)
    expect(md).toMatch(/Median source lines changed \| 20 \(1 excluded\) \|/)
    expect(md).toContain('| c | baseline | infra-error (excluded) | no |')
    expect(md).toMatch(/Runs \| 3 \(1 not ok\) \|/)
    expect(md).toContain('Pass rates count every run in which the agent ran, except infra-error and agent-infra-error runs')
  })

  it('excludes runs in which the agent never ran and agent-infra-error runs from the pass rate', () => {
    const old = result({ task: 'h', status: 'setup-failed', passed: false, measured: false }) as Partial<RunResult>
    delete old.agentRan
    const md = renderReport([
      result({ task: 'a', passed: true }),
      failed({ task: 'b' }),
      result({ task: 'c', status: 'setup-failed', passed: false, measured: false, agentRan: false }),
      result({ task: 'd', status: 'workspace-failed', passed: false, measured: false, agentRan: false }),
      result({ task: 'e', status: 'measure-error', passed: false, measured: false, agentRan: false }),
      result({ task: 'f', status: 'agent-infra-error', passed: false, isError: true }),
      result({ task: 'g', status: 'measure-error', passed: false }),
      old as RunResult,
    ])
    expect(md).toMatch(/Full-check pass rate \| 33% \(5 excluded\) \|/)
    expect(md).toContain('| c | baseline | setup-failed (excluded) |')
    expect(md).toContain('| e | baseline | measure-error (excluded) |')
    expect(md).toContain('| f | baseline | agent-infra-error (excluded) |')
    expect(md).toContain('| g | baseline | measure-error | no |')
    expect(md).toMatch(/Agent-infra-error runs \| 1 \|/)
  })

  it('shows medians and sums over all ok runs and over passing runs', () => {
    const md = renderReport([
      result({ task: 'a', passed: true, added: 10, dup: 1, hits: 1, deps: 1 }),
      result({ task: 'b', passed: true, added: 20, dup: 2, hits: 2, deps: 0 }),
      result({ task: 'c', passed: false, added: 100, dup: 5, hits: 0, deps: 4 }),
      failed({ task: 'd', added: 1000 }),
    ])
    expect(md).toContain('| Metric | All ok runs | Passing runs |')
    expect(md).toContain('| Runs counted | 3 | 2 |')
    expect(md).toContain('| Median net source lines | 20 (1 excluded) | 15 (2 excluded) |')
    expect(md).toContain('| Duplicated blocks added | 8 (1 excluded) | 3 (2 excluded) |')
    expect(md).toContain('| Dependencies added | 5 (1 excluded) | 1 (2 excluded) |')
    expect(md).toContain('| Reuse hits | 3/6 (1 excluded) | 3/4 (2 excluded) |')
    expect(md).toContain('Passing runs: the ok runs whose hidden tests passed (the full check, for runs without a held-out result).')
  })

  it('sums the known cost of every run per variant and overall', () => {
    const md = renderReport([
      result({ task: 'a', cost: 0.5 }),
      result({ task: 'b', cost: null }),
      failed({ task: 'c', cost: 9 }),
      result({ task: 'd', variant: 'v2', cost: 0.25 }),
    ])
    expect(md).toMatch(/### baseline[\s\S]*\| Total spend \| \$9\.50 \(1 unknown\) \|[\s\S]*### v2/)
    expect(md).toMatch(/### v2[\s\S]*\| Total spend \| \$0\.25 \|/)
    expect(md).toMatch(/### All variants[\s\S]*\| Total spend \| \$9\.75 \(1 unknown\) \|/)
  })

  it('flags mixed agent versions within a run', () => {
    expect(renderReport([result({ agentVersion: '1.0.0' }), result({ agentVersion: '1.0.1' })])).toContain(
      'Warning: mixed agent versions in this run: 1.0.0, 1.0.1',
    )
    expect(renderReport([result({}), result({})])).not.toContain('mixed agent versions')
  })

  it('shows n/a as pass rate when every run is an infra-error', () => {
    const md = renderReport([result({ status: 'infra-error', passed: false })])
    expect(md).toMatch(/Full-check pass rate \| n\/a \(1 excluded\) \|/)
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
    expect(md).toContain('| e | baseline | setup-failed (excluded) |')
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
    expect(md).toMatch(/\| a \| baseline \| ok \| yes \| n\/a \| yes \|/)
    expect(md).toMatch(/\| b \| baseline \| ok \| yes \| n\/a \| n\/a \|/)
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
    expect(md).toMatch(/\| a \| baseline \| workspace-failed \(excluded\) \| no \| n\/a \| no \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a\/2 \|/)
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
    expect(md).toContain(
      'Reuse (proxy) = expected helpers newly referenced by name in source. ' +
        'Reuse (index) = expected helpers newly imported or called according to the symbol index, extract-and-wrap included.',
    )
  })

  const withoutIndex = (r: RunResult): RunResult => {
    delete (r.metrics as Partial<RunResult['metrics']>).reuseHitsIndexed
    delete (r.metrics as Partial<RunResult['metrics']>).reuseWrapped
    delete (r.metrics as Partial<RunResult['metrics']>).reuseMoved
    return r
  }

  it('shows the index reuse per row next to the proxy', () => {
    const md = renderReport([result({ task: 'a', hits: 0, indexed: 2 }), withoutIndex(result({ task: 'b', hits: 1 }))])
    expect(md).toContain('| Reuse hits/expected | Reuse (index) | Tokens |')
    expect(md).toMatch(/\| a \| baseline \|.*\| 0\/2 \| 2\/2 \| 150 \|/)
    expect(md).toMatch(/\| b \| baseline \|.*\| 1\/2 \| n\/a\/2 \| 150 \|/)
  })

  it('counts only the results that have the index reuse, never a missing value as 0', () => {
    const md = renderReport([result({ task: 'a', indexed: 2 }), withoutIndex(result({ task: 'a' }))])
    expect(md).toContain('| Reuse (index) | 2/2 (1 excluded) | 2/2 (1 excluded) |')
  })
})

describe('reference runs', () => {
  const ref = (over: Parameters<typeof result>[0] = {}) => result({ agentVersion: 'reference', ...over })

  it('labels a single-run report of reference results', () => {
    const md = renderReport([ref({ task: 'a' }), ref({ task: 'b' })])
    expect(md).toContain(
      'Reference dry run: each task\'s reference.patch applied in place of an agent; not an agent result.',
    )
  })

  it('does not label a report with an agent result', () => {
    expect(renderReport([ref({ task: 'a' }), result({ task: 'b' })])).not.toContain('Reference dry run')
    expect(renderReport([result({})])).not.toContain('Reference dry run')
  })

  it('throws when a multi-run report mixes reference and agent runs, naming the reference directories', () => {
    expect(() =>
      renderMultiRunReport([
        { run: 'run-agent', results: [result({})] },
        { run: 'run-ref-1', results: [ref()] },
        { run: 'run-ref-2', results: [ref()] },
      ]),
    ).toThrow(/run-ref-1.*run-ref-2/)
  })

  it('still renders a multi-run report of reference runs only', () => {
    const md = renderMultiRunReport([{ run: 'r1', results: [ref()] }, { run: 'r2', results: [ref()] }])
    expect(md).toContain('| r1 |')
    expect(md).toContain('Reference dry run')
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

  it('shows the full-check and hidden-test pass rates per task across runs', () => {
    const md = renderMultiRunReport([
      { run: 'r1', results: [result({ task: 'a', passed: false, hidden: true })] },
      { run: 'r2', results: [result({ task: 'a', passed: true, hidden: true })] },
    ])
    expect(md).toContain('| Task | Variant | Runs | Full-check pass rate | Hidden-test pass rate | Infra-error runs | Passing runs |')
    expect(md).toContain('| a | baseline | 2 | 50% | 100% | 0 | 2 |')
  })

  it('summarizes each task and variant across runs, with medians over passing runs', () => {
    const md = renderMultiRunReport([
      ...runs,
      { run: 'r4', results: [result({ task: 'a', passed: false, added: 500, dup: 9, hits: 0, cost: 5 })] },
    ])
    expect(md).toContain('## Per task, across runs')
    expect(md).toContain(
      '| Task | Variant | Runs | Full-check pass rate | Hidden-test pass rate | Infra-error runs | Passing runs | Median source changed | Median duplicates | Reuse hit rate | Median cost |',
    )
    expect(md).toContain('| a | baseline | 4 | 50% | n/a (4 excluded) | 0 | 2 | 15 (2 excluded) | 2 (2 excluded) | 3/4 (75%) (2 excluded) | $0.30 (2 excluded) |')
    expect(md).toContain('| b | baseline | 2 | 50% | n/a (2 excluded) | 0 | 1 |')
    expect(md).toContain('Per task, the medians use passing runs only')
  })

  it('uses the index reuse for the per-task hit rate when every run of the task has it, else the proxy', () => {
    const both = renderMultiRunReport([
      { run: 'r1', results: [result({ task: 'a', hits: 0, indexed: 2 })] },
      { run: 'r2', results: [result({ task: 'a', hits: 0, indexed: 1 })] },
    ])
    expect(both).toMatch(/\| a \| baseline \| 2 \|.*\| 3\/4 \(75%\) \| \$0\.50 \|/)
    const missing = renderMultiRunReport([
      { run: 'r1', results: [result({ task: 'a', hits: 0, indexed: 2 })] },
      { run: 'r2', results: [(() => {
        const r = result({ task: 'a', hits: 1 })
        delete (r.metrics as Partial<RunResult['metrics']>).reuseHitsIndexed
        return r
      })()] },
    ])
    expect(missing).toMatch(/\| a \| baseline \| 2 \|.*\| 1\/4 \(25%\) \| \$0\.50 \|/)
    expect(missing).toContain(
      'Reuse hit rate uses the index reuse when every run it counts (the passing runs of the task and variant) has it, else the proxy.',
    )
  })

  it('switches to the index reuse on the counted runs only, ignoring an infra-error run without it', () => {
    const infra = result({ task: 'a', status: 'infra-error', passed: false, hits: 0 })
    delete (infra.metrics as Partial<RunResult['metrics']>).reuseHitsIndexed
    const md = renderMultiRunReport([
      { run: 'r1', results: [result({ task: 'a', hits: 0, indexed: 2 })] },
      { run: 'r2', results: [result({ task: 'a', hits: 0, indexed: 1 })] },
      { run: 'r3', results: [infra] },
    ])
    expect(md).toMatch(/\| a \| baseline \| 3 \|.*\| 3\/4 \(75%\) \(1 excluded\) \|/)
  })

  it('flags mixed agent versions per run', () => {
    const md = renderMultiRunReport([
      { run: 'r1', results: [result({ agentVersion: '1.0.0' }), result({ agentVersion: '2.0.0' })] },
      { run: 'r2', results: [result({ agentVersion: '3.0.0' })] },
    ])
    expect(md).toContain('Warning: mixed agent versions in run r1: 1.0.0, 2.0.0')
    expect(md).not.toContain('in run r2')
  })

  it('counts agent-infra-error runs in the per-task Infra-error runs column', () => {
    const md = renderMultiRunReport([
      {
        run: 'r1',
        results: [
          result({ task: 'a', status: 'infra-error', passed: false }),
          result({ task: 'a', status: 'agent-infra-error', passed: false }),
          result({ task: 'a' }),
        ],
      },
    ])
    expect(md).toContain('| a | baseline | 3 | 100% (2 excluded) | n/a (3 excluded) | 2 | 1 |')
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
    expect(md).toContain('| Task | Variant | Runs | Full-check pass rate | Hidden-test pass rate | Infra-error runs |')
    expect(md).toContain('| a | baseline | 3 | 100% (1 excluded) | n/a (3 excluded) | 1 | 2 |')
  })

  it('computes the totals per variant over all runs', () => {
    const md = renderMultiRunReport(runs)
    expect(md).toMatch(/Runs \| 5 \(2 not ok\) \|/)
    expect(md).toMatch(/Full-check pass rate \| 60% \|/)
  })
})
