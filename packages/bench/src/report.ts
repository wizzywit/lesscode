import type { RunResult } from './run.ts'

const NA = 'n/a'

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const num = (value: number | null): string => (value === null ? NA : String(value))
const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0)
const sumKnown = (values: (number | null)[]): string => {
  const known = values.filter((v): v is number => v !== null)
  return known.length ? String(sum(known)) : NA
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const totalTokens = (r: RunResult): number | null =>
  r.agent.tokens ? r.agent.tokens.input + r.agent.tokens.output : null

function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

function resultRow(r: RunResult): string {
  const { metrics: m, agent } = r
  return row([
    r.taskId,
    r.variant,
    m.testsPassed ? 'yes' : 'no',
    `+${m.size.source.added}/-${m.size.source.deleted}`,
    String(m.netSourceLines),
    `+${m.size.test.added}/-${m.size.test.deleted}`,
    num(m.duplicatedBlocksAdded),
    String(m.dependenciesAdded),
    String(m.dependenciesCoveredByPlatform),
    `${m.reuseHits}/${m.reuseExpected}`,
    num(totalTokens(r)),
    agent.costUsd === null ? NA : `$${agent.costUsd.toFixed(2)}`,
    duration(agent.durationMs),
  ])
}

function variantTotals(variant: string, results: RunResult[]): string {
  const passed = results.filter((r) => r.metrics.testsPassed).length
  const tokens = results.map(totalTokens).filter((t): t is number => t !== null)
  return [
    `### ${variant}`,
    '',
    row(['Metric', 'Value']),
    row(['---', '---']),
    row(['Pass rate', `${Math.round((passed / results.length) * 100)}%`]),
    row(['Median net source lines', num(median(results.map((r) => r.metrics.netSourceLines)))]),
    row(['Duplicated blocks added', sumKnown(results.map((r) => r.metrics.duplicatedBlocksAdded))]),
    row(['Dependencies added', String(sum(results.map((r) => r.metrics.dependenciesAdded)))]),
    row([
      'Dependencies covered by platform',
      String(sum(results.map((r) => r.metrics.dependenciesCoveredByPlatform))),
    ]),
    row([
      'Dependencies missing from registry',
      sumKnown(results.map((r) => r.metrics.dependenciesMissingFromRegistry)),
    ]),
    row([
      'Reuse hits',
      `${sum(results.map((r) => r.metrics.reuseHits))}/${sum(results.map((r) => r.metrics.reuseExpected))}`,
    ]),
    row(['Median tokens', num(median(tokens))]),
  ].join('\n')
}

export function renderReport(results: RunResult[]): string {
  const header = [
    'Task', 'Variant', 'Tests passed', 'Source +/-', 'Net source', 'Test lines',
    'Duplicates added', 'Deps +', 'Platform-covered', 'Reuse hits/expected', 'Tokens', 'Cost', 'Wall time',
  ]
  const variants = [...new Set(results.map((r) => r.variant))]
  return [
    '# Benchmark report',
    '',
    row(header),
    row(header.map(() => '---')),
    ...results.map(resultRow),
    '',
    '## Totals per variant',
    '',
    ...variants.map((v) => variantTotals(v, results.filter((r) => r.variant === v)) + '\n'),
  ].join('\n')
}
