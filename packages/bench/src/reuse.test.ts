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
