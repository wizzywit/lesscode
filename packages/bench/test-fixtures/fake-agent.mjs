import { writeFileSync } from 'node:fs'
const [mode] = process.argv.slice(2)

if (mode === 'json') {
  console.log('starting')
  console.log('{"usage":{"input_tokens":120,"output_tokens":45},"total_cost_usd":0.01}')
} else if (mode === 'text') {
  console.log('plain text, no json')
} else if (mode === 'badjson') {
  console.log('{not json')
} else if (mode === 'crash') {
  console.log('partial output')
  process.exit(3)
} else if (mode === 'stdin') {
  process.stdin.resume()
  process.stdin.on('end', () => console.log('stdin closed'))
} else if (mode === 'sleep') {
  setTimeout(() => {}, 5000)
} else if (mode === 'edit-sleep') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  setTimeout(() => {}, 5000)
} else if (mode === 'edit') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
} else if (mode === 'edit-dep') {
  writeFileSync('agent-out.ts', 'export const x = 1\n')
  writeFileSync('package.json', '{"dependencies":{"left-pad":"1","@acme/tool":"1","@x/y":"1"}}\n')
}
