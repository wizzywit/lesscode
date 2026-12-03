import { execFile } from 'node:child_process'
import { appendFile, chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { diffWarnings, reuseHits } from './metrics.ts'
import type { BenchTask } from './task.ts'
import { applyHeldOut, captureDiff, guardGitInfo, overwriteHeldOut, prepareWorkspace, repoName, restorePaths, snapshotTree } from './workspace.ts'
import { git as isolatedGit } from './exec.ts'

const run = promisify(execFile)
const GIT = [
  '-c', 'user.name=test',
  '-c', 'user.email=test@example.com',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
]
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await isolatedGit(cwd, [...GIT, ...args])).trim()

const dirs: string[] = []
let root: string
let source: string
let task: BenchTask
let globalConfig: string
const originalGlobal = process.env.GIT_CONFIG_GLOBAL
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'TMPDIR'] as const
const originalRedirects = REDIRECTS.map((name) => [name, process.env[name]] as const)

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
  for (const [name, value] of originalRedirects) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('prepareWorkspace', () => {
  it('checks out the pinned commit', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    expect(await git(dir, 'rev-parse', 'HEAD')).toBe(task.commit)
  })

  it('clones into ws-<random>/<repo name>', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    expect(dir).toMatch(new RegExp(`^${root}/ws-[^/]+/source$`))
  })

  it('records the directory it made, which holds the clone', async () => {
    const { dir, home } = await prepareWorkspace(task, root)
    expect(dirname(dir)).toBe(home)
    expect(basename(home)).toMatch(/^ws-/)
  })

  it('fetches only the pinned commit, with no remote and no ref but HEAD', async () => {
    const later = await git(source, 'rev-parse', 'HEAD')
    const dir = (await prepareWorkspace(task, root)).dir
    await expect(git(dir, 'cat-file', '-e', later)).rejects.toThrow()
    expect(await git(dir, 'log', '--all', '--format=%H')).toBe(task.commit)
    expect(await git(dir, 'remote')).toBe('')
    expect(await git(dir, 'for-each-ref')).toBe('')
    expect(await readdir(join(dir, '.git'))).not.toContain('FETCH_HEAD')
  })

  it('never reuses a directory', async () => {
    const a = (await prepareWorkspace(task, root)).dir
    const b = (await prepareWorkspace(task, root)).dir
    expect(a).not.toBe(b)
  })
})

describe('captureDiff', () => {
  it('counts untracked new files', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
  })

  it('counts changes the agent committed', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await writeFile(join(dir, 'done.ts'), 'x\ny\n')
    await git(dir, 'add', '-A')
    await git(dir, 'commit', '-q', '-m', 'agent')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('2\t0\tdone.ts')
    expect(patch).toContain('+++ b/done.ts')
  })
})

describe('captureDiff hiding channels', () => {
  it('counts edits to a file the agent marked skip-worktree', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await git(dir, 'update-index', '--skip-worktree', 'a.txt')
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('1\t0\ta.txt')
    expect(patch).toContain('+two')
  })

  it('counts edits to a file outside a sparse checkout the agent turned on', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await git(dir, 'config', 'core.sparseCheckout', 'true')
    await git(dir, 'config', 'core.sparseCheckoutCone', 'false')
    await writeFile(join(dir, '.git', 'info', 'sparse-checkout'), '/b.txt\n')
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('1\t0\ta.txt')
    expect(patch).toContain('+two')
  })

  it('counts edits to a file the agent marked assume-unchanged', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await git(dir, 'update-index', '--assume-unchanged', 'a.txt')
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
    const { numstat } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('1\t0\ta.txt')
  })

  it('counts line sizes when the workspace sets core.bigFileThreshold', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await git(dir, 'config', 'core.bigFileThreshold', '1')
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
    expect(patch).toContain('+a')
  })

  it('leaves the agent index alone and removes its temporary index', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const tmp = join(root, 'tmp')
    await mkdir(tmp)
    process.env.TMPDIR = tmp
    await writeFile(join(dir, 'new.ts'), 'a\n')
    await captureDiff(dir, task.commit)
    expect(await git(dir, 'status', '--porcelain')).toBe('?? new.ts')
    expect(await readdir(tmp)).toEqual([])
  })

  it('ignores GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE inherited from the parent', async () => {
    const bogus = join(root, 'bogus')
    process.env.GIT_DIR = bogus
    process.env.GIT_WORK_TREE = bogus
    process.env.GIT_INDEX_FILE = join(bogus, 'index')
    process.env.GIT_OBJECT_DIRECTORY = bogus
    const dir = (await prepareWorkspace(task, root)).dir
    const tree = await snapshotTree(dir)
    await writeFile(join(dir, 'new.ts'), 'a\nb\n')
    const { numstat } = await captureDiff(dir, tree)
    expect(numstat.trim()).toBe('2\t0\tnew.ts')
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
    const dir = (await prepareWorkspace(task, root)).dir
    await writeFile(join(dir, 'new.ts'), 'a\nb\nc\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('3\t0\tnew.ts')
    expect(patch).toContain('+++ b/new.ts')
    expect(patch).not.toMatch(/\x1b\[/)
  })

  it('ignores diff and exclude settings the workspace config sets', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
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
    const dir = (await prepareWorkspace(task, root)).dir
    await writeFile(join(dir, 'grüße.ts'), 'x\n')
    const { numstat, patch } = await captureDiff(dir, task.commit)
    expect(numstat).toContain('1\t0\tgrüße.ts')
    expect(patch).toContain('+++ b/grüße.ts')
  })
})

describe('captureDiff with quoted paths', () => {
  it('gives the metrics the real names of files with a tab or a double quote', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await mkdir(join(dir, 'we"ird'))
    await writeFile(join(dir, 'we"ird', 'vitest.config.ts'), 'x\n')
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'src', 'tab\t.test.ts'), 'formatDate(d)\n')
    const { patch } = await captureDiff(dir, task.commit)
    expect(diffWarnings(patch)).toEqual(['changed test config we"ird/vitest.config.ts'])
    expect(reuseHits(patch, [{ symbol: 'formatDate', from: 'src/date.ts' }])).toBe(0)
  })
})

describe('repoName', () => {
  it.each([
    ['https://example.com/org/odudu.git', 'odudu'],
    ['git@github.com:org/odudu.git', 'odudu'],
    ['/abs/path/to/repo/', 'repo'],
    ['/', 'repo'],
    ['/abs/path/to/repo/.', 'repo'],
    ['/abs/path/to/..', 'repo'],
    ['', 'repo'],
    ['.git', 'repo'],
  ])('names %s %s', (repo, name) => {
    expect(repoName(repo)).toBe(name)
  })
})

describe('snapshotTree', () => {
  it('diffs only what changes after the snapshot and leaves the index at HEAD', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await writeFile(join(dir, 'setup-output.ts'), 'generated\n')
    const tree = await snapshotTree(dir)
    expect(await git(dir, 'status', '--porcelain')).toBe('?? setup-output.ts')
    await writeFile(join(dir, 'new.ts'), 'a\n')
    const { numstat } = await captureDiff(dir, tree)
    expect(numstat.trim()).toBe('1\t0\tnew.ts')
  })
})

describe('guardGitInfo', () => {
  it('restores .git/info and reports the change', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const exclude = join(dir, '.git', 'info', 'exclude')
    const original = await readFile(exclude, 'utf8')
    const restore = await guardGitInfo(dir)
    await appendFile(exclude, 'new.ts\n')
    await writeFile(join(dir, '.git', 'info', 'attributes'), '*.ts -diff\n')
    expect(await restore()).toBe(true)
    expect(await readFile(exclude, 'utf8')).toBe(original)
    await expect(readFile(join(dir, '.git', 'info', 'attributes'))).rejects.toThrow()
  })

  it('reports no change when .git/info is untouched', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const restore = await guardGitInfo(dir)
    expect(await restore()).toBe(false)
  })

  it('recreates a deleted .git/info', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const restore = await guardGitInfo(dir)
    await rm(join(dir, '.git', 'info'), { recursive: true })
    await mkdir(join(dir, '.git', 'info', 'nested'), { recursive: true })
    expect(await restore()).toBe(true)
    expect(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('git ls-files')
  })
})

describe('held-out files', () => {
  async function heldOutTask(files: Record<string, string>): Promise<BenchTask> {
    const heldOutDir = join(root, 'held-out')
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(heldOutDir, path, '..'), { recursive: true })
      await writeFile(join(heldOutDir, path), content)
    }
    return { ...task, heldOut: Object.keys(files), heldOutDir }
  }

  it('applies, removes and restores held-out files, new directories included', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const t = await heldOutTask({ 'a.txt': 'held\n', 'tests/deep/new.sh': 'x\n' })
    const saved = await applyHeldOut(dir, t)
    expect(await readFile(join(dir, 'tests', 'deep', 'new.sh'), 'utf8')).toBe('x\n')
    expect(await restorePaths(dir, saved)).toEqual(['a.txt', 'tests/deep/new.sh'])
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('one\n')
    expect(await readdir(dir)).not.toContain('tests')
    expect(await restorePaths(dir, saved)).toEqual([])
  })

  it('keeps the mode of held-out files and restores the base mode', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    await chmod(join(dir, 'a.txt'), 0o755)
    const t = await heldOutTask({ 'a.txt': 'held\n', 'tests/check.sh': 'exit 0\n' })
    await chmod(join(t.heldOutDir!, 'tests', 'check.sh'), 0o755)
    await chmod(join(t.heldOutDir!, 'a.txt'), 0o644)
    const saved = await applyHeldOut(dir, t)
    const mode = async (p: string): Promise<number> => (await stat(join(dir, p))).mode & 0o777
    expect(await mode('tests/check.sh')).toBe(0o755)
    expect(await mode('a.txt')).toBe(0o644)
    await restorePaths(dir, saved)
    expect(await mode('a.txt')).toBe(0o755)
    await overwriteHeldOut(dir, t)
    expect(await mode('tests/check.sh')).toBe(0o755)
    expect(await mode('a.txt')).toBe(0o644)
  })

  it('does not write through a link the agent put where a held-out directory belongs', async () => {
    const dir = (await prepareWorkspace(task, root)).dir
    const t = await heldOutTask({ 'tests/check.sh': 'x\n' })
    const saved = await applyHeldOut(dir, t)
    await restorePaths(dir, saved)
    const outside = join(root, 'outside')
    await mkdir(outside)
    await symlink(outside, join(dir, 'tests'))
    expect(await restorePaths(dir, saved)).toEqual(['tests/check.sh'])
    expect(await overwriteHeldOut(dir, t)).toBe(1)
    expect(await readdir(outside)).toEqual([])
    expect(await readFile(join(dir, 'tests', 'check.sh'), 'utf8')).toBe('x\n')
  })
})
