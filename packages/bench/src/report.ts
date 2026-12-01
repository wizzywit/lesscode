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

function resultRow(r: RunResult): string {
  const { metrics: m, agent } = r
  const lines = (c: { added: number; deleted: number } | undefined): string =>
    c ? `+${c.added}/-${c.deleted}` : NA
  return row([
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
  ])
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

function reuseOf(results: RunResult[]): string {
  const counted = results.filter((r) => r.status === 'ok' && r.metrics.reuseHits !== null)
  const hits = sum(counted.map((r) => r.metrics.reuseHits ?? 0))
  const expected = sum(counted.map((r) => r.metrics.reuseExpected))
  return marked(counted.length ? `${hits}/${expected}` : NA, results.length - counted.length)
}

/** Tasks with held-out tests whose test command failed at base in at least one run. */
const failToPassTasks = (results: RunResult[]): number =>
  new Set(results.filter((r) => (r.heldOutApplied ?? 0) > 0 && r.metrics.testsPassedAtBase === false).map((r) => r.taskId)).size

function variantTotals(variant: string, results: RunResult[]): string {
  const passed = results.filter((r) => r.metrics.testsPassed).length
  const notOk = results.filter((r) => r.status !== 'ok').length
  return [
    `### ${variant}`,
    '',
    row(['Metric', 'Value']),
    row(['---', '---']),
    row(['Runs', notOk ? `${results.length} (${notOk} not ok)` : String(results.length)]),
    row(['Pass rate', `${Math.round((passed / results.length) * 100)}%`]),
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

export function renderReport(results: RunResult[]): string {
  const header = [
    'Task', 'Variant', 'Status', 'Tests passed', 'Base tests pass', 'Source +/-', 'Source changed', 'Net source',
    'Test lines', 'Docs +/-', 'Duplicates added', 'Deps +', 'Platform-covered', 'Reuse hits/expected', 'Tokens', 'Cost',
    'Wall time', 'Warnings',
  ]
  const variants = [...new Set(results.map((r) => r.variant))]
  return [
    '# Benchmark report',
    '',
    'Reuse = proxy: expected helpers newly referenced in source.',
    'Tokens = input + output + cache read + cache creation.',
    '',
    row(header),
    row(header.map(() => '---')),
    ...results.map(resultRow),
    '',
    '## Totals per variant',
    '',
    'Pass rate counts every run; a failed run is a failed attempt.',
    'Medians and sums use only runs with status ok and a known value; "(k excluded)" counts the rest.',
    '',
    ...variants.map((v) => variantTotals(v, results.filter((r) => r.variant === v)) + '\n'),
  ].join('\n')
}
