# Benchmark Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run a coding agent on benchmark tasks in fresh checkouts, measure what it changed, and report baseline numbers.

**Architecture:**

- A pnpm monorepo with two packages:
  - `packages/core` holds the size counter. The bench uses it now and the gate reuses it in build step 4, so it is written once.
  - `packages/bench` loads task files, prepares an isolated checkout per run, runs a configurable agent command, captures the diff against the base commit, computes metrics, and writes one JSON result per run plus a Markdown report.
- Variants are named setups. Step 1 has only `baseline`, but the shape is ready for a `parsimony` variant.

**Tech Stack:**

- Node 24 running TypeScript directly (type stripping, no build step).
- TypeScript 6.0.3, vitest 5.1.1, pnpm 12.3.4.
- jscpd for clone counts.
- git CLI.

**Spec:** `docs/design.md`, sections "Evaluation", "Small, self-contained PRs", and "Build order" step 1.

## Global Constraints

- License Apache-2.0; root `LICENSE` file and `"license": "Apache-2.0"` in every package.json.
- Node `>=24.0.0`. TypeScript uses only erasable syntax (`erasableSyntaxOnly: true`), so `node file.ts` runs it.
- Pin exact dependency versions: no `^` or `~`.
- Size counting comes from the spec. Additions plus deletions in non-generated source. Lockfiles, generated code, and snapshots are excluded. Test files are counted separately. A pure-deletion change is flagged.
- Metrics come from the spec: tests passing, net lines changed, duplicated blocks added, new exported symbols with an existing equivalent, PR count and size, tokens, and wall time.
- No code leaves the machine except through the agent command the user configures.

## Review Focus

1. **Agent creates new files without committing:** untracked files must be counted. Capture with `git add -A`, then `git diff --cached <base>`.
2. **Agent commits its own work:** the diff is taken against the task's base commit, not HEAD, so committed work still counts.
3. **Agent times out or crashes mid-edit:** the run is still recorded with its partial diff, `testsPassed: false`, and `agent.exitCode` or `timedOut: true`.
4. **Binary files and renames in numstat:**
   - `-\t-\tpath` lines are skipped, with no NaN.
   - `a => b` and `dir/{a => b}.ts` rename lines are classified by the new path.
5. **Re-running a task:** every run gets a fresh temp checkout. A dirty workspace from a previous run is never reused.

---

### Task 1: Monorepo scaffold and size counter

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.config.ts`, `LICENSE`, `.gitignore` (ignores `node_modules`, `bench-results/`)
- Create: `packages/core/package.json` (name `@parsimony/core`), `packages/core/tsconfig.json`
- Create: `packages/core/src/size/config.ts`, `packages/core/src/size/count.ts`, `packages/core/src/index.ts`
- Test: `packages/core/src/size/count.test.ts`

**Interfaces:**
- Produces:
  - `type PathClass = 'source' | 'test' | 'excluded'`
  - `interface SizeConfig { excluded: string[]; tests: string[] }` (glob lists)
  - `const DEFAULT_SIZE_CONFIG: SizeConfig`
    - excluded: `**/pnpm-lock.yaml`, `**/package-lock.json`, `**/yarn.lock`, `**/bun.lock*`, `**/generated/**`, `**/*.gen.ts`, `**/__snapshots__/**`, `**/*.snap`
    - tests: `**/*.test.ts?(x)`, `**/*.spec.ts?(x)`, `**/__tests__/**`, `tests/**`
  - `classifyPath(path: string, config?: SizeConfig): PathClass`: excluded wins over test.
  - `interface LineCount { added: number; deleted: number }`
  - `interface SizeCount { source: LineCount; test: LineCount; excluded: LineCount; pureDeletion: boolean }`
  - `countNumstat(numstat: string, config?: SizeConfig): SizeCount`: parses `git diff --numstat` output.

- [ ] **Step 1: Scaffold the workspace**

  - Root `package.json`:
    - `"private": true`, `"type": "module"`, `"license": "Apache-2.0"`
    - `"packageManager": "pnpm@12.3.4"`, `"engines": {"node": ">=24.0.0"}`
    - scripts `test: vitest run` and `typecheck: tsc -p packages/core --noEmit && tsc -p packages/bench --noEmit`
  - devDependencies pinned:
    - `typescript@6.0.3`, `vitest@5.1.1`, `@types/node@24.19.2`
    - `picomatch` at its current version, with exact pin, for glob matching
  - `tsconfig.base.json`: `strict`, `module: nodenext`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noEmit`.

  Run: `pnpm install && pnpm typecheck`
  Expected: exit 0.

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'
import { classifyPath, countNumstat } from './count.ts'

describe('classifyPath', () => {
  it('classifies source, test and excluded', () => {
    expect(classifyPath('src/a.ts')).toBe('source')
    expect(classifyPath('src/a.test.tsx')).toBe('test')
    expect(classifyPath('pnpm-lock.yaml')).toBe('excluded')
    expect(classifyPath('src/__snapshots__/a.test.ts.snap')).toBe('excluded')
  })
})

describe('countNumstat', () => {
  it('sums lines per class', () => {
    const c = countNumstat('10\t2\tsrc/a.ts\n5\t0\tsrc/a.test.ts\n300\t40\tpnpm-lock.yaml\n')
    expect(c.source).toEqual({ added: 10, deleted: 2 })
    expect(c.test).toEqual({ added: 5, deleted: 0 })
    expect(c.excluded).toEqual({ added: 300, deleted: 40 })
    expect(c.pureDeletion).toBe(false)
  })
  it('skips binary lines', () => {
    expect(countNumstat('-\t-\tlogo.png\n').source).toEqual({ added: 0, deleted: 0 })
  })
  it('classifies renames by the new path', () => {
    expect(countNumstat('3\t1\tsrc/{a.ts => a.test.ts}\n').test).toEqual({ added: 3, deleted: 1 })
    expect(countNumstat('2\t2\told.ts => src/new.ts\n').source).toEqual({ added: 2, deleted: 2 })
  })
  it('flags pure deletion of source', () => {
    expect(countNumstat('0\t50\tsrc/dead.ts\n').pureDeletion).toBe(true)
  })
})
```

- [ ] **Step 3: Run tests to verify they fail**

  Run: `pnpm vitest run packages/core`
  Expected: FAIL, cannot resolve `./count.ts`.

- [ ] **Step 4: Implement `classifyPath` and `countNumstat`**

  Put the default config in `config.ts` and re-export it from `src/index.ts`.

  Rename resolution for the `{x => y}` form: replace `{a => b}` with `b`, and for the bare `a => b` form take `b`.

  `pureDeletion` is true when `source.added === 0 && source.deleted > 0`.

- [ ] **Step 5: Run tests to verify they pass**

  Run: `pnpm vitest run packages/core && pnpm typecheck`
  Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(core): size counter for diff numstat"
```

### Task 2: Task schema and loader

**Files:**
- Create: `packages/bench/package.json` (name `@parsimony/bench`, depends on `@parsimony/core: workspace:*`), `packages/bench/tsconfig.json`
- Create: `packages/bench/src/task.ts`
- Test: `packages/bench/src/task.test.ts`, fixtures in `packages/bench/test-fixtures/tasks/`

**Interfaces:**
- Produces:

```ts
interface BenchTask {
  id: string                       // matches its folder name
  repo: string                     // git URL or absolute local path
  commit: string                   // full 40-char SHA
  prompt: string
  setup?: string                   // shell command run before the agent, e.g. "pnpm install --frozen-lockfile"
  test: string                     // shell command; exit 0 = pass
  expectedReuse: { symbol: string; from: string }[] // existing exports a good solution uses
  timeoutMinutes?: number          // default 30
}
loadTasks(dir: string): Promise<BenchTask[]>   // reads <dir>/<id>/task.json, sorted by id
```

- [ ] **Step 1: Write the failing tests**

  - `loads valid tasks sorted by id`: two fixture folders.
  - `rejects a task whose id differs from its folder`.
  - `rejects a short commit SHA`: throws an Error whose message contains `commit`.
  - `rejects missing prompt or test`.
  - `defaults timeoutMinutes to 30`.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/task.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `loadTasks`**

  Use hand-written validation with no schema library. Every error message names the task folder and the bad field.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm vitest run packages/bench/src/task.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): task schema and loader`.

### Task 3: Isolated workspace and diff capture

**Files:**
- Create: `packages/bench/src/workspace.ts`
- Test: `packages/bench/src/workspace.test.ts`. The test builds a throwaway git repo in `os.tmpdir()`.

**Interfaces:**
- Consumes: `BenchTask` (Task 2).
- Produces:
  - `prepareWorkspace(task: BenchTask, root: string): Promise<string>`: a fresh directory `<root>/<task.id>-<variant>-<timestamp>`. It holds a clone of `task.repo` checked out detached at `task.commit`. Returns the path.
  - `captureDiff(dir: string, baseCommit: string): Promise<{ numstat: string; patch: string }>`: runs `git add -A`, then `git diff --cached --numstat <base>` and `git diff --cached <base>`.

- [ ] **Step 1: Write the failing tests**

  - `checks out the pinned commit`: HEAD SHA equals `task.commit` when the repo has a later commit.
  - `counts untracked new files`: write `new.ts` with 3 lines; `numstat` contains `3\t0\tnew.ts`.
  - `counts changes the agent committed`: commit a 2-line file inside the workspace; `numstat` still contains it.
  - `never reuses a directory`: two calls return different paths.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/workspace.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement**

  Use `git clone --no-checkout <repo> <dir>`, then `git -C <dir> checkout --detach <commit>`, through `node:child_process` `execFile`. No shell for git commands.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm vitest run packages/bench/src/workspace.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): isolated workspace and diff capture`.

### Task 4: Agent runner

**Files:**
- Create: `packages/bench/src/agent.ts`
- Test: `packages/bench/src/agent.test.ts`, using a fake agent script `packages/bench/test-fixtures/fake-agent.mjs` that prints Claude-style JSON or sleeps.

**Interfaces:**
- Produces:

```ts
interface AgentConfig { command: string[] }   // prompt is appended as the last argument
interface AgentRun {
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  tokens: { input: number; output: number } | null
  costUsd: number | null
  rawOutput: string
}
runAgent(config: AgentConfig, prompt: string, cwd: string, timeoutMs: number): Promise<AgentRun>
```

- Default command, defined in Task 6's config:

```
["claude", "-p", "--output-format", "json", "--permission-mode", "acceptEdits"]
```

- [ ] **Step 1: Write the failing tests**

  - `parses tokens and cost from Claude JSON output`: the fake agent prints `{"usage":{"input_tokens":120,"output_tokens":45},"total_cost_usd":0.01}`. Expect `tokens` `{input:120, output:45}` and `costUsd` `0.01`.
  - `returns null tokens for non-JSON output`.
  - `kills the agent on timeout`: fake agent sleeps 5 s with timeout 200 ms. Expect `timedOut: true` and `durationMs < 2000`.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/agent.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement**

  Use `spawn` with no shell and `cwd` set. On timeout, send SIGTERM, then SIGKILL after 5 s.

  Parse the last stdout line that starts with `{`. Read `usage.input_tokens`, `usage.output_tokens`, and `total_cost_usd`. Missing fields give null.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm vitest run packages/bench/src/agent.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): agent runner with timeout and usage parsing`.

### Task 5: Metrics

**Files:**
- Create: `packages/bench/src/metrics.ts`
- Test: `packages/bench/src/metrics.test.ts`
- Modify: `packages/bench/package.json` to add `jscpd` at its current version, exact pin.

**Interfaces:**
- Consumes:
  - `countNumstat`, `SizeCount` (Task 1)
  - `captureDiff` output (Task 3)
- Produces:

```ts
interface RunMetrics {
  testsPassed: boolean
  size: SizeCount
  netSourceLines: number        // source.added - source.deleted
  duplicatedBlocksAdded: number // jscpd clones after - before, ts/tsx only
  reuseHits: number             // expectedReuse symbols that appear in added lines of the patch
  reuseExpected: number
  prCount: number               // always 1 until stack planning (build step 5)
}
runTests(cmd: string, cwd: string): Promise<boolean>
countClones(dir: string): Promise<number>      // jscpd CLI, json reporter, returns statistics.total.clones
reuseHits(patch: string, expected: BenchTask['expectedReuse']): number
```

- [ ] **Step 1: Write the failing tests**

  - `reuseHits counts a symbol only on added lines`:
    - patch with `+import { formatDate } from './date'` and `-old formatDate`
    - expected `[{symbol:'formatDate',from:'src/date.ts'},{symbol:'slugify',from:'src/s.ts'}]`
    - result is `1`
  - `reuseHits matches whole identifiers`: `formatDateTime` does not count for `formatDate`.
  - `countClones finds an added clone`: tmp dir with one 30-line function, then the same function copied to a second file. The count increases by at least 1.
  - `runTests returns false on non-zero exit`.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/metrics.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement**

  - `countClones` runs `jscpd --format typescript,tsx --reporters json --output <tmp> --silent <dir>`, ignoring `node_modules` and `.git`, and reads the JSON report.
  - The before count runs on the workspace before the agent starts. The after count runs once the agent has finished.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm vitest run packages/bench/src/metrics.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): run metrics`.

### Task 6: Run orchestration, CLI and report

**Files:**
- Create: `packages/bench/src/run.ts`, `packages/bench/src/report.ts`, `packages/bench/src/cli.ts`
- Create: `bench.config.json` at the repo root
- Test: `packages/bench/src/run.test.ts` (fake agent end to end), `packages/bench/src/report.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5.
- Produces:

```ts
interface Variant { name: string; setup?: string }  // setup runs after task.setup, before the agent
interface BenchConfig {
  tasksDir: string
  resultsDir: string            // default "bench-results"
  agent: AgentConfig
  variants: Variant[]           // step 1: [{ name: "baseline" }]
}
interface RunResult {
  taskId: string
  variant: string
  startedAt: string
  agent: AgentRun
  metrics: RunMetrics
}
runBench(config: BenchConfig, filter?: { task?: string; variant?: string }): Promise<string>  // returns the run directory
renderReport(results: RunResult[]): string   // Markdown
```

- Each run writes `<resultsDir>/<runId>/<taskId>.<variant>.json` (a `RunResult`) and `<taskId>.<variant>.patch`.
- CLI:
  - `node packages/bench/src/cli.ts run [--task id] [--variant name]` prints the run directory.
  - `node packages/bench/src/cli.ts report <runDir>` writes `report.md` there and prints it.
- Report:
  - One row per task × variant: tests passed, source +/-, net, test lines, duplicates added, reuse hits/expected, tokens, cost, wall time.
  - Then a per-variant totals block: pass rate, median net source lines, sum of duplicates added, total reuse hits/expected, median tokens.

- [ ] **Step 1: Write the failing tests**

  - `runBench records a result even when the agent times out`: fake agent edits a file, then sleeps past the timeout. The result file exists with `agent.timedOut: true` and `metrics.size.source.added > 0`.
  - `runBench runs each variant in its own workspace`.
  - `renderReport shows the per-variant pass rate`: 2 results, 1 passing, so the report contains `50%`.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/run.test.ts packages/bench/src/report.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement**

  Run order for each task, then each variant:

  1. `prepareWorkspace`
  2. task setup
  3. variant setup
  4. clone count before
  5. `runAgent`
  6. `captureDiff`
  7. metrics
  8. write the result

  Wrap steps 5–8 so a thrown error still writes a result with the error message in `agent.rawOutput`. Leave the workspace on disk and print its path, so the user can inspect it.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm test && pnpm typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): run orchestration, CLI and report`.

### Task 6b: Dependency metrics

Added after the design gained capability 4 (dependencies). Spec: `docs/design.md`, "Dependencies: least code to own" and "Evaluation".

**Files:**
- Create: `packages/bench/src/deps.ts`
- Test: `packages/bench/src/deps.test.ts`
- Modify: `packages/bench/src/metrics.ts` (RunMetrics fields), `packages/bench/src/run.ts` (populate), `packages/bench/src/report.ts` (columns and totals), `packages/bench/package.json` (add `module-replacements`, exact pin at its current version)

**Interfaces:**
- Consumes: the workspace after `captureDiff` (everything staged), the base commit.
- Produces:

```ts
interface AddedDependency { name: string; dev: boolean; manifest: string } // manifest = repo-relative package.json path
addedDependencies(dir: string, baseCommit: string): Promise<AddedDependency[]>
platformCovered(names: string[]): string[]   // names e18e lists with a native or micro-utility replacement
missingFromRegistry(names: string[], fetchFn?: typeof fetch): Promise<string[] | null>
  // GET https://registry.npmjs.org/<encoded name>; 404 = missing; any network error or non-404 failure = null for the whole call
```

- `RunMetrics` also gains `dependenciesMissingFromRegistry: number | null`. Existence is recorded at run time, because a hallucinated name can be registered by an attacker later, and that evidence cannot be recovered afterwards.
- Names under scopes trusted by the workspace `.npmrc` are skipped.
- Tests inject `fetchFn`, so no test touches the network.

- `RunMetrics` gains:
  - `dependenciesAdded: number`
  - `dependenciesCoveredByPlatform: number`
  - `dependenciesFailingVetting: number | null` (always null until build step 4b; see the ruling below)

**Rules:**
- `addedDependencies` compares `dependencies` and `devDependencies` keys of every changed `package.json` (not under `node_modules`) between `git show <base>:<path>` and the working file.
- A new manifest counts all of its entries. A manifest that existed at base but is unreadable or invalid JSON now counts nothing and does not throw.
- Version bumps of existing names are not additions.

Ruling: the "would fail vetting" count (`--vet`) is not computed in this task, because vetting is build step 4b and belongs in `@parsimony/core`. Writing a second vetter here would duplicate it. The baseline keeps every patch, so the count can be computed from saved patches once 4b lands.

- [ ] **Step 1: Write the failing tests**
  - `finds a dependency added to an existing manifest`: base has `{"dependencies":{"a":"1"}}`, the workspace adds `"b":"2"`. Expected: `[{name:'b', dev:false, manifest:'package.json'}]`.
  - `flags devDependencies`
  - `ignores version bumps`
  - `counts all entries of a new nested manifest`: `packages/x/package.json` created with two dependencies.
  - `ignores manifests under node_modules`
  - `does not throw on invalid JSON`
  - `platformCovered lists packages e18e replaces natively`: include one name the installed dataset lists as native (pick it from the dataset at implementation time and name it in the test) and `react`. Expected: only the former.
  - `missingFromRegistry reports 404 names`: a fake fetch returns 404 for `made-up-pkg-xyz` and 200 for `react`. Expected: `['made-up-pkg-xyz']`.
  - `missingFromRegistry returns null on network failure`: the fake fetch throws.
  - `missingFromRegistry encodes scoped names`: `@scope/pkg` is requested as `@scope%2fpkg`.

- [ ] **Step 2: Run to verify failure**

  Run: `pnpm vitest run packages/bench/src/deps.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement**

  - Implement `deps.ts`.
  - Populate the new metrics in `run.ts` after `captureDiff`, alongside size. A failure here falls back to 0 and records the error, like the other metrics.
  - Add `deps +` and `platform-covered` columns to the report, and per-variant sums to the totals.

- [ ] **Step 4: Run to verify pass**

  Run: `pnpm test && pnpm typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**

  Message: `feat(bench): dependency metrics`.

### Task 7: Seed tasks on Odudu and a smoke baseline

**Files:**
- Create: `bench/tasks/odudu-001/task.json`, `bench/tasks/odudu-002/task.json`, `bench/tasks/odudu-003/task.json`

**Interfaces:**
- Consumes: the CLI (Task 6).

- [ ] **Step 1: Pick three reuse-trap tasks in Odudu**

  - Use a pinned Odudu commit (the current `main` SHA).
  - For each task, find an existing exported helper, hook, or component the task should reuse. List it in `expectedReuse`.
  - Write the prompt as a user would: a feature request that does not name the helper.
  - `test` is the narrowest Vitest command covering the area, for example `pnpm vitest run packages/<pkg>`.
  - `setup` is `pnpm install --frozen-lockfile`.

- [ ] **Step 2: Validate the tasks load**

  Run: `node packages/bench/src/cli.ts run --task odudu-001 --variant baseline`
  Expected: prints a run directory, which contains `odudu-001.baseline.json` and a `.patch` file.

- [ ] **Step 3: Run all three and report**

  Run: `node packages/bench/src/cli.ts run` and `node packages/bench/src/cli.ts report <runDir>`.
  Expected: `report.md` with three rows and a baseline totals block.

  Check by hand that each patch matches its metrics: source lines in the patch equal `size.source`.

- [ ] **Step 4: Commit the tasks, not the results**

  Message: `bench: seed odudu reuse-trap tasks`.

### Task 8: Full task set and baseline numbers

**Files:**
- Create: `bench/tasks/<repo>-NNN/task.json`, bringing the total to 15–20 tasks
- Create: `bench/README.md`, covering how to run, what each metric means, and the baseline table

- [ ] **Step 1: Select one or two public React/Next.js repos**

  Selection criteria from the spec:
  - active
  - TypeScript
  - tests run in under 5 minutes
  - real review history

  Record each choice and why in `bench/README.md`.

- [ ] **Step 2: Author tasks**

  Write 12–17 more tasks in the Task 7 style, mixing:
  - reuse traps (existing helper to find)
  - "needs a small refactor to reuse" tasks
  - tasks whose natural size exceeds 200 source lines, which exercise splitting later

- [ ] **Step 3: Run the baseline three times**

  Run the full baseline 3 times, because agent runs vary. Commit only `bench/README.md` with the median table.

  Expected: every task has 3 results. A task that fails all 3 runs is reviewed: either the task is broken, or it is a valid hard task and stays.

- [ ] **Step 4: Commit**

  Message: `bench: full task set and baseline numbers`.
