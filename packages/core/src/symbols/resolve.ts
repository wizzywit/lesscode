import { existsSync, realpathSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import ts from 'typescript'

export interface Resolver {
  resolve(fromFile: string, specifier: string): string | null
  /** Absolute path of the file a package specifier loads, resolved the way a bundler would, or null. */
  entry(fromFile: string, specifier: string): string | null
}

/** Options for reading an installed package: entry files and the re-exports between its files. */
export const DEPENDENCY_OPTIONS: ts.CompilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  preserveSymlinks: true,
}

interface Config {
  options: ts.CompilerOptions
  cache: ts.ModuleResolutionCache
  files: Set<string>
  references: string[]
}

const builtins = new Set(builtinModules)

const fallbackOptions = (): ts.CompilerOptions => ({
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
})

const packageName = (realPath: string): string | null => {
  const marker = `${sep}node_modules${sep}`
  const at = realPath.lastIndexOf(marker)
  if (at < 0) return null
  const parts = realPath.slice(at + marker.length).split(sep)
  const first = parts[0]
  if (!first) return null
  return first.startsWith('@') && parts[1] ? `${first}/${parts[1]}` : first
}

export function createResolver(root: string): Resolver {
  const realRoot = realpathSync(root)
  const configPathByDir = new Map<string, string | null>()
  const configByPath = new Map<string | null, Config>()

  const nearestTsconfig = (dir: string): string | null => {
    const known = configPathByDir.get(dir)
    if (known !== undefined) return known
    const candidate = join(dir, 'tsconfig.json')
    let found: string | null
    if (existsSync(candidate)) found = candidate
    else if (dir === root || dirname(dir) === dir) found = null
    else found = nearestTsconfig(dirname(dir))
    configPathByDir.set(dir, found)
    return found
  }

  const load = (tsconfigPath: string | null): Config => {
    const cached = configByPath.get(tsconfigPath)
    if (cached) return cached
    let options = fallbackOptions()
    let files = new Set<string>()
    let references: string[] = []
    if (tsconfigPath) {
      const read = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
      if (!read.error) {
        const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(tsconfigPath), undefined, tsconfigPath)
        options = parsed.options
        files = new Set(parsed.fileNames)
        references = (parsed.projectReferences ?? []).map((ref) => {
          const path = ts.sys.resolvePath(ref.path)
          return path.endsWith('.json') ? path : join(path, 'tsconfig.json')
        })
      }
    }
    const config = {
      options,
      files,
      references,
      cache: ts.createModuleResolutionCache(dirname(tsconfigPath ?? join(root, 'x')), (f) => f, options),
    }
    configByPath.set(tsconfigPath, config)
    return config
  }

  const configFor = (tsconfigPath: string | null, absFile: string): Config => {
    const config = load(tsconfigPath)
    const file = absFile.split(sep).join('/')
    if (config.files.has(file)) return config
    for (const ref of config.references) {
      if (!existsSync(ref)) continue
      const referenced = load(ref)
      if (referenced.files.has(file)) return referenced
    }
    return config
  }

  return {
    resolve(fromFile, specifier) {
      if (specifier.startsWith('node:')) return null
      const absFrom = join(root, fromFile)
      const config = configFor(nearestTsconfig(dirname(absFrom)), absFrom)
      const { resolvedModule } = ts.resolveModuleName(specifier, absFrom, config.options, ts.sys, config.cache)
      if (!resolvedModule) return null
      let real: string
      try {
        real = realpathSync(resolvedModule.resolvedFileName)
      } catch {
        return null
      }
      const rel = relative(realRoot, real)
      if (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.split(sep).includes('node_modules')) return rel.split(sep).join('/')
      const name = packageName(real)
      if (!name || (builtins.has(specifier) && name !== specifier)) return null
      return `npm:${name}`
    },
    entry(fromFile, specifier) {
      return ts.resolveModuleName(specifier, join(root, fromFile), DEPENDENCY_OPTIONS, ts.sys).resolvedModule?.resolvedFileName ?? null
    },
  }
}
