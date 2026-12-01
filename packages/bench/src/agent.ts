import { type ChildProcess, spawn } from 'node:child_process'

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

const KILL_GRACE_MS = 5000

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

export function runAgent(
  config: AgentConfig,
  prompt: string,
  cwd: string,
  timeoutMs: number,
): Promise<AgentRun> {
  const start = Date.now()
  return new Promise((resolve) => {
    const [bin, ...args] = config.command
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let killTimer: NodeJS.Timeout | undefined

    let child: ChildProcess
    try {
      child = spawn(bin, [...args, prompt], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - start,
        tokens: null,
        costUsd: null,
        rawOutput: err instanceof Error ? err.message : String(err),
      })
      return
    }
    child.stdout!.on('data', (d: Buffer) => { stdout += d })
    child.stderr!.on('data', (d: Buffer) => { stderr += d })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS)
    }, timeoutMs)

    const finish = (run: Omit<AgentRun, 'durationMs'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve({ ...run, durationMs: Date.now() - start })
    }

    child.on('error', (err) =>
      finish({
        exitCode: null,
        timedOut: false,
        tokens: null,
        costUsd: null,
        rawOutput: stdout + stderr + err.message,
      }),
    )
    child.on('close', (code) =>
      finish({ exitCode: code, timedOut, ...parseUsage(stdout), rawOutput: stdout + stderr }),
    )
  })
}
