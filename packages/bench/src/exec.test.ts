import { describe, expect, it } from 'vitest'
import { exec, git, killAll } from './exec.ts'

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

describe('git', () => {
  it('throws with the git error output', async () => {
    await expect(git(process.cwd(), ['rev-parse', 'no-such-ref-xyz'])).rejects.toThrow(/git rev-parse exited with 128/)
  })
})
