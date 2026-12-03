import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { classifyPath, searchSymbols, type SymbolIndex, updateIndex } from '@lesscode/core'
import ts from 'typescript'
import type { BenchConfig } from './config.ts'
import { message } from './exec.ts'
import { CODE_FILE, parsePatch } from './metrics.ts'
import { MISSED_TASKS, RECALL_LIMIT, type Recall, type TopHit } from './recall.ts'
import { reuseMatcher } from './reuse.ts'
import { runSetup } from './run.ts'
import { type BenchTask, loadTasks, type ReuseKind } from './task.ts'
import { prepareWorkspace } from './workspace.ts'

const TOP_SHOWN = 3

/** The three Bash rounds of the indexed results, relative to `resultsDir`. */
export const DECLARATION_RUNS = [
  'indexed-2026-12-02/2026-12-02T12-36-55-105Z',
  'indexed-2026-12-02/2026-12-02T13-38-31-845Z',
  'indexed-2026-12-02/2026-12-02T15-07-02-366Z',
]

const kindOf = (path: string): ts.ScriptKind =>
  /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : /\.jsx$/i.test(path) ? ts.ScriptKind.JSX : /\.[mc]?js$/i.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS

const parse = (path: string, text: string): ts.SourceFile =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kindOf(path))

type FunctionLike = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

const unwrap = (node: ts.Expression): ts.Expression => {
  let n = node
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression
  return n
}

/** The names a binding introduces: a plain name, or for a destructuring pattern the property names read and the names of rest and array elements. */
function bindingNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    const property = ts.isObjectBindingPattern(name) && !element.dotDotDotToken ? element.propertyName : undefined
    if (property && ts.isIdentifier(property)) {
      if (ts.isIdentifier(element.name)) out.push(property.text)
      else bindingNames(element.name, out)
    } else {
      bindingNames(element.name, out)
    }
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

function signatureOf(name: string, fn: FunctionLike): string {
  const words: string[] = [name]
  for (const p of fn.parameters) bindingNames(p.name, words)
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
 * The top-level function declarations, and top-level `const`/`let` initialised with an arrow or function expression, of
 * a source file, exported or not. Class methods and nested functions are out of scope; an unnamed default export has no name to query.
 */
export function declarations(path: string, text: string): Declaration[] {
  const out: Declaration[] = []
  for (const st of parse(path, text).statements) {
    if (ts.isFunctionDeclaration(st) && st.name) {
      out.push({ name: st.name.text, query: signatureOf(st.name.text, st) })
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer && unwrap(d.initializer)
        if (ts.isIdentifier(d.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          out.push({ name: d.name.text, query: signatureOf(d.name.text, init) })
        }
      }
    }
  }
  return out
}

/** The names the top-level statements of a file declare: functions, classes, variables, enums, interfaces, types, namespaces. */
function topLevelNames(path: string, text: string): Set<string> {
  const names = new Set<string>()
  for (const st of parse(path, text).statements) {
    if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) || ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) || ts.isModuleDeclaration(st)) && st.name && ts.isIdentifier(st.name)
    ) {
      names.add(st.name.text)
    } else if (ts.isVariableStatement(st)) {
      const found: string[] = []
      for (const d of st.declarationList.declarations) bindingNames(d.name, found)
      for (const n of found) names.add(n)
    }
  }
  return names
}

/** The declarations of the patched file whose name was not a top-level declaration of the file before (`before` null: a new file). */
export function newDeclarations(path: string, before: string | null, after: string): Declaration[] {
  const had = before === null ? new Set<string>() : topLevelNames(path, before)
  return declarations(path, after).filter((d) => !had.has(d.name))
}

const TEST_NAME = /\.(?:test|spec)\.[^/]*$/i

/** Files whose declarations count: classified as source, a code file, no test file name, not held out. */
const countable = (path: string, task: BenchTask): boolean =>
  classifyPath(path) === 'source' && CODE_FILE.test(path) && !TEST_NAME.test(path) && !(task.heldOut ?? []).includes(path)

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

/**
 * Applies a run's patch to the workspace, runs the name and signature query of every new declaration against the
 * base index and records the best rank of each expected entry; the workspace is put back as it was. Throws when the patch does not apply.
 */
export function probeDeclarations(
  index: SymbolIndex,
  task: BenchTask,
  dir: string,
  patch: string,
): { declarations: DeclProbe[]; entries: DeclEntry[] } {
  const files = parsePatch(patch).map((f) => f.path).filter((p) => countable(p, task))
  const read = (p: string): string | null => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null)
  const before = new Map(files.map((p) => [p, read(p)]))
  const apply = (extra: string[]): void => {
    execFileSync('git', ['apply', ...extra], { cwd: dir, input: patch, stdio: ['pipe', 'pipe', 'pipe'] })
  }
  const found: { decl: Declaration; file: string }[] = []
  apply([])
  try {
    for (const file of files) {
      const after = read(file)
      if (after === null) continue
      for (const decl of newDeclarations(file, before.get(file) ?? null, after)) found.push({ decl, file })
    }
  } finally {
    apply(['-R'])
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

type Rank = number | 'n/a' | null

const recallOf = (ranks: Rank[]): Recall => {
  const chosen = ranks.filter((r) => r !== 'n/a')
  const within = (k: number): number => chosen.filter((r) => r !== null && r <= k).length
  return { n: chosen.length, at1: within(1), at5: within(5), at10: within(10) }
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

const cell = (text: string): string => text.replace(/\|/g, '\\|')
const share = (hits: number, n: number): string => `${hits}/${n}`
const rankText = (rank: Rank): string => (rank === null ? '-' : String(rank))
const hitNames = (top: TopHit[]): string => (top.length ? cell(top.map((h) => h.name).join(', ')) : '-')
const MAX_NAMES = 8

function declCell(run: DeclRun): string {
  const names = run.declarations.map((d) => d.name)
  if (!names.length) return '0'
  const more = names.length > MAX_NAMES ? `, +${names.length - MAX_NAMES} more` : ''
  return cell(`${names.length}: ${names.slice(0, MAX_NAMES).join(', ')}${more}`)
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
        `| ${run.task} | ${run.round} | ${declCell(run)} | ${cell(e.symbol)} | ${rankText(e.name.rank)} | ${rankText(e.signature.rank)} | ${e.signature.by ?? '-'} | ${hitNames(e.signature.top)} | ${e.name.by ?? '-'} | ${hitNames(e.name.top)} |`,
      )
    }
  }
  return lines.join('\n') + '\n'
}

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
  const all = await loadTasks(config.tasksDir)
  const wanted = options.task ? [options.task] : MISSED_TASKS
  const tasks = all.filter((t) => wanted.includes(t.id))
  if (!tasks.length) throw new Error(`no task "${options.task}"; valid task ids: ${all.map((t) => t.id).join(', ')}`)
  const rounds = (options.runs ?? DECLARATION_RUNS.map((r) => join(config.resultsDir, r))).map((r) => resolve(r))
  const dir = resolve(config.resultsDir, `recall-decl-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  await mkdir(dir, { recursive: true })
  const root = join(tmpdir(), 'pcb-ws')
  await mkdir(root, { recursive: true })
  const runs: DeclRun[] = []
  for (const task of tasks) {
    const saved = (await Promise.all(rounds.map((round) => savedRuns(round, [task.id])))).flat()
    const empty = { declarations: [], entries: [], error: null }
    const fresh = (s: SavedRun): DeclRun => ({ task: s.task, round: s.round, variant: s.variant, status: s.patch.trim() ? 'ok' : 'no patch', ...empty })
    const mine = saved.map((s) => ({ saved: s, run: fresh(s) }))
    if (mine.some((m) => m.run.status === 'ok')) {
      let workspace: { dir: string; home: string } | undefined
      try {
        workspace = await prepareWorkspace(task, root)
        if (task.setup) await runSetup(task.setup, workspace.dir)
        const index = await updateIndex(workspace.dir, { cacheFile: join(workspace.home, 'symbols-recall-decl.json') })
        for (const m of mine.filter((x) => x.run.status === 'ok')) {
          try {
            Object.assign(m.run, probeDeclarations(index, task, workspace.dir, m.saved.patch))
          } catch (err) {
            Object.assign(m.run, { status: 'failed', error: message(err) })
          }
        }
      } catch (err) {
        for (const m of mine.filter((x) => x.run.status === 'ok')) Object.assign(m.run, { status: 'failed', error: message(err) })
      } finally {
        if (workspace) await rm(workspace.home, { recursive: true, force: true })
      }
    }
    for (const { run } of mine) {
      console.error(`recall-decl ${run.task} ${run.round} ${run.variant} ${run.status}${run.error ? `: ${run.error}` : ''}`)
      runs.push(run)
    }
  }
  const markdown = renderDeclRecall(runs)
  await writeFile(join(dir, 'recall-decl.json'), JSON.stringify({ runs, totals: declTotals(runs, null), perTask: declTaskTotals(runs) }, null, 2) + '\n')
  await writeFile(join(dir, 'recall-decl.md'), markdown)
  return { dir, markdown }
}
