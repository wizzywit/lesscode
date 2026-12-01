import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BenchTask } from './task.ts'
import { captureDiff, prepareWorkspace } from './workspace.ts'

const run = promisify(execFile)
const GIT = [
  '-c', 'user.name=test',
  '-c', 'user.email=test@example.com',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
]
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', [...GIT, ...args], { cwd })).stdout.trim()

const dirs: string[] = []
let root: string
let source: string
let task: BenchTask

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), 'bench-ws-'))
  dirs.push(base)
  root = join(base, 'root')
  source = join(base, 'source')
  await run('mkdir', [root, source])
  await git(source, 'init', '-q')
  await writeFile(join(source, 'a.txt'), 'one\n')
  await git(source, 'add', '-A')
  await git(source, 'commit', '-q', '-m', 'first')
  const commit = await git(source, 'rev-parse', 'HEAD')
  await writeFile(join(source, 'b.txt'), 'later\n')
  await git(source, 'add', '-A')
  await git(source, 'commit', '-q', '-m', 'second')
  task = { id: 't1', repo: source, commit, prompt: 'p', test: 't', expectedReuse: [] }
})

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('prepareWorkspace', () => {
  it('checks out the pinned commit', async () => {
    const dir = await prepareWorkspace(task, 'base', root)
    expect(await git(dir, 'rev-parse', 'HEAD')).toBe(task.commit)
  })

  it('never reuses a directory', async () => {
    const a = await prepareWorkspace(task, 'base', root)
    const b = await prepareWorkspace(task, 'base', root)
    expect(a).not.toBe(b)
  })
})

describe('captureDiff', () => {
  it('counts untracked new files', async () => {
    const dir = await prepareWorkspace(task, 'base', root)
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
  })

  it('counts changes the agent committed', async () => {
    const dir = await prepareWorkspace(task, 'base', root)
    await writeFile(join(dir, 'done.ts'), 'x\ny\n')
    await git(dir, 'add', '-A')
    await git(dir, 'commit', '-q', '-m', 'agent')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('2\t0\tdone.ts')
    expect(patch).toContain('+++ b/done.ts')
  })
})
