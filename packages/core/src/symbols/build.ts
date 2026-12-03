import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { classifyPath } from '../size/count.ts'
import { extractFile } from './extract.ts'
import { gitOutput } from './git.ts'
import { createResolver, DEPENDENCY_OPTIONS } from './resolve.ts'
import type { ExportedSymbol, FileRecord } from './types.ts'

export interface DependencyExports {
  package: string
  version: string
  exports: ExportedSymbol[]
  dir: string
  entries: string[]
}

export interface SymbolIndex {
  version: 1
  /** Version of what the extractor and the dependency walk write; records of another version are rebuilt. */
  extractorVersion: number
  root: string
  files: Record<string, FileRecord>
  dependencies: Record<string, DependencyExports>
  /** Fingerprint of what module resolution reads besides source files; unchanged files keep their resolutions while it holds. */
  resolutionKey?: string
  /** The resolution key plus every package import and the folder it comes from; while it holds, the dependency entries are kept. */
  dependencyKey?: string
  /** When the build that wrote this index started; mtimes from then on are not trusted. */
  startedAt?: number
}

export interface UpdateOptions {
  cacheFile?: string
  dependencies?: boolean
  extract?: typeof extractFile
  resolver?: typeof createResolver
}

/** Bump it in any change that alters what `extractFile`, the dependency walk or a record field means. */
export const EXTRACTOR_VERSION = 1

const MAX_BYTES = 1024 * 1024
const MAX_DEPTH = 5
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/

export async function defaultCacheFile(root: string): Promise<string> {
  const dir = (await gitOutput(root, ['rev-parse', '--git-dir'])).trim()
  return join(isAbsolute(dir) ? dir : join(root, dir), 'lesscode', 'symbols-v1.json')
}

/** Whether the index holds a path: a source file by `classifyPath` with a code extension, `.d.ts` excluded. */
export const isIndexable = (path: string): boolean =>
  SOURCE_EXT.test(path) && !path.endsWith('.d.ts') && classifyPath(path) === 'source'

const listFiles = async (root: string): Promise<string[]> => {
  const [all, deleted] = await Promise.all([
    gitOutput(root, ['ls-files', '-z', '-co', '--exclude-standard']),
    gitOutput(root, ['ls-files', '-z', '--deleted']),
  ])
  const gone = new Set(deleted.split('\0').filter(Boolean))
  return [...new Set(all.split('\0').filter(Boolean))].filter((p) => !gone.has(p)).sort()
}

/** Manifests, lockfiles and JSON configs (tsconfig and what it extends): resolution depends on their content. */
const RESOLUTION_INPUT = /(?:\.json|(?:^|\/)(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?))$/

/** Files a package manager rewrites on every install (pnpm, npm, yarn 1, yarn berry). */
const INSTALL_STATE = ['.modules.yaml', '.package-lock.json', '.yarn-integrity', '.yarn-state.yml']

const statKey = async (file: string): Promise<string> => {
  try {
    const { size, mtimeMs } = await stat(file)
    return `${size}:${mtimeMs}`
  } catch {
    return 'none'
  }
}

/** A JSON file or lockfile by content; one over 1 MB, which is data rather than config, by size and mtime. */
const contentKey = async (file: string): Promise<string> => {
  try {
    const { size, mtimeMs } = await stat(file)
    if (size > MAX_BYTES) return `large:${size}:${mtimeMs}`
    return createHash('sha256').update(await readFile(file)).digest('hex')
  } catch {
    return 'unreadable'
  }
}

/**
 * Fingerprint of what module resolution reads besides source files: the listed paths, the content
 * of JSON files and lockfiles, and the install state (node_modules and the package manager's
 * state files) of the root and of every folder with a listed package.json.
 */
const resolutionKeyOf = async (root: string, paths: string[]): Promise<string> => {
  const inputs = paths.filter((p) => RESOLUTION_INPUT.test(p))
  const packageDirs = [...new Set(['.', ...paths.filter((p) => p === 'package.json' || p.endsWith('/package.json')).map(dirname)])].sort()
  const installFiles = packageDirs.flatMap((d) => ['', ...INSTALL_STATE].map((f) => join(root, d, 'node_modules', f)))
  const [contents, installs] = await Promise.all([
    Promise.all(inputs.map((p) => contentKey(join(root, p)))),
    Promise.all(installFiles.map(statKey)),
  ])
  const hash = createHash('sha256')
  for (const path of paths) hash.update(`${path}\0`)
  inputs.forEach((p, i) => hash.update(`${p}\0${contents[i]}\0`))
  installFiles.forEach((f, i) => hash.update(`${relative(root, f)}\0${installs[i]}\0`))
  return hash.digest('hex')
}

/** Changes within this margin of the previous build are not trusted to the stat check (coarse mtimes, clock skew). */
const RACY_MARGIN_MS = 2000

const validDependency = (d: unknown): d is DependencyExports => {
  const dep = d as Partial<DependencyExports> | null
  return (
    !!dep &&
    typeof dep.package === 'string' &&
    typeof dep.version === 'string' &&
    typeof dep.dir === 'string' &&
    Array.isArray(dep.entries) &&
    Array.isArray(dep.exports)
  )
}

const loadCache = async (cacheFile: string, root: string): Promise<(SymbolIndex & { writtenAt: number }) | null> => {
  try {
    const [text, info] = await Promise.all([readFile(cacheFile, 'utf8'), stat(cacheFile)])
    const parsed = JSON.parse(text) as Partial<SymbolIndex> | null
    if (parsed?.version !== 1 || parsed.extractorVersion !== EXTRACTOR_VERSION || parsed.root !== root) return null
    if (!parsed.files || typeof parsed.files !== 'object') return null
    const { resolutionKey, startedAt } = parsed
    const writtenAt = info.mtimeMs
    const dependencies: Record<string, DependencyExports> = {}
    let dropped = false
    for (const [key, dep] of Object.entries(parsed.dependencies ?? {})) {
      if (validDependency(dep)) dependencies[key] = dep
      else dropped = true
    }
    // a dropped entry must be extracted again, which a matching dependency key would skip
    const dependencyKey = dropped ? undefined : parsed.dependencyKey
    return { version: 1, extractorVersion: EXTRACTOR_VERSION, root, files: parsed.files, dependencies, resolutionKey, dependencyKey, startedAt, writtenAt }
  } catch {
    return null
  }
}

const writeAtomic = async (file: string, text: string): Promise<void> => {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tmp, text)
  try {
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

const readPackageVersion = async (packageDir: string): Promise<string> => {
  try {
    const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const packageDirOf = (entry: string, name: string): string | null => {
  const marker = `${sep}node_modules${sep}${name.split('/').join(sep)}${sep}`
  const at = entry.lastIndexOf(marker)
  return at < 0 ? null : entry.slice(0, at + marker.length - 1)
}

const namespaceSymbol = (name: string): ExportedSymbol => ({
  name,
  kind: 'namespace',
  line: 1,
  signature: `namespace ${name}`,
  doc: '',
  uses: [],
})

async function extractDependency(entries: string[], extract: typeof extractFile): Promise<ExportedSymbol[]> {
  const memo = new Map<string, ExportedSymbol[]>()
  const stack = new Map<string, number>()
  let low = Infinity
  const walk = async (file: string, depth: number): Promise<ExportedSymbol[]> => {
    const active = stack.get(file)
    if (active !== undefined) {
      low = Math.min(low, active)
      return []
    }
    const key = `${file}\0${depth}`
    const known = memo.get(key)
    if (known) return known
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return []
    }
    const position = stack.size
    stack.set(file, position)
    const outer = low
    low = Infinity
    const record = extract(file, text)
    const out = [...record.exports]
    const have = new Set(out.map((s) => s.name))
    const add = (symbol: ExportedSymbol): void => {
      if (have.has(symbol.name)) return
      have.add(symbol.name)
      out.push(symbol)
    }
    if (depth < MAX_DEPTH) {
      for (const re of record.reExports) {
        if (!re.specifier.startsWith('.')) continue
        const target = ts.resolveModuleName(re.specifier, file, DEPENDENCY_OPTIONS, ts.sys).resolvedModule?.resolvedFileName
        if (!target) continue
        const inner = await walk(target, depth + 1)
        if (re.names === '*') {
          for (const s of inner) if (s.name !== 'default') add(s)
          continue
        }
        for (const n of re.names) {
          if (n.imported === '*') add(namespaceSymbol(n.exported))
          else {
            const found = inner.find((s) => s.name === n.imported)
            if (found) add({ ...found, name: n.exported })
          }
        }
      }
    }
    stack.delete(file)
    // a result cut short by an ancestor still on the stack is incomplete: do not reuse it
    if (low >= position) memo.set(key, out)
    low = Math.min(outer, low >= position ? Infinity : low)
    return out
  }
  const merged = new Map<string, ExportedSymbol>()
  for (const entry of entries) for (const s of await walk(entry, 0)) if (!merged.has(s.name)) merged.set(s.name, s)
  return [...merged.values()]
}

const validRecord = (r: unknown): r is FileRecord => {
  const f = r as Partial<FileRecord> | null
  return (
    !!f &&
    typeof f.hash === 'string' &&
    Array.isArray(f.exports) &&
    Array.isArray(f.reExports) &&
    Array.isArray(f.imports) &&
    Array.isArray(f.memberUses) &&
    Array.isArray(f.globalUses) &&
    Array.isArray(f.locals) &&
    typeof f.resolved === 'object'
  )
}

interface InstalledCopy {
  name: string
  dir: string
  entries: Set<string>
}

/** The installed copies a cached index found, or null when a cached record is malformed. */
const keptCopies = (root: string, deps: Record<string, DependencyExports>): Map<string, InstalledCopy> | null => {
  const copies = new Map<string, InstalledCopy>()
  for (const dep of Object.values(deps)) {
    if (typeof dep?.package !== 'string' || typeof dep.dir !== 'string' || !Array.isArray(dep.entries)) return null
    const dir = join(root, dep.dir)
    copies.set(dir, { name: dep.package, dir, entries: new Set(dep.entries.map((e) => join(root, e))) })
  }
  return copies
}

export async function updateIndex(root: string, options: UpdateOptions = {}): Promise<SymbolIndex> {
  const extract = options.extract ?? extractFile
  const cacheFile = options.cacheFile ?? (await defaultCacheFile(root))
  const cached = await loadCache(cacheFile, root)
  const previous = cached?.files ?? {}

  const startedAt = Date.now()
  const listed = await listFiles(root)
  const resolutionKey = await resolutionKeyOf(root, listed)
  const reuseResolutions = cached?.resolutionKey === resolutionKey
  const trustedBefore =
    typeof cached?.startedAt === 'number' ? Math.min(cached.startedAt, cached.writtenAt) - RACY_MARGIN_MS : -Infinity

  const files: Record<string, FileRecord> = {}
  const unchanged = new Set<string>()
  for (const path of listed.filter(isIndexable)) {
    const full = join(root, path)
    const old = previous[path]
    let info: Stats
    try {
      info = await stat(full)
    } catch {
      continue
    }
    const { size, mtimeMs, ctimeMs, ino } = info
    if (size > MAX_BYTES) continue
    const stats = { size, mtimeMs, ctimeMs, ino }
    if (
      old &&
      validRecord(old) &&
      old.size === size &&
      old.mtimeMs === mtimeMs &&
      old.ctimeMs === ctimeMs &&
      old.ino === ino &&
      mtimeMs < trustedBefore
    ) {
      files[path] = old
      unchanged.add(path)
      continue
    }
    let buf: Buffer
    try {
      buf = await readFile(full)
    } catch {
      continue
    }
    const hash = createHash('sha256').update(buf).digest('hex')
    if (old && validRecord(old) && old.hash === hash) {
      files[path] = { ...old, ...stats }
      unchanged.add(path)
      continue
    }
    const { path: _path, ...extracted } = extract(path, buf.toString('utf8'))
    files[path] = { path, hash, ...stats, resolved: {}, ...extracted }
  }

  const resolver = (options.resolver ?? createResolver)(root)
  const groups = new Map<string, { name: string; importer: string; specs: Set<string> }>()
  for (const file of Object.values(files)) {
    const known = reuseResolutions && unchanged.has(file.path) ? file.resolved : {}
    const resolved: Record<string, string | null> = {}
    for (const spec of new Set([...file.imports.map((i) => i.specifier), ...file.reExports.map((r) => r.specifier)])) {
      const target = Object.hasOwn(known, spec) ? known[spec] : resolver.resolve(file.path, spec)
      resolved[spec] = target
      if (!target?.startsWith('npm:')) continue
      const name = target.slice(4)
      const key = `${name}\0${dirname(file.path)}`
      const group = groups.get(key) ?? { name, importer: file.path, specs: new Set<string>() }
      group.specs.add(spec)
      groups.set(key, group)
    }
    file.resolved = resolved
  }

  const dependencies: Record<string, DependencyExports> = {}
  let dependencyKey: string | undefined
  if (options.dependencies ?? true) {
    const imported = [...groups.values()].flatMap((g) => [...g.specs].map((spec) => `${g.name}\0${dirname(g.importer)}\0${spec}`))
    dependencyKey = createHash('sha256').update(`${resolutionKey}\0${imported.sort().join('\0')}`).digest('hex')
    let copies = cached?.dependencyKey === dependencyKey ? keptCopies(root, cached.dependencies) : null
    if (!copies) {
      copies = new Map<string, InstalledCopy>()
      for (const group of groups.values()) {
        for (const spec of group.specs) {
          const entry = resolver.entry(group.importer, spec)
          if (!entry) continue
          const dir = packageDirOf(entry, group.name)
          if (!dir || relative(root, dir).startsWith('..')) continue
          const copy = copies.get(dir) ?? { name: group.name, dir, entries: new Set<string>() }
          copy.entries.add(entry)
          copies.set(dir, copy)
        }
      }
    }
    const cachedByDir = new Map(Object.values(cached?.dependencies ?? {}).map((d) => [d.dir, d]))
    const shallowFirst = (a: string, b: string): number =>
      a.split(sep).length - b.split(sep).length || (a < b ? -1 : 1)
    for (const copy of [...copies.values()].sort((a, b) => shallowFirst(a.dir, b.dir))) {
      const version = await readPackageVersion(copy.dir)
      const dir = relative(root, copy.dir).split(sep).join('/')
      const entries = [...copy.entries].map((e) => relative(root, e).split(sep).join('/')).sort()
      const known = cachedByDir.get(dir)
      let dep: DependencyExports
      if (known && known.version === version && known.entries?.join('\0') === entries.join('\0')) dep = known
      else dep = { package: copy.name, version, dir, entries, exports: await extractDependency([...copy.entries].sort(), extract) }
      dependencies[copy.name in dependencies ? dir : copy.name] = dep
    }
  }

  const index: SymbolIndex = { version: 1, extractorVersion: EXTRACTOR_VERSION, root, files, dependencies, resolutionKey, dependencyKey, startedAt }
  await writeAtomic(cacheFile, JSON.stringify(index))
  return index
}
