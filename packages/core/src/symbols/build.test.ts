import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  it('skips dependencies when disabled', async () => {
    expect((await updateIndex(root, { dependencies: false })).dependencies).toEqual({})
  })
})
