import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadTasks } from './task.ts'

const fixtures = resolve(import.meta.dirname, '../test-fixtures/tasks')
const SHA = '0123456789abcdef0123456789abcdef01234567'
const valid = { repo: '/r', commit: SHA, prompt: 'p', test: 't', expectedReuse: [] }

const dirs: string[] = []
async function withTask(folder: string, task: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-task-'))
  dirs.push(dir)
  await mkdir(join(dir, folder))
  await writeFile(join(dir, folder, 'task.json'), JSON.stringify(task))
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('loadTasks', () => {
  it('loads valid tasks sorted by id', async () => {
    const tasks = await loadTasks(fixtures)
    expect(tasks.map((t) => t.id)).toEqual(['alpha', 'beta'])
    expect(tasks[1]).toMatchObject({
      setup: 'pnpm install --frozen-lockfile',
      expectedReuse: [{ symbol: 'trim', from: 'src/strings.ts' }],
      timeoutMinutes: 10,
    })
  })

  it('rejects a task whose id differs from its folder', async () => {
    const dir = await withTask('one', { ...valid, id: 'two' })
    await expect(loadTasks(dir)).rejects.toThrow(/one.*id/)
  })

  it('rejects a short commit SHA', async () => {
    const dir = await withTask('one', { ...valid, id: 'one', commit: 'abc123' })
    await expect(loadTasks(dir)).rejects.toThrow(/one.*commit/)
  })

  it('rejects an uppercase commit SHA', async () => {
    const dir = await withTask('one', { ...valid, id: 'one', commit: SHA.toUpperCase() })
    await expect(loadTasks(dir)).rejects.toThrow(/commit/)
  })

  it.each(['prompt', 'test'])('rejects missing %s', async (field) => {
    const task: Record<string, unknown> = { ...valid, id: 'one' }
    delete task[field]
    const dir = await withTask('one', task)
    await expect(loadTasks(dir)).rejects.toThrow(new RegExp(`one.*${field}`))
  })

  it('defaults timeoutMinutes to 30', async () => {
    const dir = await withTask('one', { ...valid, id: 'one' })
    expect((await loadTasks(dir))[0]?.timeoutMinutes).toBe(30)
  })

  it('accepts fractional timeoutMinutes', async () => {
    const dir = await withTask('one', { ...valid, id: 'one', timeoutMinutes: 0.005 })
    expect((await loadTasks(dir))[0]?.timeoutMinutes).toBe(0.005)
  })

  it.each([0, -1, '5'])('rejects timeoutMinutes %j', async (value) => {
    const dir = await withTask('one', { ...valid, id: 'one', timeoutMinutes: value })
    await expect(loadTasks(dir)).rejects.toThrow(/one.*timeoutMinutes/)
  })

  it('rejects a task folder without task.json, naming folder and file', async () => {
    const dir = await withTask('one', { ...valid, id: 'one' })
    await mkdir(join(dir, 'empty'))
    await expect(loadTasks(dir)).rejects.toThrow(/empty.*task\.json/)
  })

  it('accepts alternatives on an expectedReuse entry', async () => {
    const reuse = [{ symbol: 'a', from: 'x.ts', alternatives: ['b', 'c'] }]
    const dir = await withTask('one', { ...valid, id: 'one', expectedReuse: reuse })
    expect((await loadTasks(dir))[0]?.expectedReuse).toEqual(reuse)
  })

  it.each(['b', [''], [1]].map((alternatives) => [alternatives]))(
    'rejects alternatives %j',
    async (alternatives) => {
      const reuse = [{ symbol: 'a', from: 'x.ts', alternatives }]
      const dir = await withTask('one', { ...valid, id: 'one', expectedReuse: reuse })
      await expect(loadTasks(dir)).rejects.toThrow(/one.*expectedReuse.*alternatives/)
    },
  )

  it('rejects a malformed expectedReuse entry', async () => {
    const dir = await withTask('one', { ...valid, id: 'one', expectedReuse: [{ symbol: 'x' }] })
    await expect(loadTasks(dir)).rejects.toThrow(/one.*expectedReuse/)
  })
})
