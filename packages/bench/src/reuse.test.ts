import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type SymbolIndex, updateIndex } from '@lesscode/core'
import { afterEach, describe, expect, it } from 'vitest'
import { reuseHits } from './metrics.ts'
import { indexedReuse, measureIndexedReuse, reuseInputs } from './reuse.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-reuse-'))
  dirs.push(dir)
  return dir
}

async function indexOf(files: Record<string, string>): Promise<SymbolIndex> {
  const dir = tempDir()
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return updateIndex(dir, { dependencies: false })
}

const BASE = {
  'src/geo.ts': 'export function polygonArea(p: Point[]): number { return 0 }\n',
  'src/index.ts': "export * from './geo'\n",
  'src/app.ts': 'export const run = () => 1\n',
}
const expected = [{ symbol: 'polygonArea', from: 'src/geo.ts' }]

describe('indexedReuse', () => {
  it('counts an import through a barrel', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/app.ts': "import { polygonArea } from './index'\nexport const run = () => polygonArea([])\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 0 })
  })

  it('does not count a local copy of the helper', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/app.ts': 'function polygonArea(p: Point[]) { return 1 }\nexport const run = () => polygonArea([])\n',
    })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0 })
  })

  it('does not count an unrelated import of the same name, which the name proxy counts', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/other.ts': 'export function polygonArea(p: Point[]): number { return 2 }\n',
      'src/app.ts': "import { polygonArea } from './other'\nexport const run = () => polygonArea([])\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts', 'src/other.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0 })
    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1,2 @@',
      "+import { polygonArea } from './other'",
      '',
    ].join('\n')
    expect(reuseHits(patch, expected)).toBe(1)
  })

  it('counts extract-and-wrap as a wrapped hit', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/geo.ts':
        'export function computeArea(p: Point[]): number { return 0 }\n' +
        'export function polygonArea(p: Point[]): number { return computeArea(p) }\n',
      'src/app.ts': "import { computeArea } from './geo'\nexport const run = () => computeArea([])\n",
    })
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 1 })
  })

  it('does not count a wrap whose new export no other changed file uses', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/geo.ts':
        'export function computeArea(p: Point[]): number { return 0 }\n' +
        'export function polygonArea(p: Point[]): number { return computeArea(p) }\n',
    })
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0 })
  })

  it('does not count a wrap around an export that already existed', async () => {
    const geo =
      'export function computeArea(p: Point[]): number { return 0 }\n' +
      'export function polygonArea(p: Point[]): number { return 0 }\n'
    const base = await indexOf({ ...BASE, 'src/geo.ts': geo })
    const final = await indexOf({
      ...BASE,
      'src/geo.ts':
        'export function computeArea(p: Point[]): number { return 0 }\n' +
        'export function polygonArea(p: Point[]): number { return computeArea(p) }\n',
      'src/app.ts': "import { computeArea } from './geo'\nexport const run = () => computeArea([])\n",
    })
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0 })
  })

  it('resolves a wrapped import through the module it comes from, not by name', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/impl.ts': 'export function computeArea(p: Point[]): number { return 0 }\n',
      'src/fake.ts': 'export function computeArea(p: Point[]): number { return 1 }\n',
      'src/geo.ts': "import { computeArea } from './impl'\nexport function polygonArea(p: Point[]): number { return computeArea(p) }\n",
      'src/app.ts': "import { computeArea } from './fake'\nexport const run = () => computeArea([])\n",
    })
    const changed = ['src/geo.ts', 'src/impl.ts', 'src/fake.ts', 'src/app.ts']
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 0, wrapped: 0 })
  })

  it('counts a wrap around a namespace import member', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/impl.ts': 'export function computeArea(p: Point[]): number { return 0 }\n',
      'src/geo.ts': "import * as impl from './impl'\nexport function polygonArea(p: Point[]): number { return impl.computeArea(p) }\n",
      'src/app.ts': "import { computeArea } from './impl'\nexport const run = () => computeArea([])\n",
    })
    const changed = ['src/geo.ts', 'src/impl.ts', 'src/app.ts']
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 1, wrapped: 1 })
  })

  it('counts a platform alternative named on an added line', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf(BASE)
    const platform = [{ symbol: 'sortNames', from: 'src/s.ts', alternatives: ['Intl.Collator'] }]
    expect(indexedReuse(base, final, ['src/app.ts'], platform, 'const c = new Intl.Collator()')).toEqual({ hits: 1, wrapped: 0 })
    expect(indexedReuse(base, final, ['src/app.ts'], platform, 'const c = 1')).toEqual({ hits: 0, wrapped: 0 })
  })
})

describe('reuseInputs', () => {
  it('keeps the added lines of source code files only', () => {
    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1,2 @@',
      "+import { x } from './x'",
      'diff --git a/src/app.test.ts b/src/app.test.ts',
      '--- a/src/app.test.ts',
      '+++ b/src/app.test.ts',
      '@@ -1 +1,2 @@',
      '+test()',
      'diff --git a/docs/a.md b/docs/a.md',
      '--- a/docs/a.md',
      '+++ b/docs/a.md',
      '@@ -1 +1,2 @@',
      '+text',
      '',
    ].join('\n')
    expect(reuseInputs(patch)).toEqual({ changed: ['src/app.ts'], addedLines: "import { x } from './x'" })
  })
})

describe('measureIndexedReuse', () => {
  it('returns a warning instead of throwing when the final index cannot be built', async () => {
    const base = await indexOf(BASE)
    const dir = tempDir()
    const out = await measureIndexedReuse({ baseIndex: base, dir, cacheFile: join(dir, 'cache.json'), patch: '', expected })
    expect(out).toEqual({ hits: null, wrapped: null, warning: expect.stringMatching(/^index reuse failed: /) })
  })
})
