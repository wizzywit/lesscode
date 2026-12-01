const [mode] = process.argv.slice(2)

if (mode === 'json') {
  console.log('starting')
  console.log('{"usage":{"input_tokens":120,"output_tokens":45},"total_cost_usd":0.01}')
} else if (mode === 'text') {
  console.log('plain text, no json')
} else if (mode === 'sleep') {
  setTimeout(() => {}, 5000)
}
