import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { DIFF_FLAGS, git } from './exec.ts'
import type { BenchTask } from './task.ts'

export async function prepareWorkspace(task: BenchTask, variant: string, root: string): Promise<string> {
  const dir = await mkdtemp(join(root, `${task.id}-${variant}-`))
  await git(undefined, ['clone', '--no-checkout', task.repo, dir])
  await git(dir, ['checkout', '--detach', task.commit])
  return dir
}

export async function captureDiff(
  dir: string,
  baseCommit: string,
): Promise<{ numstat: string; patch: string }> {
  await git(dir, ['add', '-A'])
  const numstat = await git(dir, ['diff', '--cached', '--numstat', ...DIFF_FLAGS, baseCommit])
  const patch = await git(dir, ['diff', '--cached', ...DIFF_FLAGS, '--src-prefix=a/', '--dst-prefix=b/', baseCommit])
  return { numstat, patch }
}
