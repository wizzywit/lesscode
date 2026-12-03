import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { type SymbolIndex, updateIndex } from '@lesscode/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { git } from './exec.ts'
import {
  declarations, declJson, declTaskTotals, declTotals, newDeclarations, probeDeclarations, renderDeclRecall, revertPatch, type DeclRun,
} from './recall-decl.ts'
import type { BenchTask } from './task.ts'

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const task = (expectedReuse: BenchTask['expectedReuse'], extra: Partial<BenchTask> = {}): BenchTask => ({
  id: 't1', repo: 'x', commit: 'a'.repeat(40), prompt: 'p', test: 'true', expectedReuse, timeoutMinutes: 1, ...extra,
})

async function repo(files: Record<string, string>): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'bench-decl-'))
  dirs.push(dir)
  await git(dir, ['init', '-q'])
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

/** The `git diff --no-renames` patch that turns the repo's files into `after`. */
async function patchOf(dir: string, after: Record<string, string>): Promise<string> {
  const run = (...args: string[]) => git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  await run('add', '-A')
  await run('commit', '-q', '-m', 'base')
  for (const [path, text] of Object.entries(after)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  await run('add', '-A')
  const patch = await run('diff', '--cached', '--no-renames')
  await run('reset', '-q', '--hard', 'HEAD')
  await run('clean', '-fdq')
  return patch
}

const applied = async (dir: string, patch: string): Promise<void> => {
  const file = join(dir, '..', `${basename(dir)}.patch`)
  writeFileSync(file, patch)
  try {
    await git(dir, ['apply', file])
  } finally {
    rmSync(file, { force: true })
  }
}

const GEO = 'export interface Point { x: number; y: number }\nexport function polygonArea(points: Point[]): number { return 0 }\n'

describe('declarations', () => {
  const sig = (text: string, path = 'a.ts') => declarations(path, text).map((d) => `${d.name}: ${d.query}`)

  it('puts the name, the parameter names and the annotation type names in the query', () => {
    expect(sig('export function areaOfPolygon(points: Point[], scale: Scaling): number { return 0 }')).toEqual([
      'areaOfPolygon: areaOfPolygon points scale Point Scaling',
    ])
  })

  it('takes the identifiers of generics, qualified and return types, and drops keywords and duplicates', () => {
    expect(sig('function pick<T extends Key>(items: Map<string, T[]>, k: ns.Id): Promise<Result<T>> { throw 1 }')).toEqual([
      'pick: pick items k T Key Map ns Id Promise Result',
    ])
  })

  it('gives the property names of destructured parameters', () => {
    expect(sig('const f = ({ a, b: { c }, ...rest }: Opts, [first, second]: Pair) => 1')).toEqual([
      'f: f a c rest first second Opts Pair',
    ])
  })

  it('counts function declarations and top-level const or let with a function value, exported or not, and nothing else', () => {
    const text = [
      'export function one(a: A) {}',
      'const two = (b: B) => b',
      'export let three = function (c: C) {}',
      'const four = 4',
      'const five = ((d: D) => d) as Handler',
      'class K { method(m: M) {} }',
      'function outer() { function inner(i: I) {} const arrow = () => 1 }',
      'export default function () {}',
    ].join('\n')
    expect(declarations('a.ts', text).map((d) => d.name)).toEqual(['one', 'two', 'three', 'five', 'outer'])
  })

  it('counts an overloaded function once, and skips declare function and overload signatures', () => {
    const text = 'function p(a: string): X\nfunction p(a: number): X\nfunction p(a: string | number): X { throw 1 }\ndeclare function d(a: A): void'
    expect(sig(text)).toEqual(['p: p a X'])
  })

  it('names a named default export by its own name', () => {
    expect(sig('export default function named(a: A) {}')).toEqual(['named: named a A'])
  })

  it('reads tsx and js files', () => {
    expect(declarations('a.tsx', 'const View = ({ title }: Props) => <h1>{title}</h1>').map((d) => d.name)).toEqual(['View'])
    expect(declarations('a.js', 'export function plain(x) { return x }').map((d) => d.name)).toEqual(['plain'])
  })
})

describe('newDeclarations', () => {
  it('leaves out names that were top-level declarations of the file before, edited or not', () => {
    const before = 'export function kept(a: A) {}\nexport class Widget {}\nconst helper = 1\n'
    const after = 'export function kept(a: A, b: B) {}\nfunction Widget() {}\nfunction helper() {}\nfunction fresh() {}\n'
    expect(newDeclarations('a.ts', before, after).map((d) => d.name)).toEqual(['fresh'])
  })

  it('counts every declaration of a new file', () => {
    expect(newDeclarations('a.ts', null, 'function one() {}\nconst two = () => 2\n').map((d) => d.name)).toEqual(['one', 'two'])
  })
})

describe('probeDeclarations', () => {
  const entry = [{ symbol: 'polygonArea', from: 'src/geo.ts' }]
  const base = { 'src/geo.ts': GEO, 'src/other.ts': 'export const unrelatedThing = 1\n' }
  const indexed = async (dir: string): Promise<SymbolIndex> => updateIndex(dir, { dependencies: false })

  it('finds the helper with the signature query of a duplicating new function, and shows it in the top hits', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, {
      'src/area.ts': "import type { Point } from './geo'\nexport function areaOfPolygon(points: Point[]): number { return 1 }\n",
    })
    const { declarations: decls, entries } = await probeDeclarations(await indexed(dir), task(entry), dir, patch)
    expect(decls.map((d) => d.name)).toEqual(['areaOfPolygon'])
    expect(entries).toHaveLength(1)
    expect(entries[0].signature.rank).not.toBeNull()
    expect(entries[0].signature.by).toBe('areaOfPolygon')
    expect(entries[0].signature.top.map((h) => h.name)).toContain('polygonArea')
  })

  it('gives rank null for a new declaration unrelated to the helper', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, { 'src/z.ts': 'export function zzzQqq(w: Www): void {}\n' })
    const { entries } = await probeDeclarations(await indexed(dir), task(entry), dir, patch)
    expect(entries[0]).toMatchObject({ symbol: 'polygonArea', name: { rank: null, by: null }, signature: { rank: null, by: null } })
  })

  it('does not count a declaration the patch only edits, and leaves the workspace unchanged', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, { 'src/geo.ts': GEO.replace('return 0', 'return 2') })
    const { declarations: decls, entries } = await probeDeclarations(await indexed(dir), task(entry), dir, patch)
    expect(decls).toEqual([])
    expect(entries[0].signature).toEqual({ rank: null, by: null, top: [] })
    expect(await git(dir, ['status', '--porcelain'])).toBe('')
  })

  it('counts a non-exported top-level arrow const', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, { 'src/z.ts': 'const polygonAreaLocal = (points: Point[]) => 1\n' })
    const { declarations: decls, entries } = await probeDeclarations(await indexed(dir), task(entry), dir, patch)
    expect(decls.map((d) => d.name)).toEqual(['polygonAreaLocal'])
    expect(entries[0].name.rank).toBe(1)
  })

  it('leaves out test files and held-out files', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, {
      'src/area.test.ts': 'function inTest() {}\n',
      'src/__tests__/x.ts': 'function inTestDir() {}\n',
      'src/held.ts': 'function inHeld() {}\n',
      'README.md': 'function inDocs() {}\n',
      'src/real.ts': 'function real() {}\n',
    })
    const { declarations: decls } = await probeDeclarations(await indexed(dir), task(entry, { heldOut: ['src/held.ts'] }), dir, patch)
    expect(decls.map((d) => d.name)).toEqual(['real'])
  })

  it('records a global entry as n/a', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, { 'src/z.ts': 'function f() {}\n' })
    const { entries } = await probeDeclarations(await indexed(dir), task([{ symbol: 'Collator', from: 'Intl', kind: 'global' }]), dir, patch)
    expect(entries[0].signature.rank).toBe('n/a')
  })

  it('takes the best rank over the declarations and names the one that gave it', async () => {
    const dir = await repo(base)
    const patch = await patchOf(dir, {
      'src/z.ts': 'function zzzQqq() {}\nfunction polygonAreaCopy(p: Point[]) {}\n',
    })
    const { declarations: decls, entries } = await probeDeclarations(await indexed(dir), task(entry), dir, patch)
    expect(decls.map((d) => d.name)).toEqual(['zzzQqq', 'polygonAreaCopy'])
    expect(entries[0].name.by).toBe('polygonAreaCopy')
    expect(decls[1].nameTop.length).toBeGreaterThan(0)
  })
})

describe('revertPatch', () => {
  it('reverses an applied patch', async () => {
    const dir = await repo({ 'a.ts': 'export const a = 1\n' })
    const patch = await patchOf(dir, { 'a.ts': 'export const a = 2\n' })
    await applied(dir, patch)
    await revertPatch(dir, patch)
    expect(await git(dir, ['status', '--porcelain'])).toBe('')
  })

  it('resets the workspace to its commit when the reverse does not apply, and rethrows', async () => {
    const dir = await repo({ 'a.ts': 'export const a = 1\n' })
    const patch = await patchOf(dir, { 'a.ts': 'export const a = 2\n', 'new.ts': 'export const n = 1\n' })
    await applied(dir, patch)
    writeFileSync(join(dir, 'a.ts'), 'export const a = 3\n')
    await expect(revertPatch(dir, patch)).rejects.toThrow()
    expect(await git(dir, ['status', '--porcelain'])).toBe('')
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('export const a = 1\n')
  })
})

describe('totals and report', () => {
  const q = (rank: number | null, by: string | null = rank === null ? null : 'f') => ({ rank, by, top: [] })
  const run = (taskId: string, round: string, name: number | null, signature: number | null, status: DeclRun['status'] = 'ok'): DeclRun => ({
    task: taskId, round, variant: 'baseline', status, error: null,
    declarations: [{ name: 'f', file: 'a.ts', query: 'f', nameTop: [], signatureTop: [] }],
    entries: status === 'ok' ? [{ task: taskId, symbol: 's', from: 'a.ts', kind: 'symbol', name: q(name), signature: q(signature) }] : [],
  })
  const runs = [run('t1', 'r1', null, 4), run('t1', 'r2', 1, null), run('t2', 'r1', null, null), run('t2', 'r2', 3, 3, 'no patch')]

  it('counts recall over the run x entry pairs of runs with a patch', () => {
    expect(declTotals(runs, null)).toEqual({
      name: { n: 3, at1: 1, at5: 1, at10: 1 },
      signature: { n: 3, at1: 0, at5: 1, at10: 1 },
    })
  })

  it('counts per task a hit in any round', () => {
    expect(declTaskTotals(runs)).toEqual([
      { task: 't1', name: { n: 1, at1: 1, at5: 1, at10: 1 }, signature: { n: 1, at1: 0, at5: 1, at10: 1 } },
      { task: 't2', name: { n: 1, at1: 0, at5: 0, at10: 0 }, signature: { n: 1, at1: 0, at5: 0, at10: 0 } },
    ])
  })

  it('renders totals, the no patch runs and one row per run entry', () => {
    const md = renderDeclRecall(runs)
    expect(md).toContain('| signature | 3 | 0/3 | 1/3 | 1/3 |')
    expect(md).toContain('| t2 | r2 | no patch |')
    expect(md).toContain('| t1 | r1 | 1: f | s | - | 4 |')
    expect(md).toContain('| t2 | r1 | 1: f | s | - | - | - | f: - | - | f: - |')
  })
})

describe('git isolation', () => {
  it('resets the workspace, not another repository, when GIT_DIR points elsewhere', async () => {
    const dir = await repo({ 'a.ts': 'export const a = 1\n' })
    const other = await repo({ 'o.ts': 'export const o = 1\n' })
    const patch = await patchOf(dir, { 'a.ts': 'export const a = 2\n', 'new.ts': 'export const n = 1\n' })
    await applied(dir, patch)
    writeFileSync(join(dir, 'a.ts'), 'export const a = 3\n')
    vi.stubEnv('GIT_DIR', join(other, '.git'))
    await expect(revertPatch(dir, patch)).rejects.toThrow()
    vi.unstubAllEnvs()
    expect(await git(dir, ['status', '--porcelain'])).toBe('')
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('export const a = 1\n')
  })

  it('probes a patch with the same result when GIT_DIR points elsewhere', async () => {
    const dir = await repo({ 'a.ts': 'export const a = 1\n' })
    const other = await repo({ 'o.ts': 'export const o = 1\n' })
    const patch = await patchOf(dir, { 'src/z.ts': 'function fresh() {}\n' })
    const index = await updateIndex(dir, { dependencies: false })
    vi.stubEnv('GIT_DIR', join(other, '.git'))
    const { declarations: decls } = await probeDeclarations(index, task([{ symbol: 'x', from: 'a.ts' }]), dir, patch)
    vi.unstubAllEnvs()
    expect(decls.map((d) => d.name)).toEqual(['fresh'])
    expect(await git(dir, ['status', '--porcelain'])).toBe('')
  })
})

describe('declJson', () => {
  it('records the harness commit and dirty flag beside the runs and totals', () => {
    const json = declJson([], { harnessCommit: 'b'.repeat(40), harnessDirty: false })
    expect(json).toMatchObject({ harnessCommit: 'b'.repeat(40), harnessDirty: false, runs: [], totals: {}, perTask: [] })
  })
})
