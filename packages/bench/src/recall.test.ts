import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type SymbolIndex, updateIndex } from '@lesscode/core'
import { afterEach, describe, expect, it } from 'vitest'
import { git } from './exec.ts'
import { currentHarness, keywordQuery, MISSED_TASKS, probeTask, recallJson, recallTotals, renderRecall, STOP_WORDS } from './recall.ts'
import type { BenchTask } from './task.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function indexOf(files: Record<string, string>): Promise<SymbolIndex> {
  const dir = mkdtempSync(join(tmpdir(), 'bench-recall-'))
  dirs.push(dir)
  await git(dir, ['init', '-q'])
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return updateIndex(dir, { dependencies: false })
}

const task = (expectedReuse: BenchTask['expectedReuse'], prompt: string): BenchTask => ({
  id: 't1', repo: 'x', commit: 'a'.repeat(40), prompt, test: 'true', expectedReuse, timeoutMinutes: 1,
})

describe('keywordQuery', () => {
  it('drops stop words, any case, and keeps the other tokens in order', () => {
    expect(keywordQuery('Add a function to compute The polygonArea of the shape, and return it.')).toBe(
      'Add function compute polygonArea shape return',
    )
  })

  it('splits on punctuation and paths', () => {
    expect(keywordQuery('use src/geo.ts (not lodash)')).toBe('use src geo ts lodash')
  })

  it('has a fixed lower-case list without duplicates', () => {
    expect(STOP_WORDS.length).toBeGreaterThan(50)
    expect(new Set(STOP_WORDS).size).toBe(STOP_WORDS.length)
    expect(STOP_WORDS.every((w) => w === w.toLowerCase())).toBe(true)
  })
})

describe('probeTask', () => {
  const files = {
    'src/geo.ts': '/** Area of a polygon. */\nexport function polygonArea(p: number[]): number { return 0 }\n',
    'src/index.ts': "export * from './geo'\n",
    'src/noise.ts': Object.entries({ a: 'polygon', b: 'area', c: 'polygon area' })
      .map(([k, d]) => `/** ${d} ${d} */\nexport const noise${k} = 1\n`).join(''),
    'src/other.ts': 'export const unrelatedThing = 1\n',
  }

  it('ranks the helper first and records the top 3 hit names per query', async () => {
    const index = await indexOf(files)
    const [entry] = probeTask(index, task([{ symbol: 'polygonArea', from: 'src/geo.ts' }], 'compute the polygon area'))
    expect(entry).toMatchObject({ task: 't1', symbol: 'polygonArea', kind: 'symbol' })
    expect(entry.prompt.rank).toBe(1)
    expect(entry.keywords.rank).toBe(1)
    expect(entry.prompt.top.map((h) => h.name)[0]).toBe('polygonArea')
    expect(entry.keywords.top.length).toBeLessThanOrEqual(3)
  })

  it('gives null when the helper is not in the top 10', async () => {
    const many: Record<string, string> = { 'src/geo.ts': 'export function target(): void {}\n' }
    for (let i = 0; i < 12; i++) many[`src/f${i}.ts`] = `export const widgetThing${i} = 1\n`
    const index = await indexOf(many)
    const [entry] = probeTask(index, task([{ symbol: 'target', from: 'src/geo.ts' }], 'widget thing'))
    expect(entry.prompt.rank).toBeNull()
    expect(entry.prompt.top).toHaveLength(3)
  })

  it('matches the helper and an alternatives name', async () => {
    const index = await indexOf({ ...files, 'src/alt.ts': 'export function shoelace(): number { return 0 }\n' })
    const [direct, viaAlt] = probeTask(
      index,
      task(
        [{ symbol: 'polygonArea', from: 'src/geo.ts' }, { symbol: 'gone', from: 'src/gone.ts', alternatives: ['shoelace'] }],
        'shoelace',
      ),
    )
    expect(direct.prompt.rank).toBeNull()
    expect(viaAlt.prompt.rank).toBe(1)
  })

  it('matches a package entry by its npm: file and a module entry by its file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-recall-'))
    dirs.push(dir)
    await git(dir, ['init', '-q'])
    mkdirSync(join(dir, 'node_modules', 'curvy'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a', dependencies: { curvy: '1.0.0' } }))
    writeFileSync(join(dir, 'node_modules', 'curvy', 'package.json'), JSON.stringify({ name: 'curvy', version: '1.0.0', types: 'index.d.ts' }))
    writeFileSync(join(dir, 'node_modules', 'curvy', 'index.d.ts'), 'export declare function curvyPoints(): number[]\n')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'draw.ts'), "import { curvyPoints } from 'curvy'\nexport const draw = () => curvyPoints()\n")
    writeFileSync(join(dir, 'src', 'util.ts'), 'export const sparkle = 1\n')
    const index = await updateIndex(dir)
    const [pkg, mod] = probeTask(
      index,
      task([{ symbol: 'curvy', from: 'curvy', kind: 'package' }, { symbol: 'util', from: 'src/util.ts', kind: 'module' }], 'curvy points sparkle'),
    )
    expect(pkg.prompt.rank).toBe(1)
    expect(mod.prompt.rank).toBe(2)
  })

  it('records n/a for a global entry and still lists the top hits', async () => {
    const index = await indexOf(files)
    const [entry] = probeTask(index, task([{ symbol: 'Collator', from: 'Intl', kind: 'global' }], 'polygon area'))
    expect(entry.prompt.rank).toBe('n/a')
    expect(entry.keywords.rank).toBe('n/a')
    expect(entry.prompt.top.length).toBeGreaterThan(0)
  })
})

describe('recallTotals', () => {
  const e = (taskId: string, p: number | null | 'n/a', k: number | null | 'n/a') => ({
    task: taskId, symbol: 's', kind: 'symbol' as const, from: 'f',
    prompt: { rank: p, top: [] }, keywords: { rank: k, top: [] },
  })
  const entries = [e('a', 1, 1), e('b', 4, 12), e('c', null, null), e('d', 'n/a', 'n/a'), e('b', 10, 2)]

  it('counts rank at or below k, skips n/a, and restricts to a task set', () => {
    const all = recallTotals(entries, null)
    expect(all.prompt).toEqual({ n: 4, at1: 1, at5: 2, at10: 3 })
    expect(all.keywords).toEqual({ n: 4, at1: 1, at5: 2, at10: 2 })
    expect(recallTotals(entries, ['b']).prompt).toEqual({ n: 2, at1: 0, at5: 1, at10: 2 })
  })

  it('lists the missed tasks fixed by the brief', () => {
    expect(MISSED_TASKS).toEqual(['excalidraw-002', 'excalidraw-003', 'excalidraw-005', 'excalidraw-007', 'odudu-005'])
  })
})

describe('renderRecall', () => {
  it('prints totals and a row per entry with the top hits', () => {
    const entry = {
      task: 'excalidraw-002', symbol: 'a|b', kind: 'symbol' as const, from: 'f',
      prompt: { rank: 3, top: [{ name: 'x', file: 'f' }] }, keywords: { rank: null, top: [{ name: 'y', file: 'g' }] },
    }
    const md = renderRecall({ tasks: [{ id: 'excalidraw-002', status: 'ok', error: null }], entries: [entry] })
    expect(md).toContain('| all entries | prompt | 1 | 0/1 | 1/1 | 1/1 |')
    expect(md).toContain('| missed entries | keywords | 1 | 0/1 | 0/1 | 0/1 |')
    expect(md).toContain('| excalidraw-002 | a\\|b | symbol | 3 | - | x | y |')
  })

  it('names a task that could not be probed', () => {
    const md = renderRecall({ tasks: [{ id: 't', status: 'failed', error: 'setup broke' }], entries: [] })
    expect(md).toContain('t: failed: setup broke')
  })
})

describe('recallJson', () => {
  it('records the harness commit and dirty flag beside the result and totals', () => {
    const json = recallJson({ tasks: [], entries: [] }, { harnessCommit: 'a'.repeat(40), harnessDirty: true })
    expect(json).toMatchObject({ harnessCommit: 'a'.repeat(40), harnessDirty: true, tasks: [], entries: [], totals: { all: {}, missed: {} } })
  })

  it('reads the state of the harness checkout', async () => {
    const harness = await currentHarness()
    expect(harness.harnessCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(typeof harness.harnessDirty).toBe('boolean')
  })
})
