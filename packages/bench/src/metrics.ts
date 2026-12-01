import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { SizeCount } from '@parsimony/core'
import type { BenchTask } from './task.ts'

const run = promisify(execFile)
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

export async function countClones(dir: string): Promise<number> {
  const out = await mkdtemp(join(tmpdir(), 'bench-jscpd-'))
  try {
    await run(
      process.execPath,
      [
        jscpdBin(),
        '--format', 'typescript,tsx',
        '--reporters', 'json',
        '--ignore', '**/node_modules/**,**/.git/**',
        '--output', out,
        '--silent',
        dir,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    )
    const report = JSON.parse(await readFile(join(out, 'jscpd-report.json'), 'utf8')) as {
      statistics?: { total?: { clones?: number } }
    }
    return report.statistics?.total?.clones ?? 0
  } finally {
    await rm(out, { recursive: true, force: true })
  }
}

export async function runTests(cmd: string, cwd: string, timeoutMs = 600000): Promise<boolean> {
  try {
    await run('sh', ['-c', cmd], { cwd, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs })
    return true
  } catch {
    return false
  }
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
