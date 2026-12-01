import { describe, expect, it } from 'vitest'
import { classifyPath, countNumstat } from './count.ts'

describe('classifyPath', () => {
  it('classifies source, test and excluded', () => {
    expect(classifyPath('src/a.ts')).toBe('source')
    expect(classifyPath('src/a.test.tsx')).toBe('test')
    expect(classifyPath('pnpm-lock.yaml')).toBe('excluded')
    expect(classifyPath('src/__snapshots__/a.test.ts.snap')).toBe('excluded')
  })
})

describe('countNumstat', () => {
  it('sums lines per class', () => {
    const c = countNumstat('10\t2\tsrc/a.ts\n5\t0\tsrc/a.test.ts\n300\t40\tpnpm-lock.yaml\n')
    expect(c.source).toEqual({ added: 10, deleted: 2 })
    expect(c.test).toEqual({ added: 5, deleted: 0 })
    expect(c.excluded).toEqual({ added: 300, deleted: 40 })
    expect(c.pureDeletion).toBe(false)
  })
  it('skips binary lines', () => {
    expect(countNumstat('-\t-\tlogo.png\n').source).toEqual({ added: 0, deleted: 0 })
  })
  it('classifies renames by the new path', () => {
    expect(countNumstat('3\t1\tsrc/{a.ts => a.test.ts}\n').test).toEqual({ added: 3, deleted: 1 })
    expect(countNumstat('2\t2\told.ts => src/new.ts\n').source).toEqual({ added: 2, deleted: 2 })
  })
  it('flags pure deletion of source', () => {
    expect(countNumstat('0\t50\tsrc/dead.ts\n').pureDeletion).toBe(true)
  })
})
