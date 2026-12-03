import { appendFile, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { defaultCacheFile, updateIndex } from './symbols/build.ts'
import { searchSymbols } from './symbols/search.ts'

const QUERY = 'format date'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { iterations: { type: 'string', default: '20' } },
})
if (positionals.length !== 1) {
  console.error('usage: node packages/core/src/index-perf.ts <repo dir> [--iterations 20]')
  process.exit(2)
}
const root = resolve(positionals[0])
const iterations = Number(values.iterations)

const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
const ms = (n: number): string => `${n.toFixed(0)} ms`

const timed = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const start = performance.now()
  const value = await fn()
  return [value, performance.now() - start]
}

const cacheFile = await defaultCacheFile(root)
await rm(cacheFile, { force: true })
const [index, cold] = await timed(() => updateIndex(root))
const paths = Object.keys(index.files)
if (paths.length === 0) throw new Error(`${root}: no indexed source files`)

const samples: number[] = []
for (let i = 0; i < iterations; i++) {
  const file = join(root, paths[Math.floor(Math.random() * paths.length)])
  const original = await readFile(file)
  try {
    await appendFile(file, `\n// lesscode perf ${i}\n`)
    const [, took] = await timed(async () => searchSymbols(await updateIndex(root), { text: QUERY }))
    samples.push(took)
  } finally {
    await writeFile(file, original)
  }
  await updateIndex(root)
}
samples.sort((a, b) => a - b)

console.log(`files indexed: ${paths.length}`)
console.log(`dependencies indexed: ${Object.keys(index.dependencies).length}`)
console.log(`cache size: ${((await stat(cacheFile)).size / 1024 / 1024).toFixed(1)} MB`)
console.log(`cold updateIndex: ${ms(cold)}`)
console.log(`one-file change, updateIndex + search (${iterations} runs): p50 ${ms(percentile(samples, 50))}, p95 ${ms(percentile(samples, 95))}`)
