<h1 align="center">lesscode</h1>

<p align="center">
  <strong>Make AI coding agents reuse code instead of writing more of it.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Node 24 or later" src="https://img.shields.io/badge/node-%E2%89%A524-339933?logo=node.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white">
  <img alt="pnpm 12" src="https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white">
  <img alt="Status: pre-alpha" src="https://img.shields.io/badge/status-pre--alpha-orange">
</p>

---

AI coding agents write more code than a task needs. They duplicate helpers that already exist, add packages the platform already covers, and open pull requests too large to review. Instructions in `CLAUDE.md` or `AGENTS.md` help only some of the time.

lesscode is built to enforce the rules deterministically instead of asking nicely: find the code you already have, block a new export when an equivalent exists, keep changes small, and check every new dependency.

- **Agent-agnostic:** one engine behind an MCP server, agent hooks and a CI gate.
- **Local-first:** runs on your machine, with no hosted service.
- **TypeScript and React first.**
- **Measured:** every feature is checked against a benchmark of real tasks before it ships.

> [!NOTE]
> lesscode is in early development. The benchmark, the symbol index and the MCP reuse search are done. Nothing is published to npm yet.

## How it works

```text
agent edits code
  ├─ MCP server     find_existing_code, check_npm_package   (the agent asks)
  ├─ agent hooks    block a new export that duplicates one   (enforced in the loop)
  └─ CI gate        size, duplication and dependency checks  (backstop for every agent and human)
```

All three read the same symbol index of your repository, built with the TypeScript compiler API and updated incrementally. The MCP server is described in [packages/mcp/README.md](packages/mcp/README.md). The full design, with the evidence behind it, is in [docs/design.md](docs/design.md).

## Baseline: what agents do today

The benchmark runs Claude Code on 19 real feature tasks from three open-source TypeScript repositories, three times each, and checks the result with tests the agent never sees.

| | Agent alone (Claude Sonnet 5.5) |
| --- | --- |
| Feature works (hidden tests pass) | 96% of runs |
| Change ready to merge (all tests and typecheck pass) | 91% of runs |
| Expected existing helper reused | 77% (69 of 90) |
| Expected existing helper reused (symbol index) | 77% (69 of 90; the reference solutions score 30 of 30) |
| Tasks where the helper was never reused | 5 of 19 |

The agent usually gets the feature right. What it does not do is look for the code that already exists: on five tasks it rewrote an existing helper in every run, and running the tests did not change that. That gap is what lesscode is for. Full results and per-task numbers: [bench/README.md](bench/README.md#baseline-2026-12-02).

## Roadmap

| Step | What | Status |
| --- | --- | --- |
| 1 | Benchmark harness and baseline | ✅ Done |
| 2 | Symbol index, MCP reuse search, npm replacement lookup | ✅ Done |
| 3 | Claude Code hooks: block duplicate exports, reuse receipt | Planned |
| 4 | Size counter, CI gate, PR reuse report, dependency vetting | Planned |
| 5 | Stacked pull requests on plain git branches | Planned |
| 6 | ESLint plugin | Planned |
| 7 | Codex, Copilot and Gemini adapters | Planned |

## Running the benchmark

**You need:** Node 24 or later, pnpm 12, Yarn 1 (or `corepack enable`), a logged-in `claude` CLI (runs are billed to that login), Docker for the tasks that start Postgres, network access, and about 2 GB of disk per large workspace.

```sh
pnpm install
pnpm bench run --reference          # free: checks every task with its reference solution
pnpm bench run --task umami-001     # one task with the agent (costs tokens)
pnpm bench report bench-results/<run-dir>
```

| Command | What it does | Cost |
| --- | --- | --- |
| `pnpm bench run` | Runs every task (or `--task <id>`) with the agent and writes results to `bench-results/` | about $9–10 per round of 19 tasks |
| `pnpm bench run --reference` | Applies each task's reference solution instead of the agent | free |
| `pnpm bench rescore <run-dir>` | Adds the hidden-test result and the index reuse to older runs by replaying their saved patch; `--recompute-index` recomputes the index reuse after its rules change | free (no tokens; reruns the task's setup, up to twice) |
| `pnpm bench recall` | Checks whether `searchSymbols` shows each task's expected helper in its top 10 for the task prompt and for its keywords; `--task <id>` limits it to one task | free (no tokens; checks out and sets up every task) |
| `pnpm bench recall --declarations` | Checks whether the name or signature of each new function in the saved runs of the missed tasks would have shown the helper | free (no tokens; sets up the missed tasks) |
| `pnpm bench report <run-dir>…` | Markdown report per run, per task and per variant | free |

The baseline cost $28.30 for 57 runs (median $0.19 per run). One large task, odudu-006, accounts for 40–48% of each round.

- [docs/benchmark.md](docs/benchmark.md): every command option, metric and isolation rule.
- [bench/README.md](bench/README.md): the tasks, the baseline results and how to write a task.

### Task sources

The tasks are pinned commits of public repositories, cloned fresh for every run:

| Repository | Tasks | Why it is in the set |
| --- | --- | --- |
| [excalidraw/excalidraw](https://github.com/excalidraw/excalidraw) | 7 | React app with a large shared utility layer |
| [umami-software/umami](https://github.com/umami-software/umami) | 6 | Next.js app with Prisma and ClickHouse queries |
| [wizzywit/odudu](https://github.com/wizzywit/odudu) | 6 | pnpm/turbo monorepo of about 6,000 TypeScript files, the size target for the index |

lesscode does not depend on any of them; they are test material only.

## Repository layout

```text
packages/
├── core/     size counter, e18e replacement lookup, symbol index
├── mcp/      MCP server: find_existing_code, check_npm_package
└── bench/    benchmark harness: workspace, agent, metrics, rescore, report, CLI
bench/tasks/  19 fail-to-pass tasks with held-out tests and reference solutions
docs/         design and benchmark reference
```

## Development

```sh
pnpm test        # vitest
pnpm typecheck   # tsc for every package
```

Changes go through pull requests. The code is TypeScript with erasable syntax only, so it runs directly on Node 24 without a build step.

## License

[Apache-2.0](LICENSE)
