import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { classifyPath, DEFAULT_SIZE_CONFIG, type SizeCount } from '@lesscode/core'
import { exec, failure, inheritedEnv, sh, succeeded } from './exec.ts'
import type { BenchTask } from './task.ts'

const require = createRequire(import.meta.url)

/** Every measurement that could not be taken is null. */
export interface RunMetrics {
  /** The agent finished without error and the test command passed afterwards. */
  testsPassed: boolean
  /** The raw outcome of the test command after the agent, whatever the agent did. */
  testCommandPassed: boolean | null
  testsPassedAtBase: boolean | null
  /**
   * The agent finished without error and the task's held-out test command passed afterwards.
   * Null when the task has no held-out test command or it gave no result.
   */
  heldOutPassed: boolean | null
  size: SizeCount | null
  netSourceLines: number | null
  duplicatedBlocksAdded: number | null
  /** Name-based proxy: expected helpers that gain net references by name in source code files. */
  reuseHits: number | null
  /** Expected helpers newly imported or called according to the symbol index, extract-and-wrap included. */
  reuseHitsIndexed: number | null
  /** The part of `reuseHitsIndexed` that counted an extract-and-wrap refactor. */
  reuseWrapped: number | null
  /** The part of `reuseHitsIndexed` that counted a helper moved to another file its importers now import. */
  reuseMoved: number | null
  reuseExpected: number
  dependenciesAdded: number | null
  dependenciesCoveredByPlatform: number | null
  dependenciesMissingFromRegistry: number | null
  dependenciesMissingNames: string[] | null
}

function jscpdBin(): string {
  const pkgPath = require.resolve('jscpd/package.json')
  const pkg = require(pkgPath) as { bin: string | Record<string, string> }
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.jscpd
  return join(dirname(pkgPath), bin)
}

const JSCPD_TIMEOUT_MS = 600000

/** Paths jscpd skips: dependencies, git's own files and test files, so duplicates measure source only. */
const JSCPD_IGNORE = ['**/node_modules/**', '**/.git/**', ...DEFAULT_SIZE_CONFIG.tests]

/**
 * Counts clones with the harness's own settings: its own config file, a neutral working
 * directory and HOME, so no project, working-directory or user-level setting changes the count.
 * The ignore globs go in the config file because the command line splits them at commas.
 */
export async function countClones(dir: string): Promise<number> {
  const out = await mkdtemp(join(tmpdir(), 'bench-jscpd-'))
  try {
    const config = join(out, 'jscpd.json')
    await writeFile(config, JSON.stringify({ ignore: JSCPD_IGNORE }) + '\n')
    const result = await exec(
      process.execPath,
      [
        jscpdBin(),
        '--config', config,
        '--format', 'typescript,tsx',
        '--reporters', 'json',
        '--output', out,
        '--silent',
        resolve(dir),
      ],
      { cwd: out, timeoutMs: JSCPD_TIMEOUT_MS, env: { ...inheritedEnv(), HOME: out, XDG_CONFIG_HOME: out } },
    )
    if (!succeeded(result)) throw new Error(failure('jscpd', result))
    const report = JSON.parse(await readFile(join(out, 'jscpd-report.json'), 'utf8')) as {
      statistics?: { total?: { clones?: number } }
    }
    return report.statistics?.total?.clones ?? 0
  } finally {
    await rm(out, { recursive: true, force: true })
  }
}

/** The outcome of one test command run, with the stdout and stderr it printed. */
export interface TestRun {
  passed: boolean
  output: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
}

/** Output of a failed test run that comes from the container or Docker set-up, not from the code under test. */
export const INFRA_FAILURE_PATTERNS: readonly RegExp[] = [
  /Timed out after .* waiting for container ports to be bound/i,
  /Could not find a working container runtime strategy/i,
  /connect ECONNREFUSED .*docker\.sock/i,
  /Cannot connect to the Docker daemon/i,
]

/** A failed run whose output matches one of the infrastructure patterns. */
export const isInfraFailure = (run: Pick<TestRun, 'passed' | 'output'>): boolean => !run.passed && hasInfraPattern(run.output)

/** Whether the text (such as the agent's patch) contains any infrastructure failure message. */
export function hasInfraPattern(text: string): boolean {
  return INFRA_FAILURE_PATTERNS.some((p) => p.test(text))
}

/**
 * Variables for every test run: CI=true, so test runners fail on a missing snapshot or a focused
 * test instead of writing or running it, and a fixed time zone and locale.
 */
const TEST_ENV = { CI: 'true', TZ: 'UTC', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }

export async function runTests(cmd: string, cwd: string, timeoutMs = 600000): Promise<TestRun> {
  const result = await sh(cmd, cwd, timeoutMs, undefined, { ...inheritedEnv(), ...TEST_ENV })
  return {
    passed: succeeded(result),
    output: `${result.stdout}\n${result.stderr}`,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
  }
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface FilePatch {
  path: string
  added: string[]
  removed: string[]
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

/**
 * Reads the C-quoted path at the start of `text`; git quotes names that contain control
 * characters, double quotes or backslashes.
 */
function unquote(text: string): string {
  const bytes: number[] = []
  let i = 1
  while (i < text.length && text[i] !== '"') {
    if (text[i] !== '\\') {
      const char = text.codePointAt(i)!
      bytes.push(...Buffer.from(String.fromCodePoint(char), 'utf8'))
      i += char > 0xffff ? 2 : 1
    } else if (/^[0-7]{3}$/.test(text.slice(i + 1, i + 4))) {
      bytes.push(parseInt(text.slice(i + 1, i + 4), 8))
      i += 4
    } else {
      bytes.push(C_ESCAPES[text[i + 1]] ?? text.charCodeAt(i + 1))
      i += 2
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/** The path of a `diff --git a/<path> b/<path>` header; with --no-renames both paths are equal. */
function headerPath(paths: string): string {
  if (paths.startsWith('"')) return unquote(paths).slice(2)
  return paths.slice(2, (paths.length - 1) / 2)
}

/** Splits a `git diff --no-renames` patch into its files' added and removed lines. */
export function parsePatch(patch: string): FilePatch[] {
  const files: FilePatch[] = []
  let current: FilePatch | undefined
  let inHunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = { path: headerPath(line.slice('diff --git '.length)), added: [], removed: [] }
      files.push(current)
      inHunk = false
    } else if (!current) {
      continue
    } else if (line.startsWith('@@')) {
      inHunk = true
    } else if (inHunk && line.startsWith('+')) {
      current.added.push(line.slice(1))
    } else if (inHunk && line.startsWith('-')) {
      current.removed.push(line.slice(1))
    }
  }
  return files
}

export const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/

const DEFINITION = (name: string): RegExp =>
  new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${escapeRegExp(name)}(?![\\w$])`,
  )
export const REFERENCE = (name: string): RegExp => new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`, 'g')

/**
 * A proxy for reuse: an expected helper counts when the change adds net references to it in
 * code files and does not add its own definition of that name.
 */
export function reuseHits(patch: string, expected: BenchTask['expectedReuse']): number {
  const source = parsePatch(patch).filter((f) => classifyPath(f.path) === 'source' && CODE_FILE.test(f.path))
  const net = (select: (line: string) => number): number =>
    source.reduce(
      (n, f) => n + f.added.reduce((a, l) => a + select(l), 0) - f.removed.reduce((a, l) => a + select(l), 0),
      0,
    )
  const reused = (name: string): boolean => {
    const definition = DEFINITION(name)
    const reference = REFERENCE(name)
    const defines = net((l) => (definition.test(l) ? 1 : 0))
    const refers = net((l) => (definition.test(l) ? 0 : (l.match(reference)?.length ?? 0)))
    return defines <= 0 && refers > 0
  }
  return expected.filter(({ symbol, alternatives = [] }) => [symbol, ...alternatives].some(reused)).length
}

export const HIDING_FILES = new Set(['.gitignore', '.gitattributes'])
const TEST_CONFIG =
  /^(?:(?:vitest|jest|vite)\.config\.[^/]+|vitest\.(?:workspace|setup)\.[^/]+|setupTests\.[^/]+|\.dependency-cruiser\.[^/]+|tsconfig[^/]*\.json)$/

/** Changes that can hide work from the metrics or change what the tests check. */
export function diffWarnings(patch: string): string[] {
  const warnings: string[] = []
  for (const { path, added } of parsePatch(patch)) {
    const name = path.split('/').at(-1) ?? path
    if (HIDING_FILES.has(name)) warnings.push(`changed ${path}`)
    if (TEST_CONFIG.test(name)) warnings.push(`changed test config ${path}`)
    if (added.some((l) => l.includes('jscpd:ignore'))) warnings.push(`added jscpd:ignore in ${path}`)
  }
  return warnings
}
