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
let globalConfig: string
const originalGlobal = process.env.GIT_CONFIG_GLOBAL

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
  task = { id: 't1', repo: source, commit, prompt: 'p', test: 't', expectedReuse: [], timeoutMinutes: 1 }
  globalConfig = join(base, 'user-gitconfig')
})

afterEach(async () => {
  if (originalGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = originalGlobal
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

describe('git isolation', () => {
  it('ignores the user global git config', async () => {
    const ignore = join(globalConfig + '-ignore')
    await writeFile(ignore, 'new.ts\n')
    await writeFile(
      globalConfig,
      `[color]\n\tui = always\n[core]\n\texcludesFile = ${ignore}\n\tquotePath = true\n[diff]\n\tnoprefix = true\n`,
    )
    process.env.GIT_CONFIG_GLOBAL = globalConfig
    const dir = await prepareWorkspace(task, 'base', root)
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
    expect(patch).toContain('+++ b/new.ts')
    expect(patch).not.toMatch(/\x1b\[/)
  })

  it('ignores diff and exclude settings the workspace config sets', async () => {
    const dir = await prepareWorkspace(task, 'base', root)
    const ignore = join(dir, '..', 'local-ignore')
    await writeFile(ignore, 'new.ts\n')
    await git(dir, 'config', 'core.excludesFile', ignore)
    await git(dir, 'config', 'color.diff', 'always')
    await git(dir, 'config', 'diff.external', 'false')
    await git(dir, 'config', 'diff.noprefix', 'true')
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
    expect(patch).toContain('+++ b/new.ts')
    expect(patch).toContain('+a')
    expect(patch).not.toMatch(/\x1b\[/)
  })

  it('does not quote non-ASCII paths', async () => {
    const dir = await prepareWorkspace(task, 'base', root)
    await writeFile(join(dir, 'grüße.ts'), 'x\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('1\t0\tgrüße.ts')
    expect(patch).toContain('+++ b/grüße.ts')
  })
})
