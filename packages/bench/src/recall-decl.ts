import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { type FunctionNode, isIndexable, searchSymbols, type SymbolIndex, topLevelDeclarations } from '@lesscode/core'
import ts from 'typescript'
import type { BenchConfig } from './config.ts'
import { git, message } from './exec.ts'
import { parsePatch } from './metrics.ts'
import {
  cell, currentHarness, type HarnessState, MISSED_TASKS, names as hitNames, prepareRun, RECALL_LIMIT, type Recall, type Rank, rankText, recallOf, selectTasks, share, TOP_SHOWN, type TopHit,
  withIndexedWorkspace,
} from './recall.ts'
import { reuseMatcher } from './reuse.ts'
import type { BenchTask, ReuseKind } from './task.ts'

/** The three Bash rounds of the indexed results, relative to `resultsDir`. */
export const DECLARATION_RUNS = [
  'indexed-2026-12-02/2026-12-02T12-36-55-105Z',
  'indexed-2026-12-02/2026-12-02T13-38-31-845Z',
  'indexed-2026-12-02/2026-12-02T15-07-02-366Z',
]

const unwrapNames = (name: ts.BindingName, out: string[]): void => {
  if (ts.isIdentifier(name)) {
    out.push(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    const property = ts.isObjectBindingPattern(name) && !element.dotDotDotToken ? element.propertyName : undefined
    // `{ b: alias }` reads the property `b`; `{ b: { c } }` and array elements name what is bound inside
    if (property && ts.isIdentifier(property) && ts.isIdentifier(element.name)) out.push(property.text)
    else unwrapNames(element.name, out)
  }
}

const entityNames = (name: ts.EntityName, out: string[]): void => {
  if (ts.isIdentifier(name)) {
    out.push(name.text)
  } else {
    entityNames(name.left, out)
    out.push(name.right.text)
  }
}

/** The identifiers of the type references of a type annotation, in source order; keyword types such as `number` have none. */
function typeNames(node: ts.Node | undefined, out: string[]): void {
  if (!node) return
  const visit = (n: ts.Node): void => {
    if (ts.isTypeReferenceNode(n)) entityNames(n.typeName, out)
    else if (ts.isExpressionWithTypeArguments(n) && ts.isIdentifier(n.expression)) out.push(n.expression.text)
    else if (ts.isTypeQueryNode(n)) entityNames(n.exprName, out)
    ts.forEachChild(n, visit)
  }
  visit(node)
}

function signatureOf(name: string, fn: FunctionNode): string {
  const words: string[] = [name]
  for (const p of fn.parameters) unwrapNames(p.name, words)
  for (const tp of fn.typeParameters ?? []) {
    words.push(tp.name.text)
    typeNames(tp.constraint, words)
  }
  for (const p of fn.parameters) typeNames(p.type, words)
  typeNames(fn.type, words)
  return [...new Set(words)].join(' ')
}

export interface Declaration {
  name: string
  /** The signature query: the name, the parameter names and the type names of the parameter and return annotations. */
  query: string
}

/**
 * The top-level function declarations, and top-level `const`/`let` initialised with an arrow or function expression, of a source file,
 * exported or not, found by the core extractor. An overloaded function counts once (its implementation); `declare function` and
 * overload signatures have no body and do not count. Class methods, nested functions and unnamed default exports are out of scope.
 */
export function declarations(path: string, text: string): Declaration[] {
  const out = new Map<string, Declaration>()
  for (const d of topLevelDeclarations(path, text)) {
    if (d.fn && !out.has(d.name)) out.set(d.name, { name: d.name, query: signatureOf(d.name, d.fn) })
  }
  return [...out.values()]
}

/** The declarations of the patched file whose name was not a top-level declaration of the file before (`before` null: a new file). */
export function newDeclarations(path: string, before: string | null, after: string): Declaration[] {
  const had = new Set(before === null ? [] : topLevelDeclarations(path, before).map((d) => d.name))
  return declarations(path, after).filter((d) => !had.has(d.name))
}

/** Files whose declarations count: the files the index holds, not held out. Test files are not indexed. */
const countable = (path: string, task: BenchTask): boolean => isIndexable(path) && !(task.heldOut ?? []).includes(path)

/** `rank`: 1-based position of the first matching hit among the best declaration's results, null when absent or when the run has no new declaration, `n/a` for a global. */
export interface DeclQuery {
  rank: number | 'n/a' | null
  /** The declaration that gave the best rank. */
  by: string | null
  /** Top 3 hits of that declaration's query. */
  top: TopHit[]
}

export interface DeclEntry {
  task: string
  symbol: string
  from: string
  kind: ReuseKind
  name: DeclQuery
  signature: DeclQuery
}

export interface DeclProbe {
  name: string
  file: string
  /** The signature query text. */
  query: string
  nameTop: TopHit[]
  signatureTop: TopHit[]
}

export interface DeclRun {
  task: string
  round: string
  variant: string
  status: 'ok' | 'no patch' | 'failed'
  error: string | null
  declarations: DeclProbe[]
  entries: DeclEntry[]
}

/** Applies the patch through the harness's isolated git; the patch file lives outside the workspace. */
const applyPatch = async (dir: string, patch: string, extra: string[]): Promise<void> => {
  const home = await mkdtemp(join(tmpdir(), 'pcb-decl-'))
  try {
    const file = join(home, 'probe.patch')
    await writeFile(file, patch)
    await git(dir, ['apply', ...extra, file])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

/** Reverses an applied patch. When that fails, resets the workspace to its commit so the next run starts clean, and rethrows. */
export async function revertPatch(dir: string, patch: string): Promise<void> {
  try {
    await applyPatch(dir, patch, ['-R'])
  } catch (err) {
    await git(dir, ['checkout', '-q', '--', '.'])
    await git(dir, ['clean', '-fdq'])
    throw err
  }
}

/**
 * Applies a run's patch to the workspace, runs the name and signature query of every new declaration against the
 * base index and records the best rank of each expected entry; the workspace is put back as it was. Throws when the patch does not apply.
 */
export async function probeDeclarations(
  index: SymbolIndex,
  task: BenchTask,
  dir: string,
  patch: string,
): Promise<{ declarations: DeclProbe[]; entries: DeclEntry[] }> {
  const files = parsePatch(patch).map((f) => f.path).filter((p) => countable(p, task))
  const read = (p: string): string | null => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null)
  const before = new Map(files.map((p) => [p, read(p)]))
  const found: { decl: Declaration; file: string }[] = []
  await applyPatch(dir, patch, [])
  try {
    for (const file of files) {
      const after = read(file)
      if (after === null) continue
      for (const decl of newDeclarations(file, before.get(file) ?? null, after)) found.push({ decl, file })
    }
  } finally {
    await revertPatch(dir, patch)
  }
  const search = (text: string) => searchSymbols(index, { text, limit: RECALL_LIMIT })
  const hits = found.map(({ decl }) => ({ name: search(decl.name), signature: search(decl.query) }))
  const top = (h: ReturnType<typeof search>): TopHit[] => h.slice(0, TOP_SHOWN).map((x) => ({ name: x.name, file: x.file }))
  const probes: DeclProbe[] = found.map(({ decl, file }, i) => ({
    name: decl.name, file, query: decl.query, nameTop: top(hits[i].name), signatureTop: top(hits[i].signature),
  }))
  const entries = task.expectedReuse.map((entry): DeclEntry => {
    const matches = reuseMatcher(index, entry)
    const best = (query: 'name' | 'signature'): DeclQuery => {
      if (matches === null) return { rank: 'n/a', by: null, top: [] }
      let result: DeclQuery = { rank: null, by: null, top: [] }
      let bestRank = Infinity
      found.forEach(({ decl }, i) => {
        const at = hits[i][query].findIndex((h) => matches(h))
        if (at !== -1 && at + 1 < bestRank) {
          bestRank = at + 1
          result = { rank: bestRank, by: decl.name, top: query === 'name' ? probes[i].nameTop : probes[i].signatureTop }
        }
      })
      return result
    }
    return { task: task.id, symbol: entry.symbol, from: entry.from, kind: entry.kind ?? 'symbol', name: best('name'), signature: best('signature') }
  })
  return { declarations: probes, entries }
}

export interface DeclTotals {
  name: Recall
  signature: Recall
}

const okEntries = (runs: DeclRun[], tasks: string[] | null): DeclEntry[] =>
  runs.filter((r) => r.status === 'ok' && (tasks === null || tasks.includes(r.task))).flatMap((r) => r.entries)

/** Recall at 1, 5 and 10 per query type over the run x entry pairs of runs with a patch (the given tasks, or all when null); globals are left out. */
export function declTotals(runs: DeclRun[], tasks: string[] | null): DeclTotals {
  const entries = okEntries(runs, tasks)
  return { name: recallOf(entries.map((e) => e.name.rank)), signature: recallOf(entries.map((e) => e.signature.rank)) }
}

const lowest = (a: Rank, b: Rank): Rank => (a === 'n/a' || b === 'n/a' ? 'n/a' : a === null ? b : b === null ? a : Math.min(a, b))

/** Per task, the recall over its entries, each entry counted once with its best rank over the runs. */
export function declTaskTotals(runs: DeclRun[]): ({ task: string } & DeclTotals)[] {
  const best = new Map<string, { task: string; name: Rank; signature: Rank }>()
  for (const e of okEntries(runs, null)) {
    const key = `${e.task}\0${e.from}\0${e.symbol}`
    const prev = best.get(key)
    best.set(key, {
      task: e.task,
      name: prev ? lowest(prev.name, e.name.rank) : e.name.rank,
      signature: prev ? lowest(prev.signature, e.signature.rank) : e.signature.rank,
    })
  }
  const tasks = [...new Set([...best.values()].map((b) => b.task))]
  return tasks.map((task) => {
    const mine = [...best.values()].filter((b) => b.task === task)
    return { task, name: recallOf(mine.map((b) => b.name)), signature: recallOf(mine.map((b) => b.signature)) }
  })
}

const MAX_NAMES = 8

function declCell(run: DeclRun): string {
  const names = run.declarations.map((d) => d.name)
  if (!names.length) return '0'
  const more = names.length > MAX_NAMES ? `, +${names.length - MAX_NAMES} more` : ''
  return cell(`${names.length}: ${names.slice(0, MAX_NAMES).join(', ')}${more}`)
}

/** The top 3 of the best declaration on a hit; on a miss the top 3 of every new declaration (`name: hits`), so the row shows what outranked the helper. */
function topCell(run: DeclRun, entry: DeclEntry, query: 'name' | 'signature'): string {
  if (entry[query].rank !== null) return hitNames(entry[query].top)
  if (!run.declarations.length) return '-'
  return run.declarations.map((d) => `${d.name}: ${hitNames(query === 'name' ? d.nameTop : d.signatureTop)}`).join('; ')
}

/** The Markdown report: totals, totals per task, runs left out, and one row per run and entry. */
export function renderDeclRecall(runs: DeclRun[]): string {
  const lines = [
    '# Declaration-query recall',
    '',
    `Rank of the expected helper among the top ${RECALL_LIMIT} results of \`searchSymbols\` on the base index, for the best of the new declarations of a run; \`-\` is absent or the run has no new declaration, \`n/a\` a global entry (left out of the totals). \`name\` is the declaration name, \`signature\` the name, parameter names and annotation type names.`,
    '',
    '| Query | n (run x entry) | recall@1 | recall@5 | recall@10 |',
    '| --- | --- | --- | --- | --- |',
  ]
  const totals = declTotals(runs, null)
  for (const q of ['name', 'signature'] as const) {
    const r = totals[q]
    lines.push(`| ${q} | ${r.n} | ${share(r.at1, r.n)} | ${share(r.at5, r.n)} | ${share(r.at10, r.n)} |`)
  }
  lines.push('', 'Per task, an entry counts as found when any round found it:', '', '| Task | Query | n (entries) | recall@1 | recall@5 | recall@10 |', '| --- | --- | --- | --- | --- | --- |')
  for (const t of declTaskTotals(runs)) {
    for (const q of ['name', 'signature'] as const) {
      const r = t[q]
      lines.push(`| ${t.task} | ${q} | ${r.n} | ${share(r.at1, r.n)} | ${share(r.at5, r.n)} | ${share(r.at10, r.n)} |`)
    }
  }
  const skipped = runs.filter((r) => r.status !== 'ok')
  if (skipped.length) {
    lines.push('', 'Runs left out of the figures:', '', '| Task | Round | Status |', '| --- | --- | --- |')
    for (const r of skipped) lines.push(`| ${r.task} | ${r.round} | ${r.status}${r.error ? `: ${cell(r.error)}` : ''} |`)
  }
  lines.push(
    '',
    '| Task | Round | New declarations | Symbol | Rank (name) | Rank (signature) | Best declaration (signature) | Top 3 (signature) | Best declaration (name) | Top 3 (name) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  )
  for (const run of runs.filter((r) => r.status === 'ok')) {
    for (const e of run.entries) {
      lines.push(
        `| ${run.task} | ${run.round} | ${declCell(run)} | ${cell(e.symbol)} | ${rankText(e.name.rank)} | ${rankText(e.signature.rank)} | ${e.signature.by ?? '-'} | ${topCell(run, e, 'signature')} | ${e.name.by ?? '-'} | ${topCell(run, e, 'name')} |`,
      )
    }
  }
  return lines.join('\n') + '\n'
}

/** The `recall-decl.json` content: the harness state, the runs and the totals. */
export const declJson = (runs: DeclRun[], harness: HarnessState) => ({
  ...harness,
  runs,
  totals: declTotals(runs, null),
  perTask: declTaskTotals(runs),
})

interface SavedRun {
  task: string
  round: string
  variant: string
  patch: string
}

/** The runs of the tasks in a round directory: every `<task>.<variant>.json` or `.patch`; a missing patch is `''`. */
async function savedRuns(roundDir: string, tasks: string[]): Promise<SavedRun[]> {
  const files = await readdir(roundDir)
  const out: SavedRun[] = []
  for (const task of tasks) {
    const variants = new Set<string>()
    for (const file of files) {
      if (!file.startsWith(`${task}.`)) continue
      const m = /^(.+)\.(?:json|patch)$/.exec(file.slice(task.length + 1))
      if (m && !m[1].includes('.')) variants.add(m[1])
    }
    for (const variant of [...variants].sort()) {
      const patchFile = join(roundDir, `${task}.${variant}.patch`)
      out.push({ task, round: basename(roundDir), variant, patch: existsSync(patchFile) ? await readFile(patchFile, 'utf8') : '' })
    }
  }
  return out
}

export interface DeclarationOptions {
  task?: string
  /** Round directories; default: `DECLARATION_RUNS` under the results directory. */
  runs?: string[]
}

/**
 * Probes the new declarations of the saved runs of the missed tasks (or the task named) against the base index of each task and writes
 * `recall-decl.json` and `recall-decl.md` to `<resultsDir>/recall-decl-<timestamp>/`. Costs no tokens; the run directories are only read.
 */
export async function runDeclarationRecall(config: BenchConfig, options: DeclarationOptions = {}): Promise<{ dir: string; markdown: string }> {
  const tasks = await selectTasks(config, options.task, MISSED_TASKS)
  const rounds = (options.runs ?? DECLARATION_RUNS.map((r) => join(config.resultsDir, r))).map((r) => resolve(r))
  const { dir, root } = await prepareRun(config, 'recall-decl')
  const runs: DeclRun[] = []
  for (const task of tasks) {
    const saved = (await Promise.all(rounds.map((round) => savedRuns(round, [task.id])))).flat()
    const empty = { declarations: [], entries: [], error: null }
    const fresh = (s: SavedRun): DeclRun => ({ task: s.task, round: s.round, variant: s.variant, status: s.patch.trim() ? 'ok' : 'no patch', ...empty })
    const mine = saved.map((s) => ({ saved: s, run: fresh(s) }))
    const toProbe = mine.filter((m) => m.run.status === 'ok')
    if (toProbe.length) {
      try {
        await withIndexedWorkspace(task, root, async (index, workspace) => {
          for (const m of toProbe) {
            try {
              Object.assign(m.run, await probeDeclarations(index, task, workspace, m.saved.patch))
            } catch (err) {
              Object.assign(m.run, { status: 'failed', error: message(err) })
            }
          }
        })
      } catch (err) {
        for (const m of toProbe) if (m.run.status === 'ok') Object.assign(m.run, { status: 'failed', error: message(err) })
      }
    }
    for (const { run } of mine) {
      console.error(`recall-decl ${run.task} ${run.round} ${run.variant} ${run.status}${run.error ? `: ${run.error}` : ''}`)
      runs.push(run)
    }
  }
  const markdown = renderDeclRecall(runs)
  await writeFile(join(dir, 'recall-decl.json'), JSON.stringify(declJson(runs, await currentHarness()), null, 2) + '\n')
  await writeFile(join(dir, 'recall-decl.md'), markdown)
  return { dir, markdown }
}
