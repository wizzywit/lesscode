import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCacheFile, EXTRACTOR_VERSION, isIndexable, updateIndex } from './build.ts'
import { extractFile } from './extract.ts'
import { createResolver } from './resolve.ts'

const reads = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = (path: Parameters<typeof actual.readFile>[0], ...rest: unknown[]) => {
    reads.paths.push(String(path))
    return (actual.readFile as (...args: unknown[]) => unknown)(path, ...rest)
  }
  return { ...actual, readFile }
})

let root = ''

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stdio: 'pipe',
  })

const put = (path: string, text: string) => {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text)
}

const counting = () => {
  const calls: string[] = []
  return { calls, extract: (p: string, t: string) => (calls.push(p), extractFile(p, t)) }
}

const resolving = () => {
  const calls: string[] = []
  const entries: string[] = []
  const resolver = (dir: string) => {
    const inner = createResolver(dir)
    return {
      resolve: (from: string, spec: string) => (calls.push(from), inner.resolve(from, spec)),
      entry: (from: string, spec: string) => (entries.push(spec), inner.entry(from, spec)),
    }
  }
  return { calls, entries, resolver }
}

const A = "import { b } from './b'\nexport const a = b\n"

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lesscode-index-'))
  git('init', '-q')
  put('.gitignore', 'dist/\nnode_modules/\n')
  put('src/a.ts', A)
  put('src/b.ts', 'export const b = 1\n')
  put('src/a.test.ts', "import { a } from './a'\n")
  put('dist/x.js', 'export const x = 1\n')
  put('src/big.ts', `export const big = '${'x'.repeat(1_500_000)}'\n`)
  git('add', '.gitignore', 'src')
  git('commit', '-q', '-m', 'init')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('updateIndex files', () => {
  it('indexes source files only', async () => {
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(Object.keys(index.files).sort()).toEqual(['src/a.ts', 'src/b.ts'])
    expect(c.calls.sort()).toEqual(['src/a.ts', 'src/b.ts'])
    expect(index.version).toBe(1)
    expect(index.files['src/a.ts']?.resolved['./b']).toBe('src/b.ts')
  })

  it('re-extracts only changed files', async () => {
    await updateIndex(root, { dependencies: false })
    put('src/a.ts', `${A}export const more = 2\n`)
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls).toEqual(['src/a.ts'])
    expect(index.files['src/a.ts']?.exports.map((e) => e.name)).toContain('more')
  })

  it('does not read a file whose stat is unchanged and older than the margin before an earlier build', async () => {
    const past = Math.floor(Date.now() / 1000) - 100
    utimesSync(join(root, 'src/b.ts'), past, past)
    await updateIndex(root, { dependencies: false })
    reads.paths.length = 0
    const index = await updateIndex(root, { dependencies: false })
    expect(reads.paths).not.toContain(join(root, 'src/b.ts'))
    expect(index.files['src/b.ts']?.exports.map((e) => e.name)).toEqual(['b'])
  })

  it('reads a file again after a same-size edit that restored its mtime', async () => {
    const past = Math.floor(Date.now() / 1000) - 100
    utimesSync(join(root, 'src/b.ts'), past, past)
    await updateIndex(root, { dependencies: false })
    put('src/b.ts', 'export const c = 1\n')
    utimesSync(join(root, 'src/b.ts'), past, past)
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/b.ts']?.exports.map((e) => e.name)).toEqual(['c'])
  })

  it('reads a file again when its mtime is within 2 s of the earlier build', async () => {
    const recent = (Date.now() - 1000) / 1000
    utimesSync(join(root, 'src/b.ts'), recent, recent)
    await updateIndex(root, { dependencies: false })
    reads.paths.length = 0
    await updateIndex(root, { dependencies: false })
    expect(reads.paths).toContain(join(root, 'src/b.ts'))
  })

  it('reads a file again when its mtime is not older than the build that recorded it', async () => {
    const future = Math.floor(Date.now() / 1000) + 100
    utimesSync(join(root, 'src/b.ts'), future, future)
    await updateIndex(root, { dependencies: false })
    put('src/b.ts', 'export const c = 1\n')
    utimesSync(join(root, 'src/b.ts'), future, future)
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/b.ts']?.exports.map((e) => e.name)).toEqual(['c'])
  })

  it('drops a file removed with plain rm while still tracked', async () => {
    await updateIndex(root, { dependencies: false })
    rmSync(join(root, 'src/b.ts'))
    const index = await updateIndex(root, { dependencies: false })
    expect(Object.keys(index.files)).toEqual(['src/a.ts'])
  })

  it('drops a file removed with git rm', async () => {
    await updateIndex(root, { dependencies: false })
    git('rm', '-q', 'src/b.ts')
    const index = await updateIndex(root, { dependencies: false })
    expect(Object.keys(index.files)).toEqual(['src/a.ts'])
  })

  it('follows git mv', async () => {
    await updateIndex(root, { dependencies: false })
    git('mv', 'src/b.ts', 'src/c.ts')
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(Object.keys(index.files).sort()).toEqual(['src/a.ts', 'src/c.ts'])
    expect(c.calls).toEqual(['src/c.ts'])
  })

  it.each(['{"version":0}', 'not json'])('rebuilds from a bad cache: %s', async (bad) => {
    const cacheFile = await defaultCacheFile(root)
    mkdirSync(dirname(cacheFile), { recursive: true })
    writeFileSync(cacheFile, bad)
    const index = await updateIndex(root, { dependencies: false })
    expect(index.version).toBe(1)
    expect(Object.keys(index.files).sort()).toEqual(['src/a.ts', 'src/b.ts'])
  })

  it('ignores a version-0 cache that has file records', async () => {
    await updateIndex(root, { dependencies: false })
    const cacheFile = await defaultCacheFile(root)
    const good = JSON.parse(readFileSync(cacheFile, 'utf8'))
    writeFileSync(cacheFile, JSON.stringify({ ...good, version: 0 }))
    const c = counting()
    await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls.sort()).toEqual(['src/a.ts', 'src/b.ts'])
  })

  it('ignores a cache written for another root', async () => {
    await updateIndex(root, { dependencies: false })
    const cacheFile = await defaultCacheFile(root)
    const good = JSON.parse(readFileSync(cacheFile, 'utf8'))
    writeFileSync(cacheFile, JSON.stringify({ ...good, root: '/elsewhere' }))
    const c = counting()
    await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls.sort()).toEqual(['src/a.ts', 'src/b.ts'])
  })

  it('re-extracts a cached record with a malformed shape', async () => {
    await updateIndex(root, { dependencies: false })
    const cacheFile = await defaultCacheFile(root)
    const good = JSON.parse(readFileSync(cacheFile, 'utf8'))
    delete good.files['src/a.ts'].imports
    writeFileSync(cacheFile, JSON.stringify(good))
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls).toEqual(['src/a.ts'])
    expect(index.files['src/a.ts']?.resolved['./b']).toBe('src/b.ts')
  })

  it('re-extracts a cached record written before locals and global uses were recorded', async () => {
    await updateIndex(root, { dependencies: false })
    const cacheFile = await defaultCacheFile(root)
    const old = JSON.parse(readFileSync(cacheFile, 'utf8'))
    for (const record of Object.values(old.files) as Record<string, unknown>[]) {
      delete record.locals
      delete record.globalUses
    }
    writeFileSync(cacheFile, JSON.stringify(old))
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls.sort()).toEqual(['src/a.ts', 'src/b.ts'])
    expect(index.files['src/a.ts']).toMatchObject({ locals: [], globalUses: [] })
  })

  it('writes the extractor version into the cache', async () => {
    await updateIndex(root, { dependencies: false })
    expect(JSON.parse(readFileSync(await defaultCacheFile(root), 'utf8')).extractorVersion).toBe(EXTRACTOR_VERSION)
  })

  it.each([EXTRACTOR_VERSION - 1, undefined])('does not reuse records written by extractor version %s', async (older) => {
    await updateIndex(root, { dependencies: false })
    const cacheFile = await defaultCacheFile(root)
    const old = JSON.parse(readFileSync(cacheFile, 'utf8'))
    old.files['src/a.ts'].exports = [{ name: 'stale', kind: 'const', line: 1, signature: 'stale', doc: '', uses: [] }]
    old.extractorVersion = older
    writeFileSync(cacheFile, JSON.stringify(old))
    const c = counting()
    const index = await updateIndex(root, { dependencies: false, extract: c.extract })
    expect(c.calls.sort()).toEqual(['src/a.ts', 'src/b.ts'])
    expect(index.files['src/a.ts']?.exports.map((e) => e.name)).toEqual(['a'])
  })

  it('leaves no temp file when the cache cannot be renamed into place', async () => {
    const cacheFile = join(root, 'blocked')
    mkdirSync(cacheFile)
    await expect(updateIndex(root, { dependencies: false, cacheFile })).rejects.toThrow()
    expect(readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('resolves re-export specifiers', async () => {
    put('src/r.ts', "export * from './b'\n")
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/r.ts']?.resolved['./b']).toBe('src/b.ts')
  })

  it('writes the cache to a custom file', async () => {
    const cacheFile = join(root, 'custom', 'idx.json')
    await updateIndex(root, { dependencies: false, cacheFile })
    expect(existsSync(cacheFile)).toBe(true)
  })

  it('defaults the cache under the git dir', async () => {
    expect((await defaultCacheFile(root)).endsWith('.git/lesscode/symbols-v1.json')).toBe(true)
  })
})

describe('updateIndex resolution reuse', () => {
  it('resolves an unchanged importer again when the file it imports is deleted', async () => {
    await updateIndex(root, { dependencies: false })
    rmSync(join(root, 'src/b.ts'))
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/a.ts']?.resolved['./b']).toBeNull()
  })

  it('does not read a JSON file over 1 MB for the resolution key', async () => {
    put('data/big.json', JSON.stringify({ x: 'y'.repeat(1_500_000) }))
    reads.paths.length = 0
    await updateIndex(root, { dependencies: false })
    expect(reads.paths).not.toContain(join(root, 'data/big.json'))
  })

  const depFiles = (exportsMap: Record<string, string>) => {
    put('node_modules/dep/package.json', JSON.stringify({ name: 'dep', version: '1.0.0', exports: exportsMap }))
    put('node_modules/dep/one.d.ts', 'export declare const one: number;\n')
  }

  it('resolves unchanged files again when packages are installed with an unchanged lockfile', async () => {
    put('package.json', JSON.stringify({ name: 'fixture', dependencies: { dep: '1.0.0' } }))
    put('src/a.ts', "import { one } from 'dep'\nexport const a = one\n")
    const before = await updateIndex(root)
    expect(before.files['src/a.ts']?.resolved.dep).toBeNull()
    depFiles({ '.': './one.d.ts' })
    const index = await updateIndex(root)
    const cold = await updateIndex(root, { cacheFile: join(root, 'cold.json') })
    expect(index.files['src/a.ts']?.resolved.dep).toBe('npm:dep')
    expect(index.dependencies.dep?.exports.map((e) => e.name)).toEqual(['one'])
    expect(index.files['src/a.ts']?.resolved).toEqual(cold.files['src/a.ts']?.resolved)
    expect(index.dependencies).toEqual(cold.dependencies)
  })

  it('resolves unchanged files again when the package manager rewrites its install state', async () => {
    put('package.json', JSON.stringify({ name: 'fixture', dependencies: { dep: '1.0.0' } }))
    put('src/a.ts', "import { one } from 'dep/x'\nexport const a = one\n")
    depFiles({ './y': './one.d.ts' })
    put('node_modules/.modules.yaml', 'v1\n')
    expect((await updateIndex(root)).files['src/a.ts']?.resolved['dep/x']).toBeNull()
    const dir = join(root, 'node_modules')
    const { atime, mtime } = statSync(dir)
    depFiles({ './x': './one.d.ts' })
    put('node_modules/.modules.yaml', 'v2 with a longer body\n')
    utimesSync(dir, atime, mtime)
    const index = await updateIndex(root)
    expect(index.files['src/a.ts']?.resolved['dep/x']).toBe('npm:dep')
  })

  it('keeps the resolutions of unchanged files when no path, manifest or tsconfig changed', async () => {
    await updateIndex(root, { dependencies: false })
    put('src/b.ts', 'export const b = 2\n')
    const r = resolving()
    const index = await updateIndex(root, { dependencies: false, resolver: r.resolver })
    expect(r.calls).toEqual([])
    expect(index.files['src/a.ts']?.resolved['./b']).toBe('src/b.ts')
  })

  it('resolves a changed file again', async () => {
    await updateIndex(root, { dependencies: false })
    put('src/a.ts', "import { b } from './b'\nimport { c } from './c'\nexport const a = b + c\n")
    put('src/c.ts', 'export const c = 1\n')
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/a.ts']?.resolved['./c']).toBe('src/c.ts')
  })

  it('resolves unchanged files again when a file appears', async () => {
    put('src/a.ts', "import { c } from './c'\nexport const a = c\n")
    expect((await updateIndex(root, { dependencies: false })).files['src/a.ts']?.resolved['./c']).toBeNull()
    put('src/c.ts', 'export const c = 1\n')
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/a.ts']?.resolved['./c']).toBe('src/c.ts')
  })

  it('resolves unchanged files again when a tsconfig changes', async () => {
    put('lib/b.ts', 'export const b = 3\n')
    put('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['lib/*'] } } }))
    put('src/a.ts', "import { b } from '@/b'\nexport const a = b\n")
    expect((await updateIndex(root, { dependencies: false })).files['src/a.ts']?.resolved['@/b']).toBe('lib/b.ts')
    put('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }))
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/a.ts']?.resolved['@/b']).toBe('src/b.ts')
  })

  it('resolves unchanged files again when a package manifest changes', async () => {
    put('node_modules/dep/package.json', JSON.stringify({ name: 'dep', version: '1.0.0', exports: { './x': './one.js' } }))
    put('node_modules/dep/one.js', 'export const one = 1\n')
    put('node_modules/dep/two.js', 'export const two = 2\n')
    put('package.json', JSON.stringify({ name: 'fixture', dependencies: { dep: '1.0.0' } }))
    put('src/a.ts', "import { one } from 'dep/x'\nexport const a = one\n")
    expect((await updateIndex(root, { dependencies: false })).files['src/a.ts']?.resolved['dep/x']).toBe('npm:dep')
    put('node_modules/dep/package.json', JSON.stringify({ name: 'dep', version: '2.0.0', exports: { './y': './two.js' } }))
    put('package.json', JSON.stringify({ name: 'fixture', dependencies: { dep: '2.0.0' } }))
    const index = await updateIndex(root, { dependencies: false })
    expect(index.files['src/a.ts']?.resolved['dep/x']).toBeNull()
  })
})

describe('updateIndex dependencies', () => {
  beforeEach(() => {
    put('node_modules/points-on-curve/package.json', JSON.stringify({ name: 'points-on-curve', version: '1.0.0', types: 'index.d.ts' }))
    put('node_modules/points-on-curve/index.d.ts', "export * from './simplify'\n")
    put(
      'node_modules/points-on-curve/simplify.d.ts',
      'export declare function simplify(points: number[][], tolerance: number): number[][];\n',
    )
    put('src/a.ts', `import { simplify } from 'points-on-curve'\n${A}export const s = simplify\n`)
  })

  const names = (index: Awaited<ReturnType<typeof updateIndex>>, pkg: string) =>
    (index.dependencies[pkg]?.exports ?? []).map((e) => e.name).sort()

  it('extracts dependency exports through relative re-exports and caches them', async () => {
    const first = await updateIndex(root)
    const dep = first.dependencies['points-on-curve']
    expect(dep?.version).toBe('1.0.0')
    expect(dep?.exports.map((e) => e.name)).toContain('simplify')
    const c = counting()
    await updateIndex(root, { extract: c.extract })
    expect(c.calls.filter((p) => p.includes('node_modules'))).toEqual([])
    expect(c.calls).toEqual([])
  })

  it('keeps the dependency entries when no path, manifest or tsconfig changed and no import changed', async () => {
    await updateIndex(root)
    put('src/b.ts', 'export const b = 2\n')
    const r = resolving()
    const index = await updateIndex(root, { resolver: r.resolver })
    expect(r.entries).toEqual([])
    expect(names(index, 'points-on-curve')).toEqual(['simplify'])
  })

  it('does not reuse dependency entries written by another extractor version', async () => {
    const first = await updateIndex(root)
    const cacheFile = await defaultCacheFile(root)
    const old = JSON.parse(readFileSync(cacheFile, 'utf8'))
    old.dependencies['points-on-curve'].exports = []
    old.extractorVersion = EXTRACTOR_VERSION - 1
    writeFileSync(cacheFile, JSON.stringify(old))
    const again = await updateIndex(root)
    expect(names(again, 'points-on-curve')).toEqual(names(first, 'points-on-curve'))
    expect(names(again, 'points-on-curve')).toContain('simplify')
  })

  it.each([
    ['null', null],
    ['without exports', { package: 'points-on-curve', version: '1.0.0', dir: 'node_modules/points-on-curve', entries: ['node_modules/points-on-curve/index.d.ts'] }],
    ['with a non-array exports', { package: 'points-on-curve', version: '1.0.0', dir: 'node_modules/points-on-curve', entries: ['node_modules/points-on-curve/index.d.ts'], exports: 'x' }],
  ])('drops a malformed dependency entry (%s) and rebuilds it', async (_label, entry) => {
    await updateIndex(root)
    const cacheFile = await defaultCacheFile(root)
    const bad = JSON.parse(readFileSync(cacheFile, 'utf8'))
    bad.dependencies['points-on-curve'] = entry
    writeFileSync(cacheFile, JSON.stringify(bad))
    const index = await updateIndex(root)
    expect(names(index, 'points-on-curve')).toContain('simplify')
  })

  it('indexes a package that a changed file starts to import', async () => {
    put('node_modules/sub/package.json', JSON.stringify({ name: 'sub', version: '2.0.0', exports: { './x': { types: './x.d.ts' } } }))
    put('node_modules/sub/x.d.ts', 'export declare const fromSub: number;\n')
    await updateIndex(root)
    put('src/b.ts', "import { fromSub } from 'sub/x'\nexport const b = fromSub\n")
    expect(names(await updateIndex(root), 'sub')).toEqual(['fromSub'])
  })

  it('re-reads a dependency when its version changes', async () => {
    await updateIndex(root)
    put('node_modules/points-on-curve/package.json', JSON.stringify({ name: 'points-on-curve', version: '1.1.0', types: 'index.d.ts' }))
    const c = counting()
    const index = await updateIndex(root, { extract: c.extract })
    expect(index.dependencies['points-on-curve']?.version).toBe('1.1.0')
    expect(c.calls.some((p) => p.includes('node_modules'))).toBe(true)
  })

  it('emits a namespace symbol for export * as ns inside a dependency', async () => {
    put('node_modules/points-on-curve/index.d.ts', "export * as geo from './geo'\n")
    put('node_modules/points-on-curve/geo.d.ts', 'export declare const g: number;\n')
    const sym = (await updateIndex(root)).dependencies['points-on-curve']?.exports.find((e) => e.name === 'geo')
    expect(sym?.kind).toBe('namespace')
    expect(sym?.signature).toBe('namespace geo')
  })

  it('handles a diamond of re-exports', async () => {
    put('node_modules/points-on-curve/index.d.ts', "export * from './a'\nexport * from './b'\n")
    put('node_modules/points-on-curve/a.d.ts', "export * from './c'\n")
    put('node_modules/points-on-curve/b.d.ts', "export { x as y } from './c'\nexport * from './c'\n")
    put('node_modules/points-on-curve/c.d.ts', 'export declare const x: number;\nexport declare const z: number;\n')
    expect(names(await updateIndex(root), 'points-on-curve')).toEqual(['x', 'y', 'z'])
  })

  it('terminates on a re-export cycle and keeps both files exports', async () => {
    put('node_modules/points-on-curve/index.d.ts', "export * from './a'\n")
    put('node_modules/points-on-curve/a.d.ts', "export * from './b'\nexport declare const fa: number;\n")
    put('node_modules/points-on-curve/b.d.ts', "export * from './a'\nexport declare const fb: number;\n")
    expect(names(await updateIndex(root), 'points-on-curve')).toEqual(['fa', 'fb'])
  })

  it('does not memoize a walk that was cut by an active ancestor', async () => {
    const d = 'node_modules/points-on-curve'
    put(`${d}/index.d.ts`, "export * from './a'\nexport { fa as q } from './m'\n")
    put(`${d}/a.d.ts`, "export * from './b'\nexport declare const fa: number;\n")
    put(`${d}/b.d.ts`, "export * from './a'\nexport declare const fb: number;\n")
    put(`${d}/m.d.ts`, "export * from './b'\n")
    expect(names(await updateIndex(root), 'points-on-curve')).toEqual(['fa', 'fb', 'q'])
  })

  it('stops following re-exports after depth 5', async () => {
    put('node_modules/points-on-curve/index.d.ts', "export * from './n1'\n")
    for (let i = 1; i <= 6; i++) {
      put(`node_modules/points-on-curve/n${i}.d.ts`, `${i < 6 ? `export * from './n${i + 1}'\n` : ''}export declare const v${i}: number;\n`)
    }
    expect(names(await updateIndex(root), 'points-on-curve')).toEqual(['v1', 'v2', 'v3', 'v4', 'v5'])
  })

  it('indexes a package imported only by subpath', async () => {
    put('node_modules/sub/package.json', JSON.stringify({ name: 'sub', version: '2.0.0', exports: { './x': { types: './x.d.ts' } } }))
    put('node_modules/sub/x.d.ts', 'export declare const fromSub: number;\n')
    put('src/s.ts', "import { fromSub } from 'sub/x'\nexport const q = fromSub\n")
    expect(names(await updateIndex(root), 'sub')).toEqual(['fromSub'])
  })

  it('does not read a package.json outside the repo', async () => {
    const outer = mkdtempSync(join(tmpdir(), 'lesscode-outer-'))
    try {
      mkdirSync(join(outer, 'node_modules/ghost'), { recursive: true })
      writeFileSync(join(outer, 'node_modules/ghost/package.json'), JSON.stringify({ name: 'ghost', version: '9.9.9', types: 'index.d.ts' }))
      writeFileSync(join(outer, 'node_modules/ghost/index.d.ts'), 'export declare const g: number;\n')
      const inner = join(outer, 'repo')
      mkdirSync(inner)
      const run = (...a: string[]) => execFileSync('git', a, { cwd: inner, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
      run('init', '-q')
      writeFileSync(join(inner, 'a.ts'), "import { g } from 'ghost'\nexport const h = g\n")
      const index = await updateIndex(inner)
      expect(index.dependencies.ghost).toBeUndefined()
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })

  it('indexes two installed copies of one package separately', async () => {
    put('packages/w/node_modules/points-on-curve/package.json', JSON.stringify({ name: 'points-on-curve', version: '2.0.0', types: 'index.d.ts' }))
    put('packages/w/node_modules/points-on-curve/index.d.ts', 'export declare const onlyV2: number;\n')
    put('packages/w/src/w.ts', "import { onlyV2 } from 'points-on-curve'\nexport const w = onlyV2\n")
    const index = await updateIndex(root)
    const all = Object.values(index.dependencies).filter((d) => d.package === 'points-on-curve')
    expect(all.map((d) => d.version).sort()).toEqual(['1.0.0', '2.0.0'])
    expect(index.dependencies['points-on-curve']?.version).toBe('1.0.0')
  })

  it('skips dependencies when disabled', async () => {
    expect((await updateIndex(root, { dependencies: false })).dependencies).toEqual({})
  })
})

describe('updateIndex concurrency', () => {
  it('lets concurrent calls write the cache without colliding', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1)
    try {
      const all = await Promise.all(Array.from({ length: 6 }, () => updateIndex(root, { dependencies: false })))
      for (const index of all) expect(Object.keys(index.files).sort()).toEqual(['src/a.ts', 'src/b.ts'])
    } finally {
      vi.restoreAllMocks()
    }
    const cache = JSON.parse(readFileSync(await defaultCacheFile(root), 'utf8'))
    expect(cache.version).toBe(1)
  })
})

describe('isIndexable', () => {
  it.each(['src/a.ts', 'src/a.tsx', 'a.mts', 'a.cts', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs'])('accepts source file %s', (path) => {
    expect(isIndexable(path)).toBe(true)
  })

  it.each(['src/types.d.ts', 'src/a.test.ts', 'src/__tests__/a.ts', 'README.md', 'a.json', 'src/a.css'])('rejects %s', (path) => {
    expect(isIndexable(path)).toBe(false)
  })
})
