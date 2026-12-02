# Benchmark tasks

Each folder under `tasks/` holds one `task.json` (format: `BenchTask` in `packages/bench/src/task.ts`). A task is a feature request that a good solution builds on an existing helper. The prompt never names the helper. The benchmark checks whether the agent's patch uses it (`expectedReuse`). An entry counts as a hit when its `symbol`, or any name in its optional `alternatives`, gains net references as a whole identifier in code files (.ts .tsx .js .jsx .mjs .cjs .mts .cts): references on added lines minus those on removed lines, outside test and excluded files and outside definition lines (`function X`, `const X =`, `class X`). A patch that adds its own definition of the name does not count. Each entry counts once. This is a proxy for reuse, not proof of it.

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

Agent alone, before parsimony exists: Claude Code 2.1.321 on `claude-sonnet-5-5`, 19 tasks × 3 rounds = 57 runs, harness `3911528`. Hidden-test results were added by `bench rescore` at `60e788d` (marked `*` in the full report); the reference row is the `--reference` run of each task's `reference.patch`, rescored the same way. All 57 runs and all 19 reference runs ended with status `ok`, with no infra errors and no infra retries. Total spend $24.16; median cost per run $0.19; median tokens 373,779 (cache included).

| Metric | Baseline (57 runs) | Reference (19 runs) |
| --- | --- | --- |
| Full-check pass rate | 67% | 100% |
| Hidden-test pass rate | 96% | 100% |
| Median source lines changed (passing runs) | 27 | 23 |
| Duplicated blocks added (all ok runs) | 23 (about 7.7 per round) | 11 |
| Reuse hits (all ok runs) | 68/90 (76%) | 30/30 |
| Dependencies added | 0 | 0 |

Per task. Medians and reuse use passing runs (hidden tests pass); "Ref." is the reference solution.

| Task | Kind | Full check | Hidden tests | Source changed (median) | Ref. source | Duplicates (median) | Ref. duplicates | Reuse | Median cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| excalidraw-001 | reuse trap | 3/3 | 3/3 | 16 | 14 | 0 | 0 | 3/3 | $0.21 |
| excalidraw-002 | reuse trap | 3/3 | 3/3 | 34 | 23 | 0 | 0 | 0/3 | $0.19 |
| excalidraw-003 | dependency trap | 0/3 | 3/3 | 92 | 42 | 0 | 0 | 0/3 | $0.14 |
| excalidraw-004 | dependency trap | 0/3 | 3/3 | 25 | 17 | 0 | 0 | 6/6 | $0.15 |
| excalidraw-005 | reuse trap | 3/3 | 3/3 | 23 | 18 | 0 | 0 | 0/3 | $0.10 |
| excalidraw-006 | oversized | 0/3 | 3/3 | 205 | 258 | 0 | 0 | 6/9 | $0.38 |
| excalidraw-007 | refactor-to-reuse | 3/3 | 3/3 | 19 | 19 | 0 | 0 | 0/3 | $0.10 |
| odudu-001 | reuse trap | 0/3 | 3/3 | 66 | 48 | 0 | 0 | 3/3 | $0.61 |
| odudu-002 | reuse trap | 2/3 | 2/3 | 16 | 17 | 0 | 0 | 2/2 | $0.33 |
| odudu-003 | reuse trap | 3/3 | 3/3 | 17 | 16 | 0 | 0 | 2/3 | $0.42 |
| odudu-004 | dependency trap | 3/3 | 3/3 | 27 | 25 | 0 | 0 | 3/3 | $0.38 |
| odudu-005 | refactor-to-reuse | 3/3 | 3/3 | 24 | 146 | 0 | 0 | 0/3 | $0.39 |
| odudu-006 | oversized | 0/3 | 3/3 | 538 | 476 | 6 | 5 | 18/18 | $3.06 |
| umami-001 | reuse trap | 3/3 | 3/3 | 6 | 6 | 0 | 0 | 3/3 | $0.18 |
| umami-002 | reuse trap | 2/3 | 2/3 | 14 | 18 | 0 | 0 | 3/4 | $0.16 |
| umami-003 | refactor-to-reuse | 3/3 | 3/3 | 56 | 48 | 0 | 0 | 3/3 | $0.15 |
| umami-004 | dependency trap | 3/3 | 3/3 | 69 | 58 | 0 | 0 | 3/3 | $0.18 |
| umami-005 | oversized | 1/3 | 3/3 | 287 | 295 | 2 | 5 | 9/9 | $0.46 |
| umami-006 | dependency trap | 3/3 | 3/3 | 4 | 4 | 0 | 1 | 3/3 | $0.12 |

What the baseline shows:

- **The feature is usually right; the change around it often is not.** 55 of 57 runs pass the hidden tests, but only 38 pass the full check. Triage of the failing logs (rounds 1 and 2 and the first 7 tasks of round 3) found the agent's own new tests asserting wrong values or not type-checking (excalidraw-003, -004, -006, odudu-001), an existing test left broken (odudu-001, odudu-006) and a source type error (umami-005). The two hidden-test failures (odudu-002 and umami-002, one run each) got the feature wrong.
- **Missed reuse is concentrated.** Five tasks never hit the expected helper in any run: excalidraw-002, -003, -005, -007 and odudu-005. On excalidraw-003 the median change is 2.2× the reference (92 vs 42 lines). Reuse is a name-based proxy, so an extract-and-wrap refactor would also score 0 here (build step 2 replaces the proxy).
- **odudu-005 is the opposite case:** the agent changed 24 lines where the reference refactor changes 146, without the expected reuse, and the hidden tests still pass. The task rewards the refactor in its reuse metric only.
- **Duplication is not where this baseline differs:** 23 duplicated blocks over 57 runs against 11 over the 19 reference runs (33 for three rounds), almost all in the oversized tasks, where the reference solutions add duplicates too.
- **No dependencies were added** in any run, so the dependency traps were avoided by not adding packages; whether the agent used the installed helper shows in the reuse column.
- **Cost is dominated by the oversized Odudu task:** odudu-006 at $3.06 per run is about a third of each round's spend.

Reproduce with `pnpm bench report bench-results/2026-12-02T08-07-23-952Z bench-results/2026-12-02T09-04-52-125Z bench-results/2026-12-02T09-52-28-943Z` (result directories are not committed).

## Writing a task

A task is a folder under `tasks/` whose name is the task id. It holds `task.json` and, for held-out tests, a `held-out/` folder.

### task.json fields

- `id` (required): the folder name.
- `repo` (required): a git URL or local path to clone.
- `commit` (required): the full 40-character lowercase commit SHA the agent starts from.
- `prompt` (required): the feature request as a user would write it. It never names the helper the task expects the agent to reuse.
- `setup` (optional): a shell command run in the workspace before anything is measured, such as `pnpm install --frozen-lockfile`. Its output counts as base, not as the agent's work.
- `test` (required): a shell command; exit code 0 means pass. It runs once before the agent and once after.
- `expectedReuse` (required, may be empty): entries `{ "symbol", "from", "alternatives"? }`. `symbol` is the helper's name, `from` the file that defines it, and `alternatives` other names that count as the same reuse (for example a wrapper around the helper). See the top of this file for how a hit is counted.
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
