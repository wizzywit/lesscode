import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runAgent } from './agent.ts'

const FAKE = fileURLToPath(new URL('../test-fixtures/fake-agent.mjs', import.meta.url))
const cwd = process.cwd()
const fake = (mode: string) => ({ command: [process.execPath, FAKE, mode] })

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
})
