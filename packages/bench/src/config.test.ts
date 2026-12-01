import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { parseBenchConfig } from './config.ts'

const valid = {
  tasksDir: 'bench/tasks',
  resultsDir: 'bench-results',
  agent: { command: ['claude', '-p'] },
  variants: [{ name: 'baseline' }, { name: 'with', setup: 'echo hi' }],
}

describe('parseBenchConfig', () => {
  it('accepts a valid config', () => {
    expect(parseBenchConfig(valid)).toEqual(valid)
  })

  it('keeps an optional model', () => {
    expect(parseBenchConfig({ ...valid, model: 'opus' }).model).toBe('opus')
  })

  it('keeps an optional keepWorkspaces flag', () => {
    expect(parseBenchConfig({ ...valid, keepWorkspaces: true }).keepWorkspaces).toBe(true)
    expect(parseBenchConfig(valid)).not.toHaveProperty('keepWorkspaces')
  })

  it.each([
    [null, '(root)'],
    [{ ...valid, tasksDir: 1 }, 'tasksDir'],
    [{ ...valid, resultsDir: '' }, 'resultsDir'],
    [{ ...valid, agent: {} }, 'agent.command'],
    [{ ...valid, agent: { command: [] } }, 'agent.command'],
    [{ ...valid, agent: { command: ['claude', 2] } }, 'agent.command'],
    [{ ...valid, agent: 'claude' }, 'agent.command'],
    [{ ...valid, variants: [] }, 'variants'],
    [{ ...valid, variants: [{}] }, 'variants[0].name'],
    [{ ...valid, variants: [{ name: 'a', setup: 3 }] }, 'variants[0].setup'],
    [{ ...valid, variants: [{ name: 'a' }, { name: 'a' }] }, 'variants'],
    [{ ...valid, model: 5 }, 'model'],
    [{ ...valid, keepWorkspaces: 'yes' }, 'keepWorkspaces'],
  ])('rejects %j naming %s', (raw, field) => {
    expect(() => parseBenchConfig(raw, 'cfg.json')).toThrow(`cfg.json: "${field}"`)
  })
})

describe('bench.config.json', () => {
  it('runs an isolated Claude on the chosen model', async () => {
    const raw: unknown = JSON.parse(await readFile(new URL('../../../bench.config.json', import.meta.url), 'utf8'))
    const config = parseBenchConfig(raw)
    expect(config.model).toBe('claude-sonnet-5-5')
    expect(config.agent.command).toEqual([
      'claude', '-p', '--output-format', 'json', '--permission-mode', 'acceptEdits',
      '--disallowedTools', 'WebFetch,WebSearch',
      '--setting-sources', 'project,local', '--strict-mcp-config', '--no-session-persistence',
    ])
  })
})
