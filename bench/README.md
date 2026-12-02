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
