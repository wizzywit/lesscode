import { exec } from './exec.ts'

export interface AgentConfig {
  command: string[]
}

export interface AgentRun {
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  tokens: { input: number; output: number } | null
  costUsd: number | null
  rawOutput: string
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

function parseUsage(stdout: string): Pick<AgentRun, 'tokens' | 'costUsd'> {
  const line = stdout
    .split('\n')
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith('{'))
  if (!line) return { tokens: null, costUsd: null }
  try {
    const json = JSON.parse(line) as { usage?: Record<string, unknown>; total_cost_usd?: unknown }
    const input = num(json.usage?.input_tokens)
    const output = num(json.usage?.output_tokens)
    return {
      tokens: input !== null && output !== null ? { input, output } : null,
      costUsd: num(json.total_cost_usd),
    }
  } catch {
    return { tokens: null, costUsd: null }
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
    return { exitCode: null, timedOut: false, durationMs: result.durationMs, tokens: null, costUsd: null, rawOutput }
  }
  return {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    ...parseUsage(result.stdout),
    rawOutput,
  }
}
