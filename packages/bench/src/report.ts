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

function status(r: RunResult): string {
  const text = runStatus(r)
  return r.tests?.final.at(-1)?.timedOut ? `${text}, test timeout` : text
}

function runStatus(r: RunResult): string {
  if (r.status === 'infra-error') return 'infra-error (excluded)'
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

function resultCells(r: RunResult): string[] {
  const { metrics: m, agent } = r
  const lines = (c: { added: number; deleted: number } | undefined): string =>
    c ? `+${c.added}/-${c.deleted}` : NA
  return [
    r.taskId,
    r.variant,
    status(r),
    yesNo(m.testsPassed),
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
    num(totalTokens(agent.tokens)),
    usd(agent.costUsd),
    duration(agent.durationMs),
    String(r.warnings.length),
  ]
}

/** Values from runs with status ok; every other run counts as excluded. */
function known(results: RunResult[], pick: (r: RunResult) => number | null): { values: number[]; excluded: number } {
  const values = results
    .filter((r) => r.status === 'ok')
    .map(pick)
    .filter((v): v is number => v !== null)
  return { values, excluded: results.length - values.length }
}

const marked = (text: string, excluded: number): string => (excluded ? `${text} (${excluded} excluded)` : text)

function medianOf(results: RunResult[], pick: (r: RunResult) => number | null, format = num): string {
  const { values, excluded } = known(results, pick)
  return marked(format(median(values)), excluded)
}

function sumOf(results: RunResult[], pick: (r: RunResult) => number | null): string {
  const { values, excluded } = known(results, pick)
  return marked(values.length ? String(sum(values)) : NA, excluded)
}

function reuseOf(results: RunResult[], withRate = false): string {
  const counted = results.filter((r) => r.status === 'ok' && r.metrics.reuseHits !== null)
  const hits = sum(counted.map((r) => r.metrics.reuseHits ?? 0))
  const expected = sum(counted.map((r) => r.metrics.reuseExpected))
  const rate = withRate && expected ? ` (${Math.round((hits / expected) * 100)}%)` : ''
  return marked(counted.length ? `${hits}/${expected}${rate}` : NA, results.length - counted.length)
}

/** Share of runs that passed; infra-error runs say nothing about the agent and are left out. */
function passRate(results: RunResult[]): string {
  const counted = results.filter((r) => r.status !== 'infra-error')
  const rate = counted.length
    ? `${Math.round((counted.filter((r) => r.metrics.testsPassed).length / counted.length) * 100)}%`
    : NA
  return marked(rate, results.length - counted.length)
}

const infraErrors = (results: RunResult[]): number => results.filter((r) => r.status === 'infra-error').length

/** Tasks with held-out tests whose test command failed at base in at least one run. */
const failToPassTasks = (results: RunResult[]): number =>
  new Set(results.filter((r) => (r.heldOutApplied ?? 0) > 0 && r.metrics.testsPassedAtBase === false).map((r) => r.taskId)).size

function variantTotals(variant: string, results: RunResult[]): string {
  const notOk = results.filter((r) => r.status !== 'ok').length
  return [
    `### ${variant}`,
    '',
    row(['Metric', 'Value']),
    row(['---', '---']),
    row(['Runs', notOk ? `${results.length} (${notOk} not ok)` : String(results.length)]),
    row(['Pass rate', passRate(results)]),
    row(['Infra-error runs', String(infraErrors(results))]),
    row(['Infra retries', String(sum(results.map((r) => r.infraRetries ?? 0)))]),
    row(['Tests already passing at base', String(results.filter((r) => r.metrics.testsPassedAtBase).length)]),
    row(['Tasks with fail-to-pass tests', String(failToPassTasks(results))]),
    row(['Median net source lines', medianOf(results, (r) => r.metrics.netSourceLines)]),
    row(['Median source lines changed', medianOf(results, sourceChanged)]),
    row(['Docs lines changed', sumOf(results, docsChanged)]),
    row(['Duplicated blocks added', sumOf(results, (r) => r.metrics.duplicatedBlocksAdded)]),
    row(['Dependencies added', sumOf(results, (r) => r.metrics.dependenciesAdded)]),
    row(['Dependencies covered by platform', sumOf(results, (r) => r.metrics.dependenciesCoveredByPlatform)]),
    row(['Dependencies missing from registry', sumOf(results, (r) => r.metrics.dependenciesMissingFromRegistry)]),
    row(['Reuse hits', reuseOf(results)]),
    row(['Median tokens', medianOf(results, (r) => totalTokens(r.agent.tokens))]),
    row(['Median cost', medianOf(results, (r) => r.agent.costUsd, usd)]),
  ].join('\n')
}

const RESULT_HEADER = [
  'Task', 'Variant', 'Status', 'Tests passed', 'Base tests pass', 'Source +/-', 'Source changed', 'Net source',
  'Test lines', 'Docs +/-', 'Duplicates added', 'Deps +', 'Platform-covered', 'Reuse hits/expected', 'Tokens', 'Cost',
  'Wall time', 'Warnings',
]

const table = (header: string[], rows: string[]): string[] => [row(header), row(header.map(() => '---')), ...rows]

const unique = (values: string[]): string[] => [...new Set(values)]

function render(header: string[], rows: string[], results: RunResult[], perTask: string[] = []): string {
  const variants = unique(results.map((r) => r.variant))
  return [
    '# Benchmark report',
    '',
    'Reuse = proxy: expected helpers newly referenced in source.',
    'Tokens = input + output + cache read + cache creation.',
    '',
    ...table(header, rows),
    '',
    ...perTask,
    '## Totals per variant',
    '',
    'Pass rate counts every run except infra-error runs (container or Docker failures, excluded); any other failed run is a failed attempt.',
    'Medians and sums use only runs with status ok and a known value; "(k excluded)" counts the rest.',
    '',
    ...variants.map((v) => variantTotals(v, results.filter((r) => r.variant === v)) + '\n'),
  ].join('\n')
}

export function renderReport(results: RunResult[]): string {
  return render(RESULT_HEADER, results.map((r) => row(resultCells(r))), results)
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
        passRate(runs),
        String(infraErrors(runs)),
        medianOf(runs, sourceChanged),
        medianOf(runs, (r) => r.metrics.duplicatedBlocksAdded),
        reuseOf(runs, true),
        medianOf(runs, (r) => r.agent.costUsd, usd),
      ]))
    }
  }
  const header = [
    'Task', 'Variant', 'Runs', 'Pass rate', 'Infra-error runs', 'Median source changed', 'Median duplicates', 'Reuse hit rate', 'Median cost',
  ]
  return ['## Per task, across runs', '', ...table(header, rows), '']
}

/** One row per run and result, a summary per task and variant across runs, and totals over all runs. */
export function renderMultiRunReport(runs: { run: string; results: RunResult[] }[]): string {
  const rows = runs.flatMap(({ run, results }) => results.map((r) => row([run, ...resultCells(r)])))
  const all = runs.flatMap((r) => r.results)
  return render(['Run', ...RESULT_HEADER], rows, all, acrossRuns(all))
}
