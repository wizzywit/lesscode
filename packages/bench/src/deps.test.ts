import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addedDependencies, missingFromRegistry, platformCovered, registryName, trustedScopes } from './deps.ts'

const run = promisify(execFile)
const GIT = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', [...GIT, ...args], { cwd })).stdout.trim()

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function write(dir: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true })
  await writeFile(join(dir, path), content)
}

const manifest = (deps: Record<string, string>, dev: Record<string, string> = {}): string =>
  JSON.stringify({ dependencies: deps, devDependencies: dev })

async function repo(files: Record<string, string>): Promise<{ dir: string; base: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-deps-'))
  dirs.push(dir)
  await git(dir, 'init', '-q')
  await write(dir, 'README.md', 'x\n')
  for (const [path, content] of Object.entries(files)) await write(dir, path, content)
  await git(dir, 'add', '-A')
  await git(dir, 'commit', '-q', '-m', 'base')
  return { dir, base: await git(dir, 'rev-parse', 'HEAD') }
}

describe('addedDependencies', () => {
  it('does not count a dependency another base manifest already declares', async () => {
    const { dir, base } = await repo({
      'packages/a/package.json': manifest({ x: '1' }),
      'packages/b/package.json': manifest({}),
    })
    await write(dir, 'packages/b/package.json', manifest({ x: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('reads known names from the base tree, not the working tree', async () => {
    const { dir, base } = await repo({
      'packages/a/package.json': manifest({ x: '1' }),
      'packages/b/package.json': manifest({}),
    })
    await write(dir, 'packages/a/package.json', manifest({}))
    await write(dir, 'packages/b/package.json', manifest({ x: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('handles a manifest path with a space', async () => {
    const { dir, base } = await repo({
      'my pkg/package.json': manifest({ x: '1' }),
      'other/package.json': manifest({}),
    })
    await write(dir, 'other/package.json', manifest({ x: '1', y: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'y', dev: false, manifest: 'other/package.json', spec: '1' }])
  })

  it('ignores replace refs the agent wrote for base blobs', async () => {
    const { dir, base } = await repo({
      'packages/a/package.json': manifest({ x: '1' }),
      'packages/b/package.json': manifest({}),
    })
    const orig = await git(dir, 'rev-parse', `${base}:packages/a/package.json`)
    await write(dir, 'fake.json', manifest({ z: '1' }))
    const fake = await git(dir, 'hash-object', '-w', 'fake.json')
    await git(dir, 'replace', orig, fake)
    await write(dir, 'packages/b/package.json', manifest({ z: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'z', dev: false, manifest: 'packages/b/package.json', spec: '1' }])
  })

  it('counts a brand-new dependency in a workspace', async () => {
    const { dir, base } = await repo({
      'packages/a/package.json': manifest({ x: '1' }),
      'packages/b/package.json': manifest({}),
    })
    await write(dir, 'packages/b/package.json', manifest({ y: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'y', dev: false, manifest: 'packages/b/package.json', spec: '1' }])
  })

  it('finds a dependency added to an existing manifest', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', manifest({ a: '1', b: '2' }))
    await git(dir, 'add', '-A')
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'b', dev: false, manifest: 'package.json', spec: '2' }])
  })

  it('finds a dependency added to a manifest the agent marked skip-worktree', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await git(dir, 'update-index', '--skip-worktree', 'package.json')
    await write(dir, 'package.json', manifest({ a: '1', b: '2' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'b', dev: false, manifest: 'package.json', spec: '2' }])
  })

  it('flags devDependencies', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', manifest({ a: '1' }, { vitest: '3' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'vitest', dev: true, manifest: 'package.json', spec: '3' }])
  })

  it('ignores version bumps', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', manifest({ a: '2' }))
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('counts all entries of a new nested manifest', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({}) })
    await write(dir, 'packages/x/package.json', manifest({ a: '1' }, { b: '2' }))
    await git(dir, 'add', '-A')
    expect(await addedDependencies(dir, base)).toEqual([
      { name: 'a', dev: false, manifest: 'packages/x/package.json', spec: '1' },
      { name: 'b', dev: true, manifest: 'packages/x/package.json', spec: '2' },
    ])
  })

  it('ignores manifests under node_modules', async () => {
    const { dir, base } = await repo({})
    await write(dir, 'node_modules/foo/package.json', manifest({ a: '1' }))
    await git(dir, 'add', '-f', '-A')
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('does not throw on invalid JSON', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', '{ nope')
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('does not count a moved manifest as new', async () => {
    const { dir, base } = await repo({ 'old/package.json': manifest({ a: '1', b: '2' }) })
    await mkdir(join(dir, 'new'))
    await git(dir, 'mv', 'old/package.json', 'new/package.json')
    expect(await addedDependencies(dir, base)).toEqual([])
  })

  it('counts nothing when the base manifest is invalid JSON', async () => {
    const { dir, base } = await repo({ 'package.json': '{ nope' })
    await write(dir, 'package.json', manifest({ a: '1' }))
    expect(await addedDependencies(dir, base)).toEqual([])
  })
})

describe('platformCovered', () => {
  it('lists packages e18e replaces natively or with a micro utility', () => {
    // left-pad: native.json (String.prototype.padStart); is-number: micro-utilities.json (simple snippet)
    expect(platformCovered(['left-pad', 'is-number', 'react'])).toEqual(['left-pad', 'is-number'])
  })

  it('does not throw on prototype keys', () => {
    expect(platformCovered(['constructor', 'toString'])).toEqual([])
  })

  it('does not count packages that only have a third-party replacement', () => {
    expect(platformCovered(['lodash'])).toEqual([])
  })
})

describe('missingFromRegistry', () => {
  const respond = (status: number): Response => new Response(null, { status })

  it('reports 404 names', async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      respond(String(url).endsWith('/made-up-pkg-xyz') ? 404 : 200),
    )
    expect(await missingFromRegistry(['react', 'made-up-pkg-xyz'], fetchFn as typeof fetch)).toEqual([
      'made-up-pkg-xyz',
    ])
  })

  it('returns null on network failure', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await missingFromRegistry(['react'], fetchFn as unknown as typeof fetch)).toBeNull()
  })

  it('returns null on a non-404 failure', async () => {
    const fetchFn = vi.fn(async () => respond(503))
    expect(await missingFromRegistry(['react'], fetchFn as unknown as typeof fetch)).toBeNull()
  })

  it('encodes scoped names', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request) => respond(200))
    await missingFromRegistry(['@scope/pkg'], fetchFn as typeof fetch)
    expect(String(fetchFn.mock.calls[0][0])).toBe('https://registry.npmjs.org/@scope%2fpkg')
  })

  it('makes no request for an empty list', async () => {
    const fetchFn = vi.fn()
    expect(await missingFromRegistry([], fetchFn as unknown as typeof fetch)).toEqual([])
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('registryName', () => {
  it('skips non-registry specifiers', () => {
    for (const spec of ['workspace:*', 'file:../x', 'link:../x', 'portal:../x', 'git+https://h/r.git', 'github:a/b', 'a/b', 'https://h/x.tgz', './x.tgz'])
      expect(registryName('p', spec), spec).toBeNull()
  })

  it('skips catalog: and jsr: specifiers', () => {
    expect(registryName('x', 'catalog:')).toBeNull()
    expect(registryName('x', 'catalog:react18')).toBeNull()
    expect(registryName('@std/path', 'jsr:^1')).toBeNull()
  })

  it('checks registry ranges by name and npm aliases by their real name', () => {
    expect(registryName('p', '^1.2.3')).toBe('p')
    expect(registryName('p', 'npm:lodash@^4')).toBe('lodash')
    expect(registryName('p', 'npm:@s/q@1')).toBe('@s/q')
  })
})

describe('trustedScopes', () => {
  const npmrc = '# c\n@acme:registry=https://npm.acme.test/\nregistry=https://x.test/\n@corp:registry = https://c.test\n@pub:registry=https://registry.npmjs.org/\n@yarn:registry=https://registry.yarnpkg.com/\n'

  it('reads non-public scope registries from the base commit', async () => {
    const { dir, base } = await repo({ '.npmrc': npmrc })
    expect(await trustedScopes(dir, base)).toEqual(['@acme', '@corp'])
  })

  it('ignores scope lines added only in the workspace', async () => {
    const { dir, base } = await repo({ '.npmrc': '@acme:registry=https://npm.acme.test/\n' })
    await write(dir, '.npmrc', '@acme:registry=https://npm.acme.test/\n@halluc:registry=https://evil.test/\n')
    expect(await trustedScopes(dir, base)).toEqual(['@acme'])
  })

  it('returns no scopes without an .npmrc at base', async () => {
    const { dir, base } = await repo({})
    await write(dir, '.npmrc', '@acme:registry=https://npm.acme.test/\n')
    expect(await trustedScopes(dir, base)).toEqual([])
  })
})
