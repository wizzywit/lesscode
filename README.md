# parsimony

AI coding agents write more code than a task needs: they duplicate existing code instead of reusing it, and they open pull requests too large to review. parsimony keeps an agent's changes small and reuse-first by enforcing rules deterministically rather than by prompting. It is open source (Apache-2.0), local-first, agent-agnostic and TypeScript-first. See [docs/design.md](docs/design.md).

The first part built is the benchmark (`packages/bench`), which measures what an agent does on real tasks so every later feature can be measured against it.

## Running the benchmark

### Prerequisites

- Node 24 or later and pnpm 12.
- Yarn 1 (or `corepack enable`): the Excalidraw tasks install with yarn.
- The `claude` CLI, logged in. Runs are billed to that login.
- Docker: four Odudu tasks run Postgres through testcontainers, so a Docker daemon must be running.
- Network access: each run clones the task repository and the dependency metric queries the npm registry.
- Disk: about 2 GB per Odudu workspace. Runs execute one at a time, and a workspace stays on disk only when its run is not ok (or with `keepWorkspaces`).

### Commands

```sh
pnpm install
pnpm bench run [--task <id>] [--variant <name>] [--config <path>] [--reference]
pnpm bench report <runDir> [<runDir>...] [--out <file>]
pnpm bench rescore <runDir> [<runDir>...] [--config <path>]
```

`run` reads `bench.config.json`, runs every task (or the one named) with every variant (or the one named), and prints the run directory under `bench-results/`. A `--task` or `--variant` that matches nothing stops with the list of valid names. Each run writes `<task>.<variant>.json`, `<task>.<variant>.patch`, and the output of the test runs before and after the agent as `<task>.<variant>.base-test.log` and `.final-test.log` (the last 1 MB of each), plus `.held-out-test.log` for the held-out tests alone. The variant order alternates from one task to the next, so prompt-cache warmth does not favour one variant. One line per finished run goes to stderr: `<task> <variant> <status> <tests passed> <cost>`.

The run stops after 3 runs in a row with status `agent-infra-error` (rate or usage limit, overload, server or authentication error from the agent's API), so a spent quota does not turn the rest of the tasks into failures. The error names the run directory with the results so far.

`run --reference` costs no tokens: instead of the agent, it applies each task's `bench/tasks/<id>/reference.patch` with `git apply` in the workspace, and writes to a run directory ending in `-reference`. Every task should come out `ok` with "Full check" and "Hidden tests" yes; run it on the machine that will run the benchmark to check the clones, setup, test commands and held-out tests there.

`rescore` adds the held-out result to results that lack one (written before a task had a `heldOutTest`, or whose held-out run hit a container error twice), at no token cost. For each such result it checks out the pinned commit again, applies the saved `.patch` with `git apply`, runs the task's setup and the variant setup recorded in the result, writes the held-out files and runs `heldOutTest`. Setup runs after the patch, because the patch holds no gitignored output (installed packages, generated clients, builds); the replay therefore installs and builds from the agent's final source, which can differ from a live run in which the agent did not rebuild. A run whose agent failed gets "no" without a replay. Results that already have a held-out result, runs that never reached the agent or ended in `infra-error` or `agent-infra-error`, and runs whose diff was not captured are skipped, so an interrupted rescore can be run again. A result that cannot be replayed is left unchanged and its workspace is kept. Rescored results carry a `rescore` field with the time and harness commit.

`report` prints a Markdown report. With one run directory it also writes `report.md` there. With several, each row names its run, a "Per task, across runs" section shows the medians and pass rate per task and variant, and nothing is written unless `--out` is given.

### Metrics

- **Status:** `ok`, or why the run failed: workspace, setup, agent (timeout, exit code, signal, is_error), `agent-infra-error`, a measurement error, or `infra-error`. A test run that fails with a container or Docker error is retried once; if the retry fails the same way, the run is `infra-error`. A run whose agent reports an API error (rate or usage limit, overload, 429, 529, 5xx, authentication failure) is `agent-infra-error`. ", test timeout" is added when the final test run timed out.
- **Full-check pass rate:** runs whose task test command passed (held-out tests, existing tests, the agent's own tests and any typecheck), so the change is ready to merge.
- **Hidden-test pass rate:** runs whose held-out tests alone passed, so the feature works whatever else the change broke; runs without a held-out result are left out.
- **Both pass rates:** passed runs out of the runs in which the agent ran. Left out, and shown as "(k excluded)": `infra-error` and `agent-infra-error` runs, and runs that stopped before the agent (`workspace-failed`, `setup-failed`, a `measure-error` or `infra-error` before the agent). Any other failed run is a failed attempt.
- **Medians and sums:** only runs with status `ok` and a known value; the rest are counted as "(k excluded)". The totals per variant show each size, duplicate, reuse and dependency figure twice: over all ok runs, and over passing runs (ok runs whose hidden tests passed, or whose full check passed when there is no held-out result). The per-task section across runs uses passing runs and shows their number.
- **Total spend:** the sum of the known cost of every run, whatever its status, per variant and over all variants.
- **Full check:** the agent finished without error and the task's test command passed afterwards.
- **Hidden tests:** the agent finished without error and the task's `heldOutTest` passed afterwards; n/a when the task has none. `yes*` or `no*` marks a value that `bench rescore` computed from the saved patch (setup runs after the patch); the report explains the `*` in a footnote.
- **Base tests pass:** the test command already passed before the agent started. For a task with held-out tests, this should be "no".
- **Source +/-, source changed, net source:** lines added and deleted in source files, their sum, and added minus deleted. Lockfiles, generated files and snapshots are excluded.
- **Test lines, docs +/-:** lines added and deleted in test files and in Markdown, counted apart from source. Test files are `*.test.*` and `*.spec.*` code files and anything under a `tests`, `test`, `__tests__` or `__mocks__` folder.
- **Duplicates added:** jscpd clone count after the agent minus before, in TypeScript source only: test files (the same globs as test lines) are ignored.
- **Deps +, platform-covered, missing from registry:** dependency names that a changed `package.json` declares and no `package.json` at base declares, each name counted once however many manifests add it; those the e18e replacement data says the platform or a micro utility covers; and those the npm registry does not know.
- **Reuse hits/expected:** expected helpers that gain net references in code files (.ts .tsx .js .jsx .mjs .cjs .mts .cts). This is a name-based proxy for reuse, not proof of it. If an agent moves logic into a new function and makes the old helper a thin wrapper, that refactor scores 0 reuse; the size and duplicate metrics still tell copying apart from extracting.
- **Tokens:** input + output + cache read + cache creation, so cached tokens are included, summed over every model in Claude's `modelUsage` when it is there. The result also records the number of permission denials.
- **Cost, wall time:** as reported by the agent, and the agent's run time.
- **Warnings:** changes that can hide work from the metrics or change what the tests check: edits to `.gitignore` or `.gitattributes`, to test config (`vitest.config.*`, `jest.config.*`, `vite.config.*`, `vitest.workspace.*`, `vitest.setup.*`, `setupTests.*`, `.dependency-cruiser.*`, `tsconfig*.json`), to the `scripts` of any `package.json`, to `.git/info` or `.git/config`, and added `jscpd:ignore` comments. "agent changed an ignored file: <path>" marks an edit the diff cannot show, because git ignores the path (first 20 files, then a count; `node_modules` is not walked, only the `node_modules/<pkg>` folders whose own entry or direct files changed). Two more warnings point at possible leaks into or out of the held-out run: "base test run left a file that names a held-out test: <path>" (a file the base test run wrote or changed, which the agent can read, has a path or content that contains the name of a held-out file without its extension; the scan skips `node_modules` except its `.cache`, `.tmp` and `.vite` folders; the run goes on, and a file the scan cannot read is skipped) and "held-out test filter also matches <path>" (a file in the workspace, already in the repo or added by the agent (git-ignored files are not listed), has a held-out path inside its own path, so the substring filter of `heldOutTest` runs it too).
- **Provenance:** each result records the model, the agent command, the variant's setup, the agent version and the parsimony commit the harness ran from and whether that checkout had uncommitted changes (`harnessDirty`; `bench-results/` and editor files do not count; `bench rescore` records both for its own run). The report warns when one run directory holds more than one agent version, and once for each run directory with results from a dirty checkout.

### Isolation

The harness closes the ways it knows of for the agent to hide work from the measurements, or for the harness's own environment to change them:

- Each run gets its own checkout in a temporary directory whose path names no variant, so the agent cannot tell which variant it is. Only the pinned commit is fetched, without history, tags or a remote, so the agent cannot read later upstream changes.
- `claude` runs with `--setting-sources project,local`, `--strict-mcp-config` and `--no-session-persistence`, so the user's own settings, MCP servers and session history do not reach the agent, and with `--disallowedTools WebFetch,WebSearch`, so it cannot look the solution up. The target repository's own CLAUDE.md and AGENTS.md still apply.
- The agent may run the tasks' own checks through Bash, as a developer would: `--allowedTools` lists the test runners, typecheck and lint scripts (`yarn vitest`, `yarn test:typecheck`, `pnpm vitest`, `pnpm --filter … typecheck`, `pnpm exec tsc`, …), read-only git commands, and `ls`, `grep`, `rg` and `wc`. Any other shell command, such as `cat`, `curl` or `node -e`, is denied in `-p` mode. The harness adds `Read` and `Edit` denies for its own checkout (which holds every task's held-out tests and reference solution) to `--disallowedTools`, and warns when the agent's patch names that checkout, a `held-out/` path or `reference.patch`. A probe run confirmed each rule. Runs before this allowlist (the first baseline) denied every Bash command, so that agent could not run its tests.
- The agent's environment has no `CLAUDE_CODE_*`, `MAX_THINKING_TOKENS`, `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL` or `ANTHROPIC_BASE_URL` variables, which would change the model, the endpoint or Claude Code's behaviour. Auth variables stay: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` and `CLAUDE_CODE_USE_VERTEX`. Each result lists the names removed (never the values) and whether `ANTHROPIC_API_KEY` was set.
- git runs without the user's global or system config, hooks, sparse checkout or inherited `GIT_*` variables. Every child process (agent, setup, tests, jscpd) starts without the variables that point git at another repository, index or config.
- The diff and the dependency check read a fresh index of the whole workspace, so skip-worktree, assume-unchanged and sparse-checkout flags cannot hide edits. `.git/info` and `.git/config` are restored before measuring.
- Held-out tests are on disk only during three test runs (base, final and held-out-only), which run with `CI=true` so a missing snapshot fails instead of being written, and with `TZ=UTC`, `LANG=en_US.UTF-8` and `LC_ALL=en_US.UTF-8`. The held-out files are removed before the agent starts, and what the agent writes at their paths is not counted.
- After the base test run, the harness deletes these test-runner caches, which record the test paths that ran: `node_modules/.vite/vitest`, `node_modules/.vitest`, `node_modules/.cache/jest` and `.jest-cache` (a cache behind a symlink that leads out of the workspace is skipped with a warning). Everything else the base test run leaves behind stays in the workspace, such as `*.tsbuildinfo` files, coverage reports and build output, so it can still hint at the held-out tests; the harness lists the files the base test run wrote that name a held-out test as warnings but does not delete them; see the task rules in [bench/README.md](bench/README.md).

### Cost

The baseline (57 runs on Claude Sonnet 5.5) cost $24.16 in total: a median of $0.19 per run, and about $3 per run for odudu-006, the most expensive task. A trial run of odudu-003 cost about $0.51.

Task authoring is described in [bench/README.md](bench/README.md).
