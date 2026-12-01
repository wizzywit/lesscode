import { describe, expect, it } from 'vitest'
import { classifyPath, countNumstat } from './count.ts'

describe('classifyPath', () => {
  it('classifies source, test and excluded', () => {
    expect(classifyPath('src/a.ts')).toBe('source')
    expect(classifyPath('src/a.test.tsx')).toBe('test')
    expect(classifyPath('pnpm-lock.yaml')).toBe('excluded')
    expect(classifyPath('src/__snapshots__/a.test.ts.snap')).toBe('excluded')
  })
  it('lets excluded win over test when both match', () => {
    expect(classifyPath('src/__tests__/__snapshots__/a.snap')).toBe('excluded')
    expect(classifyPath('tests/generated/x.ts')).toBe('excluded')
    expect(classifyPath('src/__tests__/foo.gen.ts')).toBe('excluded')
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
  it('ignores carriage returns at line ends', () => {
    const count = countNumstat('3\t1\tsrc/a.test.ts\r\n2\t0\tpnpm-lock.yaml\r\n')
    expect(count.test).toEqual({ added: 3, deleted: 1 })
    expect(count.excluded).toEqual({ added: 2, deleted: 0 })
    expect(count.source).toEqual({ added: 0, deleted: 0 })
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
  it('does not flag pure deletion when source also adds lines', () => {
    expect(countNumstat('1\t50\tsrc/x.ts\n').pureDeletion).toBe(false)
  })
  it('does not flag pure deletion of only test or excluded files', () => {
    expect(countNumstat('0\t20\tsrc/a.test.ts\n0\t30\tpnpm-lock.yaml\n').pureDeletion).toBe(false)
  })
  it('does not flag pure deletion on empty input', () => {
    expect(countNumstat('').pureDeletion).toBe(false)
  })
})
