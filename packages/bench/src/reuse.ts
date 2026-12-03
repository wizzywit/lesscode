import {
  exportersOf, type FileRecord, findExports, isIndexable, NPM, referenceMap, referencesTo, type SymbolIndex, type SymbolTarget, updateIndex,
} from '@lesscode/core'
import { message } from './exec.ts'
import { parsePatch, REFERENCE } from './metrics.ts'
import type { BenchTask, ExpectedReuse, ReuseKind } from './task.ts'

/** The start of the warning a failed index build leaves. */
export const INDEX_WARNING = 'index reuse failed: '

const same = (a: SymbolTarget, b: SymbolTarget): boolean => a.file === b.file && a.name === b.name

/** The package a resolved `npm:` target belongs to; an `@types/` package stands for the package it types. */
export function packageOf(target: string): string | null {
  if (!target.startsWith(NPM)) return null
  const name = target.slice(NPM.length)
  const typed = /^@types\/(.+)$/.exec(name)?.[1]
  if (!typed) return name
  const scoped = /^([^_]+)__(.+)$/.exec(typed)
  return scoped ? `@${scoped[1]}/${scoped[2]}` : typed
}

/** Every export of the index named like one of the alternatives of an expected entry. */
export const alternativeTargets = (index: SymbolIndex, alternatives: string[] = []): SymbolTarget[] =>
  alternatives.flatMap((a) => findExports(index, a))

/** Whether a resolved target (a repo file or `npm:<package>`) is the package, or the file, an expected entry names. */
export const isPackage = (target: string, from: string): boolean => packageOf(target) === from
export const isModule = (target: string, from: string): boolean => target === from

/**
 * Tells whether an index export or dependency export (`file` is `npm:<package>` for the latter) is the
 * helper an expected entry names, as the reuse metric identifies it: a symbol entry by the export
 * of `from`, one of its re-exports, or an `alternatives` name; a package entry by the package, also
 * through its `@types/` package; a module entry by the file; the two also by an `alternatives` name. Null for a global, which nothing exports.
 */
export function reuseMatcher(index: SymbolIndex, entry: ExpectedReuse): ((hit: SymbolTarget) => boolean) | null {
  const { symbol, from, kind = 'symbol', alternatives } = entry
  if (kind === 'global') return null
  const targets = [...(kind === 'symbol' ? [{ file: from, name: symbol }] : []), ...alternativeTargets(index, alternatives)]
  const accepted = targets.flatMap((t) => exportersOf(index, t))
  const named = (hit: SymbolTarget): boolean => accepted.some((t) => same(t, hit))
  if (kind === 'package') return (hit) => isPackage(hit.file, from) || named(hit)
  if (kind === 'module') return (hit) => isModule(hit.file, from) || named(hit)
  return named
}

/** The source code files of a patch, in patch order, and their added lines. */
export function reuseInputs(patch: string): { changed: string[]; addedLines: string } {
  const source = parsePatch(patch).filter((f) => isIndexable(f.path))
  return { changed: source.map((f) => f.path), addedLines: source.flatMap((f) => f.added).join('\n') }
}

/**
 * Expected helpers the change newly imports or calls according to the symbol index: an export of
 * `from` (also a member of its default-exported object, or a new declaration using it in a file
 * that already imported it), a package or module imported under any name, or a platform global
 * path. A symbol entry also counts, as wrapped, when the change turns the helper into a wrapper around a new export
 * that another changed file uses (extract-and-wrap), and, as moved, when the change moves the
 * helper to another file that one of its importers now imports. Each entry counts once.
 */
export function indexedReuse(
  baseIndex: SymbolIndex,
  finalIndex: SymbolIndex,
  changed: string[],
  expected: BenchTask['expectedReuse'],
  addedLines: string,
): { hits: number; wrapped: number; moved: number } {
  const baseMap = referenceMap(baseIndex)
  const finalMap = referenceMap(finalIndex)
  const newlyReferenced = (t: SymbolTarget, files: string[]): boolean => {
    const before = referencesTo(baseIndex, t, baseMap)
    return referencesTo(finalIndex, t, finalMap).some((f) => files.includes(f) && !before.includes(f))
  }

  const wraps = (symbol: string, from: string): boolean => {
    const before = baseIndex.files[from]?.exports.find((e) => e.name === symbol)
    const record = finalIndex.files[from]
    const after = record?.exports.find((e) => e.name === symbol)
    if (!before || !after || !record) return false
    if (before.signature === after.signature && before.uses.join('\0') === after.uses.join('\0')) return false
    const others = changed.filter((f) => f !== from)
    return after.uses.some((local) => {
      const targets: SymbolTarget[] = record.exports
        .filter((e) => (e.localName ?? e.name) === local)
        .map((e) => ({ file: from, name: e.name }))
      // an import counts only for the export the index resolves it to: `from` must reference it
      const imported: string[] = []
      for (const imp of record.imports) {
        for (const n of imp.names) if (n.local === local) imported.push(n.imported)
        if (imp.namespace === local) {
          for (const use of record.memberUses) if (use.startsWith(`${local}.`)) imported.push(use.slice(local.length + 1))
        }
      }
      for (const name of imported) {
        targets.push(...findExports(finalIndex, name).filter((t) => referencesTo(finalIndex, t, finalMap).includes(from)))
      }
      return targets.some(
        (t) => !findExports(baseIndex, t.name).some((b) => same(b, t)) && referencesTo(finalIndex, t, finalMap).some((f) => others.includes(f)),
      )
    })
  }

  // a changed file for which the test holds after the change but not before it
  const newlyIn = (test: (record: FileRecord, index: SymbolIndex) => boolean): boolean =>
    changed.some((f) => {
      const after = finalIndex.files[f]
      const before = baseIndex.files[f]
      return !!after && test(after, finalIndex) && !(before && test(before, baseIndex))
    })
  const importsWhere = (record: FileRecord, match: (target: string) => boolean): boolean =>
    record.imports.some((i) => {
      const target = record.resolved[i.specifier]
      return !i.typeOnly && !!target && match(target)
    })
  // the local names a file's imports bind to `t`, also through re-exports of it
  const exporters = new Map<string, SymbolTarget[]>()
  const boundTo = (index: SymbolIndex, t: SymbolTarget, record: FileRecord): string[] => {
    const key = `${index === baseIndex ? 'base' : 'final'}\0${t.file}\0${t.name}`
    const found = exporters.get(key) ?? exportersOf(index, t)
    exporters.set(key, found)
    return record.imports.flatMap((i) => {
      const target = record.resolved[i.specifier]
      return i.names.filter((n) => found.some((d) => d.file === target && d.name === n.imported)).map((n) => n.local)
    })
  }
  // `local.member`, or `const { member } = local`, on a binding of the default export of `from`
  const usesDefaultMember = (from: string, member: string) => (record: FileRecord, index: SymbolIndex): boolean =>
    record.memberUses.some((u) => u.endsWith(`.${member}`)) &&
    boundTo(index, { file: from, name: 'default' }, record).some((local) => record.memberUses.includes(`${local}.${member}`))
  const newlyUsed = (kind: ReuseKind, symbol: string, from: string): boolean => {
    if (kind === 'package') return newlyIn((r) => importsWhere(r, (t) => isPackage(t, from)))
    if (kind === 'module') return newlyIn((r) => importsWhere(r, (t) => isModule(t, from)))
    if (kind === 'global') return newlyIn((r) => r.globalUses.includes(`${from}.${symbol}`))
    return newlyReferenced({ file: from, name: symbol }, changed) || newlyIn(usesDefaultMember(from, symbol))
  }

  const declarations = (record: FileRecord): Map<string, string[]> =>
    new Map([
      ...record.exports.map((e): [string, string[]] => [e.localName ?? e.name, e.uses]),
      ...record.locals.map((l): [string, string[]] => [l.name, l.uses]),
    ])
  // declarations of the file that use a local name an import binds to `t`
  const usingDeclarations = (index: SymbolIndex, t: SymbolTarget, record: FileRecord): number => {
    const locals = boundTo(index, t, record)
    if (locals.length === 0) return 0
    return [...declarations(record).values()].filter((uses) => uses.some((u) => locals.includes(u))).length
  }
  // a changed file in which more declarations use the helper than before; a renamed declaration is not a new use
  const newDeclarationUse = (t: SymbolTarget): boolean =>
    changed.some((f) => {
      const after = finalIndex.files[f]
      const before = baseIndex.files[f]
      return !!after && !!before && usingDeclarations(finalIndex, t, after) > usingDeclarations(baseIndex, t, before)
    })

  // the helper left `from` for an export of the same name and kind that one of its importers now imports
  const moved = (symbol: string, from: string): boolean => {
    const before = baseIndex.files[from]?.exports.find((e) => e.name === symbol)
    if (!before || finalIndex.files[from]?.exports.some((e) => e.name === symbol)) return false
    const importers = referencesTo(baseIndex, { file: from, name: symbol }, baseMap).filter((f) => f !== from)
    return findExports(finalIndex, symbol)
      .filter((t) => finalIndex.files[t.file]?.exports.some((e) => e.name === symbol && e.kind === before.kind))
      .some((t) => {
        const was = referencesTo(baseIndex, t, baseMap)
        return referencesTo(finalIndex, t, finalMap).some((f) => importers.includes(f) && !was.includes(f))
      })
  }

  let hits = 0
  let wrapped = 0
  let movedHits = 0
  for (const { symbol, from, kind = 'symbol', alternatives = [] } of expected) {
    const others = alternativeTargets(finalIndex, alternatives)
    const targets = [...(kind === 'symbol' ? [{ file: from, name: symbol }] : []), ...others]
    if (newlyUsed(kind, symbol, from) || others.some((t) => newlyReferenced(t, changed)) || targets.some(newDeclarationUse)) {
      hits += 1
    } else if (kind === 'symbol' && wraps(symbol, from)) {
      hits += 1
      wrapped += 1
    } else if (kind === 'symbol' && moved(symbol, from)) {
      hits += 1
      movedHits += 1
    } else if (alternatives.some((a) => findExports(finalIndex, a).length === 0 && REFERENCE(a).test(addedLines))) {
      hits += 1
    }
  }
  return { hits, wrapped, moved: movedHits }
}

/** Builds the index after the change and counts the reuse; a failure becomes a warning. */
export async function measureIndexedReuse(args: {
  baseIndex: SymbolIndex
  dir: string
  cacheFile: string
  patch: string
  expected: BenchTask['expectedReuse']
}): Promise<{ hits: number | null; wrapped: number | null; moved: number | null; warning: string | null }> {
  try {
    const finalIndex = await updateIndex(args.dir, { cacheFile: args.cacheFile })
    const { changed, addedLines } = reuseInputs(args.patch)
    return { ...indexedReuse(args.baseIndex, finalIndex, changed, args.expected, addedLines), warning: null }
  } catch (err) {
    return { hits: null, wrapped: null, moved: null, warning: `${INDEX_WARNING}${message(err)}` }
  }
}
