import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from './server.ts'

const builds = vi.hoisted(() => ({ count: 0 }))
vi.mock('@lesscode/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lesscode/core')>()
  const updateIndex: typeof actual.updateIndex = (...args) => (builds.count++, actual.updateIndex(...args))
  return { ...actual, updateIndex }
})

let root = ''
let client: Client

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

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'lesscode-mcp-'))
  git('init', '-q')
  put('src/geo.ts', '/** Area of a polygon. */\nexport function polygonArea(points: number[][]): number {\n  return points.length\n}\n')
  put('package.json', JSON.stringify({ name: 'fixture', dependencies: { 'is-number': '7.0.0' }, devDependencies: { vitest: '1.0.0' } }))
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  const [a, b] = InMemoryTransport.createLinkedPair()
  await createServer(root).connect(a)
  client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(b)
})

afterEach(async () => {
  await client.close()
  rmSync(root, { recursive: true, force: true })
})

const text = (result: Awaited<ReturnType<Client['callTool']>>): string =>
  (result.content as { type: string; text: string }[])[0]?.text ?? ''

const call = async (name: string, args: Record<string, unknown>) => JSON.parse(text(await client.callTool({ name, arguments: args })))

describe('createServer', () => {
  it('lists the two tools', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['check_npm_package', 'find_existing_code'])
  })

  it('finds an existing function by what it does', async () => {
    const hits = await call('find_existing_code', { query: 'area of a polygon' })
    expect(hits[0]).toMatchObject({ name: 'polygonArea', file: 'src/geo.ts' })
  })

  it('sees a file added after the server started', async () => {
    put('src/text.ts', '/** Capitalize the first letter. */\nexport function capitalize(s: string): string {\n  return s\n}\n')
    const hits = await call('find_existing_code', { query: 'capitalize first letter', kind: 'function', limit: 1 })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ name: 'capitalize', file: 'src/text.ts' })
  })

  it('reports a package with replacements that is not installed', async () => {
    const result = await call('check_npm_package', { name: 'left-pad' })
    expect(result).toMatchObject({ name: 'left-pad', installed: false })
    expect(result.replacements.length).toBeGreaterThan(0)
  })

  it('reports installed dependencies and devDependencies', async () => {
    expect(await call('check_npm_package', { name: 'is-number' })).toMatchObject({ name: 'is-number', installed: true })
    expect((await call('check_npm_package', { name: 'vitest' })).installed).toBe(true)
  })

  it('finds a dependency declared in a nested package.json', async () => {
    put('packages/a/package.json', JSON.stringify({ dependencies: { zod: '1.0.0' } }))
    expect((await call('check_npm_package', { name: 'zod' })).installed).toBe(true)
  })

  it('reports an unknown package as not installed with no replacements', async () => {
    expect(await call('check_npm_package', { name: 'react' })).toEqual({ name: 'react', installed: false, replacements: [] })
  })

  it('rejects invalid input and keeps serving', async () => {
    const bad = await client.callTool({ name: 'find_existing_code', arguments: {} })
    expect(bad.isError).toBe(true)
    const hits = await call('find_existing_code', { query: 'polygon area' })
    expect(hits[0].name).toBe('polygonArea')
  })

  it('rejects out-of-range limits', async () => {
    for (const limit of [0, -1, 1.5, 51]) {
      const bad = await client.callTool({ name: 'find_existing_code', arguments: { query: 'polygon', limit } })
      expect(bad.isError, `limit ${limit}`).toBe(true)
    }
    expect((await call('find_existing_code', { query: 'polygon', limit: 50 })).length).toBeGreaterThan(0)
  })

  it('shares one index update between calls that arrive while it runs', async () => {
    builds.count = 0
    const [first, second] = await Promise.all([
      call('find_existing_code', { query: 'polygon area' }),
      call('find_existing_code', { query: 'area of a polygon', limit: 1 }),
    ])
    expect(builds.count).toBe(1)
    expect(first[0].name).toBe('polygonArea')
    expect(second).toHaveLength(1)
    await call('find_existing_code', { query: 'polygon area' })
    expect(builds.count).toBe(2)
  })

  it('starts a new update after a failed one', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'lesscode-mcp-plain-'))
    try {
      const [a, b] = InMemoryTransport.createLinkedPair()
      await createServer(plain).connect(a)
      const c = new Client({ name: 'plain', version: '0.0.0' })
      await c.connect(b)
      builds.count = 0
      const args = { name: 'find_existing_code', arguments: { query: 'x' } }
      expect((await c.callTool(args)).isError).toBe(true)
      expect((await c.callTool(args)).isError).toBe(true)
      expect(builds.count).toBe(2)
      await c.close()
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })

  it('shows the local name of a default export', async () => {
    put('src/Panel.ts', '/** Widget panel. */\nexport default class Panel {}\n')
    const hits = await call('find_existing_code', { query: 'widget panel' })
    expect(hits[0]).toMatchObject({ name: 'default', localName: 'Panel', file: 'src/Panel.ts' })
  })

  it('asks for short keywords or identifier-like terms, not a sentence', async () => {
    const { tools } = await client.listTools()
    const description = tools.find((t) => t.name === 'find_existing_code')?.description ?? ''
    expect(description).toMatch(/short keywords/)
    expect(description).toMatch(/identifier/)
    expect(description).toMatch(/not a sentence/)
    expect(description).not.toMatch(/what the new code should do/)
  })

  it('answers concurrent searches and leaves a valid cache', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1)
    try {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => client.callTool({ name: 'find_existing_code', arguments: { query: 'polygon area' } })),
      )
      for (const r of results) expect(r.isError, text(r)).not.toBe(true)
    } finally {
      vi.restoreAllMocks()
    }
    const cache = JSON.parse(readFileSync(join(root, '.git', 'lesscode', 'symbols-v1.json'), 'utf8'))
    expect(Object.keys(cache.files)).toContain('src/geo.ts')
  })

  it('resolves a relative root against the working directory', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair()
    await createServer(relative(process.cwd(), root)).connect(a)
    const rel = new Client({ name: 'rel', version: '0.0.0' })
    await rel.connect(b)
    const r = await rel.callTool({ name: 'find_existing_code', arguments: { query: 'polygon area' } })
    expect(r.isError).not.toBe(true)
    const cache = JSON.parse(readFileSync(join(root, '.git', 'lesscode', 'symbols-v1.json'), 'utf8'))
    expect(cache.root).toBe(root)
    await rel.close()
  })
})

describe('createServer outside a git repository', () => {
  it('returns tool errors and keeps answering', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'lesscode-mcp-plain-'))
    try {
      const [a, b] = InMemoryTransport.createLinkedPair()
      await createServer(plain).connect(a)
      const c = new Client({ name: 'plain', version: '0.0.0' })
      await c.connect(b)
      expect((await c.callTool({ name: 'find_existing_code', arguments: { query: 'x' } })).isError).toBe(true)
      expect((await c.callTool({ name: 'check_npm_package', arguments: { name: 'react' } })).isError).toBe(true)
      expect((await c.listTools()).tools).toHaveLength(2)
      await c.close()
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })
})
