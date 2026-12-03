#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.ts'

const root = process.argv[2] ?? process.cwd()
await createServer(root).connect(new StdioServerTransport())
