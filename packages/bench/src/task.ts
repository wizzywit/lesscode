import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export interface BenchTask {
  id: string
  repo: string
  commit: string
  prompt: string
  setup?: string
  test: string
  expectedReuse: ExpectedReuse[]
  timeoutMinutes: number
  /**
   * Repo-relative paths of tests the agent never sees. They are applied for the base test run
   * and again, over whatever the agent wrote there, for the final test run.
   */
  heldOut?: string[]
  /**
   * Runs only the held-out tests, with no typecheck and none of the agent's own or the repo's
   * other tests. It tells whether the feature works, apart from whether the whole change is clean.
   */
  heldOutTest?: string
  /** The task's `held-out/` folder, which holds each heldOut file at its repo-relative path. Set with heldOut. */
  heldOutDir?: string
}

/**
 * What an expected helper is. `symbol` (the default): an export named `symbol` of the file `from`.
 * `package`: the npm package `from` itself. `module`: the repo file `from`, whatever it exports.
 * `global`: the platform API `from.symbol`, such as `Intl.Collator`, which nothing exports.
 */
export const REUSE_KINDS = ['symbol', 'package', 'module', 'global'] as const
export type ReuseKind = (typeof REUSE_KINDS)[number]

export interface ExpectedReuse {
  symbol: string
  from: string
  kind?: ReuseKind
  alternatives?: string[]
}

const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
const GLOBAL_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/

export const HELD_OUT_FOLDER = 'held-out'

const DEFAULT_TIMEOUT_MINUTES = 30

function fail(folder: string, field: string, problem: string): never {
  throw new Error(`task "${folder}": field "${field}" ${problem}`)
}

function requireString(folder: string, raw: Record<string, unknown>, field: string): string {
  const value = raw[field]
  if (typeof value !== 'string' || value === '') fail(folder, field, 'must be a non-empty string')
  return value
}

function parseTask(folder: string, raw: unknown): BenchTask {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail(folder, 'task.json', 'must be a JSON object')
  }
  const obj = raw as Record<string, unknown>

  const id = requireString(folder, obj, 'id')
  if (id !== folder) fail(folder, 'id', `is "${id}" but must match the folder name`)

  const commit = requireString(folder, obj, 'commit')
  if (!/^[0-9a-f]{40}$/.test(commit)) fail(folder, 'commit', 'must be 40 lowercase hex characters')

  const reuse = obj.expectedReuse
  if (!Array.isArray(reuse)) fail(folder, 'expectedReuse', 'must be an array')
  const expectedReuse = reuse.map((entry: unknown, i): ExpectedReuse => {
    const e = entry as Record<string, unknown> | null
    if (typeof e?.symbol !== 'string' || typeof e.from !== 'string') {
      fail(folder, 'expectedReuse', `entry ${i} must have string "symbol" and "from"`)
    }
    const out: ExpectedReuse = { symbol: e.symbol, from: e.from }
    if (e.kind !== undefined) {
      if (!REUSE_KINDS.includes(e.kind as ReuseKind)) fail(folder, 'expectedReuse', `entry ${i} "kind" must be one of ${REUSE_KINDS.join(', ')}`)
      out.kind = e.kind as ReuseKind
      if (out.kind === 'package' && !PACKAGE_NAME.test(e.from)) fail(folder, 'expectedReuse', `entry ${i} "from" must be a package name`)
      if (out.kind === 'global' && !GLOBAL_NAME.test(e.from)) fail(folder, 'expectedReuse', `entry ${i} "from" must be a global name such as Intl`)
    }
    const alternatives = e.alternatives
    if (alternatives === undefined) return out
    if (!Array.isArray(alternatives) || !alternatives.every((a) => typeof a === 'string' && a !== '')) {
      fail(folder, 'expectedReuse', `entry ${i} "alternatives" must be an array of non-empty strings`)
    }
    out.alternatives = alternatives as string[]
    return out
  })

  const timeout = obj.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
    fail(folder, 'timeoutMinutes', 'must be a positive number')
  }

  const task: BenchTask = {
    id,
    repo: requireString(folder, obj, 'repo'),
    commit,
    prompt: requireString(folder, obj, 'prompt'),
    test: requireString(folder, obj, 'test'),
    expectedReuse,
    timeoutMinutes: timeout,
  }
  if (obj.setup !== undefined) task.setup = requireString(folder, obj, 'setup')
  if (obj.heldOut !== undefined) task.heldOut = parseHeldOut(folder, obj.heldOut)
  if (obj.heldOutTest !== undefined) {
    task.heldOutTest = requireString(folder, obj, 'heldOutTest')
    if (!task.heldOut?.length) fail(folder, 'heldOutTest', 'needs a non-empty "heldOut"')
  }
  return task
}

function parseHeldOut(folder: string, raw: unknown): string[] {
  if (!Array.isArray(raw)) fail(folder, 'heldOut', 'must be an array of repo-relative paths')
  const paths = raw.map((path: unknown, i) => {
    const parts = typeof path === 'string' ? path.split('/') : []
    if (
      typeof path !== 'string' || path === '' || path.includes('\\') ||
      parts.some((p) => p === '' || p === '.' || p === '..' || p.toLowerCase() === '.git')
    ) {
      fail(folder, 'heldOut', `entry ${i} must be a relative path without "..", "." or ".git" segments`)
    }
    return path
  })
  const duplicate = paths.find((p, i) => paths.indexOf(p) !== i)
  if (duplicate !== undefined) fail(folder, 'heldOut', `lists "${duplicate}" twice`)
  return paths
}

async function checkHeldOut(folder: string, task: BenchTask, heldOutDir: string): Promise<void> {
  for (const path of task.heldOut ?? []) {
    const file = join(heldOutDir, path)
    const isFile = await lstat(file).then((s) => s.isFile(), () => false)
    if (!isFile) fail(folder, 'heldOut', `lists "${path}", but ${HELD_OUT_FOLDER}/${path} is not a file`)
  }
}

export async function loadTasks(dir: string): Promise<BenchTask[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  const tasks: BenchTask[] = []
  for (const folder of folders) {
    let text: string
    try {
      text = await readFile(join(dir, folder, 'task.json'), 'utf8')
    } catch {
      fail(folder, 'task.json', 'is missing or unreadable')
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      fail(folder, 'task.json', 'is not valid JSON')
    }
    const task = parseTask(folder, raw)
    if (task.heldOut) {
      task.heldOutDir = resolve(dir, folder, HELD_OUT_FOLDER)
      await checkHeldOut(folder, task, task.heldOutDir)
    }
    tasks.push(task)
  }
  return tasks.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
