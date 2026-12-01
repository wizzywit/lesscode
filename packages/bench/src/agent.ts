import { isObject } from './config.ts'
import { exec, inheritedEnv } from './exec.ts'

export interface AgentConfig {
  command: string[]
}

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheCreation: number
}

export interface AgentRun {
  exitCode: number | null
  /** The signal that ended the agent, when a signal ended it. */
  signal: string | null
  timedOut: boolean
  durationMs: number
  tokens: TokenUsage | null
  costUsd: number | null
  isError: boolean | null
  subtype: string | null
  numTurns: number | null
  modelUsage: Record<string, unknown> | null
  /** The `api_error_status` of the result, when the API returned an error. */
  apiErrorStatus: number | string | null
  /** The `result` text: the agent's last message, or the error message. */
  resultText: string | null
  /** How many tool calls were denied permission. */
  permissionDenials: number | null
  rawOutput: string
}

type ResultFields = Omit<AgentRun, 'exitCode' | 'signal' | 'timedOut' | 'durationMs' | 'rawOutput'>

export const NO_RESULT: ResultFields = {
  tokens: null,
  costUsd: null,
  isError: null,
  subtype: null,
  numTurns: null,
  modelUsage: null,
  apiErrorStatus: null,
  resultText: null,
  permissionDenials: null,
}

/**
 * Error text of a run that failed because of the API, not the agent's work: rate and usage
 * limits, overload, server errors and authentication failures.
 */
export const AGENT_INFRA_PATTERNS: readonly RegExp[] = [
  /rate[ _-]?limit/i,
  /usage limit/i,
  /overloaded/i,
  /API Error:?\s*\(?(?:401|429|5\d\d)\b/i,
  /\((?:429|529)\)/,
  /^api_error_status (?:401|429|5\d\d)$/m,
  /authentication_error|authentication failed|invalid api key|oauth token has expired/i,
]

/** An is_error result whose subtype, API error status or result text matches AGENT_INFRA_PATTERNS. */
export function isAgentInfraError(agent: AgentRun): boolean {
  if (agent.isError !== true) return false
  const text = [
    agent.subtype ?? '',
    agent.apiErrorStatus === null ? '' : `api_error_status ${agent.apiErrorStatus}`,
    agent.resultText ?? '',
  ].join('\n')
  return AGENT_INFRA_PATTERNS.some((p) => p.test(text))
}

/** Variables kept for the agent although their names match a stripped prefix: they carry its login. */
const AGENT_AUTH = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'])
const AGENT_STRIPPED = new Set(['MAX_THINKING_TOKENS', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_BASE_URL', 'CLAUDECODE'])
const AGENT_STRIPPED_PATTERN = /^ANTHROPIC_DEFAULT_.+_MODEL$/

export interface AgentEnvironment {
  env: NodeJS.ProcessEnv
  /** Names of the variables removed, never their values. */
  stripped: string[]
  anthropicApiKeyPresent: boolean
}

/**
 * The agent's environment: the harness's own, without variables that change the model, the
 * endpoint or Claude Code's behaviour. Auth variables stay.
 */
export function agentEnvironment(base: NodeJS.ProcessEnv = inheritedEnv()): AgentEnvironment {
  const env: NodeJS.ProcessEnv = {}
  const stripped: string[] = []
  for (const [name, value] of Object.entries(base)) {
    const strip = !AGENT_AUTH.has(name) && (name.startsWith('CLAUDE_CODE_') || AGENT_STRIPPED.has(name) || AGENT_STRIPPED_PATTERN.test(name))
    if (strip) stripped.push(name)
    else env[name] = value
  }
  return { env, stripped: stripped.sort(), anthropicApiKeyPresent: base.ANTHROPIC_API_KEY !== undefined }
}

export const totalTokens = (tokens: TokenUsage | null): number | null =>
  tokens ? tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation : null

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Token totals summed over every model in `modelUsage`, or null when it holds no counts. */
function modelUsageTokens(modelUsage: Record<string, unknown> | null): TokenUsage | null {
  const models = Object.values(modelUsage ?? {}).filter(isObject)
  const counted = models.filter((m) => num(m.inputTokens) !== null && num(m.outputTokens) !== null)
  if (!counted.length) return null
  const total = (field: string): number => counted.reduce((n, m) => n + (num(m[field]) ?? 0), 0)
  return {
    input: total('inputTokens'),
    output: total('outputTokens'),
    cacheRead: total('cacheReadInputTokens'),
    cacheCreation: total('cacheCreationInputTokens'),
  }
}

/** Reads Claude's `--output-format json` result: the whole output, else its last JSON line. */
function parseResult(stdout: string): ResultFields {
  const line = stdout
    .split('\n')
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith('{'))
  const json = parseJson(stdout.trim()) ?? (line ? parseJson(line) : null)
  if (!json) return NO_RESULT
  const usage = isObject(json.usage) ? json.usage : {}
  const input = num(usage.input_tokens)
  const output = num(usage.output_tokens)
  const modelUsage = isObject(json.modelUsage) ? json.modelUsage : null
  const status = json.api_error_status
  return {
    tokens: modelUsageTokens(modelUsage) ?? (
      input !== null && output !== null
        ? {
            input,
            output,
            cacheRead: num(usage.cache_read_input_tokens) ?? 0,
            cacheCreation: num(usage.cache_creation_input_tokens) ?? 0,
          }
        : null),
    costUsd: num(json.total_cost_usd),
    isError: typeof json.is_error === 'boolean' ? json.is_error : null,
    subtype: typeof json.subtype === 'string' ? json.subtype : null,
    numTurns: num(json.num_turns),
    modelUsage,
    apiErrorStatus: typeof status === 'number' || (typeof status === 'string' && status !== '') ? status : null,
    resultText: typeof json.result === 'string' ? json.result : null,
    permissionDenials: Array.isArray(json.permission_denials) ? json.permission_denials.length : null,
  }
}

export async function runAgent(
  config: AgentConfig,
  prompt: string,
  cwd: string,
  timeoutMs: number,
  graceMs?: number,
  env?: NodeJS.ProcessEnv,
): Promise<AgentRun> {
  const [bin, ...args] = config.command
  const result = await exec(bin, [...args, prompt], { cwd, timeoutMs, graceMs, env })
  const rawOutput = result.stdout + result.stderr + (result.error ?? '')
  if (result.error !== null) {
    return { exitCode: null, signal: null, timedOut: false, durationMs: result.durationMs, ...NO_RESULT, rawOutput }
  }
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    ...parseResult(result.stdout),
    rawOutput,
  }
}
