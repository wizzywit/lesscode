import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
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
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, file)
}

const depOptions: ts.CompilerOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true }

const findPackageDir = async (fromFile: string, name: string, root: string): Promise<string | null> => {
  let dir = dirname(join(root, fromFile))
  for (;;) {
    const candidate = join(dir, 'node_modules', name)
    try {
      await stat(join(candidate, 'package.json'))
      return candidate
    } catch {
      // keep walking up
    }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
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

async function extractDependency(
  entry: string,
  extract: typeof extractFile,
): Promise<ExportedSymbol[]> {
  const seen = new Set<string>()
  const walk = async (file: string, depth: number): Promise<ExportedSymbol[]> => {
    if (seen.has(file)) return []
    seen.add(file)
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return []
    }
    const record = extract(file, text)
    const out = [...record.exports]
    const have = new Set(out.map((s) => s.name))
    if (depth >= MAX_DEPTH) return out
    for (const re of record.reExports) {
      if (!re.specifier.startsWith('.')) continue
      const target = ts.resolveModuleName(re.specifier, file, depOptions, ts.sys).resolvedModule?.resolvedFileName
      if (!target) continue
      const inner = await walk(target, depth + 1)
      if (re.names === '*') {
        for (const s of inner) if (s.name !== 'default' && !have.has(s.name)) (have.add(s.name), out.push(s))
      } else {
        for (const n of re.names) {
          const found = inner.find((s) => s.name === n.imported)
          if (found && !have.has(n.exported)) (have.add(n.exported), out.push({ ...found, name: n.exported }))
        }
      }
    }
    return out
  }
  return walk(entry, 0)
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
    if (old && old.hash === hash) {
      files[path] = old
      continue
    }
    const { path: _path, ...extracted } = extract(path, buf.toString('utf8'))
    files[path] = { path, hash, resolved: {}, ...extracted }
  }

  const resolver = createResolver(root)
  const npmImporters = new Map<string, string>()
  for (const file of Object.values(files)) {
    const resolved: Record<string, string | null> = {}
    for (const spec of new Set([...file.imports.map((i) => i.specifier), ...file.reExports.map((r) => r.specifier)])) {
      const target = resolver.resolve(file.path, spec)
      resolved[spec] = target
      if (target?.startsWith('npm:') && !npmImporters.has(target.slice(4))) npmImporters.set(target.slice(4), file.path)
    }
    file.resolved = resolved
  }

  const dependencies: Record<string, DependencyExports> = {}
  if (options.dependencies ?? true) {
    for (const [name, importer] of npmImporters) {
      const dir = await findPackageDir(importer, name, root)
      if (!dir) continue
      const version = await readPackageVersion(dir)
      const known = cached?.dependencies[name]
      if (known && known.version === version) {
        dependencies[name] = known
        continue
      }
      const entry = ts.resolveModuleName(name, join(root, importer), depOptions, ts.sys).resolvedModule?.resolvedFileName
      if (!entry) continue
      dependencies[name] = { package: name, version, exports: await extractDependency(entry, extract) }
    }
  }

  const index: SymbolIndex = { version: 1, root, files, dependencies }
  await writeAtomic(cacheFile, JSON.stringify(index))
  return index
}
