import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { countClones, reuseHits, runTests } from './metrics.ts'

const dirs: string[] = []
const tmp = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-metrics-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const expected = [
  { symbol: 'formatDate', from: 'src/date.ts' },
  { symbol: 'slugify', from: 'src/s.ts' },
]

describe('reuseHits', () => {
  it('counts a symbol only on added lines', () => {
    const patch = [
      '+++ b/src/x.ts',
      "+import { formatDate } from './date'",
      '-old formatDate',
    ].join('\n')
    expect(reuseHits(patch, expected)).toBe(1)
  })

  it('matches whole identifiers', () => {
    expect(reuseHits('+const x = formatDateTime(d)', expected)).toBe(0)
    expect(reuseHits('+const x = $formatDate(d)', expected)).toBe(0)
  })

  it('counts each symbol at most once', () => {
    expect(reuseHits('+formatDate(a)\n+formatDate(b)', expected)).toBe(1)
  })

  it('ignores the +++ file header', () => {
    expect(reuseHits('+++ b/slugify.ts', expected)).toBe(0)
  })

  it('counts a hit through an alternative', () => {
    const withAlt = [{ symbol: 'formatDate', from: 'x', alternatives: ['fmtDate'] }]
    expect(reuseHits('+fmtDate(d)', withAlt)).toBe(1)
  })

  it('counts an entry once when symbol and alternative both appear', () => {
    const withAlt = [{ symbol: 'formatDate', from: 'x', alternatives: ['fmtDate'] }]
    expect(reuseHits('+formatDate(a)\n+fmtDate(b)', withAlt)).toBe(1)
  })

  it('escapes regex characters in symbols', () => {
    expect(reuseHits('+a$b(1)', [{ symbol: 'a$b', from: 'x' }])).toBe(1)
  })
})

const fn = (name: string): string =>
  `export function ${name}(a: number[]) {\n` +
  Array.from(
    { length: 14 },
    (_, i) => `  const v${i} = a.map((x) => x * ${i}).filter((x) => x > ${i})\n  console.log(v${i}, 'item ${i}')\n`,
  ).join('') +
  '  return a\n}\n'

describe('countClones', () => {
  it('finds an added clone', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'a.ts'), fn('f'))
    expect(await countClones(dir)).toBe(0)
    await writeFile(join(dir, 'b.ts'), fn('f'))
    expect(await countClones(dir)).toBe(1)
  })

  it('ignores git-ignored files', async () => {
    const dir = await tmp()
    await promisify(execFile)('git', ['init', '-q'], { cwd: dir })
    await writeFile(join(dir, '.gitignore'), 'dist/\n')
    await writeFile(join(dir, 'a.ts'), fn('f'))
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist', 'x.ts'), fn('f'))
    await writeFile(join(dir, 'dist', 'y.ts'), fn('f'))
    expect(await countClones(dir)).toBe(0)
  })

  it('ignores jscpd config in the process working directory', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'a.ts'), fn('f'))
    await writeFile(join(dir, 'b.ts'), fn('f'))
    const cwd = await tmp()
    await writeFile(join(cwd, '.jscpd.json'), '{"minTokens": 1000}')
    await writeFile(join(cwd, 'package.json'), '{"jscpd": {"minTokens": 1000}}')
    const original = process.cwd()
    process.chdir(cwd)
    try {
      expect(await countClones(dir)).toBe(1)
    } finally {
      process.chdir(original)
    }
  })

  it('ignores the user global gitignore', async () => {
    const dir = await tmp()
    await promisify(execFile)('git', ['init', '-q'], { cwd: dir })
    await writeFile(join(dir, 'a.ts'), fn('f'))
    await writeFile(join(dir, 'b.ts'), fn('f'))
    const home = await tmp()
    await writeFile(join(home, 'ignore'), 'b.ts\n')
    await writeFile(join(home, '.gitconfig'), `[core]\n\texcludesFile = ${join(home, 'ignore')}\n`)
    const original = process.env.HOME
    process.env.HOME = home
    try {
      expect(await countClones(dir)).toBe(1)
    } finally {
      process.env.HOME = original
    }
  })

  it('returns 0 when there are no ts files', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'readme.md'), 'hello\n')
    expect(await countClones(dir)).toBe(0)
  })
})

describe('runTests', () => {
  it('returns true on exit 0', async () => {
    expect(await runTests('exit 0', await tmp())).toBe(true)
  })

  it('returns false on non-zero exit', async () => {
    expect(await runTests('exit 3', await tmp())).toBe(false)
  })

  it('runs in the given directory', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'marker'), '')
    expect(await runTests('test -f marker', dir)).toBe(true)
  })

  it('returns false when the command exceeds the timeout', async () => {
    expect(await runTests('sleep 5', await tmp(), 200)).toBe(false)
  })

  it('kills the grandchildren of a test command on timeout', { timeout: 15_000 }, async () => {
    const dir = await tmp()
    const start = Date.now()
    expect(await runTests('sleep 30 & echo $! > child.pid; wait', dir, 300)).toBe(false)
    expect(Date.now() - start).toBeLessThan(3000)
    const pid = Number(await readFile(join(dir, 'child.pid'), 'utf8'))
    await new Promise((r) => setTimeout(r, 100))
    expect(() => process.kill(pid, 0)).toThrow()
  })
})
