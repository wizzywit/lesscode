import { existsSync, realpathSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import ts from 'typescript'

export interface Resolver {
  resolve(fromFile: string, specifier: string): string | null
}

interface Config {
  options: ts.CompilerOptions
  cache: ts.ModuleResolutionCache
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

  const configFor = (tsconfigPath: string | null): Config => {
    const cached = configByPath.get(tsconfigPath)
    if (cached) return cached
    let options = fallbackOptions()
    if (tsconfigPath) {
      const read = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
      if (!read.error) {
        options = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(tsconfigPath), undefined, tsconfigPath).options
      }
    }
    const config = {
      options,
      cache: ts.createModuleResolutionCache(dirname(tsconfigPath ?? join(root, 'x')), (f) => f, options),
    }
    configByPath.set(tsconfigPath, config)
    return config
  }

  return {
    resolve(fromFile, specifier) {
      if (specifier.startsWith('node:') || builtins.has(specifier)) return null
      const absFrom = join(root, fromFile)
      const config = configFor(nearestTsconfig(dirname(absFrom)))
      const { resolvedModule } = ts.resolveModuleName(specifier, absFrom, config.options, ts.sys, config.cache)
      if (!resolvedModule) return null
      let real: string
      try {
        real = realpathSync(resolvedModule.resolvedFileName)
      } catch {
        return null
      }
      const rel = relative(realRoot, real)
      if (!rel.startsWith('..') && !rel.split(sep).includes('node_modules')) return rel.split(sep).join('/')
      const name = packageName(real)
      return name ? `npm:${name}` : null
    },
  }
}
