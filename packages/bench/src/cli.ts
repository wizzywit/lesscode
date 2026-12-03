import { realpathSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { killAll, message } from './exec.ts'
import { renderMultiRunReport, renderReport } from './report.ts'
import { type BenchConfig, parseBenchConfig } from './config.ts'
import { runDeclarationRecall } from './recall-decl.ts'
import { runRecall } from './recall.ts'
import { type RescoreOptions, rescoreRun } from './rescore.ts'
import { type RunResult, runBench } from './run.ts'

const USAGE = `Usage:
  bench run [--task <id>] [--variant <name>] [--config <path>] [--reference]
  bench recall [--declarations [--runs <roundDir>...]] [--task <id>] [--out <file>] [--config <path>]
  bench report <runDir> [<runDir>...] [--out <file>]
  bench rescore <runDir> [<runDir>...] [--config <path>] [--recompute-index]`

async function readResults(runDir: string): Promise<RunResult[]> {
  const files = (await readdir(runDir)).filter((f) => f.endsWith('.json')).sort()
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(runDir, f), 'utf8')) as RunResult))
}

/** Names each run by its directory name, or by its path relative to the working directory when two names clash. */
function runNames(dirs: string[]): string[] {
  const resolved = dirs.map((d) => realpathSync(resolve(d)))
  const twice = resolved.find((d, i) => resolved.indexOf(d) !== i)
  if (twice !== undefined) throw new Error(`run directory ${twice} is given more than once`)
  const names = resolved.map((d) => basename(d))
  return resolved.map((d, i) =>
    names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : relative(realpathSync(process.cwd()), d) || '.',
  )
}

async function multiRunReport(dirs: string[]): Promise<string> {
  const names = runNames(dirs)
  return renderMultiRunReport(
    await Promise.all(dirs.map(async (dir, i) => ({ run: names[i], results: await readResults(dir) }))),
  )
}

async function readConfig(path: string): Promise<BenchConfig> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (err) {
    throw new Error(`${path}: ${message(err)}`)
  }
  return parseBenchConfig(raw, path)
}

/** Adds the held-out test result and the index reuse to each run's results; fails when any result could not be rescored. */
async function rescore(config: BenchConfig, dirs: string[], options: RescoreOptions): Promise<number> {
  let failed = 0
  for (const dir of dirs) {
    const { rescored, skipped, failed: errors } = await rescoreRun(config, dir, options)
    failed += errors.length
    console.log(`${basename(dir)}: ${rescored.length} rescored, ${skipped.length} skipped, ${errors.length} failed`)
    for (const line of skipped) console.log(`  skipped ${line}`)
    for (const line of errors) console.log(`  failed ${line}`)
  }
  return failed ? 1 : 0
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      task: { type: 'string' },
      variant: { type: 'string' },
      config: { type: 'string', default: 'bench.config.json' },
      out: { type: 'string' },
      reference: { type: 'boolean' },
      declarations: { type: 'boolean' },
      runs: { type: 'string', multiple: true },
      'recompute-index': { type: 'boolean' },
    },
  })
  const [command, ...runDirs] = positionals

  if (command === 'run') {
    const config = await readConfig(values.config)
    console.log(await runBench(config, { task: values.task, variant: values.variant, reference: values.reference }))
    return 0
  }
  if (command === 'recall') {
    if (values.runs && !values.declarations) {
      console.error(`--runs needs --declarations\n${USAGE}`)
      return 1
    }
    const config = await readConfig(values.config)
    const { markdown } = values.declarations
      ? await runDeclarationRecall(config, { task: values.task, runs: values.runs })
      : await runRecall(config, { task: values.task })
    if (values.out) await writeFile(values.out, markdown)
    process.stdout.write(markdown)
    return 0
  }
  if (command === 'rescore' && runDirs.length) {
    return rescore(await readConfig(values.config), runDirs, { recomputeIndex: values['recompute-index'] })
  }
  if (command === 'report' && runDirs.length) {
    const report =
      runDirs.length === 1
        ? renderReport(await readResults(runDirs[0]))
        : await multiRunReport(runDirs)
    const out = values.out ?? (runDirs.length === 1 ? join(runDirs[0], 'report.md') : undefined)
    if (out) await writeFile(out, report)
    console.log(report)
    return 0
  }
  console.error(USAGE)
  return 1
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    killAll()
    process.exit(130)
  })
}

process.exitCode = await main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(message(err))
  return 1
})
