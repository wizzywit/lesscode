import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { searchSymbols, type SymbolIndex, updateIndex } from '@lesscode/core'
import type { BenchConfig } from './config.ts'
import { message } from './exec.ts'
import { reuseMatcher } from './reuse.ts'
import { harnessCommit, harnessDirty, runSetup } from './run.ts'
import { type BenchTask, loadTasks, type ReuseKind } from './task.ts'
import { prepareWorkspace } from './workspace.ts'

/** The results returned for each query. */
export const RECALL_LIMIT = 10
/** Hits shown per query in the reports. */
export const TOP_SHOWN = 3

/**
 * Tasks the agent never solved with reuse in any of the three Bash rounds, from the re-scored results in `bench-results/indexed-2026-12-02/`: the
 * results hold a count of reused entries per run, not which entry, so every entry of these tasks
 * counts as missed.
 */
export const MISSED_TASKS = ['excalidraw-002', 'excalidraw-003', 'excalidraw-005', 'excalidraw-007', 'odudu-005']

/** The words `keywordQuery` drops: articles, pronouns, auxiliaries, prepositions and conjunctions. Fixed so runs compare. */
export const STOP_WORDS = [
  'a', 'about', 'above', 'after', 'again', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'because', 'been',
  'before', 'being', 'below', 'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during',
  'each', 'few', 'for', 'from', 'further', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my', 'no', 'nor', 'not', 'now', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'our', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until',
  'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would',
  'you', 'your',
]

const STOP = new Set(STOP_WORDS)

/** The prompt's alphanumeric tokens in order, stop words dropped, joined by spaces. */
export const keywordQuery = (prompt: string): string =>
  prompt
    .split(/[^A-Za-z0-9]+/)
    .filter((t) => t !== '' && !STOP.has(t.toLowerCase()))
    .join(' ')

export interface TopHit {
  name: string
  file: string
}

/** `rank`: 1-based position of the first matching hit, null when not in the top 10, `n/a` for a global entry. */
export interface QueryProbe {
  rank: number | 'n/a' | null
  top: TopHit[]
}

export type Rank = QueryProbe['rank']

export interface EntryProbe {
  task: string
  symbol: string
  from: string
  kind: ReuseKind
  prompt: QueryProbe
  keywords: QueryProbe
}

/** Runs both queries for every expected entry of the task against an index. */
export function probeTask(index: SymbolIndex, task: BenchTask): EntryProbe[] {
  const run = (text: string) => searchSymbols(index, { text, limit: RECALL_LIMIT })
  const hits = { prompt: run(task.prompt), keywords: run(keywordQuery(task.prompt)) }
  return task.expectedReuse.map((entry) => {
    const matches = reuseMatcher(index, entry)
    const probe = (found: typeof hits.prompt): QueryProbe => {
      const at = matches === null ? -1 : found.findIndex((h) => matches(h))
      return {
        rank: matches === null ? 'n/a' : at === -1 ? null : at + 1,
        top: found.slice(0, TOP_SHOWN).map((h) => ({ name: h.name, file: h.file })),
      }
    }
    return {
      task: task.id,
      symbol: entry.symbol,
      from: entry.from,
      kind: entry.kind ?? 'symbol',
      prompt: probe(hits.prompt),
      keywords: probe(hits.keywords),
    }
  })
}

export interface Recall {
  n: number
  at1: number
  at5: number
  at10: number
}

export interface Totals {
  prompt: Recall
  keywords: Recall
}

/** Recall at 1, 5 and 10 over ranks; `n/a` (a global entry) is left out of `n` and of every count. */
export function recallOf(ranks: Rank[]): Recall {
  const chosen = ranks.filter((r) => r !== 'n/a')
  const within = (k: number): number => chosen.filter((r) => r !== null && r <= k).length
  return { n: chosen.length, at1: within(1), at5: within(5), at10: within(10) }
}

/** Recall at 1, 5 and 10 per query type over the entries of the given tasks (all entries when null); global entries are left out. */
export function recallTotals(entries: EntryProbe[], tasks: string[] | null): Totals {
  const chosen = entries.filter((e) => tasks === null || tasks.includes(e.task))
  return { prompt: recallOf(chosen.map((e) => e.prompt.rank)), keywords: recallOf(chosen.map((e) => e.keywords.rank)) }
}

export interface TaskProbe {
  id: string
  status: 'ok' | 'failed'
  error: string | null
}

export interface RecallResult {
  tasks: TaskProbe[]
  entries: EntryProbe[]
}

export const cell = (text: string): string => text.replace(/\|/g, '\\|')
export const share = (hits: number, n: number): string => `${hits}/${n}`
export const rankText = (rank: QueryProbe['rank']): string => (rank === null ? '-' : String(rank))
export const names = (top: TopHit[]): string => (top.length ? cell(top.map((h) => h.name).join(', ')) : '-')

/** The Markdown report: totals, failed tasks, and one row per entry with the top 3 hit names of each query. */
export function renderRecall(result: RecallResult): string {
  const lines = [
    '# Search recall',
    '',
    `Rank of the expected helper among the top ${RECALL_LIMIT} results of \`searchSymbols\`; \`-\` is absent, \`n/a\` a global entry (left out of the totals).`,
    '',
    '| Entries | Query | n | recall@1 | recall@5 | recall@10 |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  const sets: [string, string[] | null][] = [['all entries', null], ['missed entries', MISSED_TASKS]]
  for (const [label, tasks] of sets) {
    const totals = recallTotals(result.entries, tasks)
    for (const query of ['prompt', 'keywords'] as const) {
      const r = totals[query]
      lines.push(`| ${label} | ${query} | ${r.n} | ${share(r.at1, r.n)} | ${share(r.at5, r.n)} | ${share(r.at10, r.n)} |`)
    }
  }
  const failed = result.tasks.filter((t) => t.status === 'failed')
  if (failed.length) {
    lines.push('', 'Tasks not probed:', '', ...failed.map((t) => `- ${t.id}: failed: ${t.error}`))
  }
  lines.push(
    '',
    '| Task | Symbol | Kind | Rank (prompt) | Rank (keywords) | Top 3 (prompt) | Top 3 (keywords) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...result.entries.map(
      (e) =>
        `| ${e.task} | ${cell(e.symbol)} | ${e.kind} | ${rankText(e.prompt.rank)} | ${rankText(e.keywords.rank)} | ${names(e.prompt.top)} | ${names(e.keywords.top)} |`,
    ),
  )
  return lines.join('\n') + '\n'
}

/** Checks out the task at its pinned commit, runs its setup, builds the index and passes it and the checkout to `use`; the workspace is deleted afterwards. */
export async function withIndexedWorkspace<T>(
  task: BenchTask,
  root: string,
  use: (index: SymbolIndex, dir: string) => Promise<T> | T,
): Promise<T> {
  const { dir, home } = await prepareWorkspace(task, root)
  try {
    if (task.setup) await runSetup(task.setup, dir)
    const index = await updateIndex(dir, { cacheFile: join(home, 'symbols-recall.json') })
    return await use(index, dir)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

/** The tasks to probe: the one named (an unknown id is an error naming the valid ones), else those of `defaults` (every task when null). */
export async function selectTasks(config: BenchConfig, task: string | undefined, defaults: string[] | null = null): Promise<BenchTask[]> {
  const all = await loadTasks(config.tasksDir)
  const wanted = task ? [task] : defaults
  const tasks = all.filter((t) => wanted === null || wanted.includes(t.id))
  if (!tasks.length) throw new Error(`no task "${task}"; valid task ids: ${all.map((t) => t.id).join(', ')}`)
  return tasks
}

/** Makes `<resultsDir>/<prefix>-<timestamp>/` and the shared workspace root. */
export async function prepareRun(config: BenchConfig, prefix: string): Promise<{ dir: string; root: string }> {
  const dir = resolve(config.resultsDir, `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  await mkdir(dir, { recursive: true })
  const root = join(tmpdir(), 'pcb-ws')
  await mkdir(root, { recursive: true })
  return { dir, root }
}

/** The harness commit and whether its checkout had uncommitted changes, as run and rescore results record them. */
export interface HarnessState {
  harnessCommit: string | null
  harnessDirty: boolean | null
}

export const currentHarness = async (): Promise<HarnessState> => ({ harnessCommit: await harnessCommit(), harnessDirty: await harnessDirty() })

/** The `recall.json` content: the harness state, the probe result and the totals. */
export const recallJson = (result: RecallResult, harness: HarnessState) => ({
  ...harness,
  ...result,
  totals: { all: recallTotals(result.entries, null), missed: recallTotals(result.entries, MISSED_TASKS) },
})

export interface RecallOptions {
  task?: string
}

/** Probes every task (or the one named) and writes `recall.json` and `recall.md` to `<resultsDir>/recall-<timestamp>/`. Costs no tokens. */
export async function runRecall(config: BenchConfig, options: RecallOptions = {}): Promise<{ dir: string; markdown: string }> {
  const tasks = await selectTasks(config, options.task)
  const { dir, root } = await prepareRun(config, 'recall')
  const result: RecallResult = { tasks: [], entries: [] }
  for (const task of tasks) {
    try {
      result.entries.push(...(await withIndexedWorkspace(task, root, (index) => probeTask(index, task))))
      result.tasks.push({ id: task.id, status: 'ok', error: null })
    } catch (err) {
      result.tasks.push({ id: task.id, status: 'failed', error: message(err) })
    }
    const last = result.tasks.at(-1)!
    console.error(`recall ${task.id} ${last.status}${last.error ? `: ${last.error}` : ''}`)
  }
  const markdown = renderRecall(result)
  await writeFile(join(dir, 'recall.json'), JSON.stringify(recallJson(result, await currentHarness()), null, 2) + '\n')
  await writeFile(join(dir, 'recall.md'), markdown)
  return { dir, markdown }
}
