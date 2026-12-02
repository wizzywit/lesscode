import type { AgentConfig } from './agent.ts'

export interface Variant {
  name: string
  setup?: string
}

export interface BenchConfig {
  tasksDir: string
  resultsDir: string
  agent: AgentConfig
  variants: Variant[]
  /** Passed to the agent as `--model <model>` when set. */
  model?: string
  /** Keeps every workspace; by default only runs that are not ok keep theirs. */
  keepWorkspaces?: boolean
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Checks a parsed bench.config.json and names the first field that is wrong. */
export function parseBenchConfig(raw: unknown, source = 'bench.config.json'): BenchConfig {
  const fail = (field: string, problem: string): never => {
    throw new Error(`${source}: "${field}" ${problem}`)
  }
  if (!isObject(raw)) return fail('(root)', 'must be a JSON object')
  if (!isText(raw.tasksDir)) fail('tasksDir', 'must be a non-empty string')
  if (!isText(raw.resultsDir)) fail('resultsDir', 'must be a non-empty string')
  const agent = raw.agent
  if (!isObject(agent) || !Array.isArray(agent.command) || !agent.command.length || !agent.command.every(isText)) {
    fail('agent.command', 'must be a non-empty array of non-empty strings')
  }
  if (!Array.isArray(raw.variants) || !raw.variants.length) fail('variants', 'must be a non-empty array')
  const variants = (raw.variants as unknown[]).map((v, i): Variant => {
    if (!isObject(v) || !isText(v.name)) return fail(`variants[${i}].name`, 'must be a non-empty string')
    if (v.setup !== undefined && !isText(v.setup)) fail(`variants[${i}].setup`, 'must be a non-empty string')
    return v.setup === undefined ? { name: v.name } : { name: v.name, setup: v.setup as string }
  })
  const names = variants.map((v) => v.name)
  const duplicate = names.find((n, i) => names.indexOf(n) !== i)
  if (duplicate !== undefined) fail('variants', `has the name "${duplicate}" twice`)
  if (raw.model !== undefined && !isText(raw.model)) fail('model', 'must be a non-empty string')
  if (raw.keepWorkspaces !== undefined && typeof raw.keepWorkspaces !== 'boolean') fail('keepWorkspaces', 'must be true or false')

  const config: BenchConfig = {
    tasksDir: raw.tasksDir as string,
    resultsDir: raw.resultsDir as string,
    agent: { command: (agent as { command: string[] }).command },
    variants,
  }
  if (raw.model !== undefined) config.model = raw.model as string
  if (raw.keepWorkspaces !== undefined) config.keepWorkspaces = raw.keepWorkspaces as boolean
  return config
}
