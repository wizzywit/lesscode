import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type SymbolIndex, updateIndex } from '@lesscode/core'
import { afterEach, describe, expect, it } from 'vitest'
import { git } from './exec.ts'
import { reuseHits } from './metrics.ts'
import { indexedReuse, measureIndexedReuse, packageOf, reuseInputs, reuseMatcher } from './reuse.ts'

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
  await git(dir, ['init', '-q'])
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
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('does not count a local copy of the helper', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/app.ts': 'function polygonArea(p: Point[]) { return 1 }\nexport const run = () => polygonArea([])\n',
    })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('does not count an unrelated import of the same name, which the name proxy counts', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/other.ts': 'export function polygonArea(p: Point[]): number { return 2 }\n',
      'src/app.ts': "import { polygonArea } from './other'\nexport const run = () => polygonArea([])\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts', 'src/other.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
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
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 1, moved: 0 })
  })

  it('does not count a wrap whose new export no other changed file uses', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf({
      ...BASE,
      'src/geo.ts':
        'export function computeArea(p: Point[]): number { return 0 }\n' +
        'export function polygonArea(p: Point[]): number { return computeArea(p) }\n',
    })
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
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
    expect(indexedReuse(base, final, ['src/geo.ts', 'src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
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
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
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
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 1, wrapped: 1, moved: 0 })
  })

  it('counts a platform alternative named on an added line', async () => {
    const base = await indexOf(BASE)
    const final = await indexOf(BASE)
    const platform = [{ symbol: 'sortNames', from: 'src/s.ts', alternatives: ['Intl.Collator'] }]
    expect(indexedReuse(base, final, ['src/app.ts'], platform, 'const c = new Intl.Collator()')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
    expect(indexedReuse(base, final, ['src/app.ts'], platform, 'const c = 1')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })
})

const NODE_MODULES = {
  '.gitignore': 'node_modules/\n',
  'node_modules/points-on-curve/package.json': '{ "name": "points-on-curve", "version": "1.0.0", "types": "index.d.ts" }',
  'node_modules/points-on-curve/index.d.ts': 'export declare function simplify(points: number[][], tolerance: number): number[][]\n',
  'node_modules/qrcode/package.json': '{ "name": "qrcode", "version": "1.5.0", "main": "lib/index.js" }',
  'node_modules/qrcode/lib/index.js': 'exports.toDataURL = () => ""\n',
  'node_modules/@types/qrcode/package.json': '{ "name": "@types/qrcode", "version": "1.5.0", "types": "index.d.ts" }',
  'node_modules/@types/qrcode/index.d.ts': 'export declare function toDataURL(text: string): Promise<string>\n',
}

describe('indexedReuse by kind', () => {
  const curve = [{ symbol: 'points-on-curve', from: 'points-on-curve', kind: 'package' as const }]

  it('counts a package entry when a changed file starts to import the package under any name', async () => {
    const base = await indexOf({ ...BASE, ...NODE_MODULES })
    const final = await indexOf({ ...BASE, ...NODE_MODULES, 'src/app.ts': "import { simplify } from 'points-on-curve'\nexport const run = () => simplify([], 1)\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], curve, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('does not count a package entry for a file that already imported the package', async () => {
    const app = "import { simplify } from 'points-on-curve'\nexport const run = () => simplify([], 1)\n"
    const base = await indexOf({ ...BASE, ...NODE_MODULES, 'src/app.ts': app })
    const final = await indexOf({ ...BASE, ...NODE_MODULES, 'src/app.ts': `${app}export const two = 2\n` })
    expect(indexedReuse(base, final, ['src/app.ts'], curve, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('counts a package whose types come from its @types package', async () => {
    const qr = [{ symbol: 'toDataURL', from: 'qrcode', kind: 'package' as const }]
    const base = await indexOf({ ...BASE, ...NODE_MODULES })
    const final = await indexOf({ ...BASE, ...NODE_MODULES, 'src/app.ts': "import qrcode from 'qrcode'\nexport const run = () => qrcode.toDataURL('x')\n" })
    expect(final.files['src/app.ts']?.resolved.qrcode).toBe('npm:@types/qrcode')
    expect(indexedReuse(base, final, ['src/app.ts'], qr, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('counts a module entry when a changed file starts to import that file under any name', async () => {
    const csv = [{ symbol: '@/lib/csv', from: 'src/csv.ts', kind: 'module' as const }]
    const base = await indexOf(BASE)
    const withCsv = { ...BASE, 'src/csv.ts': 'export function protectCells(rows: string[]) { return rows }\n' }
    const used = await indexOf({ ...withCsv, 'src/app.ts': "import { protectCells } from './csv'\nexport const run = () => protectCells([])\n" })
    expect(indexedReuse(base, used, ['src/csv.ts', 'src/app.ts'], csv, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
    const unused = await indexOf(withCsv)
    expect(indexedReuse(base, unused, ['src/csv.ts'], csv, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('does not count a type-only import of a package or module', async () => {
    const csv = [{ symbol: '@/lib/csv', from: 'src/csv.ts', kind: 'module' as const }]
    const withCsv = { ...BASE, ...NODE_MODULES, 'src/csv.ts': 'export type Row = string[]\nexport const protect = (r: Row) => r\n' }
    const base = await indexOf(withCsv)
    const final = await indexOf({
      ...withCsv,
      'src/app.ts': "import type { Row } from './csv'\nimport type { simplify } from 'points-on-curve'\nexport const run = (r: Row) => r\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts'], [...csv, ...curve], '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('counts a global entry when a changed file starts to use the global path', async () => {
    const collator = [{ symbol: 'Collator', from: 'Intl', kind: 'global' as const }]
    const base = await indexOf(BASE)
    const used = await indexOf({ ...BASE, 'src/app.ts': 'const c = new Intl.Collator()\nexport const run = () => c.compare("a", "b")\n' })
    expect(indexedReuse(base, used, ['src/app.ts'], collator, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
    const shadowed = await indexOf({ ...BASE, 'src/app.ts': 'const Intl = { Collator: class {} }\nexport const run = () => new Intl.Collator()\n' })
    expect(indexedReuse(base, shadowed, ['src/app.ts'], collator, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('keeps counting a global entry\'s alternative named on an added line', async () => {
    const collator = [{ symbol: 'Collator', from: 'Intl', kind: 'global' as const, alternatives: ['localeCompare'] }]
    const base = await indexOf(BASE)
    expect(indexedReuse(base, base, ['src/app.ts'], collator, 'a.localeCompare(b)')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })
})

describe('indexedReuse of a member of a default-exported object', () => {
  const PRISMA = {
    ...BASE,
    'src/prisma.ts': "const getTimestampDiffSQL = (a: string) => a\nexport default { getTimestampDiffSQL }\n",
    'src/other.ts': "const getTimestampDiffSQL = (a: string) => a\nexport default { getTimestampDiffSQL }\n",
    'src/lib.ts': "export { default as prisma } from './prisma'\n",
  }
  const diff = [{ symbol: 'getTimestampDiffSQL', from: 'src/prisma.ts' }]

  it('counts a destructured member of the default import', async () => {
    const base = await indexOf(PRISMA)
    const final = await indexOf({
      ...PRISMA,
      'src/app.ts': "import prisma from './prisma'\nexport const run = () => { const { getTimestampDiffSQL } = prisma; return getTimestampDiffSQL('x') }\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts'], diff, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('counts a member access on the default re-exported through another module', async () => {
    const base = await indexOf(PRISMA)
    const final = await indexOf({ ...PRISMA, 'src/app.ts': "import { prisma } from './lib'\nexport const run = () => prisma.getTimestampDiffSQL('x')\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], diff, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('does not count the same member on the default of another module', async () => {
    const base = await indexOf(PRISMA)
    const final = await indexOf({ ...PRISMA, 'src/app.ts': "import other from './other'\nexport const run = () => other.getTimestampDiffSQL('x')\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], diff, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })
})

describe('indexedReuse of a new use in a file that already imports the helper', () => {
  const USED = { ...BASE, 'src/app.ts': "import { polygonArea } from './index'\nexport const run = () => polygonArea([])\n" }

  it('counts a new exported declaration that uses the helper', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...USED, 'src/app.ts': `${USED['src/app.ts']}export const area = (p: Point[]) => polygonArea(p)\n` })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('counts a new declaration that is not exported', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...USED, 'src/app.ts': `${USED['src/app.ts']}function area(p: Point[]) { return polygonArea(p) }\n` })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('does not count a file whose declarations use the helper as before', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...USED, 'src/app.ts': `${USED['src/app.ts']}export const two = 2\n` })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('does not count a declaration renamed with the same use', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...USED, 'src/app.ts': "import { polygonArea } from './index'\nexport const start = () => polygonArea([])\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('counts the declaration of a default-exported function once, so replacing a local with it is not a new use', async () => {
    const base = await indexOf({ ...USED, 'src/app.ts': "import { polygonArea } from './index'\nfunction helper() { return polygonArea([]) }\nexport const run = () => 1\n" })
    const final = await indexOf({ ...USED, 'src/app.ts': "import { polygonArea } from './index'\nexport default function Page() { return polygonArea([]) }\nexport const run = () => 1\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('counts a new default-exported function that uses the helper', async () => {
    const base = await indexOf({ ...USED, 'src/app.ts': "import { polygonArea } from './index'\nfunction helper() { return polygonArea([]) }\n" })
    const final = await indexOf({
      ...USED,
      'src/app.ts': "import { polygonArea } from './index'\nfunction helper() { return polygonArea([]) }\nexport default function Page() { return polygonArea([]) }\n",
    })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 1, wrapped: 0, moved: 0 })
  })

  it('does not count a new use of another function of the same name', async () => {
    const other = { ...BASE, 'src/other.ts': 'export function polygonArea(p: Point[]): number { return 2 }\n' }
    const app = "import { polygonArea } from './other'\nexport const run = () => polygonArea([])\n"
    const base = await indexOf({ ...other, 'src/app.ts': app })
    const final = await indexOf({ ...other, 'src/app.ts': `${app}export const area = (p: Point[]) => polygonArea(p)\n` })
    expect(indexedReuse(base, final, ['src/app.ts'], expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })
})

describe('indexedReuse of a moved helper', () => {
  const USED = { ...BASE, 'src/app.ts': "import { polygonArea } from './geo'\nexport const run = () => polygonArea([])\n" }
  const { 'src/geo.ts': _geo, ...WITHOUT_GEO } = USED
  const MOVED = {
    ...WITHOUT_GEO,
    'src/index.ts': "export * from './shared/geo'\n",
    'src/shared/geo.ts': 'export function polygonArea(p: Point[]): number { return 0 }\n',
    'src/app.ts': "import { polygonArea } from './shared/geo'\nexport const run = () => polygonArea([])\n",
  }
  const changed = ['src/index.ts', 'src/shared/geo.ts', 'src/app.ts']

  it('counts a helper moved to another file that its importer now imports', async () => {
    const base = await indexOf(USED)
    const final = await indexOf(MOVED)
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 1, wrapped: 0, moved: 1 })
  })

  it('does not count a moved helper of another kind', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...MOVED, 'src/shared/geo.ts': 'export const polygonArea = 0\n', 'src/app.ts': "import { polygonArea } from './shared/geo'\nexport const run = () => polygonArea\n" })
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('does not count a helper that no original importer imports from its new place', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...MOVED, 'src/app.ts': 'export const run = () => 1\n' })
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })

  it('does not count a copy while the helper still exists where it was', async () => {
    const base = await indexOf(USED)
    const final = await indexOf({ ...MOVED, 'src/geo.ts': BASE['src/geo.ts'] })
    expect(indexedReuse(base, final, changed, expected, '')).toEqual({ hits: 0, wrapped: 0, moved: 0 })
  })
})

describe('packageOf', () => {
  it('maps a types package to the package it types', () => {
    expect(packageOf('npm:qrcode')).toBe('qrcode')
    expect(packageOf('npm:@types/qrcode')).toBe('qrcode')
    expect(packageOf('npm:@types/babel__core')).toBe('@babel/core')
    expect(packageOf('npm:@scope/x')).toBe('@scope/x')
    expect(packageOf('src/a.ts')).toBeNull()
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

  it('leaves out declaration files, which the index does not hold', () => {
    const patch = [
      'diff --git a/src/types.d.ts b/src/types.d.ts',
      '--- a/src/types.d.ts',
      '+++ b/src/types.d.ts',
      '@@ -1 +1,2 @@',
      '+export declare const y: number',
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1,2 @@',
      '+const x = 1',
      '',
    ].join('\n')
    expect(reuseInputs(patch)).toEqual({ changed: ['src/app.ts'], addedLines: 'const x = 1' })
  })
})

describe('measureIndexedReuse', () => {
  it('returns a warning instead of throwing when the final index cannot be built', async () => {
    const base = await indexOf(BASE)
    const dir = tempDir()
    const out = await measureIndexedReuse({ baseIndex: base, dir, cacheFile: join(dir, 'cache.json'), patch: '', expected })
    expect(out).toEqual({ hits: null, wrapped: null, moved: null, warning: expect.stringMatching(/^index reuse failed: /) })
  })
})

describe('reuseMatcher', () => {
  it('matches the export, its re-exports and the alternatives, by kind', async () => {
    const index = await indexOf({ ...BASE, 'src/alt.ts': 'export const shoelace = 1\n' })
    const symbol = reuseMatcher(index, { symbol: 'polygonArea', from: 'src/geo.ts', alternatives: ['shoelace'] })!
    expect(symbol({ file: 'src/geo.ts', name: 'polygonArea' })).toBe(true)
    expect(symbol({ file: 'src/index.ts', name: 'polygonArea' })).toBe(true)
    expect(symbol({ file: 'src/alt.ts', name: 'shoelace' })).toBe(true)
    expect(symbol({ file: 'src/app.ts', name: 'run' })).toBe(false)
    const pkg = reuseMatcher(index, { symbol: 'x', from: 'curvy', kind: 'package' })!
    expect(pkg({ file: 'npm:curvy', name: 'any' })).toBe(true)
    expect(pkg({ file: 'npm:@types/curvy', name: 'any' })).toBe(true)
    expect(pkg({ file: 'npm:other', name: 'any' })).toBe(false)
    const mod = reuseMatcher(index, { symbol: 'x', from: 'src/app.ts', kind: 'module' })!
    expect(mod({ file: 'src/app.ts', name: 'run' })).toBe(true)
    expect(reuseMatcher(index, { symbol: 'Collator', from: 'Intl', kind: 'global' })).toBeNull()
  })

  it('accepts the alternatives of a package or module entry, as the reuse metric counts them', async () => {
    const index = await indexOf({ ...BASE, 'src/alt.ts': 'export const shoelace = 1\n' })
    const pkg = reuseMatcher(index, { symbol: 'x', from: 'curvy', kind: 'package', alternatives: ['shoelace'] })!
    expect(pkg({ file: 'src/alt.ts', name: 'shoelace' })).toBe(true)
    expect(pkg({ file: 'npm:curvy', name: 'any' })).toBe(true)
    expect(pkg({ file: 'src/app.ts', name: 'run' })).toBe(false)
    const mod = reuseMatcher(index, { symbol: 'x', from: 'src/app.ts', kind: 'module', alternatives: ['shoelace'] })!
    expect(mod({ file: 'src/alt.ts', name: 'shoelace' })).toBe(true)
    expect(mod({ file: 'src/geo.ts', name: 'polygonArea' })).toBe(false)
  })

  it('agrees with indexedReuse on an alternative of a package entry', async () => {
    const files = { ...BASE, 'src/alt.ts': 'export const shoelace = 1\n' }
    const entry = { symbol: 'x', from: 'curvy', kind: 'package' as const, alternatives: ['shoelace'] }
    const base = await indexOf(files)
    const final = await indexOf({ ...files, 'src/app.ts': "import { shoelace } from './alt'\nexport const run = () => shoelace\n" })
    expect(indexedReuse(base, final, ['src/app.ts'], [entry], '').hits).toBe(1)
    expect(reuseMatcher(final, entry)!({ file: 'src/alt.ts', name: 'shoelace' })).toBe(true)
  })
})
