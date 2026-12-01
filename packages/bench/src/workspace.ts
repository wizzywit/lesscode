import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DIFF_FLAGS, git } from './exec.ts'
import type { BenchTask } from './task.ts'

export const repoName = (repo: string): string =>
  basename(repo.replace(/[/\\]+$/, '')).replace(/\.git$/, '') || 'repo'

/** Clones the task into `<root>/ws-<random>/<repo name>`, a path that names no variant. */
export async function prepareWorkspace(task: BenchTask, root: string): Promise<string> {
  const dir = join(await mkdtemp(join(root, 'ws-')), repoName(task.repo))
  await git(undefined, ['clone', '--no-checkout', task.repo, dir])
  await git(dir, ['checkout', '--detach', task.commit])
  return dir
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
