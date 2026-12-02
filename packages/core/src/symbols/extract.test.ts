import { describe, expect, it } from 'vitest'
import { extractFile } from './extract.ts'

const one = (path: string, text: string) => extractFile(path, text).exports

describe('extractFile exports', () => {
  it('extracts a function with parameter list, return type and uses', () => {
    expect(
      one('a.ts', 'export function polygonArea(points: Point[]): number { return shoelace(points) }'),
    ).toEqual([
      { name: 'polygonArea', kind: 'function', line: 1, signature: 'polygonArea(points: Point[]): number', doc: '', uses: ['shoelace'] },
    ])
  })

  it('excludes parameters, locals and property names from uses', () => {
    expect(one('a.ts', 'export function f(a: number) { const b = a + helper(a); return b.length }')[0]?.uses).toEqual(['helper'])
  })

  it('excludes object-literal keys but keeps shorthand values', () => {
    expect(one('a.ts', 'export const o = () => ({ key: val, short })')[0]?.uses).toEqual(['short', 'val'])
  })

  it('reads the doc comment and treats an arrow const as a function', () => {
    expect(one('a.ts', '/** Formats 1200 as 1.2k. */ export const nFormatter = (n: number) => String(n)')).toEqual([
      { name: 'nFormatter', kind: 'function', line: 1, signature: 'nFormatter(n: number)', doc: 'Formats 1200 as 1.2k.', uses: ['String'] },
    ])
  })

  it('classifies hooks and components', () => {
    expect(one('a.ts', 'export const useFrames = () => 1')[0]?.kind).toBe('hook')
    expect(one('x.tsx', 'export function Panel() { return <div/> }')[0]?.kind).toBe('component')
    expect(one('x.ts', 'export function Panel() { return 1 }')[0]?.kind).toBe('function')
  })

  it('handles default exports', () => {
    expect(one('a.ts', 'export default function () {}')).toEqual([
      { name: 'default', kind: 'function', line: 1, signature: 'default()', doc: '', uses: [] },
    ])
    expect(one('a.ts', 'const x = 1; export { x as default }')).toEqual([
      { name: 'default', kind: 'const', line: 1, signature: 'const x', doc: '', uses: [] },
    ])
  })

  it('resolves export = to the local declaration', () => {
    expect(one('a.ts', 'function build(): void {}\nexport = build')).toEqual([
      { name: 'default', kind: 'function', line: 1, signature: 'build(): void', doc: '', uses: [] },
    ])
  })

  it('reads declarations from .d.ts text', () => {
    expect(one('x.d.ts', 'export declare function simplify(points: Point[], tolerance: number): Point[];')).toEqual([
      { name: 'simplify', kind: 'function', line: 1, signature: 'simplify(points: Point[], tolerance: number): Point[]', doc: '', uses: [] },
    ])
  })

  it('extracts classes, types, interfaces, enums, namespaces', () => {
    const r = one(
      'a.ts',
      [
        'export class A<T> extends B implements C { m() {} }',
        'export type P = { x: number }',
        'export interface I { y: string }',
        'export enum E { a }',
        'export namespace N { export const z = 1 }',
      ].join('\n'),
    )
    expect(r.map((s) => [s.name, s.kind, s.line, s.signature])).toEqual([
      ['A', 'class', 1, 'class A<T> extends B implements C'],
      ['P', 'type', 2, 'type P'],
      ['I', 'interface', 3, 'interface I'],
      ['E', 'enum', 4, 'enum E'],
      ['N', 'namespace', 5, 'namespace N'],
    ])
  })

  it('truncates long signatures to 200 characters', () => {
    const r = one('a.ts', `export const x: ${'A | '.repeat(100)}B = 1`)
    expect(r[0]?.signature.length).toBe(200)
  })

  it('uses first paragraph of doc only', () => {
    expect(one('a.ts', '/**\n * First\n * line.\n *\n * Second.\n */\nexport const k = 1')[0]?.doc).toBe('First line.')
  })
})

describe('extractFile re-exports', () => {
  it('covers the four forms', () => {
    expect(extractFile('a.ts', "export * from './a'").reExports).toEqual([{ specifier: './a', names: '*', typeOnly: false }])
    expect(extractFile('a.ts', "export { a as b } from './c'").reExports).toEqual([
      { specifier: './c', names: [{ imported: 'a', exported: 'b' }], typeOnly: false },
    ])
    expect(extractFile('a.ts', "export type { T } from './t'").reExports).toEqual([
      { specifier: './t', names: [{ imported: 'T', exported: 'T' }], typeOnly: true },
    ])
    expect(extractFile('a.ts', "export * as ns from './n'").reExports).toEqual([
      { specifier: './n', names: [{ imported: '*', exported: 'ns' }], typeOnly: false },
    ])
  })
})

describe('extractFile imports', () => {
  it('records default, named, inline type, namespace and type-only imports', () => {
    expect(extractFile('a.ts', "import def, { a as b, type T } from 'm'").imports).toEqual([
      {
        specifier: 'm',
        names: [
          { imported: 'default', local: 'def' },
          { imported: 'a', local: 'b' },
          { imported: 'T', local: 'T' },
        ],
        namespace: null,
        typeOnly: false,
      },
    ])
    expect(extractFile('a.ts', "import * as ns from 'n'").imports).toEqual([
      { specifier: 'n', names: [], namespace: 'ns', typeOnly: false },
    ])
    expect(extractFile('a.ts', "import type { P } from 'p'").imports[0]?.typeOnly).toBe(true)
  })
})

describe('extractFile memberUses', () => {
  it('records namespace and named member access', () => {
    expect(extractFile('a.ts', "import * as geo from './geo'; geo.polygonArea(p)").memberUses).toEqual(['geo.polygonArea'])
    expect(extractFile('a.ts', "import { geo } from './b'; geo.polygonArea(p)").memberUses).toEqual(['geo.polygonArea'])
  })

  it('ignores non-import receivers', () => {
    expect(extractFile('a.ts', "import { g } from './b'; other.x(); g.y.z()").memberUses).toEqual(['g.y'])
  })
})

describe('extractFile resilience', () => {
  it('survives a syntax error', () => {
    const r = extractFile('a.ts', 'export function ok() {}\nexport function (')
    expect(r.exports.map((s) => s.name)).toContain('ok')
  })
})
