import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createResolver } from './resolve.ts'

let root = ''

const put = (path: string, text: string) => {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text)
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'lesscode-resolve-'))
  put('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] }, moduleResolution: 'bundler', module: 'esnext', target: 'esnext' } }))
  put('src/a.ts', '')
  put('src/util.ts', '')
  put('src/dir/index.ts', '')
  put('src/lib/csv.ts', '')
  put('packages/core/package.json', JSON.stringify({ name: '@acme/core', exports: { '.': './src/index.ts' } }))
  put('packages/core/src/index.ts', '')
  mkdirSync(join(root, 'node_modules/@acme'), { recursive: true })
  symlinkSync('../../packages/core', join(root, 'node_modules/@acme/core'))
  put('node_modules/points-on-curve/package.json', JSON.stringify({ name: 'points-on-curve', version: '1.0.0', types: 'index.d.ts' }))
  put('node_modules/points-on-curve/index.d.ts', 'export declare const x: number')
  put('node_modules/.pnpm/zed@1.0.0/node_modules/zed/package.json', JSON.stringify({ name: 'zed', version: '1.0.0', types: 'index.d.ts' }))
  put('node_modules/.pnpm/zed@1.0.0/node_modules/zed/index.d.ts', 'export {}')
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  symlinkSync('.pnpm/zed@1.0.0/node_modules/zed', join(root, 'node_modules/zed'))
  put('pkg/tsconfig.base.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~/*': ['lib/*'] }, moduleResolution: 'bundler', module: 'esnext' } }))
  put('pkg/tsconfig.json', JSON.stringify({ extends: './tsconfig.base.json' }))
  put('pkg/main.ts', '')
  put('pkg/lib/thing.ts', '')
  put('top.ts', '')
  put('..foo.ts', '')
  put('node_modules/buffer/package.json', JSON.stringify({ name: 'buffer', version: '1.0.0', types: 'index.d.ts' }))
  put('node_modules/buffer/index.d.ts', 'export {}')
  put('vite/tsconfig.json', JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }] }))
  put('vite/tsconfig.app.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@v/*': ['src/*'] }, moduleResolution: 'bundler', module: 'esnext' }, include: ['src'] }))
  put('vite/tsconfig.node.json', JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', module: 'esnext' }, include: ['node.config.ts'] }))
  put('vite/src/main.ts', '')
  put('vite/src/thing.ts', '')
  put('vite/node.config.ts', '')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('createResolver', () => {
  it('resolves relative specifiers, .js to .ts, and directories', () => {
    const r = createResolver(root)
    expect(r.resolve('src/a.ts', './util')).toBe('src/util.ts')
    expect(r.resolve('src/a.ts', './util.js')).toBe('src/util.ts')
    expect(r.resolve('src/a.ts', './dir')).toBe('src/dir/index.ts')
  })

  it('honours tsconfig paths', () => {
    expect(createResolver(root).resolve('src/a.ts', '@/lib/csv')).toBe('src/lib/csv.ts')
  })

  it('follows a workspace symlink back into the repo', () => {
    expect(createResolver(root).resolve('src/a.ts', '@acme/core')).toBe('packages/core/src/index.ts')
  })

  it('names a dependency in node_modules', () => {
    const r = createResolver(root)
    expect(r.resolve('src/a.ts', 'points-on-curve')).toBe('npm:points-on-curve')
    expect(r.resolve('src/a.ts', 'zed')).toBe('npm:zed')
  })

  it('returns null for built-ins and unknown specifiers', () => {
    const r = createResolver(root)
    expect(r.resolve('src/a.ts', 'node:fs')).toBeNull()
    expect(r.resolve('src/a.ts', 'fs')).toBeNull()
    expect(r.resolve('src/a.ts', 'no-such-pkg')).toBeNull()
  })

  it('uses the nearest tsconfig, with extends', () => {
    const r = createResolver(root)
    expect(r.resolve('pkg/main.ts', '~/thing')).toBe('pkg/lib/thing.ts')
    expect(r.resolve('src/a.ts', '~/thing')).toBeNull()
  })

  it('falls back to bundler resolution with allowJs when there is no tsconfig', () => {
    const bare = mkdtempSync(join(tmpdir(), 'lesscode-resolve-bare-'))
    try {
      writeFileSync(join(bare, 'b.js'), '')
      mkdirSync(join(bare, 'node_modules/jsdep/lib'), { recursive: true })
      writeFileSync(join(bare, 'node_modules/jsdep/package.json'), JSON.stringify({ name: 'jsdep', exports: { '.': './lib/entry.js' } }))
      writeFileSync(join(bare, 'node_modules/jsdep/lib/entry.js'), '')
      expect(createResolver(bare).resolve('b.js', 'jsdep')).toBe('npm:jsdep')
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })

  it('resolves an installed package that shares a built-in name', () => {
    const r = createResolver(root)
    expect(r.resolve('src/a.ts', 'buffer')).toBe('npm:buffer')
    expect(r.resolve('src/a.ts', 'fs')).toBeNull()
  })

  it('treats a repo file named ..foo as inside the repo', () => {
    expect(createResolver(root).resolve('top.ts', './..foo')).toBe('..foo.ts')
  })

  it('uses the referenced project config of a solution-style tsconfig', () => {
    const r = createResolver(root)
    expect(r.resolve('vite/src/main.ts', '@v/thing')).toBe('vite/src/thing.ts')
    expect(r.resolve('vite/node.config.ts', '@v/thing')).toBeNull()
  })
})
