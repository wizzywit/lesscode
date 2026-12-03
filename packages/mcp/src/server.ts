import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gitOutput, replacementsFor, SYMBOL_KINDS, searchSymbols, type SymbolIndex, updateIndex } from '@lesscode/core'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })

async function isInstalled(root: string, name: string): Promise<boolean> {
  const listed = await gitOutput(root, ['ls-files', '-z', '-co', '--exclude-standard', '--', '*package.json'])
  const files = listed.split('\0').filter((p) => p === 'package.json' || p.endsWith('/package.json'))
  for (const file of files) {
    try {
      const manifest = JSON.parse(await readFile(join(root, file), 'utf8')) as {
        dependencies?: Record<string, unknown>
        devDependencies?: Record<string, unknown>
      } | null
      if (Object.hasOwn(manifest?.dependencies ?? {}, name) || Object.hasOwn(manifest?.devDependencies ?? {}, name)) return true
    } catch {
      // unreadable or malformed manifest: it declares nothing we can use
    }
  }
  return false
}

export function createServer(rootArg: string): McpServer {
  const root = resolve(rootArg)
  const server = new McpServer({ name: 'lesscode', version: '0.0.0' })
  let building: Promise<SymbolIndex> | null = null
  const currentIndex = (): Promise<SymbolIndex> => {
    building ??= updateIndex(root).finally(() => {
      building = null
    })
    return building
  }

  server.registerTool(
    'find_existing_code',
    {
      description:
        'Search this repository and its installed dependencies for existing functions, components, hooks, classes and types before writing new code. Pass a few short keywords or identifier-like terms, the names of what you would write (for example "polygon area" or "formatNumberCompact"), not a sentence describing the task.',
      inputSchema: {
        query: z.string(),
        kind: z.enum(SYMBOL_KINDS).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, kind, limit }) => {
      const index = await currentIndex()
      return json(searchSymbols(index, { text: query, kind, limit }))
    },
  )

  server.registerTool(
    'check_npm_package',
    {
      description:
        'Check an npm package before adding it: whether the repository already depends on it and whether the platform or a smaller utility replaces it.',
      inputSchema: { name: z.string() },
    },
    async ({ name }) => json({ name, installed: await isInstalled(root, name), replacements: replacementsFor(name) }),
  )

  return server
}
