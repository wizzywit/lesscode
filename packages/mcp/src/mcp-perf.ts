import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { updateIndex } from '@lesscode/core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer } from './server.ts'

const QUERY = 'format date'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { iterations: { type: 'string', default: '20' } },
})
if (positionals.length !== 1) {
  console.error('usage: node packages/mcp/src/mcp-perf.ts <repo dir> [--iterations 20]')
  process.exit(2)
}
const root = resolve(positionals[0])
const iterations = Number(values.iterations)

const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
const summary = (samples: number[]): string => {
  const sorted = [...samples].sort((a, b) => a - b)
  return `p50 ${percentile(sorted, 50).toFixed(0)} ms, p95 ${percentile(sorted, 95).toFixed(0)} ms`
}

const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
await createServer(root).connect(serverSide)
const client = new Client({ name: 'lesscode-perf', version: '0.0.0' })
await client.connect(clientSide)

const call = async (): Promise<number> => {
  const start = performance.now()
  const result = await client.callTool({ name: 'find_existing_code', arguments: { query: QUERY } })
  if (result.isError) throw new Error(JSON.stringify(result.content))
  return performance.now() - start
}

const paths = Object.keys((await updateIndex(root)).files)
await call()

const warm: number[] = []
for (let i = 0; i < iterations; i++) warm.push(await call())

const changed: number[] = []
for (let i = 0; i < iterations; i++) {
  const file = join(root, paths[Math.floor(Math.random() * paths.length)])
  const original = await readFile(file)
  try {
    await appendFile(file, `\n// lesscode perf ${i}\n`)
    changed.push(await call())
  } finally {
    await writeFile(file, original)
  }
  await call()
}
await client.close()

console.log(`find_existing_code, warm cache (${iterations} calls): ${summary(warm)}`)
console.log(`find_existing_code, after a one-file change (${iterations} calls): ${summary(changed)}`)
