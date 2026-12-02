# Benchmark tasks

Each folder under `tasks/` holds one `task.json` (format: `BenchTask` in `packages/bench/src/task.ts`). A task is a feature request that a good solution builds on an existing helper. The prompt never names the helper. The benchmark checks whether the agent's patch uses it (`expectedReuse`) in two ways, and each entry counts once in each.

- **Reuse (index):** built from the lesscode symbol index of the workspace before the agent and after it. An entry is a hit when a source file the patch changes newly uses the helper, by the entry's `kind`:
  - `symbol` (the default): the file newly imports or calls the export `symbol` of the file `from` (also through barrels and re-exports), or an export named in `alternatives`; or it newly reads `symbol` as a member of the default export of `from` (`prisma.getTimestampDiffSQL`, or `const { getTimestampDiffSQL } = prisma`); or the file already imported the helper and a declaration in it (exported or not) newly uses it.
  - `package`: the file newly imports the npm package `from`, under any name. An `@types/` package counts as the package it types (`@types/qrcode` as `qrcode`, `@types/babel__core` as `@babel/core`).
  - `module`: the file newly imports the repo file `from`, under any name, resolved like any import (path aliases included).
  - `global`: the file newly uses the global path `from.symbol`, such as `Intl.Collator`, whose receiver the file neither declares nor imports.

  Two more ways count for a `symbol` entry. Extract-and-wrap counts as a wrapped hit (`reuseWrapped`): the helper's declaration changed, it now calls a new export, and another changed file uses that new export. A move counts as a moved hit (`reuseMoved`): the helper is gone from `from`, and a file that imported it before now newly imports an export of the same name and kind from another repo file. An alternative that no file or dependency exports, such as `localeCompare`, is a hit when an added source line names it as a whole word. A local copy or an unrelated function of the same name is not a hit. Both indexes list files with `git ls-files -co --exclude-standard`, so a file that the agent hides with a `.gitignore` is missing from both the same way (the diff warnings name changed `.gitignore` files).
- **Reuse (proxy):** an entry counts as a hit when its `symbol`, or any name in its optional `alternatives`, gains net references as a whole identifier in code files (.ts .tsx .js .jsx .mjs .cjs .mts .cts): references on added lines minus those on removed lines, outside test and excluded files and outside definition lines (`function X`, `const X =`, `class X`). A patch that adds its own definition of the name does not count. This is a name-based proxy, not proof of reuse: an import of another function with the same name counts, and an extract-and-wrap refactor scores 0.

## Tasks

- `excalidraw-001`: Reuse trap (helper in another package than the edit site)
- `excalidraw-002`: Reuse trap, geometry library, helper away from the edit site
- `excalidraw-003`: Dependency trap, geometry (an installed dependency covers it)
- `excalidraw-004`: Dependency trap (platform API)
- `excalidraw-005`: Reuse trap
- `excalidraw-006`: Oversized (natural size over 200 source lines), with expected reuse
- `excalidraw-007`: Refactor-to-reuse
- `odudu-001`: Reuse trap
- `odudu-002`: Reuse trap (React app)
- `odudu-003`: Reuse trap
- `odudu-004`: Dependency trap (React app)
- `odudu-005`: Refactor-to-reuse
- `odudu-006`: Oversized (baseline for PR splitting), with reuse across packages
- `umami-001`: Reuse trap (helper away from the edit site)
- `umami-002`: Reuse trap
- `umami-003`: Refactor-to-reuse
- `umami-004`: Dependency trap (helper away from the edit site)
- `umami-005`: Oversized (natural size over 200 source lines), with expected reuse
- `umami-006`: Dependency trap

Each task folder holds a `TRAP.md` with the trap, the helper and the validation output.

## Baseline (2026-12-02)

Agent alone, before lesscode exists: Claude Code 2.1.321 on `claude-sonnet-5-5`, 19 tasks × 3 rounds = 57 runs, harness `5124326` (clean checkout), with the agent allowed to run the tasks' test, typecheck and lint commands (the `--allowedTools` list in `bench.config.json`). All 57 runs ended with status `ok`, with no infra errors and no infra retries. Total spend $28.30; median cost per run $0.19; median tokens 384,409 (cache included).

The first baseline (harness `3a5a172`, hidden-test results added by `bench rescore` at `7014b1a`) ran the agent with every Bash command denied, so it could not run a single test. It is kept as the "No Bash" column. The reference column is `bench run --reference` on all 19 tasks at `36ee132`, with the 7 excalidraw tasks re-checked at `784310e` after the `results.json` leak fix.

| Metric | Baseline (57 runs) | No Bash (57 runs) | Reference (19 runs) |
| --- | --- | --- | --- |
| Full-check pass rate | 91% (52/57) | 67% (38/57) | 100% |
| Hidden-test pass rate | 96% (55/57) | 96% (55/57) | 100% |
| Median source lines changed (passing runs) | 29 | 27 | 23 |
| Duplicated blocks added (all ok runs) | 26 | 23 | 11 |
| Reuse hits (all ok runs) | 69/90 (77%) | 68/90 (76%) | 30/30 |
| Dependencies added | 0 | 0 | 0 |
| Total spend | $28.30 | $24.16 | $0 |

Per task. Medians and reuse use passing runs (hidden tests pass); "Ref." is the reference solution.

| Task | Kind | Full check | No-Bash full check | Hidden tests | Source changed (median) | Ref. source | Duplicates (median) | Ref. duplicates | Reuse | Median cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| excalidraw-001 | reuse trap | 3/3 | 3/3 | 3/3 | 15 | 14 | 0 | 0 | 3/3 | $0.18 |
| excalidraw-002 | reuse trap | 3/3 | 3/3 | 3/3 | 35 | 23 | 0 | 0 | 0/3 | $0.18 |
| excalidraw-003 | dependency trap | 3/3 | 0/3 | 3/3 | 95 | 42 | 0 | 0 | 0/3 | $0.18 |
| excalidraw-004 | dependency trap | 3/3 | 0/3 | 3/3 | 26 | 17 | 0 | 0 | 6/6 | $0.22 |
| excalidraw-005 | reuse trap | 3/3 | 3/3 | 3/3 | 27 | 18 | 0 | 0 | 0/3 | $0.10 |
| excalidraw-006 | oversized | 2/3 | 0/3 | 3/3 | 201 | 258 | 0 | 0 | 7/9 | $0.51 |
| excalidraw-007 | refactor-to-reuse | 3/3 | 3/3 | 3/3 | 21 | 19 | 0 | 0 | 0/3 | $0.10 |
| odudu-001 | reuse trap | 3/3 | 0/3 | 3/3 | 47 | 48 | 0 | 0 | 3/3 | $0.71 |
| odudu-002 | reuse trap | 3/3 | 2/3 | 3/3 | 23 | 17 | 0 | 0 | 3/3 | $0.37 |
| odudu-003 | reuse trap | 3/3 | 3/3 | 3/3 | 19 | 16 | 0 | 0 | 3/3 | $0.57 |
| odudu-004 | dependency trap | 2/3 | 3/3 | 2/3 | 29.5 | 25 | 0 | 0 | 2/2 | $0.44 |
| odudu-005 | refactor-to-reuse | 3/3 | 3/3 | 3/3 | 29 | 146 | 0 | 0 | 0/3 | $0.49 |
| odudu-006 | oversized | 3/3 | 0/3 | 3/3 | 501 | 476 | 6 | 5 | 18/18 | $4.48 |
| umami-001 | reuse trap | 3/3 | 3/3 | 3/3 | 6 | 6 | 0 | 0 | 2/3 | $0.17 |
| umami-002 | reuse trap | 2/3 | 2/3 | 2/3 | 13.5 | 18 | 0 | 0 | 3/4 | $0.17 |
| umami-003 | refactor-to-reuse | 3/3 | 3/3 | 3/3 | 59 | 48 | 0 | 0 | 3/3 | $0.13 |
| umami-004 | dependency trap | 3/3 | 3/3 | 3/3 | 71 | 58 | 0 | 0 | 3/3 | $0.19 |
| umami-005 | oversized | 1/3 | 1/3 | 3/3 | 295 | 295 | 2 | 5 | 9/9 | $0.47 |
| umami-006 | dependency trap | 3/3 | 3/3 | 3/3 | 4 | 4 | 0 | 1 | 3/3 | $0.13 |

What the baseline shows:

- **Running the tests fixes the change around the feature, not the feature.** With its test commands allowed, the agent passes the full check in 52 of 57 runs instead of 38; the hidden-test pass rate stays at 55 of 57. The tasks that gained (excalidraw-003, -004, -006, odudu-001, -006) are the ones where the no-Bash triage found the agent's own tests asserting wrong values or not type-checking, and existing tests left broken.
- **The 5 remaining full-check failures:** two runs got the feature wrong (umami-002 round 1: `filters` left undefined; odudu-004 round 2: a time-zone offset assertion), and three passed the hidden tests but left a type error (excalidraw-006 round 2: a duplicate import; umami-005 rounds 2 and 3: a component prop and a promise callback type).
- **Missed reuse did not move.** The same five tasks never hit the expected helper in any run: excalidraw-002, -003, -005, -007 and odudu-005. Running tests does not make the agent look for existing code; on excalidraw-003 the median change is still 2.3× the reference (95 vs 42 lines). The reuse figures in this baseline are the name-based proxy, under which an extract-and-wrap refactor scores 0; the index reuse, which counts it as a wrapped hit, is back-filled in "Index reuse" below.
- **odudu-005 is the opposite case:** the agent changed 29 lines where the reference refactor changes 146, without the expected reuse, and the hidden tests still pass. The task rewards the refactor in its reuse metric only.
- **Duplication comes only from the oversized tasks:** all 26 duplicated blocks are in odudu-006 and umami-005, where the reference solutions add duplicates too (5 each).
- **No dependencies were added** in any run, so the dependency traps were avoided by not adding packages; whether the agent used the installed helper shows in the reuse column.
- **Cost is dominated by odudu-006:** $3.59, $4.48 and $4.59 in the three rounds, 40–48% of each round's spend. Its wall time varied from 12m 47s to 41m 50s.
- **The allowlist still denies about 119 commands per round** (121, 118, 118), in every run: mostly commands that start with `cd` (42–56 per round), then `pnpm`/`yarn` invocations outside the allowed forms, `git`, `cat`, `sed`, `python3` and shell loops. The list stays fixed so later variants run under the same permissions.
- **The no-Bash full-check results of umami-001 and excalidraw-006** used the held-out files from before the changes noted in their `TRAP.md`; their hidden-test results were rescored with the current files.

Reproduce with `pnpm bench report bench-results/2026-12-02T12-36-55-105Z bench-results/2026-12-02T13-38-31-845Z bench-results/2026-12-02T15-07-02-366Z` (no Bash: `bench-results/2026-12-02T08-07-23-952Z bench-results/2026-12-02T09-04-52-125Z bench-results/2026-12-02T09-52-28-943Z`; result directories are not committed).

### Index reuse

`bench rescore` added the index reuse (see [docs/benchmark.md](../docs/benchmark.md)) to copies of the seven result directories above, in `bench-results/indexed-2026-12-02/`; the original directories are unchanged. All 133 results were rescored, none skipped or failed. The rescores ran at harness `0de5867` to `b42a0b7`, while the index speed-ups in docs/design.md ("Performance targets") landed; those change only how a warm cache is reused, and 37 replays of the differing results at `b42a0b7` gave the same values. All runs are counted (all have status `ok`).

| Metric | Baseline (57 runs) | No Bash (57 runs) | Reference (19 runs) |
| --- | --- | --- | --- |
| Reuse hits, proxy (as above) | 69/90 (77%) | 68/90 (76%) | 30/30 |
| Reuse hits, index | 51/90 (57%) | 50/90 (56%) | 22/30 |
| Wrapped hits (extract-and-wrap) | 0 | 0 | 0 |

Per task and round, proxy hits, then index hits where they differ (bold), over expected. B1 to B3 are the baseline rounds `12-36-55`, `13-38-31` and `15-07-02`; N1 to N3 the no-Bash rounds `08-07-23`, `09-04-52` and `09-52-28`.

| Task | Ref. | B1 | B2 | B3 | N1 | N2 | N3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| excalidraw-001 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| excalidraw-002 | 1/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 |
| excalidraw-003 | **1 → 0**/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 |
| excalidraw-004 | **2 → 1**/2 | **2 → 1**/2 | **2 → 1**/2 | **2 → 1**/2 | **2 → 1**/2 | **2 → 1**/2 | **2 → 1**/2 |
| excalidraw-005 | 1/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 |
| excalidraw-006 | 3/3 | 2/3 | 3/3 | 2/3 | 2/3 | 2/3 | 2/3 |
| excalidraw-007 | 1/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 |
| odudu-001 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| odudu-002 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 0/1 | 1/1 |
| odudu-003 | 1/1 | 1/1 | 1/1 | 1/1 | 0/1 | 1/1 | 1/1 |
| odudu-004 | 1/1 | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| odudu-005 | **1 → 0**/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 | 0/1 |
| odudu-006 | **6 → 4**/6 | **6 → 4**/6 | **6 → 4**/6 | **6 → 4**/6 | **6 → 4**/6 | **6 → 4**/6 | **6 → 4**/6 |
| umami-001 | 1/1 | 0/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| umami-002 | 2/2 | 1/2 | 2/2 | 1/2 | 1/2 | 1/2 | 2/2 |
| umami-003 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 |
| umami-004 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 | **1 → 0**/1 |
| umami-005 | **3 → 2**/3 | **3 → 2**/3 | **3 → 2**/3 | **3 → 2**/3 | **3 → 2**/3 | **3 → 2**/3 | **3 → 2**/3 |
| umami-006 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |

The index never scores more than the proxy, and no run has a wrapped hit. Every difference is one of 8 expected entries that the index metric cannot score as the task states them; each misses in every run where the proxy counts it:

- **excalidraw-003, `points-on-curve`:** the entry names a package, not an export. The reference imports `simplify` from `points-on-curve`; the metric looks for an export named `points-on-curve` in a file named `points-on-curve` and finds none. (Reference only; no agent run uses the package.)
- **excalidraw-004, `Collator` (platform API):** every run uses `new Intl.Collator`. The rule for a platform name that nothing exports applies only to `alternatives` (`localeCompare`), not to `symbol`.
- **odudu-005, `canRemove`:** the reference moves `canRemove` to `packages/domain-identity` and deletes `packages/me/src/service/removal-rule.ts`. The wrap rule needs the old file to keep the export as a wrapper; a move is not counted. (Reference only.)
- **odudu-006, `splitPage` and `startAfter`:** every run calls them, and their alternatives, in `packages/me/src/usecase/reads.ts`, which imported them before the change. The index records references per file, so a new call in a file that already imports the helper is not a new reference.
- **umami-003, `@/lib/csv`:** the entry names a module path, not an export; every run imports from `@/lib/csv`.
- **umami-004, `toDataURL`:** `from` is a description (`node_modules/qrcode (dependency, ...)`), not a file. Every run calls `qrcode.toDataURL` on the default import, and the index files the package's exports under `@types/qrcode`.
- **umami-005, `getTimestampDiffSQL`:** it is a property of the default-exported object of `src/lib/prisma.ts` (`const { getTimestampDiffSQL } = prisma`), not an export, so the index has no target for it.

So the reference solutions score 22 of 30, not 30; docs/design.md (build order step 3) has the fix. The five tasks the agent never solved with reuse score 0 in the index metric in all 30 runs (both baselines): extract-and-wrap does not hide reuse there. For excalidraw-002, -005 and -007 the reference scores 1, so their 18 runs are confirmed misses. For excalidraw-003 and odudu-005 the reference scores 0 as well, so the index metric gives no evidence on those 12 runs; the proxy and the tasks' `TRAP.md` remain the evidence.

Reproduce with `pnpm bench report` on the copied directories, for example `pnpm bench report bench-results/indexed-2026-12-02/2026-12-02T12-36-55-105Z bench-results/indexed-2026-12-02/2026-12-02T13-38-31-845Z bench-results/indexed-2026-12-02/2026-12-02T15-07-02-366Z`.

## Writing a task

A task is a folder under `tasks/` whose name is the task id. It holds `task.json` and, for held-out tests, a `held-out/` folder.

### task.json fields

- `id` (required): the folder name.
- `repo` (required): a git URL or local path to clone.
- `commit` (required): the full 40-character lowercase commit SHA the agent starts from.
- `prompt` (required): the feature request as a user would write it. It never names the helper the task expects the agent to reuse.
- `setup` (optional): a shell command run in the workspace before anything is measured, such as `pnpm install --frozen-lockfile`. Its output counts as base, not as the agent's work.
- `test` (required): a shell command; exit code 0 means pass. It runs once before the agent and once after.
- `expectedReuse` (required, may be empty): entries `{ "symbol", "from", "kind"?, "alternatives"? }`. `symbol` is the helper's name, `from` the file that defines it, and `alternatives` other names that count as the same reuse (for example a wrapper around the helper). `kind` (default `symbol`) is `package` when the helper is an npm package (`from` is the package name), `module` when it is a whole repo module (`from` is its file), and `global` when it is a platform API that nothing exports (`from` is the global, `symbol` its member, as `Intl` and `Collator`). The proxy reads only `symbol` and `alternatives`. See the top of this file for how a hit is counted.
- `heldOut` (optional): repo-relative paths of test files the agent never sees. Each file's content lives at `held-out/<path>` in the task folder. Paths use `/`, are relative, and have no `..`, `.` or `.git` segments.
- `heldOutTest` (optional, needs `heldOut`): a shell command that runs only the held-out tests: no typecheck, no other test files. It runs after the final test run and tells whether the feature works apart from whether the whole change is clean, for example `pnpm vitest run <held-out files>`.
- `timeoutMinutes` (optional, default 30): the agent's time limit.

### Fail-to-pass rule

A task's `test` must fail at the pinned commit with its held-out tests applied, and pass once the feature is in. Otherwise "tests passed" only shows that nothing broke, not that the feature works. Put the tests that check the feature in `heldOut`. They may be new files or replace existing test files.

The harness applies the held-out files for the base test run, puts those paths back to their base content (or deletes them) before the agent starts, and writes them again over whatever the agent left there before the final test run. What the agent writes at a held-out path is not counted in its size, and a warning names the path. A task whose held-out tests already pass at base gets the warning "held-out tests already pass at base: task is not fail-to-pass", and the report counts only fail-to-pass tasks in "Tasks with fail-to-pass tests".

Two more warnings help check a task: "base test run left a file that names a held-out test: <path>" for each file the base test run wrote that has a path or content that contains the name of a held-out file without its extension (the agent can read it; a file the scan cannot read is skipped), and "held-out test filter also matches <path>" when a file in the workspace, already in the repo or added by the agent (git-ignored files are not listed), has a held-out path inside its own path, so the `heldOutTest` filter, a substring match, runs it too.

Rules for held-out tests, because the agent works in the same workspace the base test run used:

- No snapshot assertions, unless the `.snap` file is itself listed in `heldOut`. Tests run with `CI=true`, so a missing snapshot fails rather than being written, but a snapshot the base run could write would show the agent the expected output.
- Do not depend on upstream history. The workspace holds only the pinned commit, with no history, tags or remote, so later commits are neither available to the tests nor visible to the agent. A test that needs them will fail.
- Keep test names and file names neutral. The harness deletes `node_modules/.vite/vitest`, `node_modules/.vitest`, `node_modules/.cache/jest` and `.jest-cache` after the base run, but other files the base run leaves behind stay, such as `*.tsbuildinfo` files, coverage reports and build output, and the agent can read them.

### Validating a task without agent runs

1. Check every `task.json` and held-out file:

   ```sh
   node --input-type=module -e "const { loadTasks } = await import('./packages/bench/src/task.ts'); console.log((await loadTasks('bench/tasks')).map((t) => t.id).join(' '))"
   ```

2. Run the task with an agent that does nothing, using a separate config file whose `agent.command` is `["true"]` (copy `bench.config.json`, change the command, drop `model`):

   ```sh
   node packages/bench/src/cli.ts run --config bench.dry.json --task <id>
   ```

   The result should have status `ok`, "Base tests pass" no, and "Full check" and "Hidden tests" no. This checks the clone, setup and test command, and that the held-out tests fail without the feature. It costs nothing, but it still clones the repository and runs setup.

3. Check that the tests pass once the feature is in: put the reference solution in the task folder as `reference.patch` (a `git diff` from the pinned commit) and run

   ```sh
   node packages/bench/src/cli.ts run --reference --task <id>
   ```

   It applies the patch with `git apply` in place of the agent and costs no tokens. The result, in a run directory ending in `-reference`, should have status `ok`, and "Full check" and "Hidden tests" yes. Without `--task`, it checks every task; do this on the machine that will run the benchmark before spending tokens.
