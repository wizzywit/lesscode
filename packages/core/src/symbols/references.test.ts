import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DependencyExports, SymbolIndex } from './build.ts'
import { extractFile } from './extract.ts'
import { exportersOf, findExports, referenceMap, referencesTo } from './references.ts'
import type { ExportedSymbol } from './types.ts'

const packageOf = (spec: string): string => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')

const build = (sources: Record<string, string>, dependencies: Record<string, DependencyExports> = {}): SymbolIndex => {
  const files: SymbolIndex['files'] = {}
  for (const [path, text] of Object.entries(sources)) {
    const { path: _p, ...rest } = extractFile(path, text)
    files[path] = { path, hash: path, resolved: {}, ...rest }
  }
  for (const file of Object.values(files)) {
    for (const spec of new Set([...file.imports, ...file.reExports].map((r) => r.specifier))) {
      if (!spec.startsWith('.')) {
        file.resolved[spec] = `npm:${packageOf(spec)}`
        continue
      }
      const base = posix.join(posix.dirname(file.path), spec)
      file.resolved[spec] = [`${base}.ts`, `${base}/index.ts`].find((p) => p in files) ?? null
    }
  }
  return { version: 1, root: '/r', files, dependencies }
}

const GEO = 'export function polygonArea(p) { return 1 }\nexport function perimeterRatio(p) { return polygonArea(p) }\n'
const target = { file: 'src/geo.ts', name: 'polygonArea' }

const base: Record<string, string> = {
  'src/geo.ts': GEO,
  'src/other.ts': 'export function polygonArea(p) { return 2 }\n',
}

describe('referencesTo', () => {
  it('finds a direct import', () => {
    const index = build({ ...base, 'src/a.ts': "import { polygonArea } from './geo'\npolygonArea(1)\n" })
    expect(referencesTo(index, target)).toEqual(['src/a.ts', 'src/geo.ts'])
  })

  it('follows a barrel', () => {
    const index = build({
      ...base,
      'src/a.ts': "import { polygonArea } from './geo'\n",
      'src/index.ts': "export * from './geo'\n",
      'src/b.ts': "import { polygonArea } from './index'\n",
    })
    expect(referencesTo(index, target)).toEqual(['src/a.ts', 'src/b.ts', 'src/geo.ts'])
    const exporters = exportersOf(index, target)
    expect(exporters).toContainEqual({ file: 'src/index.ts', name: 'polygonArea' })
    expect(exporters).toContainEqual(target)
  })

  it('follows a rename', () => {
    const index = build({
      ...base,
      'src/r.ts': "export { polygonArea as area } from './geo'\n",
      'src/c.ts': "import { area } from './r'\n",
    })
    expect(referencesTo(index, target)).toContain('src/c.ts')
    expect(exportersOf(index, target)).toContainEqual({ file: 'src/r.ts', name: 'area' })
  })

  it('counts a namespace import only when the member is used', () => {
    const index = build({
      ...base,
      'src/d.ts': "import * as geo from './geo'\ngeo.polygonArea(p)\n",
      'src/e.ts': "import * as geo from './geo'\ngeo.other(p)\n",
    })
    const refs = referencesTo(index, target)
    expect(refs).toContain('src/d.ts')
    expect(refs).not.toContain('src/e.ts')
  })

  it('counts a namespace import of a barrel', () => {
    const index = build({
      ...base,
      'src/index.ts': "export * from './geo'\n",
      'src/d.ts': "import * as all from './index'\nall.polygonArea(p)\n",
    })
    expect(referencesTo(index, target)).toContain('src/d.ts')
  })

  it('follows a namespace re-export', () => {
    const index = build({
      ...base,
      'src/ns.ts': "export * as geo from './geo'\n",
      'src/f.ts': "import { geo } from './ns'\ngeo.polygonArea(p)\n",
      'src/h.ts': "import { geo } from './ns'\ngeo.perimeterRatio(p)\n",
    })
    const refs = referencesTo(index, target)
    expect(refs).toContain('src/f.ts')
    expect(refs).not.toContain('src/h.ts')
  })

  it('follows an imported namespace that is re-exported', () => {
    const index = build({
      ...base,
      'src/ns.ts': "import * as geo from './geo'\nexport { geo }\n",
      'src/f.ts': "import { geo } from './ns'\ngeo.polygonArea(p)\n",
    })
    expect(referencesTo(index, target)).toContain('src/f.ts')
  })

  it('terminates on export cycles and returns the same exporters', () => {
    const plain = build({ ...base })
    const cyclic = build({ ...base, 'src/x.ts': "export * from './y'\n", 'src/y.ts': "export * from './x'\n" })
    expect(exportersOf(cyclic, target)).toEqual(exportersOf(plain, target))
    const loop = build({
      ...base,
      'src/x.ts': "export * from './y'\nexport * from './geo'\n",
      'src/y.ts': "export * from './x'\n",
      'src/u.ts': "import { polygonArea } from './y'\n",
    })
    expect(referencesTo(loop, target)).toContain('src/u.ts')
    expect(exportersOf(loop, target).map((t) => t.file).sort()).toEqual(['src/geo.ts', 'src/x.ts', 'src/y.ts'])
  })

  it('counts a same-file use by another export', () => {
    const index = build({ ...base })
    expect(referencesTo(index, target)).toEqual(['src/geo.ts'])
  })

  it('does not count a use by the symbol itself', () => {
    const index = build({ 'src/geo.ts': 'export function polygonArea(n) { return n ? polygonArea(n - 1) : 0 }\n' })
    expect(referencesTo(index, target)).toEqual([])
  })

  it('compares same-file uses with the local name', () => {
    const index = build({
      'src/geo.ts': 'function Panel() {}\nexport { Panel as area }\nexport default function Use() { return Panel() }\n',
    })
    expect(referencesTo(index, { file: 'src/geo.ts', name: 'area' })).toEqual(['src/geo.ts'])
    const dflt = build({ 'src/geo.ts': 'export default function Panel() {}\nexport const x = () => Panel()\n' })
    expect(referencesTo(dflt, { file: 'src/geo.ts', name: 'default' })).toEqual(['src/geo.ts'])
  })

  it('ignores a same-named symbol from another file', () => {
    const index = build({ ...base, 'src/g.ts': "import { polygonArea } from './other'\n" })
    expect(referencesTo(index, target)).not.toContain('src/g.ts')
    expect(referencesTo(index, { file: 'src/other.ts', name: 'polygonArea' })).toEqual(['src/g.ts'])
  })

  it('resolves default imports and imported-then-exported names', () => {
    const index = build({
      'src/p.ts': 'export default function Panel() {}\n',
      'src/q.ts': "import Panel from './p'\nexport { Panel }\n",
      'src/s.ts': "import { Panel } from './q'\n",
      'src/t.ts': "import P from './p'\n",
    })
    expect(referencesTo(index, { file: 'src/p.ts', name: 'default' })).toEqual(['src/q.ts', 'src/s.ts', 'src/t.ts'])
  })

  it('prefers a local export over a star re-export', () => {
    const index = build({
      ...base,
      'src/m.ts': "export * from './geo'\nexport const polygonArea = 3\n",
      'src/n.ts': "import { polygonArea } from './m'\n",
    })
    expect(referencesTo(index, target)).not.toContain('src/n.ts')
    expect(referencesTo(index, { file: 'src/m.ts', name: 'polygonArea' })).toEqual(['src/n.ts'])
  })

  it('ignores name-less imports', () => {
    const index = build({ ...base, 'src/a.ts': "import './geo'\nrequire('./geo')\nimport('./geo')\n" })
    expect(referencesTo(index, target)).toEqual(['src/geo.ts'])
  })

  it('accepts a prebuilt map', () => {
    const index = build({ ...base, 'src/a.ts': "import { polygonArea } from './geo'\n" })
    expect(referencesTo(index, target, referenceMap(index))).toEqual(referencesTo(index, target))
  })
})

describe('dependencies', () => {
  const sym = (name: string): ExportedSymbol => ({ name, kind: 'function', line: 1, signature: name, doc: '', uses: [] })
  const dep = (version: string, dir: string, names: string[]): DependencyExports => ({
    package: 'zod',
    version,
    dir,
    entries: [`${dir}/index.js`],
    exports: names.map(sym),
  })
  const deps = { zod: dep('4.0.0', 'node_modules/zod', ['z']), 'packages/a/node_modules/zod': dep('3.0.0', 'packages/a/node_modules/zod', ['z']) }

  it('references an npm target by package, not by dependencies key', () => {
    const index = build(
      {
        'src/a.ts': "import { z } from 'zod'\n",
        'src/b.ts': "export { z as zed } from 'zod'\n",
        'src/c.ts': "import { zed } from './b'\n",
        'src/d.ts': "import * as zod from 'zod'\nzod.z()\n",
      },
      deps,
    )
    expect(referencesTo(index, { file: 'npm:zod', name: 'z' })).toEqual(['src/a.ts', 'src/c.ts', 'src/d.ts'])
    expect(exportersOf(index, { file: 'npm:zod', name: 'z' })).toContainEqual({ file: 'src/b.ts', name: 'zed' })
  })

  it('findExports dedupes copies and lists definitions sorted by file', () => {
    const index = build({ ...base, 'src/a.ts': "import { polygonArea } from './geo'\n", 'src/barrel.ts': "export * from './geo'\n" }, deps)
    expect(findExports(index, 'polygonArea')).toEqual([
      { file: 'src/geo.ts', name: 'polygonArea' },
      { file: 'src/other.ts', name: 'polygonArea' },
    ])
    expect(findExports(index, 'z')).toEqual([{ file: 'npm:zod', name: 'z' }])
    expect(findExports(index, 'nope')).toEqual([])
  })
})
