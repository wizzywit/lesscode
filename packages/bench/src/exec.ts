import { type ChildProcess, spawn } from 'node:child_process'
import type { Readable } from 'node:stream'

export interface ExecResult {
  exitCode: number | null
  /** The signal that ended the process, when a signal ended it. */
  signal: string | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  /** Set when the process could not be started. */
  error: string | null
}

export interface ExecOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** Time between SIGTERM and SIGKILL to the process group after a timeout. */
  graceMs?: number
}

const DEFAULT_GRACE_MS = 5000
/** How long to keep reading output after the process exits before closing the pipes. */
const DRAIN_MS = 500
const GIT_TIMEOUT_MS = 600000

const live = new Set<number>()

export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    // The group is already gone.
  }
}

/** Kills every process group this module started that is still running. */
export function killAll(): void {
  for (const pid of live) killGroup(pid, 'SIGKILL')
}

/** Variables that point git at another repository, index or config. */
const GIT_REDIRECTS = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
])

/** The harness's environment without git redirects, for children that start git themselves. */
export function inheritedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (!GIT_REDIRECTS.has(name) && !/^GIT_CONFIG_(KEY|VALUE)_/.test(name)) env[name] = value
  }
  return env
}

const closed = (stream: Readable): Promise<void> =>
  new Promise((resolve) => {
    if (stream.closed || stream.destroyed) resolve()
    else stream.once('close', () => resolve())
  })

/**
 * Runs a command in its own process group. A timeout kills the whole group, and the result
 * does not wait for descendants that outlive the command and keep its output open. Without
 * `env`, the child gets `inheritedEnv()`.
 */
export function exec(bin: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  const { cwd, env = inheritedEnv(), timeoutMs, graceMs = DEFAULT_GRACE_MS } = options
  const start = Date.now()
  return new Promise((resolve) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let timedOut = false
    let settled = false
    let killTimer: NodeJS.Timeout | undefined

    let child: ChildProcess
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    } catch (err) {
      resolve({ exitCode: null, signal: null, timedOut: false, durationMs: Date.now() - start, stdout: '', stderr: '', error: message(err) })
      return
    }
    const pid = child.pid
    if (pid !== undefined) live.add(pid)
    const streams = [child.stdout!, child.stderr!]
    child.stdout!.on('data', (d: Buffer) => stdout.push(d))
    child.stderr!.on('data', (d: Buffer) => stderr.push(d))

    const timer =
      timeoutMs === undefined || pid === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true
            killGroup(pid, 'SIGTERM')
            killTimer = setTimeout(() => killGroup(pid, 'SIGKILL'), graceMs)
          }, timeoutMs)

    const finish = (exitCode: number | null, signal: string | null, error: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (pid !== undefined) {
        killGroup(pid, 'SIGKILL')
        live.delete(pid)
      }
      let drainTimer: NodeJS.Timeout | undefined
      const drained = new Promise<void>((r) => { drainTimer = setTimeout(r, DRAIN_MS) })
      void Promise.race([Promise.all(streams.map(closed)), drained]).then(() => {
        clearTimeout(drainTimer)
        for (const s of streams) s.destroy()
        resolve({
          exitCode,
          signal,
          timedOut,
          durationMs: Date.now() - start,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          error,
        })
      })
    }

    child.on('error', (err) => finish(null, null, err.message))
    child.on('exit', (code, signal) => finish(code, signal, null))
  })
}

/** Runs a shell command line. */
export function sh(cmd: string, cwd: string, timeoutMs: number, graceMs?: number, env?: NodeJS.ProcessEnv): Promise<ExecResult> {
  return exec('sh', ['-c', cmd], { cwd, timeoutMs, graceMs, env })
}

export const succeeded = (result: ExecResult): boolean => result.exitCode === 0 && !result.timedOut

/** A short description of why a command did not succeed. */
export function failure(what: string, result: ExecResult): string {
  const reason = result.error ?? (result.timedOut ? 'timed out' : `exited with ${result.exitCode}`)
  return `${what} ${reason}\n${result.stderr.trim()}`.trim()
}

/**
 * Settings that keep the user's and the workspace's git config from changing what the
 * harness clones, stages and diffs.
 */
const GIT_FLAGS = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.quotePath=false',
  '-c', 'core.excludesFile=',
  '-c', 'core.attributesFile=',
  '-c', 'core.bigFileThreshold=2g',
  '-c', 'core.sparseCheckout=false',
]

/** Flags for every diff the harness reads. */
export const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-renames']

/** Inherited variables git still needs to reach a remote; every other GIT_* is dropped. */
const GIT_TRANSPORT = new Set(['GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_ASKPASS'])

function gitEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_') || GIT_TRANSPORT.has(name)) env[name] = value
  }
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', ...overrides }
}

/**
 * Runs git without the user's global or system config and without GIT_* variables inherited
 * from the parent, which could point it at another repository or index; throws when git fails.
 * `env` adds variables for this call, such as GIT_INDEX_FILE.
 */
export async function git(cwd: string | undefined, args: string[], env: Record<string, string> = {}): Promise<string> {
  const result = await exec('git', [...GIT_FLAGS, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS, env: gitEnv(env) })
  if (!succeeded(result)) throw new Error(failure(`git ${args[0]}`, result))
  return result.stdout
}
