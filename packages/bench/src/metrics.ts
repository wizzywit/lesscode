import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { SizeCount } from '@parsimony/core'
import { exec, failure, sh, succeeded } from './exec.ts'
import type { BenchTask } from './task.ts'

const require = createRequire(import.meta.url)

export interface RunMetrics {
  testsPassed: boolean
  size: SizeCount
  netSourceLines: number
  duplicatedBlocksAdded: number | null
  reuseHits: number
  reuseExpected: number
  prCount: number
  dependenciesAdded: number
  dependenciesCoveredByPlatform: number
  dependenciesMissingFromRegistry: number | null
  dependenciesMissingNames: string[] | null
  dependenciesFailingVetting: number | null
}

function jscpdBin(): string {
  const pkgPath = require.resolve('jscpd/package.json')
  const pkg = require(pkgPath) as { bin: string | Record<string, string> }
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.jscpd
  return join(dirname(pkgPath), bin)
}

const JSCPD_TIMEOUT_MS = 600000

/**
 * Counts clones with the harness's own settings: an empty config file, a neutral working
 * directory and HOME, so no project, working-directory or user-level setting changes the count.
 */
export async function countClones(dir: string): Promise<number> {
  const out = await mkdtemp(join(tmpdir(), 'bench-jscpd-'))
  try {
    const config = join(out, 'jscpd.json')
    await writeFile(config, '{}\n')
    const result = await exec(
      process.execPath,
      [
        jscpdBin(),
        '--config', config,
        '--format', 'typescript,tsx',
        '--reporters', 'json',
        '--ignore', '**/node_modules/**,**/.git/**',
        '--output', out,
        '--silent',
        resolve(dir),
      ],
      { cwd: out, timeoutMs: JSCPD_TIMEOUT_MS, env: { ...process.env, HOME: out, XDG_CONFIG_HOME: out } },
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

export async function runTests(cmd: string, cwd: string, timeoutMs = 600000): Promise<boolean> {
  return succeeded(await sh(cmd, cwd, timeoutMs))
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function reuseHits(patch: string, expected: BenchTask['expectedReuse']): number {
  const added = patch
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n')
  const used = (name: string): boolean =>
    new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(added)
  return expected.filter(({ symbol, alternatives = [] }) => [symbol, ...alternatives].some(used))
    .length
}
