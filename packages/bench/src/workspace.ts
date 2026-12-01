import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BenchTask } from './task.ts'

const run = promisify(execFile)
const MAX_BUFFER = 256 * 1024 * 1024

async function git(cwd: string | undefined, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    maxBuffer: MAX_BUFFER,
  })
  return stdout
}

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
  const numstat = await git(dir, ['diff', '--cached', '--numstat', baseCommit])
  const patch = await git(dir, ['diff', '--cached', baseCommit])
  return { numstat, patch }
}
