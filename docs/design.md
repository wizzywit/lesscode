# lesscode: design

Formerly the working name "parsimony". "lesscode" is free on npm and GitHub (checked 2026-12-02).

## Problem

AI coding agents write more code than a task needs. They duplicate existing code instead of reusing or generalizing it, and they open pull requests too large to review. Instructions in CLAUDE.md, AGENTS.md, or memory work only some of the time.

Evidence:

- GitClear 2026: duplicated blocks per million changed lines rose 81% from 2023; moved (refactored) code fell from 21% to 3.8% of changed lines. Vendor data, correlational. https://www.gitclear.com/write_only_mode_ai_research
- RECAP (arXiv 2608.13292): across 28 approaches on SWE-bench Verified, the median approach changes 122% more than the developer patch; minimality prompts "can hardly reduce" this. https://arxiv.org/abs/2608.13292
- Zhang et al. (arXiv 2409.20550): models prefer generating independent code over using existing functions. https://arxiv.org/html/2409.20550
- Google engineering practices: about 100 lines is a reasonable change; 1,000 is usually too large. https://google.github.io/eng-practices/review/developer/small-cls.html

Conclusion: the product enforces rules deterministically. It does not rely on prompting.

## Product

- Open source, Apache-2.0.
- Agent-agnostic; tested most thoroughly with Claude Code.
- TypeScript and React first.
- Local-first: no hosted service in version 1.
- Standalone pnpm monorepo with packages `core`, `cli`, `mcp`, `hooks`, `eslint-plugin`.

## Version 1 capabilities

### 1. Reuse first

When the agent introduces a new exported symbol (function, component, hook, class, type), the engine searches for existing equivalents in layers:

1. Symbol index built with the TypeScript compiler API: names, signatures, JSDoc, import graph. Cached on disk by file hash and updated incrementally. Known limit: a namespace import used only as a whole value (passed around, with no `ns.member` access) is not counted as a reference to any export, because the index cannot tell which member is reused.
2. Structural clone check, wrapping jscpd v5 (a Rust binary shipped on npm as per-platform optional dependencies; spawned as a process, since v5 has no in-process Node API). If the benchmark shows it misses renamed clones, evaluate dupehound or a normalization pass.
3. Local code-embedding model for semantic candidates.
4. LLM judge on the top few candidates only. Provider is configurable; the default is a small Claude model with the user's API key. Without a key, the judge is skipped and matches only warn.

Layers 1 and 2 run on every edit. Layers 3 and 4 run only for new exported symbols.

Outcome:

- **Strong match:** block the write until the agent reuses the candidate or writes a reuse receipt explaining why it cannot.
- **Weak match:** warn.
- **Private helpers and small edits:** never blocked.

Refactors that enable reuse (generalize X so the feature costs N lines instead of M) are proposed explicitly and land as their own first slice.

- **Interactive session:** the developer approves the refactor.
- **Autonomous run:** the refactor may proceed if it fits its own slice, stays under the cap, and passes the existing tests. It is flagged in the reuse report.

### 2. Small, self-contained PRs

Counted lines are additions plus deletions in non-generated source. Excluded: lockfiles, generated code, snapshots. Test files have their own cap.

| Cap | Default | Effect |
| --- | --- | --- |
| Soft | 100 lines | Warn; the agent must justify going over |
| Hard | 200 lines | Gate blocks |
| Tests | 300 lines | Separate cap |
| Pure deletion PR | relaxed | |

All caps are configurable.

Splitting happens at planning time:

- The agent writes a plan: an ordered stack of slices, each with a goal, expected files, estimated size, and reuse candidates.
- Order: refactor slices first, then the feature, then wiring.
- The plan lives under `.git/` (never committed), is rendered into each PR or MR description, and is deleted when the stack merges.
- Hooks warn on edits outside the current slice's files.
- At stop, hooks check the slice's actual size. A slice over the cap must be re-planned.

Stacks are plain git branches, each based on the previous one, with one PR or MR per branch via `gh` or `glab`. Adapters for `gh stack`, `glab stack`, and Graphite come later.

Each PR or MR description gets a generated **Reuse report**:

- new exported symbols;
- candidates considered and why each was rejected;
- refactors done to enable reuse.

### 3. Less slop and current APIs

- **Abstraction checks:** ESLint rules in `eslint-plugin-lesscode`. They flag single-use helpers, pass-through wrappers, options always set to one value, single-tiny-export files, and rethrow-only catch blocks. All rules are deterministic.
- **Deprecated APIs:** run typescript-eslint `no-deprecated` after each edit and feed the results back to the agent.
- **Current framework docs:** ensure the project's AGENTS.md points to bundled framework docs, for example `node_modules/next/dist/docs/` for Next.js 16.2 and later. Docs come from the framework itself, so the product does not build its own docs tool.

### 4. Dependencies: least code to own

Principle: the goal is the least code the project must own and maintain, not the fewest lines written. A dependency is code the project owns indirectly (bundle size, supply-chain risk, license, upgrades).

Search order before writing new code:

1. The repo (capability 1).
2. The platform: Node built-ins, Web APIs, and the framework in use. Native replacements come from the e18e module-replacements dataset (https://github.com/es-tooling/module-replacements, MIT).
3. Dependencies already installed.
4. A new npm package, only if it replaces more than about 50 lines (configurable) or covers a hard-to-get-right domain (dates and time zones, parsing, validation schemas, cryptography, accessibility primitives, protocol clients).

Vetting runs on every dependency an agent adds: `npm`/`pnpm`/`yarn add` through the shell, and edits to `dependencies` or `devDependencies` in `package.json`. Only newly added packages are vetted; auditing existing ones is a later `lesscode audit` command.

**Block**, with the reason and a suggested alternative, when the package:

- does not exist;
- is deprecated on npm;
- is listed as malicious in OSV;
- has a high or critical vulnerability in its latest version with no fixed version;
- is on the denylist (default denylist from e18e, with replacements);
- is within one or two characters of a package with far more downloads (typosquat);
- has a version younger than the minimum release age (3 days).

**Warn**, in the PR's Dependency report, when:

- there is no release in the last 12 months (OpenSSF Concise Guide);
- it has a single maintainer;
- the version is `0.x`;
- the OpenSSF Scorecard is below 5;
- weekly downloads are below 10,000;
- the license is copyleft (default policy allows MIT, Apache-2.0, BSD, ISC);
- it adds more than 20 kB gzipped to a client bundle (skipped for devDependencies).

All thresholds, the allowlist, the denylist, and the license policy are configurable.

Data sources, all free: npm registry (deprecation, last publish, maintainers, license, types), npm downloads API, deps.dev (advisories, licenses, OpenSSF Scorecard), OSV.dev (vulnerabilities and malicious packages), Bundlephobia (bundle size), e18e module-replacements. Results are cached for 24 hours in the user cache directory.

- **Offline or source unavailable:** the hook warns "could not verify" and allows the change. The CI gate re-checks with network access and fails if it still cannot verify.
- **Internal packages:** scopes and registries in `.npmrc`, plus configured trusted scopes, skip adoption checks but keep the license check.
- **Release age:** `lesscode init` enables the package manager's minimum release age at 3 days (pnpm `minimumReleaseAge`, npm `min-release-age`, Yarn `npmMinimalAgeGate`) if it is not already set.

Suggestions: when a new exported symbol looks generic (utility, hook, parser) and the repo search finds no match, lesscode suggests up to 3 vetted packages as a warning. It never blocks on this.

Each PR or MR gets a **Dependency report** next to the Reuse report: packages added, vetting results, and warnings.

Evidence:

- Package hallucination: at least 5.2% (commercial) and 21.7% (open-source) of suggested packages do not exist (USENIX Security 2025). https://arxiv.org/abs/2406.10279v3
- Of dependency versions agents import, 34% are hallucinated and 49% have known vulnerabilities (Endor Labs 2025). https://www.endorlabs.com/learn/state-of-dependency-management-2025
- npm "Shai-Hulud" worm, more than 500 packages (CISA, 2025-09-23). https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem

## Delivery

One engine and one config file, exposed three ways:

1. **MCP server:** callable by any agent (find existing code for X, check change size). Optional for the agent, so it is not enforcement.
2. **Hook adapters:** deterministic enforcement inside the agent loop. Order: Claude Code, Codex CLI, Copilot CLI and cloud agent, Gemini CLI. No cross-agent hook standard exists; Agent Plugins 1.0 states hooks are not portable. Claude Code, Codex, and Devin share event names and exit-2 semantics, so thin adapters over one engine are expected to suffice.
3. **Pre-commit and CI gate:** the backstop for every agent and for humans. Aider (no hooks) is covered by this gate and its `--lint-cmd`.

## Overrides

- **Reuse block:** cleared by the agent's own reuse receipt.
- **Hard size cap:** cleared only by a human PR label or MR approval. The agent cannot apply it.
- **Config allowlist:** paths and patterns where new code is expected (migrations, generated clients, new route files).

## Performance targets

Measured on Odudu (pnpm/turbo monorepo, about 6,000 TypeScript files, about 744k lines):

- Edit-time hook checks: under 2 s at p95.
- Full gate: under 30 s.

If the targets are missed, consider moving the index to Rust.

Measured 2026-12-02 on Odudu at `ae570a8` (7,978 tracked files; the index holds the 2,861 source files left after the size counter's path classes drop tests, docs and generated code, plus 118 installed dependency copies), Apple M1 Pro, Node 24.15, 20 runs each, with `node packages/core/src/index-perf.ts <repo>` and `node packages/mcp/src/mcp-perf.ts <repo>`:

| Measure | p50 | p95 |
| --- | --- | --- |
| One-file change: `updateIndex` + `searchSymbols` | 347 ms | 396 ms |
| `find_existing_code` over MCP, nothing changed | 341 ms | 374 ms |
| `find_existing_code` over MCP, after a one-file change | 364 ms | 394 ms |

A cold build takes 5.2 s and writes an 8.6 MB cache. The index needs no Rust engine. The cache records an extractor version (`EXTRACTOR_VERSION` in `packages/core/src/symbols/build.ts`); file records and dependency entries written by another version are discarded and rebuilt, so the version is bumped in any change that alters what the extractor or the dependency walk writes.

Before the fixes below, the one-file change took 1,476 ms at p50 and 1,509 ms at p95 (`find_existing_code`: 1,557 ms at p95) on the same idle machine, and 2.9 s at p95 while two benchmark rescores loaded the machine (load average 60 to 100), over the target. The slowest phase was module resolution: every import of every file was resolved again on every update, about 80% of the CPU time; next came the path classes, whose glob matchers were compiled again for every file. The fixes:

- An unchanged file keeps its resolved imports while the resolution key holds: the list of paths, the content of every JSON file (manifests, tsconfigs and what they extend; a JSON file over 1 MB by size and mtime) and lockfile, and the install state of the root and of every folder with a listed `package.json` (whether `node_modules` exists, its mtime, and the size and mtime of `.modules.yaml`, `.package-lock.json`, `.yarn-integrity` and `.yarn-state.yml` in it). The dependency entries are kept while that key holds and no package import changed.
- The path-class matchers are compiled once per config.
- A file whose size, mtime, ctime and inode match its cached record, and whose mtime is more than 2 s older than the previous build (its start and its cache write, whichever is earlier), is not read again. This is git's racy-clean rule with a margin for filesystems with 1 or 2 s mtimes and for small clock skew; ctime and inode catch a same-size edit whose mtime was restored (`cp -p`, `rsync -a`, `touch -r`) and a file replaced by rename.

Under the same load, the p95 after the fixes was 0.57 to 0.64 s. With the install state in the key and the stricter stat check (fix round, measured with load average 70 to 85) the p95 was 412 ms for a one-file change and 379 ms and 407 ms for `find_existing_code`. Known limits of the resolution key: other gitignored files are not in it, so a build output such as a workspace package's `dist/` that appears or disappears without a change to the paths, JSON files, lockfiles or install state keeps the old resolutions until one of them changes; a reinstall that rewrites a package inside `node_modules` without touching the package manager's state file is missed the same way; and a tracked symlink that is pointed elsewhere changes neither its path nor any hashed content (detecting it needs an lstat of every listed path, about 8,000 per update on Odudu, for a rare case). The full gate is measured when it exists (build order step 4).

## Evaluation

The benchmark is built first. It has 15 to 20 tasks across Odudu and one or two public React/Next.js repos. The public repos must be active and typed, with tests that run in under 5 minutes and real review history.

Each task runs twice: agent alone, then agent with lesscode. Metrics:

- tests passing;
- net lines changed;
- duplicated blocks added;
- new exported symbols that had an existing equivalent;
- PR count and size;
- tokens and wall time;
- new dependencies added, those e18e says the platform covers, and (with `--vet`) those that would fail vetting.

Metric definitions follow RECAP and SlopCodeBench where they apply.

## Build order

1. Benchmark harness and baseline numbers, including dependency metrics.
2. Symbol index, plus reuse search over MCP, plus the e18e native-replacement lookup. The benchmark's reuse metric then moves from the name-based proxy to the symbol index, so a refactor that extracts the logic into a new function and wraps the old helper counts as reuse.
3. Claude Code hooks: new-export block and reuse receipt. Layers 1 and 2 of "Reuse first" run on every edit, as that section says; the layer 2 clone check (jscpd) arrives with this step. Layer 3 (local embeddings) arrives with this step's new-export block. The recall probes in step 2 showed that lexical search over the symbol index does not find the helpers the agent missed: with the task prompt as the query, 0 of the 5 missed tasks had the helper in the top 5; with the names and signatures of the agent's new functions, 1 of 15 missed runs did (see [bench/README.md](../bench/README.md#search-recall)). Both probes are re-run with the hybrid search as the yardstick for this layer. Layer 4 (LLM judge) arrives with this step only if the benchmark shows the top candidates of layers 1 to 3 still need a judge.
4. Size counter, gate, and PR reuse report. The size counter reads `git diff --numstat -z --no-renames`, so rename braces, tabs and quoted paths never reach the parser, and tests cover each of those forms. Path-class matchers are compiled once per config, since the gate runs on every hook call and PR.
4b. Dependency vetting (hook and gate) and the PR Dependency report; then package suggestions. This includes the benchmark's `--vet` metric over the dependencies each run adds; the registry check the harness already records (`dependenciesMissingNames`) is its input.
5. Stack planning and plain git branches. The benchmark gains the PR count and per-PR size metric from "Evaluation" above, once stack planning splits a change into several PRs.
6. ESLint plugin.
7. Codex, Copilot, and Gemini adapters.

Each step is measured against the benchmark.

## Out of scope for version 1

- Hosted service.
- Team dashboards.
- Own documentation tool.
- Auditing already-installed dependencies (`lesscode audit` comes later).
- Languages other than TypeScript.
- Rust engine.
