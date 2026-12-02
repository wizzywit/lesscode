import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCacheFile, updateIndex } from './build.ts'
import { extractFile } from './extract.ts'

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

  it('re-reads a dependency when its version changes', async () => {
    await updateIndex(root)
    put('node_modules/points-on-curve/package.json', JSON.stringify({ name: 'points-on-curve', version: '1.1.0', types: 'index.d.ts' }))
    const c = counting()
    const index = await updateIndex(root, { extract: c.extract })
    expect(index.dependencies['points-on-curve']?.version).toBe('1.1.0')
    expect(c.calls.some((p) => p.includes('node_modules'))).toBe(true)
  })

  const names = (index: Awaited<ReturnType<typeof updateIndex>>, pkg: string) =>
    (index.dependencies[pkg]?.exports ?? []).map((e) => e.name).sort()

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
