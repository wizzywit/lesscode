import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { git } from './exec.ts'
import { HIDING_FILES } from './metrics.ts'

const MAX_LISTED = 20

/**
 * Git-ignored paths (outside `.git`) the agent changed: files modified at or after `since`, and
 * `node_modules/<pkg>` directories whose own entry or direct files changed. `node_modules` is
 * never walked further than that, so a change deep inside a package is reported only when the
 * package's own folder or one of its direct files changed. An entry the scan cannot read is
 * skipped; only a failure to list the ignored paths at all is thrown.
 */
export async function ignoredChanges(dir: string, since: number): Promise<string[]> {
  const listed = await git(dir, ['ls-files', '-z', '-oi', '--exclude-standard', '--directory'])
  const found: string[] = []
  const newer = async (path: string): Promise<boolean> => {
    try {
      return (await stat(join(dir, path))).mtimeMs >= since
    } catch {
      return false
    }
  }
  const entries = async (path: string): Promise<import('node:fs').Dirent[]> => {
    try {
      return await readdir(join(dir, path), { withFileTypes: true })
    } catch {
      return []
    }
  }
  const checkPackage = async (path: string): Promise<void> => {
    if (await newer(path)) return void found.push(path)
    for (const entry of await entries(path)) {
      if (entry.isFile() && (await newer(`${path}/${entry.name}`))) return void found.push(path)
    }
  }
  const checkScopes = async (root: string): Promise<void> => {
    for (const entry of await entries(root)) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (!entry.name.startsWith('@')) await checkPackage(`${root}/${entry.name}`)
      else for (const inner of await entries(`${root}/${entry.name}`)) {
        if (inner.isDirectory()) await checkPackage(`${root}/${entry.name}/${inner.name}`)
      }
    }
  }
  const nodeModules = async (root: string): Promise<void> => {
    await checkScopes(root)
    // Test commands run through .bin: a rewritten runner script could make every test pass.
    await checkPackage(`${root}/.bin`)
    // pnpm keeps the packages themselves under .pnpm/<id>/node_modules; the top-level entries are symlinks.
    for (const entry of await entries(`${root}/.pnpm`)) {
      if (entry.isDirectory()) await checkScopes(`${root}/.pnpm/${entry.name}/node_modules`)
    }
  }
  const walk = async (path: string): Promise<void> => {
    for (const entry of await entries(path)) {
      const child = `${path}/${entry.name}`
      if (entry.name === '.git') continue
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') await nodeModules(child)
        else await walk(child)
      } else if (entry.isFile() && (await newer(child))) found.push(child)
    }
  }
  for (const item of listed.split('\0')) {
    if (!item) continue
    if (!item.endsWith('/')) {
      if (await newer(item)) found.push(item)
      continue
    }
    const path = item.slice(0, -1)
    if (path.split('/').at(-1) === 'node_modules') await nodeModules(path)
    else await walk(path)
  }
  return [...new Set(found)].sort()
}

/** One warning per changed ignored file, the first 20 and a count for the rest; a changed `.gitignore` or `.gitattributes` among them is named as such. */
export function ignoredWarnings(paths: string[]): string[] {
  const listed = paths.slice(0, MAX_LISTED).map((p) => `agent changed an ignored file: ${p}`)
  const rest = paths.length - MAX_LISTED
  const hiding = paths.filter((p) => HIDING_FILES.has(p.split('/').at(-1) ?? p)).map((p) => `changed ${p}`)
  return [...listed, ...(rest > 0 ? [`… and ${rest} more ignored files`] : []), ...hiding]
}
