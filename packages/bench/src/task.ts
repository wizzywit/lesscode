import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface BenchTask {
  id: string
  repo: string
  commit: string
  prompt: string
  setup?: string
  test: string
  expectedReuse: { symbol: string; from: string; alternatives?: string[] }[]
  timeoutMinutes?: number
}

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
  const expectedReuse = reuse.map((entry: unknown, i) => {
    const e = entry as Record<string, unknown> | null
    if (typeof e?.symbol !== 'string' || typeof e.from !== 'string') {
      fail(folder, 'expectedReuse', `entry ${i} must have string "symbol" and "from"`)
    }
    const alternatives = e.alternatives
    if (alternatives === undefined) return { symbol: e.symbol, from: e.from }
    if (!Array.isArray(alternatives) || !alternatives.every((a) => typeof a === 'string' && a !== '')) {
      fail(folder, 'expectedReuse', `entry ${i} "alternatives" must be an array of non-empty strings`)
    }
    return { symbol: e.symbol, from: e.from, alternatives: alternatives as string[] }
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
  return task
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
    tasks.push(parseTask(folder, raw))
  }
  return tasks.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
