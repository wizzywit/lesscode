import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DIFF_FLAGS, git } from './exec.ts'
import type { BenchTask } from './task.ts'

export function repoName(repo: string): string {
  const name = basename(repo.replace(/[/\\]+$/, '')).replace(/\.git$/, '')
  return name === '' || name === '.' || name === '..' ? 'repo' : name
}

/** A URL or scp-style address is passed to git as it is; a local path is made absolute. */
const fetchSource = (repo: string): string =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(repo) || /^[^/]*:/.test(repo) ? repo : resolve(repo)

export interface Workspace {
  /** The checkout. */
  dir: string
  /** The directory made for this workspace, which holds `dir`; deleting it deletes the workspace. */
  home: string
}

/**
 * Checks out the pinned commit in `<root>/ws-<random>/<repo name>`, a path that names no
 * variant. Only that commit is fetched, without history, tags or a remote, so the agent cannot
 * read later upstream changes.
 */
export async function prepareWorkspace(task: BenchTask, root: string): Promise<Workspace> {
  const home = await mkdtemp(join(root, 'ws-'))
  const dir = join(home, repoName(task.repo))
  await mkdir(dir)
  await git(dir, ['init', '-q'])
  await git(dir, ['fetch', '-q', '--depth=1', '--no-tags', fetchSource(task.repo), task.commit])
  await git(dir, ['checkout', '-q', '--detach', 'FETCH_HEAD'])
  await rm(join(dir, '.git', 'FETCH_HEAD'), { force: true })
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim()
  if (head !== task.commit) throw new Error(`checked out ${head}, not ${task.commit}`)
  const refs = (await git(dir, ['for-each-ref'])).trim()
  const remotes = (await git(dir, ['remote'])).trim()
  if (refs || remotes) throw new Error(`workspace has refs or remotes besides HEAD:\n${refs}\n${remotes}`.trim())
  return { dir, home }
}

/**
 * Stages the whole workspace into a fresh index seeded from `seed` and passes that index's
 * environment to `use`. Flags in the agent's own index, such as skip-worktree or
 * assume-unchanged, cannot hide edits, and the agent's index is left as it is.
 */
export async function withFreshIndex<T>(
  dir: string,
  seed: string,
  use: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const tmp = await mkdtemp(join(tmpdir(), 'bench-index-'))
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') }
    await git(dir, ['read-tree', seed], env)
    await git(dir, ['add', '-A'], env)
    return await use(env)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

/** Records the workspace as it is now, untracked files included, and returns the tree id. */
export async function snapshotTree(dir: string): Promise<string> {
  return withFreshIndex(dir, 'HEAD', async (env) => (await git(dir, ['write-tree'], env)).trim())
}

export async function captureDiff(
  dir: string,
  base: string,
): Promise<{ numstat: string; patch: string }> {
  return withFreshIndex(dir, base, async (env) => ({
    numstat: await git(dir, ['diff', '--cached', '--numstat', ...DIFF_FLAGS, base], env),
    patch: await git(dir, ['diff', '--cached', ...DIFF_FLAGS, '--src-prefix=a/', '--dst-prefix=b/', base], env),
  }))
}

async function readFiles(root: string): Promise<Map<string, Buffer> | null> {
  try {
    if (!(await lstat(root)).isDirectory()) return null
  } catch {
    return new Map()
  }
  const files = new Map<string, Buffer>()
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    if (entry.isFile()) files.set(path.slice(root.length + 1), await readFile(path))
    else if (!entry.isDirectory()) return null
  }
  return files
}

const same = (a: Map<string, Buffer> | null, b: Map<string, Buffer> | null): boolean =>
  a !== null && b !== null && a.size === b.size && [...a].every(([k, v]) => b.get(k)?.equals(v) === true)

/**
 * Saves `.git/info` (exclude, attributes), which can hide files from git and jscpd. The
 * returned function puts it back and reports whether it had changed.
 */
export async function guardGitInfo(dir: string): Promise<() => Promise<boolean>> {
  const info = join(dir, '.git', 'info')
  const before = await readFiles(info)
  return async () => {
    if (same(before, await readFiles(info))) return false
    await rm(info, { recursive: true, force: true })
    await mkdir(info, { recursive: true })
    for (const [path, content] of before ?? []) {
      await mkdir(dirname(join(info, path)), { recursive: true })
      await writeFile(join(info, path), content)
    }
    return true
  }
}

/**
 * Saves `.git/config`, which can point git at another work tree or change what it stages and
 * diffs. The returned function puts it back and reports whether it had changed.
 */
export async function guardGitConfig(dir: string): Promise<() => Promise<boolean>> {
  const file = join(dir, '.git', 'config')
  const before = await readFile(file)
  return async () => {
    const after = await readFile(file).catch(() => null)
    if (after?.equals(before)) return false
    await rm(file, { recursive: true, force: true })
    await writeFile(file, before)
    return true
  }
}

interface FileState {
  content: Buffer
  mode: number
}

/** A file's bytes and mode, null when nothing is there, or 'other' for a directory, a link or a path through one. */
type PathState = FileState | null | 'other'

async function readPath(dir: string, path: string): Promise<PathState> {
  const parts = path.split('/')
  let current = dir
  for (const [i, part] of parts.entries()) {
    current = join(current, part)
    const stat = await lstat(current).catch(() => null)
    if (!stat) return null
    if (i === parts.length - 1) return stat.isFile() ? { content: await readFile(current), mode: stat.mode & 0o7777 } : 'other'
    if (!stat.isDirectory()) return 'other'
  }
  return null
}

const sameState = (a: PathState, b: PathState): boolean =>
  a === b || (a !== null && b !== null && a !== 'other' && b !== 'other' && a.mode === b.mode && a.content.equals(b.content))

/**
 * Writes `file` at `path` with its mode, or removes what is there when it is null. Anything in the way,
 * such as a link or a file where a parent directory belongs, is replaced, so nothing is
 * written outside `dir`. Directories left empty by a removal are removed too.
 */
async function writePath(dir: string, path: string, content: FileState | null): Promise<void> {
  const parts = path.split('/')
  let current = dir
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const stat = await lstat(current).catch(() => null)
    if (stat?.isDirectory()) continue
    if (stat) await rm(current, { recursive: true, force: true })
    if (content === null) break
    await mkdir(current)
  }
  const file = join(dir, path)
  if (content !== null) {
    await rm(file, { recursive: true, force: true })
    await writeFile(file, content.content)
    await chmod(file, content.mode)
    return
  }
  await rm(file, { recursive: true, force: true })
  for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
    try {
      await rmdir(join(dir, parent))
    } catch {
      break
    }
  }
}

/** What each held-out path holds in the workspace before the harness writes it. */
export type SavedPaths = Map<string, FileState | null>

/** Writes the task's held-out files into the workspace and returns what those paths held before. */
export async function applyHeldOut(dir: string, task: BenchTask): Promise<SavedPaths> {
  const saved: SavedPaths = new Map()
  for (const path of task.heldOut ?? []) {
    const state = await readPath(dir, path)
    if (state === 'other') throw new Error(`held-out path "${path}" is not a regular file in the workspace`)
    saved.set(path, state)
  }
  await overwriteHeldOut(dir, task)
  return saved
}

/** Writes the task's held-out files over whatever is at their paths and returns how many it wrote. */
export async function overwriteHeldOut(dir: string, task: BenchTask): Promise<number> {
  const paths = task.heldOut ?? []
  for (const path of paths) {
    const source = join(task.heldOutDir!, path)
    await writePath(dir, path, { content: await readFile(source), mode: (await stat(source)).mode & 0o7777 })
  }
  return paths.length
}

/** Puts saved paths back and returns the paths whose content had changed. */
export async function restorePaths(dir: string, saved: SavedPaths): Promise<string[]> {
  const changed: string[] = []
  for (const [path, content] of saved) {
    if (sameState(await readPath(dir, path), content)) continue
    changed.push(path)
    await writePath(dir, path, content)
  }
  return changed
}
