import { totalTokens } from './agent.ts'
import type { RunResult } from './run.ts'

const NA = 'n/a'

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const num = (value: number | null): string => (value === null ? NA : String(value))
const usd = (value: number | null): string => (value === null ? NA : `$${value.toFixed(2)}`)
const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0)
const yesNo = (value: boolean | null): string => (value === null ? NA : value ? 'yes' : 'no')

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const sourceChanged = (r: RunResult): number | null =>
  r.metrics.size ? r.metrics.size.source.added + r.metrics.size.source.deleted : null
const docsChanged = (r: RunResult): number | null =>
  r.metrics.size ? r.metrics.size.docs.added + r.metrics.size.docs.deleted : null

/** Runs that stopped before the agent, from results that predate `agentRan`. */
const STOPPED_BEFORE_AGENT = new Set(['workspace-failed', 'setup-failed'])

const agentRan = (r: RunResult): boolean => r.agentRan ?? !STOPPED_BEFORE_AGENT.has(r.status)

/** Whether the run says something about the agent: it ran, and no container, Docker or API error spoiled it. */
const countsForPassRate = (r: RunResult): boolean =>
  agentRan(r) && r.status !== 'infra-error' && r.status !== 'agent-infra-error'

function status(r: RunResult): string {
  const text = countsForPassRate(r) ? runStatus(r) : `${r.status} (excluded)`
  return r.tests?.final.at(-1)?.timedOut ? `${text}, test timeout` : text
}

function runStatus(r: RunResult): string {
  if (r.status !== 'agent-failed') return r.status
  const { agent } = r
  const reason = agent.timedOut
    ? 'timeout'
    : agent.signal
      ? `killed by signal ${agent.signal}`
      : agent.exitCode === null
        ? 'did not start'
        : agent.exitCode !== 0
          ? `exit ${agent.exitCode}`
          : 'is_error'
  return `agent-failed (${reason})`
}

function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

/** Marks a held-out value that `bench rescore` computed from the saved patch. */
const replayed = (text: string, r: RunResult): string => (r.rescore?.replayed === true && text !== NA ? `${text}*` : text)

const REPLAY_NOTE =
  '`*` = held-out result computed by `bench rescore` from the saved patch (setup runs after the patch).'

function resultCells(r: RunResult): string[] {
  const { metrics: m, agent } = r
  const lines = (c: { added: number; deleted: number } | undefined): string =>
    c ? `+${c.added}/-${c.deleted}` : NA
  return [
    r.taskId,
    r.variant,
    status(r),
    yesNo(m.testsPassed),
    replayed(yesNo(m.heldOutPassed ?? null), r),
    yesNo(m.testsPassedAtBase),
    lines(m.size?.source),
    num(sourceChanged(r)),
    num(m.netSourceLines),
    lines(m.size?.test),
    lines(m.size?.docs),
    num(m.duplicatedBlocksAdded),
    num(m.dependenciesAdded),
    num(m.dependenciesCoveredByPlatform),
    `${num(m.reuseHits)}/${m.reuseExpected}`,
    `${num(m.reuseHitsIndexed ?? null)}/${m.reuseExpected}`,
    num(totalTokens(agent.tokens)),
    usd(agent.costUsd),
    duration(agent.durationMs),
    String(r.warnings.length),
  ]
}

/**
 * Whether the run solved the task: its held-out tests alone pass. Results without a held-out
 * result fall back to the full test command.
 */
const passing = (r: RunResult): boolean => r.metrics.heldOutPassed ?? r.metrics.testsPassed

/** Which runs a median or sum uses: every ok run, or the ok runs that solved the task. */
type Scope = 'ok' | 'passing'

const inScope = (r: RunResult, scope: Scope): boolean => r.status === 'ok' && (scope === 'ok' || passing(r))

/** Values from the runs in scope; every other run counts as excluded. */
function known(
  results: RunResult[],
  pick: (r: RunResult) => number | null,
  scope: Scope,
): { values: number[]; excluded: number } {
  const values = results
    .filter((r) => inScope(r, scope))
    .map(pick)
    .filter((v): v is number => v !== null)
  return { values, excluded: results.length - values.length }
}

const marked = (text: string, excluded: number): string => (excluded ? `${text} (${excluded} excluded)` : text)

function medianOf(results: RunResult[], pick: (r: RunResult) => number | null, scope: Scope = 'ok', format = num): string {
  const { values, excluded } = known(results, pick, scope)
  return marked(format(median(values)), excluded)
}

function sumOf(results: RunResult[], pick: (r: RunResult) => number | null, scope: Scope): string {
  const { values, excluded } = known(results, pick, scope)
  return marked(values.length ? String(sum(values)) : NA, excluded)
}

const proxyReuse = (r: RunResult): number | null => r.metrics.reuseHits
/** Null in results written before the index reuse existed, where the field is missing. */
const indexReuse = (r: RunResult): number | null => r.metrics.reuseHitsIndexed ?? null

/** Hits over expected, from the runs in scope that have a value; the rest count as excluded. */
function reuseOf(results: RunResult[], scope: Scope, pick = proxyReuse, withRate = false): string {
  const counted = results.filter((r) => inScope(r, scope) && pick(r) != null)
  const hits = sum(counted.map((r) => pick(r) ?? 0))
  const expected = sum(counted.map((r) => r.metrics.reuseExpected))
  const rate = withRate && expected ? ` (${Math.round((hits / expected) * 100)}%)` : ''
  return marked(counted.length ? `${hits}/${expected}${rate}` : NA, results.length - counted.length)
}

/** The full test command: held-out tests, existing tests, the agent's own tests and any typecheck. */
const fullCheck = (r: RunResult): boolean | null => r.metrics.testsPassed

/** The held-out tests alone; null when the run has no held-out result. */
const hiddenTests = (r: RunResult): boolean | null => r.metrics.heldOutPassed ?? null

/** Share of the runs that say something about the agent and have a result that passed. */
function passRate(results: RunResult[], pick: (r: RunResult) => boolean | null): string {
  const counted = results.filter((r) => countsForPassRate(r) && pick(r) !== null)
  const rate = counted.length ? `${Math.round((counted.filter((r) => pick(r)).length / counted.length) * 100)}%` : NA
  return marked(rate, results.length - counted.length)
}

const withStatus = (results: RunResult[], status: RunResult['status']): number =>
  results.filter((r) => r.status === status).length

/** The sum of every known cost, whatever the run's status. */
function totalSpend(results: RunResult[]): string {
  const costs = results.map((r) => r.agent.costUsd).filter((c): c is number => c !== null)
  const unknown = results.length - costs.length
  const text = costs.length ? usd(sum(costs)) : NA
  return unknown ? `${text} (${unknown} unknown)` : text
}

/** Tasks with held-out tests whose test command failed at base in at least one run. */
const failToPassTasks = (results: RunResult[]): number =>
  new Set(results.filter((r) => (r.heldOutApplied ?? 0) > 0 && r.metrics.testsPassedAtBase === false).map((r) => r.taskId)).size

/** Size, duplicate, reuse and dependency figures, over all ok runs and over passing runs. */
const SCOPED_METRICS: [string, (results: RunResult[], scope: Scope) => string][] = [
  ['Median net source lines', (rs, s) => medianOf(rs, (r) => r.metrics.netSourceLines, s)],
  ['Median source lines changed', (rs, s) => medianOf(rs, sourceChanged, s)],
  ['Docs lines changed', (rs, s) => sumOf(rs, docsChanged, s)],
  ['Duplicated blocks added', (rs, s) => sumOf(rs, (r) => r.metrics.duplicatedBlocksAdded, s)],
  ['Dependencies added', (rs, s) => sumOf(rs, (r) => r.metrics.dependenciesAdded, s)],
  ['Dependencies covered by platform', (rs, s) => sumOf(rs, (r) => r.metrics.dependenciesCoveredByPlatform, s)],
  ['Dependencies missing from registry', (rs, s) => sumOf(rs, (r) => r.metrics.dependenciesMissingFromRegistry, s)],
  ['Reuse hits', (rs, s) => reuseOf(rs, s)],
  ['Reuse (index)', (rs, s) => reuseOf(rs, s, indexReuse)],
]

function variantTotals(variant: string, results: RunResult[]): string {
  const notOk = results.filter((r) => r.status !== 'ok').length
  const counted = (scope: Scope): string => String(results.filter((r) => inScope(r, scope)).length)
  return [
    `### ${variant}`,
    '',
    ...table(['Metric', 'Value'], [
      row(['Runs', notOk ? `${results.length} (${notOk} not ok)` : String(results.length)]),
      row(['Full-check pass rate', passRate(results, fullCheck)]),
      row(['Hidden-test pass rate', passRate(results, hiddenTests)]),
      row(['Infra-error runs', String(withStatus(results, 'infra-error'))]),
      row(['Agent-infra-error runs', String(withStatus(results, 'agent-infra-error'))]),
      row(['Infra retries', String(sum(results.map((r) => r.infraRetries ?? 0)))]),
      row(['Tests already passing at base', String(results.filter((r) => r.metrics.testsPassedAtBase).length)]),
      row(['Tasks with fail-to-pass tests', String(failToPassTasks(results))]),
      row(['Median tokens', medianOf(results, (r) => totalTokens(r.agent.tokens))]),
      row(['Median cost', medianOf(results, (r) => r.agent.costUsd, 'ok', usd)]),
      row(['Total spend', totalSpend(results)]),
    ]),
    '',
    ...table(['Metric', 'All ok runs', 'Passing runs'], [
      row(['Runs counted', counted('ok'), counted('passing')]),
      ...SCOPED_METRICS.map(([name, value]) => row([name, value(results, 'ok'), value(results, 'passing')])),
    ]),
  ].join('\n')
}

const RESULT_HEADER = [
  'Task', 'Variant', 'Status', 'Full check', 'Hidden tests', 'Base tests pass', 'Source +/-', 'Source changed', 'Net source',
  'Test lines', 'Docs +/-', 'Duplicates added', 'Deps +', 'Platform-covered', 'Reuse hits/expected', 'Reuse (index)', 'Tokens', 'Cost',
  'Wall time', 'Warnings',
]

function table(header: string[], rows: string[]): string[] {
  return [row(header), row(header.map(() => '---')), ...rows]
}

const unique = <T>(values: T[]): T[] => [...new Set(values)]

/** A warning when one run directory holds results from more than one agent version. */
function versionWarning(results: RunResult[], run?: string): string[] {
  const versions = unique(results.map((r) => r.agentVersion).filter((v): v is string => v !== null))
  if (versions.length < 2) return []
  return [`Warning: mixed agent versions in ${run === undefined ? 'this run' : `run ${run}`}: ${versions.join(', ')}`, '']
}

/** A warning when a run directory holds results from a harness checkout with uncommitted changes. */
function dirtyWarning(results: RunResult[], run?: string): string[] {
  const dirty = results.filter((r) => r.harnessDirty === true || r.rescore?.harnessDirty === true).length
  if (!dirty) return []
  return [`Warning: uncommitted changes in the harness checkout in ${run === undefined ? 'this run' : `run ${run}`}: ${dirty} of ${results.length} results`, '']
}

const REFERENCE_VERSION = 'reference'
const isReference = (r: RunResult): boolean => r.agentVersion === REFERENCE_VERSION

const REFERENCE_NOTE =
  "Reference dry run: each task's reference.patch applied in place of an agent; not an agent result."

function render(header: string[], rows: string[], results: RunResult[], warnings: string[], perTask: string[] = []): string {
  const variants = unique(results.map((r) => r.variant))
  return [
    '# Benchmark report',
    '',
    ...warnings,
    'Reuse (proxy) = expected helpers newly referenced by name in source. ' +
      'Reuse (index) = expected helpers newly imported or called according to the symbol index, extract-and-wrap included.',
    'Tokens = input + output + cache read + cache creation.',
    '',
    ...table(header, rows),
    '',
    ...(results.some((r) => r.rescore?.replayed === true) ? [REPLAY_NOTE, ''] : []),
    ...perTask,
    '## Totals per variant',
    '',
    'Full-check pass rate: the task\'s whole test command passed (held-out tests, existing tests, the agent\'s own tests and any typecheck), ' +
      'so the change is ready to merge. Hidden-test pass rate: the held-out tests alone passed, so the feature works; ' +
      'runs without a held-out result are excluded from it.',
    'Pass rates count every run in which the agent ran, except infra-error and agent-infra-error runs (container, Docker or API failures). ' +
      'Runs that stopped before the agent (workspace-failed, setup-failed, a measure-error or infra-error before the agent) are excluded too. ' +
      'Any other failed run is a failed attempt. "(excluded)" in the status column marks the runs left out.',
    'Medians and sums use only runs with status ok and a known value: "All ok runs" uses every such run; ' +
      'Passing runs: the ok runs whose hidden tests passed (the full check, for runs without a held-out result). ' +
      '"(k excluded)" counts the variant\'s other runs.',
    'Total spend sums the known cost of every run, whatever its status; "(k unknown)" counts runs without a cost.',
    '',
    ...variants.map((v) => variantTotals(v, results.filter((r) => r.variant === v)) + '\n'),
    '### All variants',
    '',
    ...table(['Metric', 'Value'], [row(['Runs', String(results.length)]), row(['Total spend', totalSpend(results)])]),
    '',
  ].join('\n')
}

export function renderReport(results: RunResult[]): string {
  const note = results.length && results.every(isReference) ? [REFERENCE_NOTE, ''] : []
  return render(RESULT_HEADER, results.map((r) => row(resultCells(r))), results, [...note, ...versionWarning(results), ...dirtyWarning(results)])
}

/** The index reuse when every run the per-task hit rate counts has it, else the proxy. */
function perTaskReuse(runs: RunResult[]): (r: RunResult) => number | null {
  const counted = runs.filter((r) => inScope(r, 'passing'))
  return counted.length && counted.every((r) => indexReuse(r) !== null) ? indexReuse : proxyReuse
}

function acrossRuns(results: RunResult[]): string[] {
  const rows: string[] = []
  for (const task of unique(results.map((r) => r.taskId))) {
    for (const variant of unique(results.map((r) => r.variant))) {
      const runs = results.filter((r) => r.taskId === task && r.variant === variant)
      if (!runs.length) continue
      rows.push(row([
        task,
        variant,
        String(runs.length),
        passRate(runs, fullCheck),
        passRate(runs, hiddenTests),
        String(withStatus(runs, 'infra-error') + withStatus(runs, 'agent-infra-error')),
        String(runs.filter((r) => inScope(r, 'passing')).length),
        medianOf(runs, sourceChanged, 'passing'),
        medianOf(runs, (r) => r.metrics.duplicatedBlocksAdded, 'passing'),
        reuseOf(runs, 'passing', perTaskReuse(runs), true),
        medianOf(runs, (r) => r.agent.costUsd, 'passing', usd),
      ]))
    }
  }
  const header = [
    'Task', 'Variant', 'Runs', 'Full-check pass rate', 'Hidden-test pass rate', 'Infra-error runs', 'Passing runs', 'Median source changed', 'Median duplicates',
    'Reuse hit rate', 'Median cost',
  ]
  return [
    '## Per task, across runs',
    '',
    'Per task, the medians use passing runs only. Passing runs: the ok runs whose hidden tests passed ' +
      '(the full check, for runs without a held-out result). "(k excluded)" counts the other runs. ' +
      'Reuse hit rate uses the index reuse when every run it counts (the passing runs of the task and variant) has it, else the proxy.',
    '',
    ...table(header, rows),
    '',
  ]
}

/** One row per run and result, a summary per task and variant across runs, and totals over all runs. */
export function renderMultiRunReport(runs: { run: string; results: RunResult[] }[]): string {
  const all = runs.flatMap((r) => r.results)
  if (all.some(isReference) && !all.every(isReference)) {
    const names = runs.filter(({ results }) => results.some(isReference)).map((r) => r.run)
    throw new Error(`cannot report reference and agent runs together; reference runs: ${names.join(', ')}`)
  }
  const rows = runs.flatMap(({ run, results }) => results.map((r) => row([run, ...resultCells(r)])))
  const note = all.length && all.every(isReference) ? [REFERENCE_NOTE, ''] : []
  const warnings = [...note, ...runs.flatMap(({ run, results }) => [...versionWarning(results, run), ...dirtyWarning(results, run)])]
  return render(['Run', ...RESULT_HEADER], rows, all, warnings, acrossRuns(all))
}
