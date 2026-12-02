export const SYMBOL_KINDS = [
  'function',
  'component',
  'hook',
  'class',
  'type',
  'interface',
  'enum',
  'const',
  'namespace',
] as const

export type SymbolKind = (typeof SYMBOL_KINDS)[number]

export interface ExportedSymbol {
  name: string
  localName?: string
  kind: SymbolKind
  line: number
  signature: string
  doc: string
  uses: string[]
}

export interface ImportRecord {
  specifier: string
  names: { imported: string; local: string }[]
  namespace: string | null
  typeOnly: boolean
}

export interface ReExport {
  specifier: string
  names: { imported: string; exported: string }[] | '*'
  typeOnly: boolean
}

export interface FileRecord {
  path: string
  hash: string
  exports: ExportedSymbol[]
  reExports: ReExport[]
  imports: ImportRecord[]
  memberUses: string[]
  resolved: Record<string, string | null>
}
