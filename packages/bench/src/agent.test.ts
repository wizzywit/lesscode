import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_INFRA_PATTERNS, type AgentRun, agentEnvironment, isAgentInfraError, NO_RESULT, runAgent, totalTokens } from './agent.ts'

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
  it('parses usage, cost and result fields from Claude JSON output', async () => {
    const run = await runAgent(fake('json'), 'do it', cwd, 10_000)
    expect(run.exitCode).toBe(0)
    expect(run.timedOut).toBe(false)
    expect(run.tokens).toEqual({ input: 120, output: 45, cacheRead: 1000, cacheCreation: 200 })
    expect(run.costUsd).toBe(0.01)
    expect(run.isError).toBe(false)
    expect(run.subtype).toBe('success')
    expect(run.numTurns).toBe(4)
    expect(run.modelUsage).toEqual({
      'claude-test-model': { inputTokens: 120, outputTokens: 45, cacheReadInputTokens: 1000, cacheCreationInputTokens: 200 },
    })
    expect(run.rawOutput).toContain('starting')
  })

  it('records is_error and defaults missing cache counts to 0', async () => {
    const run = await runAgent(fake('json-error'), 'do it', cwd, 10_000)
    expect(run.isError).toBe(true)
    expect(run.subtype).toBe('error_max_turns')
    expect(run.numTurns).toBe(9)
    expect(run.tokens).toEqual({ input: 1, output: 2, cacheRead: 0, cacheCreation: 0 })
    expect(run.costUsd).toBeNull()
    expect(run.modelUsage).toBeNull()
  })

  it('sums the tokens of every model in modelUsage and counts permission denials', async () => {
    const run = await runAgent(fake('json-multi'), 'do it', cwd, 10_000)
    expect(run.tokens).toEqual({ input: 17, output: 8, cacheRead: 100, cacheCreation: 70 })
    expect(run.permissionDenials).toBe(2)
  })

  it('falls back to usage without modelUsage and records no denials when absent', async () => {
    const run = await runAgent(fake('json-error'), 'do it', cwd, 10_000)
    expect(run.tokens).toEqual({ input: 1, output: 2, cacheRead: 0, cacheCreation: 0 })
    expect(run.permissionDenials).toBeNull()
  })

  it('records the API error status and the result text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-agent-'))
    dirs.push(dir)
    const run = await runAgent(fake('rate-limit'), 'do it', dir, 10_000)
    expect(run.apiErrorStatus).toBe(429)
    expect(run.resultText).toContain('rate_limit_error')
  })

  it('passes the given environment to the agent', async () => {
    const run = await runAgent(fake('env'), 'do it', cwd, 10_000, undefined, { PATH: process.env.PATH, ONLY_THIS: '1' })
    expect(run.rawOutput).toContain('"ONLY_THIS"')
    expect(run.rawOutput).not.toContain('"HOME"')
  })

  it('sums all four token counts', () => {
    expect(totalTokens({ input: 1, output: 2, cacheRead: 30, cacheCreation: 400 })).toBe(433)
    expect(totalTokens(null)).toBeNull()
  })

  it('returns null tokens for non-JSON output', async () => {
    const run = await runAgent(fake('text'), 'do it', cwd, 10_000)
    expect(run.tokens).toBeNull()
    expect(run.costUsd).toBeNull()
    expect(run.isError).toBeNull()
    expect(run.subtype).toBeNull()
    expect(run.numTurns).toBeNull()
    expect(run.rawOutput).toContain('plain text')
  })

  it('kills the agent on timeout', async () => {
    const run = await runAgent(fake('sleep'), 'do it', cwd, 200)
    expect(run.timedOut).toBe(true)
    expect(run.durationMs).toBeLessThan(2000)
  })

  it('records the signal that killed the agent', async () => {
    const run = await runAgent(fake('self-kill'), 'do it', cwd, 10_000)
    expect(run.exitCode).toBeNull()
    expect(run.timedOut).toBe(false)
    expect(run.signal).toBe('SIGKILL')
    expect(run.rawOutput).toContain('about to die')
  })

  it('records no signal for a normal exit', async () => {
    const run = await runAgent(fake('crash'), 'do it', cwd, 10_000)
    expect(run.signal).toBeNull()
  })

  it('returns a record when the agent cannot start', async () => {
    const run = await runAgent({ command: ['parsimony-no-such-binary'] }, 'do it', cwd, 10_000)
    expect(run.exitCode).toBeNull()
    expect(run.signal).toBeNull()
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

describe('isAgentInfraError', () => {
  const agent = (over: Partial<AgentRun>): AgentRun => ({
    exitCode: 1, signal: null, timedOut: false, durationMs: 1, ...NO_RESULT, isError: true, rawOutput: '', ...over,
  })

  it.each([
    { resultText: 'API Error: Request rejected (429) · rate_limit_error' },
    { resultText: 'Claude AI usage limit reached|1764633600' },
    { resultText: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' },
    { resultText: 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}' },
    { resultText: 'Invalid API key · Please run /login' },
    { resultText: 'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}' },
    { apiErrorStatus: 503 },
    { apiErrorStatus: 429 },
    { subtype: 'error_rate_limit' },
  ])('classifies %o as an infrastructure error', (over) => {
    expect(isAgentInfraError(agent(over))).toBe(true)
  })

  it('does not classify an ordinary error or a run without is_error', () => {
    expect(isAgentInfraError(agent({ subtype: 'error_max_turns' }))).toBe(false)
    expect(isAgentInfraError(agent({ resultText: 'Tests still fail after 500 lines of changes' }))).toBe(false)
    expect(isAgentInfraError(agent({ isError: false, resultText: 'rate limit' }))).toBe(false)
    expect(isAgentInfraError(agent({ isError: null, resultText: 'rate limit' }))).toBe(false)
  })

  it('keeps the patterns in one constant', () => {
    expect(AGENT_INFRA_PATTERNS.length).toBeGreaterThan(0)
  })
})

describe('agentEnvironment', () => {
  it('strips variables that change the model or endpoint and keeps auth', () => {
    const { env, stripped, anthropicApiKeyPresent } = agentEnvironment({
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'k',
      ANTHROPIC_AUTH_TOKEN: 't',
      CLAUDE_CODE_OAUTH_TOKEN: 'o',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      MAX_THINKING_TOKENS: '2',
      ANTHROPIC_MODEL: 'm',
      ANTHROPIC_SMALL_FAST_MODEL: 's',
      ANTHROPIC_BASE_URL: 'http://proxy',
    })
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'PATH'])
    expect(stripped).toEqual([
      'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'MAX_THINKING_TOKENS',
    ])
    expect(anthropicApiKeyPresent).toBe(true)
  })

  it('strips CLAUDECODE and the ANTHROPIC_DEFAULT_*_MODEL variables and records only their names', () => {
    const { env, stripped } = agentEnvironment({
      PATH: '/bin',
      CLAUDECODE: '1-secret-value',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus-secret',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'sonnet-secret',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku-secret',
      ANTHROPIC_DEFAULT_SOMETHING_ELSE: 'kept',
    })
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_DEFAULT_SOMETHING_ELSE', 'PATH'])
    expect(stripped).toEqual([
      'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'CLAUDECODE',
    ])
    expect(JSON.stringify(stripped)).not.toContain('secret')
  })

  it('reports a missing API key', () => {
    expect(agentEnvironment({ PATH: '/bin' })).toEqual({ env: { PATH: '/bin' }, stripped: [], anthropicApiKeyPresent: false })
  })
})
