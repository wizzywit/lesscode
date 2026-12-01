import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { runAgent } from './agent.ts'

const FAKE = fileURLToPath(new URL('../test-fixtures/fake-agent.mjs', import.meta.url))
const cwd = process.cwd()
const fake = (mode: string, ...rest: string[]) => ({ command: [process.execPath, FAKE, mode, ...rest] })

const dirs: string[] = []
const pids: number[] = []
const pidFile = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-agent-'))
  dirs.push(dir)
  return join(dir, 'pid')
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('runAgent', () => {
  it('parses tokens and cost from Claude JSON output', async () => {
    const run = await runAgent(fake('json'), 'do it', cwd, 10_000)
    expect(run.exitCode).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.tokens).toEqual({ input: 120, output: 45 })
    expect(run.costUsd).toBe(0.01)
    expect(run.rawOutput).toContain('starting')
  })

  it('returns null tokens for non-JSON output', async () => {
    const run = await runAgent(fake('text'), 'do it', cwd, 10_000)
    expect(run.tokens).toBeNull()
    expect(run.costUsd).toBeNull()
    expect(run.rawOutput).toContain('plain text')
  })

  it('kills the agent on timeout', async () => {
    const run = await runAgent(fake('sleep'), 'do it', cwd, 200)
    expect(run.timedOut).toBe(true)
    expect(run.durationMs).toBeLessThan(2000)
  })

  it('returns a record when the agent cannot start', async () => {
    const run = await runAgent({ command: ['parsimony-no-such-binary'] }, 'do it', cwd, 10_000)
    expect(run.exitCode).toBeNull()
    expect(run.timedOut).toBe(false)
    expect(run.tokens).toBeNull()
    expect(run.costUsd).toBeNull()
    expect(run.rawOutput).toContain('ENOENT')
  })

  it('returns null usage for malformed JSON', async () => {
    const run = await runAgent(fake('badjson'), 'do it', cwd, 10_000)
    expect(run.exitCode).toBe(0)
    expect(run.tokens).toBeNull()
    expect(run.costUsd).toBeNull()
  })

  it('reports a non-zero exit with partial output', async () => {
    const run = await runAgent(fake('crash'), 'do it', cwd, 10_000)
    expect(run.exitCode).toBe(3)
    expect(run.timedOut).toBe(false)
    expect(run.rawOutput).toContain('partial output')
  })

  it('does not leave stdin open', async () => {
    const run = await runAgent(fake('stdin'), 'do it', cwd, 10_000)
    expect(run.timedOut).toBe(false)
    expect(run.durationMs).toBeLessThan(2000)
    expect(run.rawOutput).toContain('stdin closed')
  })

  it('resolves when spawn throws synchronously', async () => {
    const run = await runAgent(fake('json'), 'bad\u0000prompt', cwd, 10_000)
    expect(run.exitCode).toBeNull()
    expect(run.timedOut).toBe(false)
    expect(run.tokens).toBeNull()
    expect(run.rawOutput).not.toBe('')
  })

  it('kills the whole process tree on timeout even when it ignores SIGTERM', { timeout: 15_000 }, async () => {
    const file = await pidFile()
    const run = await runAgent(fake('hang-tree', file), 'do it', cwd, 300, 300)
    const grandchild = Number(await readFile(file, 'utf8'))
    pids.push(grandchild)
    expect(run.timedOut).toBe(true)
    expect(run.durationMs).toBeLessThan(3000)
    expect(run.rawOutput).toContain('tree started')
    await new Promise((r) => setTimeout(r, 100))
    expect(alive(grandchild)).toBe(false)
  })

  it('does not wait for a detached grandchild that keeps stdout open', { timeout: 15_000 }, async () => {
    const file = await pidFile()
    const run = await runAgent(fake('escape', file), 'do it', cwd, 10_000)
    pids.push(Number(await readFile(file, 'utf8')))
    expect(run.exitCode).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.durationMs).toBeLessThan(3000)
    expect(run.rawOutput).toContain('escaped')
  })
})
