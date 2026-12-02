import { classifyPath, findExports, referenceMap, referencesTo, type SymbolIndex, type SymbolTarget, updateIndex } from '@lesscode/core'
import { message } from './exec.ts'
import { CODE_FILE, parsePatch, REFERENCE } from './metrics.ts'
import type { BenchTask } from './task.ts'

/** The start of the warning a failed index build leaves. */
export const INDEX_WARNING = 'index reuse failed: '

const same = (a: SymbolTarget, b: SymbolTarget): boolean => a.file === b.file && a.name === b.name

/** The source code files of a patch, in patch order, and their added lines. */
export function reuseInputs(patch: string): { changed: string[]; addedLines: string } {
  const source = parsePatch(patch).filter((f) => classifyPath(f.path) === 'source' && CODE_FILE.test(f.path))
  return { changed: source.map((f) => f.path), addedLines: source.flatMap((f) => f.added).join('\n') }
}

/**
 * Expected helpers the change newly imports or calls according to the symbol index. An entry
 * also counts, as wrapped, when the change turns the helper into a wrapper around a new export
 * that another changed file uses (extract-and-wrap). Each entry counts once.
 */
export function indexedReuse(
  baseIndex: SymbolIndex,
  finalIndex: SymbolIndex,
  changed: string[],
  expected: BenchTask['expectedReuse'],
  addedLines: string,
): { hits: number; wrapped: number } {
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

  let hits = 0
  let wrapped = 0
  for (const { symbol, from, alternatives = [] } of expected) {
    const targets = [{ file: from, name: symbol }, ...alternatives.flatMap((a) => findExports(finalIndex, a))]
    if (targets.some((t) => newlyReferenced(t, changed))) {
      hits += 1
    } else if (wraps(symbol, from)) {
      hits += 1
      wrapped += 1
    } else if (alternatives.some((a) => findExports(finalIndex, a).length === 0 && REFERENCE(a).test(addedLines))) {
      hits += 1
    }
  }
  return { hits, wrapped }
}

/** Builds the index after the change and counts the reuse; a failure becomes a warning. */
export async function measureIndexedReuse(args: {
  baseIndex: SymbolIndex
  dir: string
  cacheFile: string
  patch: string
  expected: BenchTask['expectedReuse']
}): Promise<{ hits: number | null; wrapped: number | null; warning: string | null }> {
  try {
    const finalIndex = await updateIndex(args.dir, { cacheFile: args.cacheFile })
    const { changed, addedLines } = reuseInputs(args.patch)
    return { ...indexedReuse(args.baseIndex, finalIndex, changed, args.expected, addedLines), warning: null }
  } catch (err) {
    return { hits: null, wrapped: null, warning: `${INDEX_WARNING}${message(err)}` }
  }
}
