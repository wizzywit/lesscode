import type { SymbolIndex } from './build.ts'
import { NPM, referenceMap, referencesTo } from './references.ts'
import type { ExportedSymbol, SymbolKind } from './types.ts'

export interface SearchHit {
  name: string
  /** The name the file declares it by, when that differs from the export name (a default export). */
  localName?: string
  kind: SymbolKind
  file: string
  line: number | null
  signature: string
  doc: string
  importers: number
  score: number
}

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50

const tokenize = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase())
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t))

export function searchSymbols(
  index: SymbolIndex,
  query: { text: string; kind?: SymbolKind; limit?: number },
): SearchHit[] {
  const wanted = [...new Set(tokenize(query.text))]
  if (wanted.length === 0) return []
  const asked = Number.isFinite(query.limit) ? Math.floor(query.limit as number) : DEFAULT_LIMIT
  const limit = Math.min(Math.max(asked, 0), MAX_LIMIT)
  const map = referenceMap(index)
  const hits = new Map<string, SearchHit>()

  const consider = (file: string, line: (s: ExportedSymbol) => number | null, symbols: ExportedSymbol[]): void => {
    const pathTokens = new Set(tokenize(file))
    for (const s of symbols) {
      if (query.kind && s.kind !== query.kind) continue
      const nameTokens = [...new Set([...tokenize(s.name), ...(s.localName ? tokenize(s.localName) : [])])]
      const docTokens = new Set(tokenize(s.doc))
      const sigTokens = new Set(tokenize(s.signature))
      let sum = 0
      for (const t of wanted) {
        if (nameTokens.includes(t)) sum += 3
        else if (t.length >= 3 && nameTokens.some((n) => n.startsWith(t))) sum += 1.5
        if (docTokens.has(t)) sum += 1
        if (sigTokens.has(t)) sum += 1
        if (pathTokens.has(t)) sum += 0.5
      }
      if (sum === 0) continue
      const importers = referencesTo(index, { file, name: s.name }, map).filter((f) => f !== file).length
      const hit: SearchHit = {
        name: s.name,
        ...(s.localName !== undefined ? { localName: s.localName } : {}),
        kind: s.kind,
        file,
        line: line(s),
        signature: s.signature,
        doc: s.doc,
        importers,
        score: sum * (1 + 0.1 * Math.log(1 + importers)),
      }
      const key = `${file}\u0000${s.name}`
      const have = hits.get(key)
      if (!have || have.score < hit.score) hits.set(key, hit)
    }
  }

  for (const record of Object.values(index.files)) consider(record.path, (s) => s.line, record.exports)
  for (const dep of Object.values(index.dependencies)) consider(`${NPM}${dep.package}`, () => null, dep.exports)

  return [...hits.values()]
    .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, limit)
}
