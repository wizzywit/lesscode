import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { microUtilsReplacements, nativeReplacements } from 'module-replacements'
import { DIFF_FLAGS, git } from './exec.ts'
import { withFreshIndex } from './workspace.ts'

const REGISTRY = 'https://registry.npmjs.org/'
const REQUEST_TIMEOUT_MS = 15000

export interface AddedDependency {
  name: string
  dev: boolean
  manifest: string
  spec: string
}

type Manifest = { dependencies?: unknown; devDependencies?: unknown }

function parseManifest(text: string): Manifest | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Manifest) : null
  } catch {
    return null
  }
}

const entries = (value: unknown): [string, string][] =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).map(([name, spec]) => [name, String(spec)])
    : []

/** Changed and deleted manifests, read from a fresh index so flags in the agent's index cannot hide them. */
async function changedManifests(dir: string, baseCommit: string): Promise<{ changed: string[]; deleted: string[] }> {
  return withFreshIndex(dir, baseCommit, async (env) => {
    const changed = await git(dir, ['diff', '--cached', '--name-only', ...DIFF_FLAGS, '-z', baseCommit], env)
    const untracked = await git(dir, ['ls-files', '--others', '--exclude-standard', '-z'], env)
    const deleted = await git(dir, ['diff', '--cached', '--name-only', ...DIFF_FLAGS, '--diff-filter=D', '-z', baseCommit], env)
    const paths = [...changed.split('\0'), ...untracked.split('\0')]
    return { changed: [...new Set(paths)].filter(isManifestPath), deleted: deleted.split('\0').filter(isManifestPath) }
  })
}

function isManifestPath(path: string): boolean {
  const parts = path.split('/')
  return parts.at(-1) === 'package.json' && !parts.includes('node_modules')
}

async function movedFromDeleted(dir: string, baseCommit: string, deleted: string[]): Promise<Set<string>> {
  const names = new Set<string>()
  for (const path of deleted) {
    const manifest = parseManifest(await git(dir, ['show', `${baseCommit}:${path}`]).catch(() => ''))
    if (!manifest) continue
    for (const [name] of [...entries(manifest.dependencies), ...entries(manifest.devDependencies)]) names.add(name)
  }
  return names
}

/** Every dependency name any manifest in the base tree declares. */
async function baseDeclared(dir: string, baseCommit: string): Promise<Set<string>> {
  const names = new Set<string>()
  const listing = await git(dir, ['ls-tree', '-r', '--name-only', '-z', baseCommit])
  for (const path of listing.split('\0').filter(isManifestPath)) {
    const manifest = parseManifest(await git(dir, ['show', `${baseCommit}:${path}`]).catch(() => ''))
    if (!manifest) continue
    for (const [name] of [...entries(manifest.dependencies), ...entries(manifest.devDependencies)]) names.add(name)
  }
  return names
}

export async function addedDependencies(dir: string, baseCommit: string): Promise<AddedDependency[]> {
  const added: AddedDependency[] = []
  const { changed, deleted } = await changedManifests(dir, baseCommit)
  const movedNames = await movedFromDeleted(dir, baseCommit, deleted)
  const declaredAtBase = await baseDeclared(dir, baseCommit)
  for (const path of changed) {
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
    const known = new Set([
      ...declaredAtBase,
      ...(existedAtBase ? [] : movedNames),
    ])
    for (const [field, dev] of [['dependencies', false], ['devDependencies', true]] as const) {
      for (const [name, spec] of entries(after[field])) {
        if (!known.has(name)) added.push({ name, dev, manifest: path, spec })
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
      Object.hasOwn(manifest.mappings, name) &&
      manifest.mappings[name].replacements.some((id) => {
        const type = Object.hasOwn(manifest.replacements, id) ? manifest.replacements[id].type : undefined
        return type !== undefined && PLATFORM_TYPES.has(type)
      }),
    ),
  )
}

const NON_REGISTRY = /^(workspace:|file:|link:|portal:|git[+:]|github:|gitlab:|bitbucket:|gist:|https?:|\.{0,2}\/|~\/)/i
const SHORTHAND = /^[\w.-]+\/[\w.-]+(#.*)?$/

/** The package name a specifier resolves to on the public registry, or null when it is not a registry install. */
export function registryName(name: string, spec: string): string | null {
  const trimmed = spec.trim()
  if (trimmed.startsWith('npm:')) {
    const target = trimmed.slice(4)
    const at = target.lastIndexOf('@')
    return at > 0 ? target.slice(0, at) : target || null
  }
  if (NON_REGISTRY.test(trimmed) || /\.(tgz|tar\.gz)$/i.test(trimmed) || SHORTHAND.test(trimmed)) return null
  return name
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

const PUBLIC_HOSTS = new Set(['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com'])

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return null
  }
}

export async function trustedScopes(dir: string, baseCommit: string): Promise<string[]> {
  let text: string
  try {
    text = await git(dir, ['show', `${baseCommit}:.npmrc`])
  } catch {
    return []
  }
  const scopes: string[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(@[^:\s]+):registry\s*=\s*(\S+)/.exec(line)
    if (!match) continue
    const host = hostOf(match[2])
    if (host !== null && !PUBLIC_HOSTS.has(host)) scopes.push(match[1])
  }
  return scopes
}
