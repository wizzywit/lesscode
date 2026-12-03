import { describe, expect, it } from 'vitest'
import { EXTRACTOR_VERSION, type SymbolIndex } from './build.ts'
import { searchSymbols } from './search.ts'
import type { ExportedSymbol, FileRecord, SymbolKind } from './types.ts'

const sym = (name: string, extra: Partial<ExportedSymbol> = {}): ExportedSymbol => ({
  name,
  kind: 'function',
  line: 1,
  signature: `${name}()`,
  doc: '',
  uses: [],
  ...extra,
})

const file = (path: string, exports: ExportedSymbol[], extra: Partial<FileRecord> = {}): FileRecord => ({
  path,
  hash: path,
  exports,
  reExports: [],
  imports: [],
  memberUses: [],
  globalUses: [],
  locals: [],
  resolved: {},
  ...extra,
})

const indexOf = (files: FileRecord[], dependencies: SymbolIndex['dependencies'] = {}): SymbolIndex => ({
  version: 1,
  extractorVersion: EXTRACTOR_VERSION,
  root: '/r',
  files: Object.fromEntries(files.map((f) => [f.path, f])),
  dependencies,
})

const dep = (pkg: string, exports: ExportedSymbol[]) => ({ package: pkg, version: '1.0.0', exports, dir: `node_modules/${pkg}`, entries: [] })

describe('searchSymbols', () => {
  it('scores name, doc and signature matches', () => {
    const index = indexOf([
      file('src/geo.ts', [
        sym('polygonArea', { doc: 'Area of a polygon.', signature: 'polygonArea(points: Point[]): number' }),
      ]),
    ])
    const hits = searchSymbols(index, { text: 'polygon area' })
    expect(hits[0]).toMatchObject({ name: 'polygonArea', file: 'src/geo.ts', score: 10, importers: 0 })
  })

  it('searches dependency exports', () => {
    const index = indexOf([], {
      'points-on-curve': dep('points-on-curve', [
        sym('simplify', { signature: 'simplify(points: number[][], tolerance: number): number[][]' }),
      ]),
    })
    expect(searchSymbols(index, { text: 'simplify points' })).toEqual([
      expect.objectContaining({ name: 'simplify', file: 'npm:points-on-curve', line: null, score: 5.5 }),
    ])
  })

  it('dedupes dependency copies by package and name, keyed by the package', () => {
    const index = indexOf([], {
      'packages/a/node_modules/lodash': dep('lodash', [sym('clamp')]),
      lodash: dep('lodash', [sym('clamp')]),
    })
    const hits = searchSymbols(index, { text: 'clamp' })
    expect(hits).toHaveLength(1)
    expect(hits[0].file).toBe('npm:lodash')
  })

  it('counts prefix, doc and signature matches', () => {
    const index = indexOf([
      file('src/n.ts', [sym('nFormatter', { doc: 'Formats 1200 as 1.2k.', signature: 'nFormatter(n: number): string' })]),
    ])
    expect(searchSymbols(index, { text: 'format number compact' })[0].score).toBe(3.5)
  })

  it('also matches the local name of a default export', () => {
    const index = indexOf([file('src/ui.ts', [sym('default', { localName: 'Panel', signature: 'Panel()' })])])
    const hits = searchSymbols(index, { text: 'panel' })
    expect(hits[0]).toMatchObject({ name: 'default', score: 4 })
  })

  it('filters by kind and bounds the limit', () => {
    const kinds: SymbolKind[] = ['hook', 'function', 'hook', 'hook']
    const index = indexOf([file('src/h.ts', kinds.map((kind, i) => sym(`useThing${i}`, { kind })))])
    const hooks = searchSymbols(index, { text: 'thing', kind: 'hook' })
    expect(hooks).toHaveLength(3)
    expect(hooks.every((h) => h.kind === 'hook')).toBe(true)
    expect(searchSymbols(index, { text: 'thing', limit: 2 })).toHaveLength(2)
    const many = indexOf([file('src/m.ts', Array.from({ length: 80 }, (_, i) => sym(`item${i}`)))])
    expect(searchSymbols(many, { text: 'item', limit: 500 })).toHaveLength(50)
    expect(searchSymbols(many, { text: 'item' })).toHaveLength(10)
    expect(searchSymbols(many, { text: 'item', limit: Number.NaN })).toHaveLength(10)
    expect(searchSymbols(many, { text: 'item', limit: Number.POSITIVE_INFINITY })).toHaveLength(10)
  })

  it('ranks a widely imported helper first', () => {
    const importers = Array.from({ length: 5 }, (_, i) =>
      file(`src/u${i}.ts`, [], { imports: [{ specifier: './a', names: [{ imported: 'clamp', local: 'clamp' }], namespace: null, typeOnly: false }], resolved: { './a': 'src/a.ts' } }),
    )
    const index = indexOf([file('src/a.ts', [sym('clamp', { signature: '' })]), file('src/b.ts', [sym('clamp', { signature: '' })]), ...importers])
    const hits = searchSymbols(index, { text: 'clamp' })
    expect(hits.map((h) => h.file)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(hits[0].importers).toBe(5)
    expect(hits[0].score).toBeCloseTo(3.5375, 3)
    expect(hits[1].score).toBe(3)
  })

  it('returns nothing when no token matches', () => {
    const index = indexOf([file('src/a.ts', [sym('clamp')])])
    expect(searchSymbols(index, { text: 'zzz qqq' })).toEqual([])
  })

  it('counts the importing files only, not the file of the helper', () => {
    const index = indexOf([
      file('src/geo.ts', [sym('polygonArea', { uses: [] }), sym('Foo', { uses: ['polygonArea'] })]),
      file('src/b.ts', [], { imports: [{ specifier: './geo', names: [{ imported: 'polygonArea', local: 'polygonArea' }], namespace: null, typeOnly: false }], resolved: { './geo': 'src/geo.ts' } }),
    ])
    expect(searchSymbols(index, { text: 'polygon area' })[0]).toMatchObject({ name: 'polygonArea', importers: 1 })
  })

  it('shows the local name of a default export', () => {
    const index = indexOf([file('src/Foo.tsx', [sym('default', { localName: 'Foo', signature: 'class Foo' }), sym('plain')])])
    const hits = searchSymbols(index, { text: 'foo plain' })
    expect(hits.find((h) => h.name === 'default')?.localName).toBe('Foo')
    expect(hits.find((h) => h.name === 'plain')).not.toHaveProperty('localName')
  })
})
