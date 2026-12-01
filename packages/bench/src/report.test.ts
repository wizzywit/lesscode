import { describe, expect, it } from 'vitest'
import { renderReport } from './report.ts'
import type { RunResult } from './run.ts'

const line = (added: number, deleted: number) => ({ added, deleted })
function result(over: {
  task?: string
  variant?: string
  passed?: boolean
  net?: number
  dup?: number | null
  deps?: number
  covered?: number
  missing?: number | null
  hits?: number
  tokens?: { input: number; output: number } | null
  cost?: number | null
}): RunResult {
  return {
    taskId: over.task ?? 't',
    variant: over.variant ?? 'baseline',
    startedAt: '2026-12-01T00:00:00.000Z',
    agent: {
      exitCode: 0,
      timedOut: false,
      durationMs: 90_000,
      tokens: over.tokens === undefined ? { input: 100, output: 50 } : over.tokens,
      costUsd: over.cost === undefined ? 0.5 : over.cost,
      rawOutput: '',
    },
    metrics: {
      testsPassed: over.passed ?? true,
      size: { source: line(over.net ?? 10, 0), test: line(4, 0), excluded: line(0, 0), pureDeletion: false },
      netSourceLines: over.net ?? 10,
      duplicatedBlocksAdded: over.dup === undefined ? 0 : over.dup,
      dependenciesAdded: over.deps ?? 0,
      dependenciesCoveredByPlatform: over.covered ?? 0,
      dependenciesMissingFromRegistry: over.missing === undefined ? 0 : over.missing,
      dependenciesMissingNames: over.missing ? ['x'] : null,
      dependenciesFailingVetting: null,
      reuseHits: over.hits ?? 1,
      reuseExpected: 2,
      prCount: 1,
    },
  }
}

describe('renderReport', () => {
  it('shows the per-variant pass rate', () => {
    const md = renderReport([result({ task: 'a', passed: true }), result({ task: 'b', passed: false })])
    expect(md).toContain('50%')
  })

  it('has a row per task and variant with reuse and cost', () => {
    const md = renderReport([result({ task: 'a' }), result({ task: 'a', variant: 'v2' })])
    expect(md).toContain('| a | baseline | yes |')
    expect(md).toContain('| a | v2 | yes |')
    expect(md).toContain('1/2')
    expect(md).toContain('$0.50')
    expect(md).toContain('1m 30s')
  })

  it('uses the average of the two middle values for an even median', () => {
    const md = renderReport([result({ net: 10 }), result({ net: 20 }), result({ net: 100 }), result({ net: 40 })])
    expect(md).toMatch(/Median net source lines \| 30 \|/)
  })

  it('shows n/a for missing tokens and cost', () => {
    const md = renderReport([result({ tokens: null, cost: null })])
    expect(md).toContain('n/a')
    expect(md).toMatch(/Median tokens \| n\/a \|/)
  })

  it('sums duplicates and reuse per variant', () => {
    const md = renderReport([result({ dup: 2, hits: 1 }), result({ dup: 3, hits: 2 })])
    expect(md).toMatch(/Duplicated blocks added \| 5 \|/)
    expect(md).toMatch(/Reuse hits \| 3\/4 \|/)
  })

  it('shows n/a for a failed clone count and skips it in the sum', () => {
    const md = renderReport([result({ task: 'a', dup: null }), result({ task: 'b', dup: 3 })])
    expect(md).toMatch(/\| a \| baseline \|.*\| n\/a \|/)
    expect(md).toMatch(/Duplicated blocks added \| 3 \|/)
  })

  it('shows n/a when no clone count succeeded', () => {
    expect(renderReport([result({ dup: null })])).toMatch(/Duplicated blocks added \| n\/a \|/)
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
    expect(md).toMatch(/Dependencies missing from registry \| 1 \|/)
  })
})
