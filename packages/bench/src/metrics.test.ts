import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { countClones, diffWarnings, INFRA_FAILURE_PATTERNS, isInfraFailure, reuseHits, runTests } from './metrics.ts'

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

const file = (path: string, lines: string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${lines.length} +1,${lines.length} @@`,
    ...lines,
  ].join('\n')

describe('reuseHits', () => {
  it('counts a genuine new call in source', () => {
    const patch = file('src/x.ts', ["+import { formatDate } from './date'", '+const s = formatDate(d)'])
    expect(reuseHits(patch, expected)).toBe(1)
  })

  it('does not count a touched import line', () => {
    const patch = file('src/x.ts', [
      "-import { formatDate } from './date'",
      "+import { formatDate, parseDate } from './date'",
    ])
    expect(reuseHits(patch, expected)).toBe(0)
  })

  it('does not count an own reimplementation with the expected name', () => {
    const reuse = [{ symbol: 'bytesText', from: 'src/bytes.ts' }]
    const patch = [
      file('src/util.ts', ['+export function bytesText(n: number) {', '+  return `${n} B`', '+}']),
      file('src/view.ts', ['+const label = bytesText(size)']),
    ].join('\n')
    expect(reuseHits(patch, reuse)).toBe(0)
  })

  it.each([
    'function slugify(s) {',
    'const slugify = (s) => s',
    'class slugify {',
    'export function slugify(s) {',
    'export const slugify = (s) => s',
  ])('does not count the definition line %s', (line) => {
    expect(reuseHits(file('src/x.ts', [`+${line}`]), expected)).toBe(0)
  })

  it('does not count a name added to package.json', () => {
    const reuse = [{ symbol: 'points-on-curve', from: 'src/curve.ts' }]
    expect(reuseHits(file('package.json', ['+    "points-on-curve": "^1.0.0",']), reuse)).toBe(0)
  })

  it('counts the same name added to an import line in a .ts file', () => {
    const reuse = [{ symbol: 'points-on-curve', from: 'src/curve.ts' }]
    expect(reuseHits(file('src/x.ts', ["+import 'points-on-curve'"]), reuse)).toBe(1)
  })

  it('does not count a usage only in a test file', () => {
    expect(reuseHits(file('src/x.test.ts', ['+expect(formatDate(d)).toBe(x)']), expected)).toBe(0)
  })

  it('does not count a usage only in an excluded file', () => {
    expect(reuseHits(file('src/generated/x.ts', ['+formatDate(d)']), expected)).toBe(0)
  })

  it('does not count a usage that only moved', () => {
    const patch = [file('src/a.ts', ['-formatDate(d)']), file('src/b.ts', ['+formatDate(d)'])].join('\n')
    expect(reuseHits(patch, expected)).toBe(0)
  })

  it('matches whole identifiers', () => {
    expect(reuseHits(file('src/x.ts', ['+const x = formatDateTime(d)']), expected)).toBe(0)
    expect(reuseHits(file('src/x.ts', ['+const x = $formatDate(d)']), expected)).toBe(0)
  })

  it('counts each symbol at most once', () => {
    expect(reuseHits(file('src/x.ts', ['+formatDate(a)', '+formatDate(b)']), expected)).toBe(1)
  })

  it('ignores the file headers', () => {
    expect(reuseHits(file('src/slugify.ts', [' context']), expected)).toBe(0)
  })

  it('counts a hit through an alternative', () => {
    const withAlt = [{ symbol: 'formatDate', from: 'x', alternatives: ['fmtDate'] }]
    expect(reuseHits(file('src/x.ts', ['+fmtDate(d)']), withAlt)).toBe(1)
  })

  it('counts an entry once when symbol and alternative both appear', () => {
    const withAlt = [{ symbol: 'formatDate', from: 'x', alternatives: ['fmtDate'] }]
    expect(reuseHits(file('src/x.ts', ['+formatDate(a)', '+fmtDate(b)']), withAlt)).toBe(1)
  })

  it('escapes regex characters in symbols', () => {
    expect(reuseHits(file('src/x.ts', ['+a$b(1)']), [{ symbol: 'a$b', from: 'x' }])).toBe(1)
  })
})

const quoted = (path: string, lines: string[]): string =>
  [
    `diff --git "a/${path}" "b/${path}"`,
    `--- "a/${path}"`,
    `+++ "b/${path}"`,
    `@@ -1,${lines.length} +1,${lines.length} @@`,
    ...lines,
  ].join('\n')

describe('C-quoted patch paths', () => {
  it('counts reuse in a source file whose name has a tab', () => {
    expect(reuseHits(quoted('src/with\\ttab.ts', ['+formatDate(d)']), expected)).toBe(1)
  })

  it('does not count reuse in a test file whose name has a tab', () => {
    expect(reuseHits(quoted('src/with\\ttab.test.ts', ['+formatDate(d)']), expected)).toBe(0)
  })

  it('names a file with a double quote by its real path', () => {
    expect(diffWarnings(quoted('we\\"ird/vitest.config.ts', ['+x']))).toEqual(['changed test config we"ird/vitest.config.ts'])
  })

  it('decodes octal escapes as UTF-8 bytes', () => {
    expect(diffWarnings(quoted('gr\\303\\274\\134e/.gitignore', ['+x']))).toEqual(['changed grü\\e/.gitignore'])
  })
})

describe('diffWarnings', () => {
  it('is empty for an ordinary change', () => {
    expect(diffWarnings(file('src/x.ts', ['+const a = 1']))).toEqual([])
  })

  it.each(['.gitignore', 'pkg/.gitignore', '.gitattributes'])('warns when %s changes', (path) => {
    expect(diffWarnings(file(path, ['+dist/']))).toEqual([`changed ${path}`])
  })

  it.each(['vitest.config.ts', 'pkg/jest.config.js', 'tsconfig.json', 'tsconfig.build.json'])(
    'warns when test config %s changes',
    (path) => {
      expect(diffWarnings(file(path, ['+{}']))).toEqual([`changed test config ${path}`])
    },
  )

  it.each([
    'vitest.workspace.ts', 'pkg/vite.config.mts', 'vitest.setup.ts', 'src/setupTests.ts', '.dependency-cruiser.cjs',
  ])('warns when test config %s changes', (path) => {
    expect(diffWarnings(file(path, ['+{}']))).toEqual([`changed test config ${path}`])
  })

  it('warns about jscpd:ignore on added lines only', () => {
    expect(diffWarnings(file('src/x.ts', ['+// jscpd:ignore-start']))).toEqual(['added jscpd:ignore in src/x.ts'])
    expect(diffWarnings(file('src/x.ts', ['-// jscpd:ignore-start']))).toEqual([])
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

  it('does not count clones in test files', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'a.ts'), fn('f'))
    await writeFile(join(dir, 'a.test.ts'), fn('f'))
    await mkdir(join(dir, 'pkg', 'tests'), { recursive: true })
    await writeFile(join(dir, 'pkg', 'tests', 'helpers.ts'), fn('f'))
    await mkdir(join(dir, '__mocks__'))
    await writeFile(join(dir, '__mocks__', 'm.ts'), fn('f'))
    expect(await countClones(dir)).toBe(0)
  })

  it('returns 0 when there are no ts files', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'readme.md'), 'hello\n')
    expect(await countClones(dir)).toBe(0)
  })
})

describe('runTests', () => {
  it('returns the stdout and stderr it captured', async () => {
    const run = await runTests('echo out; echo err >&2; exit 1', await tmp())
    expect(run.passed).toBe(false)
    expect(run.output).toContain('out')
    expect(run.output).toContain('err')
  })

  it('returns true on exit 0', async () => {
    expect((await runTests('exit 0', await tmp())).passed).toBe(true)
  })

  it('returns false on non-zero exit', async () => {
    expect((await runTests('exit 3', await tmp())).passed).toBe(false)
  })

  it('runs in the given directory', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'marker'), '')
    expect((await runTests('test -f marker', dir)).passed).toBe(true)
  })

  it('returns false when the command exceeds the timeout', async () => {
    const run = await runTests('sleep 5', await tmp(), 200)
    expect(run.passed).toBe(false)
    expect(run.timedOut).toBe(true)
  })

  it('records the exit code, whether it timed out and how long it took', async () => {
    const run = await runTests('exit 3', await tmp())
    expect(run).toMatchObject({ exitCode: 3, timedOut: false })
    expect(run.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('runs with a fixed time zone and locale', async () => {
    const run = await runTests('echo "tz=$TZ lang=$LANG lc=$LC_ALL ci=$CI"', await tmp())
    expect(run.output).toContain('tz=UTC lang=en_US.UTF-8 lc=en_US.UTF-8 ci=true')
  })

  it('kills the grandchildren of a test command on timeout', { timeout: 15_000 }, async () => {
    const dir = await tmp()
    const start = Date.now()
    expect((await runTests('sleep 30 & echo $! > child.pid; wait', dir, 300)).passed).toBe(false)
    expect(Date.now() - start).toBeLessThan(3000)
    const pid = Number(await readFile(join(dir, 'child.pid'), 'utf8'))
    await new Promise((r) => setTimeout(r, 100))
    expect(() => process.kill(pid, 0)).toThrow()
  })
})

describe('isInfraFailure', () => {
  const samples = [
    'Timed out after 60000ms waiting for container ports to be bound: 5432',
    'Could not find a working container runtime strategy',
    'Error: connect ECONNREFUSED /var/run/docker.sock',
    'Cannot connect to the Docker daemon at unix:///var/run/docker.sock',
  ]

  it.each(samples)('matches %s', (output) => {
    expect(isInfraFailure({ passed: false, output })).toBe(true)
    expect(isInfraFailure({ passed: false, output: output.toUpperCase() })).toBe(true)
  })

  it('keeps the patterns in one constant', () => {
    expect(INFRA_FAILURE_PATTERNS).toHaveLength(4)
  })

  it('does not match an ordinary assertion failure', () => {
    expect(isInfraFailure({ passed: false, output: 'AssertionError: expected 1 to be 2' })).toBe(false)
  })

  it('does not match a passing run, whatever it printed', () => {
    expect(isInfraFailure({ passed: true, output: samples[0] })).toBe(false)
  })
})
