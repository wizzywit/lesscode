import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { killAll } from './exec.ts'
import { renderReport } from './report.ts'
import { parseBenchConfig } from './config.ts'
import { type RunResult, runBench } from './run.ts'

const USAGE = `Usage:
  bench run [--task <id>] [--variant <name>] [--config <path>]
  bench report <runDir>`

async function readResults(runDir: string): Promise<RunResult[]> {
  const files = (await readdir(runDir)).filter((f) => f.endsWith('.json')).sort()
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(runDir, f), 'utf8')) as RunResult))
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      task: { type: 'string' },
      variant: { type: 'string' },
      config: { type: 'string', default: 'bench.config.json' },
    },
  })
  const [command, runDir] = positionals

  if (command === 'run') {
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(values.config, 'utf8'))
    } catch (err) {
      throw new Error(`${values.config}: ${err instanceof Error ? err.message : String(err)}`)
    }
    const config = parseBenchConfig(raw, values.config)
    console.log(await runBench(config, { task: values.task, variant: values.variant }))
    return 0
  }
  if (command === 'report' && runDir) {
    const report = renderReport(await readResults(runDir))
    await writeFile(join(runDir, 'report.md'), report)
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
  console.error(err instanceof Error ? err.message : err)
  return 1
})
