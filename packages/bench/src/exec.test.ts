import { afterEach, describe, expect, it } from 'vitest'
import { exec, git, inheritedEnv, killAll, sh } from './exec.ts'

const REDIRECTS = {
  GIT_DIR: '/elsewhere/.git',
  GIT_WORK_TREE: '/elsewhere',
  GIT_INDEX_FILE: '/elsewhere/index',
  GIT_OBJECT_DIRECTORY: '/elsewhere/objects',
  GIT_ALTERNATE_OBJECT_DIRECTORIES: '/elsewhere/alt',
  GIT_COMMON_DIR: '/elsewhere/common',
  GIT_CONFIG_PARAMETERS: "'core.hookspath'='/evil'",
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: '/evil',
}
const PRINT_ENV = 'console.log(JSON.stringify(process.env))'

afterEach(() => {
  for (const name of [...Object.keys(REDIRECTS), 'BENCH_KEEP_ME']) delete process.env[name]
})

describe('exec', () => {
  it('reports a command that cannot start', async () => {
    const result = await exec('parsimony-no-such-binary', [])
    expect(result.exitCode).toBeNull()
    expect(result.error).toContain('ENOENT')
  })

  it('kills running process groups on killAll', { timeout: 15_000 }, async () => {
    const pending = exec('sh', ['-c', 'sleep 30; echo done'])
    await new Promise((r) => setTimeout(r, 200))
    killAll()
    const result = await pending
    expect(result.exitCode).toBeNull()
    expect(result.durationMs).toBeLessThan(3000)
  })
})

describe('child environment', () => {
  const redirect = (): void => {
    Object.assign(process.env, REDIRECTS, { BENCH_KEEP_ME: 'yes' })
  }
  const check = (stdout: string): void => {
    const env = JSON.parse(stdout) as Record<string, string>
    for (const name of Object.keys(REDIRECTS)) expect(env).not.toHaveProperty(name)
    expect(env.BENCH_KEEP_ME).toBe('yes')
  }

  it('drops inherited git redirects from a command run without its own env', async () => {
    redirect()
    check((await exec(process.execPath, ['-e', PRINT_ENV])).stdout)
  })

  it('drops inherited git redirects from a shell command', async () => {
    redirect()
    check((await sh(`"${process.execPath}" -e '${PRINT_ENV}'`, process.cwd(), 10_000)).stdout)
  })

  it('drops them from the inherited env a caller extends', async () => {
    redirect()
    const env = inheritedEnv()
    for (const name of Object.keys(REDIRECTS)) expect(env).not.toHaveProperty(name)
    expect(env.BENCH_KEEP_ME).toBe('yes')
  })
})

describe('git', () => {
  it('throws with the git error output', async () => {
    await expect(git(process.cwd(), ['rev-parse', 'no-such-ref-xyz'])).rejects.toThrow(/git rev-parse exited with 128/)
  })
})
