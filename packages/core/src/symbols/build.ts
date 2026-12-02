import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { classifyPath } from '../size/count.ts'
import { extractFile } from './extract.ts'
import { gitOutput } from './git.ts'
import { createResolver } from './resolve.ts'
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
  root: string
  files: Record<string, FileRecord>
  dependencies: Record<string, DependencyExports>
}

export interface UpdateOptions {
  cacheFile?: string
  dependencies?: boolean
  extract?: typeof extractFile
}

const MAX_BYTES = 1024 * 1024
const MAX_DEPTH = 5
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/

export async function defaultCacheFile(root: string): Promise<string> {
  const dir = (await gitOutput(root, ['rev-parse', '--git-dir'])).trim()
  return join(isAbsolute(dir) ? dir : join(root, dir), 'lesscode', 'symbols-v1.json')
}

const isIndexable = (path: string): boolean =>
  SOURCE_EXT.test(path) && !path.endsWith('.d.ts') && classifyPath(path) === 'source'

const listFiles = async (root: string): Promise<string[]> => {
  const [all, deleted] = await Promise.all([
    gitOutput(root, ['ls-files', '-z', '-co', '--exclude-standard']),
    gitOutput(root, ['ls-files', '-z', '--deleted']),
  ])
  const gone = new Set(deleted.split('\0').filter(Boolean))
  return [...new Set(all.split('\0').filter(Boolean))].filter((p) => !gone.has(p) && isIndexable(p)).sort()
}

const loadCache = async (cacheFile: string, root: string): Promise<SymbolIndex | null> => {
  try {
    const parsed = JSON.parse(await readFile(cacheFile, 'utf8')) as Partial<SymbolIndex> | null
    if (parsed?.version !== 1 || parsed.root !== root || !parsed.files || typeof parsed.files !== 'object') return null
    return { version: 1, root, files: parsed.files, dependencies: parsed.dependencies ?? {} }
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

const depOptions: ts.CompilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  preserveSymlinks: true,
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
        const target = ts.resolveModuleName(re.specifier, file, depOptions, ts.sys).resolvedModule?.resolvedFileName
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
    typeof f.resolved === 'object'
  )
}

export async function updateIndex(root: string, options: UpdateOptions = {}): Promise<SymbolIndex> {
  const extract = options.extract ?? extractFile
  const cacheFile = options.cacheFile ?? (await defaultCacheFile(root))
  const cached = await loadCache(cacheFile, root)
  const previous = cached?.files ?? {}

  const files: Record<string, FileRecord> = {}
  for (const path of await listFiles(root)) {
    let buf: Buffer
    try {
      if ((await stat(join(root, path))).size > MAX_BYTES) continue
      buf = await readFile(join(root, path))
    } catch {
      continue
    }
    const hash = createHash('sha256').update(buf).digest('hex')
    const old = previous[path]
    if (old && validRecord(old) && old.hash === hash) {
      files[path] = old
      continue
    }
    const { path: _path, ...extracted } = extract(path, buf.toString('utf8'))
    files[path] = { path, hash, resolved: {}, ...extracted }
  }

  const resolver = createResolver(root)
  const groups = new Map<string, { name: string; importer: string; specs: Set<string> }>()
  for (const file of Object.values(files)) {
    const resolved: Record<string, string | null> = {}
    for (const spec of new Set([...file.imports.map((i) => i.specifier), ...file.reExports.map((r) => r.specifier)])) {
      const target = resolver.resolve(file.path, spec)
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
  if (options.dependencies ?? true) {
    const copies = new Map<string, { name: string; dir: string; entries: Set<string> }>()
    for (const group of groups.values()) {
      for (const spec of group.specs) {
        const entry = ts.resolveModuleName(spec, join(root, group.importer), depOptions, ts.sys).resolvedModule?.resolvedFileName
        if (!entry) continue
        const dir = packageDirOf(entry, group.name)
        if (!dir || relative(root, dir).startsWith('..')) continue
        const copy = copies.get(dir) ?? { name: group.name, dir, entries: new Set<string>() }
        copy.entries.add(entry)
        copies.set(dir, copy)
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

  const index: SymbolIndex = { version: 1, root, files, dependencies }
  await writeAtomic(cacheFile, JSON.stringify(index))
  return index
}
