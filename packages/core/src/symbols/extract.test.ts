import { describe, expect, it } from 'vitest'
import { extractFile, topLevelDeclarations } from './extract.ts'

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
      { name: 'default', localName: 'x', kind: 'const', line: 1, signature: 'const x', doc: '', uses: [] },
    ])
  })

  it('resolves export = to the local declaration', () => {
    expect(one('a.ts', 'function build(): void {}\nexport = build')).toEqual([
      { name: 'default', localName: 'build', kind: 'function', line: 1, signature: 'build(): void', doc: '', uses: [] },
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

describe('extractFile destructured and global member uses', () => {
  it('records members destructured from an import as member uses', () => {
    const text = "import prisma from '@/lib/prisma'; export function q() { const { getTimestampDiffSQL, rawQuery: raw, ...rest } = prisma }"
    expect(extractFile('a.ts', text).memberUses).toEqual(['prisma.getTimestampDiffSQL', 'prisma.rawQuery'])
  })

  it('records member paths of identifiers that nothing in the file declares or imports', () => {
    const text = [
      "import { g } from './g'",
      'const local = { a: 1 }',
      'function f(param: { b: number }) { return param.b + local.a + g.c }',
      'const c = new Intl.Collator()',
      'const { DateTimeFormat } = Intl',
      'const n = Math.max(1, 2)',
    ].join('\n')
    const r = extractFile('a.ts', text)
    expect(r.globalUses).toEqual(['Intl.Collator', 'Intl.DateTimeFormat', 'Math.max'])
    expect(r.memberUses).toEqual(['g.c'])
  })
})

describe('extractFile locals', () => {
  it('records the uses of top-level declarations that are not exported', () => {
    const text = [
      "import { splitPage } from './page'",
      'const collator = new Intl.Collator()',
      'function helper(rows: number[]) { return splitPage(rows, 2) }',
      'export function list() { return helper([]) }',
      'const hidden = 1',
      'export { hidden as shown }',
    ].join('\n')
    expect(extractFile('a.ts', text).locals).toEqual([
      { name: 'collator', uses: ['Intl'] },
      { name: 'helper', uses: ['splitPage'] },
    ])
  })
})

describe('extractFile resilience', () => {
  it('survives a syntax error', () => {
    const r = extractFile('a.ts', 'export function ok() {}\nexport function (')
    expect(r.exports.map((s) => s.name)).toContain('ok')
  })
})

describe('extractFile local names', () => {
  it('keeps the local name of a default-exported declaration', () => {
    expect(one('a.ts', 'export default function Panel(a: number) {}')).toEqual([
      { name: 'default', localName: 'Panel', kind: 'function', line: 1, signature: 'Panel(a: number)', doc: '', uses: [] },
    ])
  })

  it('keeps the local name of a renamed export', () => {
    expect(one('a.ts', 'const x = 1; export { x as y }')).toEqual([
      { name: 'y', localName: 'x', kind: 'const', line: 1, signature: 'const x', doc: '', uses: [] },
    ])
  })

  it('sets no localName when the names agree', () => {
    expect(one('a.ts', 'const x = 1; export { x }')[0]).not.toHaveProperty('localName')
  })
})

describe('extractFile type signatures', () => {
  it('keeps type parameters and heritage', () => {
    expect(one('a.ts', 'export interface I<T> extends J<T> { y: string }')[0]?.signature).toBe('interface I<T> extends J<T>')
    expect(one('a.ts', 'export type P<T> = { x: T }')[0]?.signature).toBe('type P<T>')
  })
})

describe('extractFile exports of imported bindings', () => {
  it('re-exports a named import', () => {
    const r = extractFile('a.ts', "import { a } from 'x'; export { a }")
    expect(r.exports).toEqual([])
    expect(r.reExports).toEqual([{ specifier: 'x', names: [{ imported: 'a', exported: 'a' }], typeOnly: false }])
  })

  it('re-exports a renamed import under a new name', () => {
    expect(extractFile('a.ts', "import { a as b } from 'x'; export { b as c }").reExports).toEqual([
      { specifier: 'x', names: [{ imported: 'a', exported: 'c' }], typeOnly: false },
    ])
  })

  it('re-exports a default import as default', () => {
    const r = extractFile('a.ts', "import X from 'x'; export default X")
    expect(r.exports).toEqual([])
    expect(r.reExports).toEqual([{ specifier: 'x', names: [{ imported: 'default', exported: 'default' }], typeOnly: false }])
  })

  it('re-exports a namespace import', () => {
    expect(extractFile('a.ts', "import * as ns from 'x'; export { ns }").reExports).toEqual([
      { specifier: 'x', names: [{ imported: '*', exported: 'ns' }], typeOnly: false },
    ])
  })

  it('re-exports an import-equals require', () => {
    const r = extractFile('a.ts', "import X = require('x'); export = X")
    expect(r.exports).toEqual([])
    expect(r.reExports).toEqual([{ specifier: 'x', names: [{ imported: 'default', exported: 'default' }], typeOnly: false }])
    expect(r.imports).toEqual([{ specifier: 'x', names: [{ imported: 'default', local: 'X' }], namespace: null, typeOnly: false }])
  })

  it('keeps type-only on the re-export', () => {
    expect(extractFile('a.ts', "import type { T } from 'x'; export { T }").reExports[0]?.typeOnly).toBe(true)
  })

  it('finds the import when it follows the export', () => {
    expect(extractFile('a.ts', "export { a }; import { a } from 'x'").reExports).toHaveLength(1)
  })
})

describe('extractFile require and dynamic import', () => {
  it('records literal specifiers once and ignores non-literal arguments', () => {
    const r = extractFile('a.js', "const a = require('lit'); const b = require('lit'); const m = () => import('lazy'); require(v); import(w)")
    expect(r.imports).toEqual([
      { specifier: 'lit', names: [], namespace: null, typeOnly: false },
      { specifier: 'lazy', names: [], namespace: null, typeOnly: false },
    ])
  })

  it('records side-effect imports', () => {
    expect(extractFile('a.ts', "import './x'").imports).toEqual([{ specifier: './x', names: [], namespace: null, typeOnly: false }])
  })
})

describe('extractFile default expressions and unwrapping', () => {
  it('handles export default of a value and of an arrow', () => {
    expect(one('a.ts', 'export default 42')).toEqual([
      { name: 'default', kind: 'const', line: 1, signature: 'default', doc: '', uses: [] },
    ])
    expect(one('a.ts', 'export default () => helper()')).toEqual([
      { name: 'default', kind: 'function', line: 1, signature: 'default()', doc: '', uses: ['helper'] },
    ])
  })

  it('sees through as, satisfies and parentheses', () => {
    expect(one('a.ts', 'export const f = ((n: number) => g(n)) satisfies Fn')).toEqual([
      { name: 'f', kind: 'function', line: 1, signature: 'f(n: number)', doc: '', uses: ['g'] },
    ])
    expect(one('a.ts', 'export default (() => 1) as Fn')[0]?.kind).toBe('function')
  })

  it('writes let and var in signatures', () => {
    expect(one('a.ts', 'export let a = 1').map((s) => s.signature)).toEqual(['let a'])
    expect(one('a.ts', 'export var b: number = 2').map((s) => s.signature)).toEqual(['var b: number'])
  })

  it('exports each name of a destructuring declaration', () => {
    expect(one('a.ts', 'export const { a, b: c } = obj')).toEqual([
      { name: 'a', kind: 'const', line: 1, signature: 'const a', doc: '', uses: ['obj'] },
      { name: 'c', kind: 'const', line: 1, signature: 'const c', doc: '', uses: ['obj'] },
    ])
  })
})

describe('extractFile uses', () => {
  it('counts JSX component tags, not intrinsic tags or attribute names', () => {
    expect(one('x.tsx', 'export function P() { return <Card title={x} className="c"><Inner/><div/></Card> }')[0]?.uses).toEqual(['Card', 'Inner', 'x'])
  })

  it('skips binding property names and labels', () => {
    expect(one('a.ts', 'export function f(o: O) { const { k: v } = o; outer: for (;;) { break outer } return v }')[0]?.uses).toEqual([])
  })

  it('covers class members and heritage but not constructor parameter types', () => {
    expect(
      one('a.ts', 'export class A extends Base { constructor(private readonly s: Svc) { super() } m() { return helper() } }')[0]?.uses,
    ).toEqual(['Base', 'helper'])
  })

  it('covers enum initializers and namespace bodies', () => {
    expect(one('a.ts', 'export enum E { a = init() }')[0]?.uses).toEqual(['init'])
    expect(one('a.ts', 'export namespace N { export const z = make() }')[0]?.uses).toEqual(['make'])
  })
})

describe('extractFile memberUses forms', () => {
  it('sees qualified type names and string element access', () => {
    expect(extractFile('a.ts', "import * as g from './g'; export const p: g.Point = g['z']").memberUses).toEqual(['g.Point', 'g.z'])
  })
})

describe('extractFile export = expressions', () => {
  it('records a non-identifier export = as default', () => {
    expect(one('a.ts', 'export = { a: 1 }')).toEqual([
      { name: 'default', kind: 'const', line: 1, signature: 'default', doc: '', uses: [] },
    ])
    expect(one('a.ts', 'export = function () {}')).toEqual([
      { name: 'default', kind: 'function', line: 1, signature: 'default()', doc: '', uses: [] },
    ])
  })
})

describe('topLevelDeclarations', () => {
  const list = (text: string) => topLevelDeclarations('a.ts', text).map((d) => `${d.name}${d.fn ? '()' : ''}`)

  it('lists every named top-level declaration, with the function node of function values', () => {
    expect(
      list('export function f() {}\nconst g = (a: A) => a\nlet h = function () {} as H\nconst n = 1\nclass C {}\ninterface I {}\ntype T = 1\nenum E {}\nnamespace N {}\nconst { p, q: [r] } = o'),
    ).toEqual(['f()', 'g()', 'h()', 'n', 'C', 'I', 'T', 'E', 'N', 'p', 'r'])
  })

  it('leaves out nested declarations and an unnamed default export, and names a named default export by its own name', () => {
    expect(list('function outer() { function inner() {} }\nexport default function () {}')).toEqual(['outer()'])
    expect(list('export default function named() {}')).toEqual(['named()'])
  })

  it('gives one function for an overloaded name and none for declare function', () => {
    expect(list('function p(a: string): X\nfunction p(a: number): X\nfunction p(a: any): X { throw 1 }\ndeclare function d(a: A): void')).toEqual([
      'p',
      'p',
      'p()',
      'd',
    ])
  })
})

describe('extractFile locals', () => {
  it('does not list a default-exported named declaration as a local', () => {
    const r = extractFile('a.ts', 'import { h } from "./h"\nexport default function Foo() { return h() }\nfunction helper() { return h() }\n')
    expect(r.exports.map((e) => e.localName ?? e.name)).toEqual(['Foo'])
    expect(r.locals).toEqual([{ name: 'helper', uses: ['h'] }])
  })

  it('does not list a default-exported class or a default-exported local as a local', () => {
    expect(extractFile('a.ts', 'export default class Box {}\n').locals).toEqual([])
    expect(extractFile('a.ts', 'const x = 1\nexport default x\n').locals).toEqual([])
  })
})
