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
  /** Size and mtime when hashed: a file whose stat still matches, and whose mtime is older than that build, is not read again. */
  size?: number
  mtimeMs?: number
  exports: ExportedSymbol[]
  reExports: ReExport[]
  imports: ImportRecord[]
  memberUses: string[]
  /** `Global.member` paths whose receiver nothing in the file declares or imports, such as `Intl.Collator`. */
  globalUses: string[]
  /** Top-level declarations that are not exported, with the names each one uses. */
  locals: { name: string; uses: string[] }[]
  resolved: Record<string, string | null>
}
