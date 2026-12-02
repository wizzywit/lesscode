import type { SymbolIndex } from './build.ts'
import type { ReExport } from './types.ts'

export interface SymbolTarget {
  file: string
  name: string
}

export type ReferenceMap = Map<string, string[]>

type Resolved = { symbol: SymbolTarget } | { module: string }

const NPM = 'npm:'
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

// What `name` exported by module `file` is defined as, following re-export chains.
const resolveName = (
  index: SymbolIndex,
  depNames: Map<string, Set<string>>,
  file: string,
  name: string,
  strict: boolean,
  seen: Set<string>,
): Resolved[] => {
  if (file.startsWith(NPM)) {
    const known = depNames.get(file)
    return strict && known && !known.has(name) ? [] : [{ symbol: { file, name } }]
  }
  const visit = keyOf(file, name)
  if (seen.has(visit)) return []
  seen.add(visit)
  const record = index.files[file]
  if (!record) return []
  if (record.exports.some((e) => e.name === name)) return [{ symbol: { file, name } }]
  const out: Resolved[] = []
  for (const re of record.reExports) {
    if (re.names === '*') continue
    const target = record.resolved[re.specifier]
    if (!target) continue
    for (const n of re.names) {
      if (n.exported !== name) continue
      if (n.imported === '*') out.push({ module: target })
      else out.push(...resolveName(index, depNames, target, n.imported, false, seen))
    }
  }
  if (out.length > 0 || name === 'default') return out
  for (const re of record.reExports) {
    if (re.names !== '*') continue
    const target = record.resolved[re.specifier]
    if (target) out.push(...resolveName(index, depNames, target, name, true, seen))
  }
  return out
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

export function exportersOf(index: SymbolIndex, target: SymbolTarget): SymbolTarget[] {
  const links = reExportLinks(index)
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
        if (cur.name !== 'default') queue.push({ file, name: cur.name, member: cur.member })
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

export function referenceMap(index: SymbolIndex): ReferenceMap {
  const depNames = dependencyNames(index)
  const sets = new Map<string, Set<string>>()
  const add = (symbol: SymbolTarget, from: string): void => {
    const key = keyOf(symbol.file, symbol.name)
    const set = sets.get(key) ?? new Set<string>()
    set.add(from)
    sets.set(key, set)
  }
  const resolve = (file: string, name: string, strict = false): Resolved[] =>
    resolveName(index, depNames, file, name, strict, new Set())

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
