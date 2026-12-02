import type { SymbolIndex } from './build.ts'
import type { ReExport } from './types.ts'

export interface SymbolTarget {
  file: string
  name: string
}

export type ReferenceMap = Map<string, string[]>

type Resolved = { symbol: SymbolTarget } | { module: string }

export const NPM = 'npm:'
const keyOf = (file: string, name: string): string => `${file}\u0000${name}`
const compareTargets = (a: SymbolTarget, b: SymbolTarget): number =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0

const dependencyNames = (index: SymbolIndex): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>()
  for (const dep of Object.values(index.dependencies)) {
    const names = out.get(`${NPM}${dep.package}`) ?? new Set<string>()
    for (const s of dep.exports) names.add(s.name)
    out.set(`${NPM}${dep.package}`, names)
  }
  return out
}

export interface ReferenceStats {
  tables: number
}

type ExportTable = Map<string, Resolved[]>

const sameResolved = (a: Resolved, b: Resolved): boolean =>
  'symbol' in a
    ? 'symbol' in b && a.symbol.file === b.symbol.file && a.symbol.name === b.symbol.name
    : 'module' in b && a.module === b.module

// Export tables are built once per module: name -> what it is defined as, following re-export chains.
const exportTables = (index: SymbolIndex, depNames: Map<string, Set<string>>, stats?: ReferenceStats) => {
  const memo = new Map<string, ExportTable>()
  const stack = new Map<string, number>()
  let low = Infinity

  const tableOf = (file: string): ExportTable => {
    const known = memo.get(file)
    if (known) return known
    const active = stack.get(file)
    if (active !== undefined) {
      low = Math.min(low, active)
      return new Map()
    }
    const record = index.files[file]
    if (!record) return new Map()
    const position = stack.size
    stack.set(file, position)
    const outer = low
    low = Infinity
    if (stats) stats.tables += 1

    const table: ExportTable = new Map()
    const fixed = new Set<string>()
    const put = (name: string, found: Resolved[], overwrite: boolean): void => {
      const have = table.get(name) ?? []
      if (overwrite) {
        table.set(name, found)
        return
      }
      const merged = [...have]
      for (const f of found) if (!merged.some((m) => sameResolved(m, f))) merged.push(f)
      table.set(name, merged)
    }
    for (const e of record.exports) {
      put(e.name, [{ symbol: { file, name: e.name } }], true)
      fixed.add(e.name)
    }
    const named = new Set<string>()
    for (const re of record.reExports) {
      if (re.names === '*') continue
      const target = record.resolved[re.specifier]
      if (!target) continue
      for (const n of re.names) {
        if (fixed.has(n.exported)) continue
        const found: Resolved[] =
          n.imported === '*'
            ? [{ module: target }]
            : target.startsWith(NPM)
              ? [{ symbol: { file: target, name: n.imported } }]
              : (tableOf(target).get(n.imported) ?? [])
        put(n.exported, found, !named.has(n.exported))
        named.add(n.exported)
      }
    }
    for (const re of record.reExports) {
      if (re.names !== '*') continue
      const target = record.resolved[re.specifier]
      if (!target) continue
      if (target.startsWith(NPM)) {
        for (const name of depNames.get(target) ?? []) {
          if (name !== 'default' && !fixed.has(name) && !named.has(name)) put(name, [{ symbol: { file: target, name } }], false)
        }
        continue
      }
      for (const [name, found] of tableOf(target)) {
        if (name !== 'default' && !fixed.has(name) && !named.has(name)) put(name, found, false)
      }
    }

    stack.delete(file)
    // a table cut short by an ancestor still on the stack is incomplete: do not reuse it
    if (low >= position) memo.set(file, table)
    low = Math.min(outer, low >= position ? Infinity : low)
    return table
  }

  return (file: string, name: string): Resolved[] =>
    file.startsWith(NPM) ? [{ symbol: { file, name } }] : (tableOf(file).get(name) ?? [])
}

interface Link {
  file: string
  re: ReExport
}

const reExportLinks = (index: SymbolIndex): Map<string, Link[]> => {
  const links = new Map<string, Link[]>()
  for (const record of Object.values(index.files)) {
    for (const re of record.reExports) {
      const target = record.resolved[re.specifier]
      if (!target) continue
      const list = links.get(target) ?? []
      list.push({ file: record.path, re })
      links.set(target, list)
    }
  }
  return links
}

// The target (the definition) comes first, then every other exporter sorted by file and name.
export function exportersOf(index: SymbolIndex, target: SymbolTarget): SymbolTarget[] {
  const links = reExportLinks(index)
  // `export *` never exports a name the file exports itself, locally or by an explicit re-export
  const shadows = (file: string, name: string): boolean => {
    const record = index.files[file]
    return (
      !!record &&
      (record.exports.some((e) => e.name === name) ||
        record.reExports.some((r) => r.names !== '*' && r.names.some((n) => n.exported === name)))
    )
  }
  // member === null: the state is the symbol itself; otherwise a namespace exposing `member`
  const seen = new Set<string>()
  const found = new Map<string, SymbolTarget>()
  const queue: { file: string; name: string; member: string | null }[] = [{ ...target, member: null }]
  while (queue.length > 0) {
    const cur = queue.pop()!
    const key = `${keyOf(cur.file, cur.name)}\u0000${cur.member ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    if (cur.member === null) found.set(keyOf(cur.file, cur.name), { file: cur.file, name: cur.name })
    for (const { file, re } of links.get(cur.file) ?? []) {
      if (re.names === '*') {
        if (cur.name !== 'default' && !shadows(file, cur.name)) queue.push({ file, name: cur.name, member: cur.member })
        continue
      }
      for (const n of re.names) {
        if (n.imported === '*') {
          if (cur.member === null) queue.push({ file, name: n.exported, member: cur.name })
        } else if (n.imported === cur.name) queue.push({ file, name: n.exported, member: cur.member })
      }
    }
  }
  const { file, name } = target
  found.delete(keyOf(file, name))
  return [{ file, name }, ...[...found.values()].sort(compareTargets)]
}

export function referenceMap(index: SymbolIndex, stats?: ReferenceStats): ReferenceMap {
  const depNames = dependencyNames(index)
  const sets = new Map<string, Set<string>>()
  const add = (symbol: SymbolTarget, from: string): void => {
    const key = keyOf(symbol.file, symbol.name)
    const set = sets.get(key) ?? new Set<string>()
    set.add(from)
    sets.set(key, set)
  }
  const resolve = exportTables(index, depNames, stats)

  for (const record of Object.values(index.files)) {
    const members = new Map<string, string[]>()
    for (const use of record.memberUses) {
      const dot = use.indexOf('.')
      if (dot < 0) continue
      const list = members.get(use.slice(0, dot)) ?? []
      list.push(use.slice(dot + 1))
      members.set(use.slice(0, dot), list)
    }
    const take = (resolved: Resolved[], local: string): void => {
      for (const r of resolved) {
        if ('symbol' in r) {
          add(r.symbol, record.path)
          continue
        }
        for (const member of members.get(local) ?? []) {
          for (const inner of resolve(r.module, member)) if ('symbol' in inner) add(inner.symbol, record.path)
        }
      }
    }
    for (const imp of record.imports) {
      const target = record.resolved[imp.specifier]
      if (!target) continue
      for (const n of imp.names) take(resolve(target, n.imported), n.local)
      if (imp.namespace) take([{ module: target }], imp.namespace)
    }
    for (const e of record.exports) {
      const local = e.localName ?? e.name
      if (record.exports.some((o) => o !== e && o.uses.includes(local))) add({ file: record.path, name: e.name }, record.path)
    }
  }
  const map: ReferenceMap = new Map()
  for (const [key, set] of sets) map.set(key, [...set].sort())
  return map
}

export function referencesTo(index: SymbolIndex, target: SymbolTarget, map: ReferenceMap = referenceMap(index)): string[] {
  return map.get(keyOf(target.file, target.name)) ?? []
}

export function findExports(index: SymbolIndex, name: string): SymbolTarget[] {
  const out = new Map<string, SymbolTarget>()
  for (const record of Object.values(index.files)) {
    if (record.exports.some((e) => e.name === name)) out.set(keyOf(record.path, name), { file: record.path, name })
  }
  for (const dep of Object.values(index.dependencies)) {
    if (dep.exports.some((e) => e.name === name)) out.set(keyOf(`${NPM}${dep.package}`, name), { file: `${NPM}${dep.package}`, name })
  }
  return [...out.values()].sort(compareTargets)
}
