import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { microUtilsReplacements, nativeReplacements } from 'module-replacements'

const run = promisify(execFile)
const REGISTRY = 'https://registry.npmjs.org/'
const REQUEST_TIMEOUT_MS = 15000

export interface AddedDependency {
  name: string
  dev: boolean
  manifest: string
}

type Manifest = { dependencies?: unknown; devDependencies?: unknown }

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout
}

function parseManifest(text: string): Manifest | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Manifest) : null
  } catch {
    return null
  }
}

const keys = (value: unknown): string[] =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : []

async function changedManifests(dir: string, baseCommit: string): Promise<string[]> {
  const changed = await git(dir, ['diff', '--name-only', '-z', baseCommit])
  const untracked = await git(dir, ['ls-files', '--others', '--exclude-standard', '-z'])
  const paths = [...changed.split('\0'), ...untracked.split('\0')]
  return [...new Set(paths)].filter((p) => {
    const parts = p.split('/')
    return parts.at(-1) === 'package.json' && !parts.includes('node_modules')
  })
}

export async function addedDependencies(dir: string, baseCommit: string): Promise<AddedDependency[]> {
  const added: AddedDependency[] = []
  for (const path of await changedManifests(dir, baseCommit)) {
    let after: Manifest | null
    try {
      after = parseManifest(await readFile(join(dir, path), 'utf8'))
    } catch {
      continue
    }
    if (!after) continue

    let before: Manifest = {}
    let existedAtBase = true
    try {
      const baseText = await git(dir, ['show', `${baseCommit}:${path}`])
      const parsed = parseManifest(baseText)
      if (!parsed) continue
      before = parsed
    } catch {
      existedAtBase = false
    }
    const known = new Set(existedAtBase ? [...keys(before.dependencies), ...keys(before.devDependencies)] : [])
    for (const [field, dev] of [['dependencies', false], ['devDependencies', true]] as const) {
      for (const name of keys(after[field])) {
        if (!known.has(name)) added.push({ name, dev, manifest: path })
      }
    }
  }
  return added
}

const PLATFORM_TYPES = new Set(['native', 'simple'])
const PLATFORM_MANIFESTS = [nativeReplacements, microUtilsReplacements]

export function platformCovered(names: string[]): string[] {
  return names.filter((name) =>
    PLATFORM_MANIFESTS.some((manifest) =>
      manifest.mappings[name]?.replacements.some((id) => {
        const type = manifest.replacements[id]?.type
        return type !== undefined && PLATFORM_TYPES.has(type)
      }),
    ),
  )
}

const registryUrl = (name: string): string =>
  REGISTRY + encodeURIComponent(name).replace(/^%40/, '@').replace('%2F', '%2f')

export async function missingFromRegistry(
  names: string[],
  fetchFn: typeof fetch = fetch,
): Promise<string[] | null> {
  try {
    const statuses = await Promise.all(
      names.map(async (name) => {
        const res = await fetchFn(registryUrl(name), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        return { name, status: res.status }
      }),
    )
    if (statuses.some(({ status }) => status !== 404 && !(status >= 200 && status < 300))) return null
    return statuses.filter(({ status }) => status === 404).map(({ name }) => name)
  } catch {
    return null
  }
}

export async function trustedScopes(dir: string): Promise<string[]> {
  let text: string
  try {
    text = await readFile(join(dir, '.npmrc'), 'utf8')
  } catch {
    return []
  }
  const scopes: string[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(@[^:\s]+):registry\s*=/.exec(line)
    if (match) scopes.push(match[1])
  }
  return scopes
}
