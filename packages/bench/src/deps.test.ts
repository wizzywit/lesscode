import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addedDependencies, missingFromRegistry, platformCovered, trustedScopes } from './deps.ts'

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
  it('finds a dependency added to an existing manifest', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', manifest({ a: '1', b: '2' }))
    await git(dir, 'add', '-A')
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'b', dev: false, manifest: 'package.json' }])
  })

  it('flags devDependencies', async () => {
    const { dir, base } = await repo({ 'package.json': manifest({ a: '1' }) })
    await write(dir, 'package.json', manifest({ a: '1' }, { vitest: '3' }))
    expect(await addedDependencies(dir, base)).toEqual([{ name: 'vitest', dev: true, manifest: 'package.json' }])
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
      { name: 'a', dev: false, manifest: 'packages/x/package.json' },
      { name: 'b', dev: true, manifest: 'packages/x/package.json' },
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

describe('trustedScopes', () => {
  it('reads scope registry lines from .npmrc', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-npmrc-'))
    dirs.push(dir)
    await write(dir, '.npmrc', '# c\n@acme:registry=https://npm.acme.test/\nregistry=https://x.test/\n@corp:registry = https://c.test\n')
    expect(await trustedScopes(dir)).toEqual(['@acme', '@corp'])
  })

  it('returns no scopes without an .npmrc', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-npmrc-'))
    dirs.push(dir)
    expect(await trustedScopes(dir)).toEqual([])
  })
})
