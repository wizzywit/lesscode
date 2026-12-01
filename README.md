# parsimony

AI coding agents write more code than a task needs: they duplicate existing code instead of reusing it, and they open pull requests too large to review. parsimony keeps an agent's changes small and reuse-first by enforcing rules deterministically rather than by prompting. It is open source (Apache-2.0), local-first, agent-agnostic and TypeScript-first. See [docs/design.md](docs/design.md).

The first part built is the benchmark (`packages/bench`), which measures what an agent does on real tasks so every later feature can be measured against it.

## Running the benchmark

### Prerequisites

- Node 24 or later and pnpm 12.
- The `claude` CLI, logged in. Runs are billed to that login.
- Docker: four Odudu tasks run Postgres through testcontainers, so a Docker daemon must be running.
- Network access: each run clones the task repository and the dependency metric queries the npm registry.
- Disk: about 2 GB per Odudu workspace. Runs execute one at a time, and a workspace stays on disk only when its run is not ok (or with `keepWorkspaces`).

### Commands

```sh
pnpm install
pnpm bench run [--task <id>] [--variant <name>] [--config <path>]
pnpm bench report <runDir> [<runDir>...] [--out <file>]
```

`run` reads `bench.config.json`, runs every task (or the one named) with every variant (or the one named), and prints the run directory under `bench-results/`. Each run writes `<task>.<variant>.json` and `<task>.<variant>.patch` there.

`report` prints a Markdown report. With one run directory it also writes `report.md` there. With several, each row names its run, a "Per task, across runs" section shows the medians and pass rate per task and variant, and nothing is written unless `--out` is given.

### Metrics

- **Status:** `ok`, or why the run failed: workspace, setup, agent (timeout, exit code, signal, is_error), a measurement error, or `infra-error`. A test run that fails with a container or Docker error is retried once; if the retry fails the same way, the run is reported as `infra-error` and excluded from the pass rate, medians and sums.
- **Tests passed:** the agent finished without error and the task's test command passed afterwards.
- **Base tests pass:** the test command already passed before the agent started. For a task with held-out tests, this should be "no".
- **Source +/-, source changed, net source:** lines added and deleted in source files, their sum, and added minus deleted. Lockfiles, generated files and snapshots are excluded.
- **Test lines, docs +/-:** lines added and deleted in test files and in Markdown, counted apart from source.
- **Duplicates added:** jscpd clone count after the agent minus before.
- **Deps +, platform-covered, missing from registry:** dependencies added to any `package.json`, those the e18e replacement data says the platform or a micro utility covers, and those the npm registry does not know.
- **Reuse hits/expected:** expected helpers that gain net references in code files (.ts .tsx .js .jsx .mjs .cjs .mts .cts). This is a name-based proxy for reuse, not proof of it. If an agent moves logic into a new function and makes the old helper a thin wrapper, that refactor scores 0 reuse; the size and duplicate metrics still tell copying apart from extracting.
- **Tokens:** input + output + cache read + cache creation, so cached tokens are included.
- **Cost, wall time:** as reported by the agent, and the agent's run time.
- **Warnings:** changes that can hide work from the metrics or change what the tests check, such as edits to `.gitignore`, test config or `.git/info`.

### Isolation

The harness closes the ways it knows of for the agent to hide work from the measurements, or for the harness's own environment to change them:

- Each run gets its own checkout in a temporary directory whose path names no variant, so the agent cannot tell which variant it is. Only the pinned commit is fetched, without history, tags or a remote, so the agent cannot read later upstream changes.
- `claude` runs with `--setting-sources project,local`, `--strict-mcp-config` and `--no-session-persistence`, so the user's own settings, MCP servers and session history do not reach the agent. The target repository's own CLAUDE.md and AGENTS.md still apply.
- git runs without the user's global or system config, hooks, sparse checkout or inherited `GIT_*` variables. Every child process (agent, setup, tests, jscpd) starts without the variables that point git at another repository, index or config.
- The diff and the dependency check read a fresh index of the whole workspace, so skip-worktree, assume-unchanged and sparse-checkout flags cannot hide edits. `.git/info` is restored before measuring.
- Held-out tests are on disk only during the two test runs, which run with `CI=true` so a missing snapshot fails instead of being written. The held-out files are removed before the agent starts, and what the agent writes at their paths is not counted. Files the base test run leaves behind, such as caches, stay in the workspace, so they can still hint at the held-out tests; see the task rules in [bench/README.md](bench/README.md).

### Cost

A trial run of odudu-003 on Claude Sonnet 5.5 cost about $0.51.

Task authoring is described in [bench/README.md](bench/README.md).
