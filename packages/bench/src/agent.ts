import { exec } from './exec.ts'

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
  rawOutput: string
}

type ResultFields = Pick<AgentRun, 'tokens' | 'costUsd' | 'isError' | 'subtype' | 'numTurns' | 'modelUsage'>

export const NO_RESULT: ResultFields = {
  tokens: null,
  costUsd: null,
  isError: null,
  subtype: null,
  numTurns: null,
  modelUsage: null,
}

export const totalTokens = (tokens: TokenUsage | null): number | null =>
  tokens ? tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation : null

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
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
  return {
    tokens:
      input !== null && output !== null
        ? {
            input,
            output,
            cacheRead: num(usage.cache_read_input_tokens) ?? 0,
            cacheCreation: num(usage.cache_creation_input_tokens) ?? 0,
          }
        : null,
    costUsd: num(json.total_cost_usd),
    isError: typeof json.is_error === 'boolean' ? json.is_error : null,
    subtype: typeof json.subtype === 'string' ? json.subtype : null,
    numTurns: num(json.num_turns),
    modelUsage: isObject(json.modelUsage) ? json.modelUsage : null,
  }
}

export async function runAgent(
  config: AgentConfig,
  prompt: string,
  cwd: string,
  timeoutMs: number,
  graceMs?: number,
): Promise<AgentRun> {
  const [bin, ...args] = config.command
  const result = await exec(bin, [...args, prompt], { cwd, timeoutMs, graceMs })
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
