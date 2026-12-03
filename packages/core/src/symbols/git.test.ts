import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gitOutput, isolatedGitEnv } from './git.ts'

afterEach(() => vi.unstubAllEnvs())

describe('isolatedGitEnv', () => {
  it('drops the variables that point git at another repository, index or config', () => {
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0']) {
      vi.stubEnv(name, 'x')
    }
    vi.stubEnv('GIT_SSH_COMMAND', 'ssh -i key')
    vi.stubEnv('KEEP_ME', 'yes')
    const env = isolatedGitEnv()
    expect(Object.keys(env).filter((k) => k.startsWith('GIT_') && k !== 'GIT_SSH_COMMAND')).toEqual(
      expect.arrayContaining(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']),
    )
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0']) {
      expect(env).not.toHaveProperty(name)
    }
    expect(env).toMatchObject({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 'ssh -i key', KEEP_ME: 'yes' })
  })

  it('lets the caller add variables for one call', () => {
    expect(isolatedGitEnv({ GIT_INDEX_FILE: '/tmp/i' })).toMatchObject({ GIT_INDEX_FILE: '/tmp/i' })
  })
})

describe('gitOutput', () => {
  it('acts on the given root when GIT_DIR points elsewhere', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lesscode-git-'))
    const other = mkdtempSync(join(tmpdir(), 'lesscode-git-other-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: root, env: isolatedGitEnv() })
      execFileSync('git', ['init', '-q'], { cwd: other, env: isolatedGitEnv() })
      vi.stubEnv('GIT_DIR', join(other, '.git'))
      expect((await gitOutput(root, ['rev-parse', '--git-dir'])).trim()).toBe('.git')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })
})
