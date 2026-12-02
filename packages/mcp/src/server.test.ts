import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer } from './server.ts'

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
})
