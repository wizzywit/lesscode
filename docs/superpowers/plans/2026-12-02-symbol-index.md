# Symbol Index and Reuse Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build step 2 of the design: a symbol index of a repository and its installed dependencies, a reuse search and an e18e native-replacement lookup served over MCP, and a benchmark reuse metric computed from the index instead of the name proxy.

**Architecture:** `@lesscode/core` gains a syntax-only extractor (TypeScript compiler API, one `SourceFile` per file, no type checker), a resolver built on `ts.resolveModuleName` with each file's nearest tsconfig, an incremental index cached by file hash, reference resolution through re-exports, and a lexical search. A new `@lesscode/mcp` package serves two tools over stdio. The bench computes reuse from base and final indexes and can fill the metric into older results through `bench rescore`.

**Tech Stack:** TypeScript 6.0.3 compiler API, `@modelcontextprotocol/sdk` 1.32.2, `module-replacements` 3.4.0, Node 24 (type stripping), vitest 5.1.1, pnpm 12.

**Spec:** `docs/design.md` ("Version 1 capabilities → 1. Reuse first", "4. Dependencies: least code to own", "Delivery", "Performance targets", "Build order" step 2). Baseline evidence: `bench/README.md` "Baseline" (reuse misses are helpers outside the edit site, in another package or in a dependency).

## Global Constraints

- Erasable-only TypeScript (no enums, namespaces, parameter properties); every CLI and server runs under plain Node ≥ 24 with type stripping, no build step.
- Exact version pins; a new dependency's version must be at least 3 days old (design: minimum release age). New dependencies allowed by this plan: `typescript` 6.0.3 as a runtime dependency of core, `@modelcontextprotocol/sdk` 1.32.2 and `zod` at the version the SDK's own `dependencies` pin, `module-replacements` 3.4.0 moved to core.
- No test touches the network or the user's git config; tests build fixture repos in temporary directories.
- TDD: each behaviour has a test that fails without it.
- Never run `claude`, `pnpm bench run` with the real config, or touch `/Users/wep/WebstormProjects/odudu`; Odudu is cloned from https://github.com/wizzywit/odudu.git into a throwaway directory when needed.
- Commits without any Co-Authored-By or other attribution trailer.
- Performance targets (design): edit-time checks under 2 s at p95 on Odudu (about 6,000 TypeScript files); full gate under 30 s.
- Index files indexed: paths that `classifyPath` from `@lesscode/core` classifies as `source`, with extensions .ts .tsx .mts .cts .js .jsx .mjs .cjs, excluding `.d.ts`; files over 1 MB are skipped.
- The index cache lives at `<git dir>/lesscode/symbols-v1.json` by default (never committed); callers may pass another `cacheFile`.
- Nothing is deferred: a finding is fixed, dropped with a reason, or written into a named build step of `docs/design.md`.

## Review Focus

1. A file with syntax errors, or a generated 5 MB bundle, must not crash or stall indexing: syntax errors still yield what parses, files over 1 MB are skipped (Task 2, Task 4).
2. Barrels: `export * from`, `export { a as b } from`, and re-export cycles must resolve to the defining file without looping (Task 5).
3. Default exports, `export =`, `export default function`, and `export { x as default }` are indexed under the name `default` with the local name in `signature` (Task 2).
4. Incremental update after a file is deleted or renamed drops the old file and its references (Task 4).
5. A corrupt or old-version cache file is rebuilt, never trusted (Task 4).

---

### Task 1: e18e lookup in core

**Files:**
- Create: `packages/core/src/replacements.ts`, `packages/core/src/replacements.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/package.json` (add `module-replacements` 3.4.0), `packages/bench/src/deps.ts` (drop `platformCovered` and its constants; import from `@lesscode/core`), `packages/bench/package.json` (drop `module-replacements`)

**Interfaces:**
- Produces:
  - `export interface Replacement { id: string; type: 'native' | 'simple' | 'documented' | 'removal' | string; url: string | null; description: string | null; example: string | null }`
  - `export function replacementsFor(name: string): Replacement[]` — every replacement the native, micro-utility and preferred manifests map `name` to, native first; `url` via `resolveDocUrl`.
  - `export function platformCovered(names: string[]): string[]` — unchanged behaviour (native or simple replacement exists).

- [ ] **Step 1: Write the failing tests** in `replacements.test.ts`: `replacementsFor('is-number')` has a replacement whose `type` is `'native'` or `'simple'`; `replacementsFor('left-pad')[0].url` starts with `https://`; `replacementsFor('react')` is `[]`; `platformCovered(['left-pad', 'react'])` equals `['left-pad']`. Move the existing `platformCovered` tests from `packages/bench/src/deps.test.ts` here.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/replacements.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** in core; bench imports `platformCovered` from `@lesscode/core`.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` → all pass.
- [ ] **Step 5: Commit** `core: e18e replacement lookup, shared with the bench`.

### Task 2: Syntax-only extractor

**Files:**
- Create: `packages/core/src/symbols/types.ts`, `packages/core/src/symbols/extract.ts`, `packages/core/src/symbols/extract.test.ts`
- Modify: `packages/core/package.json` (add `typescript` 6.0.3)

**Interfaces:**
- Produces (types.ts):
  - `export type SymbolKind = 'function' | 'component' | 'hook' | 'class' | 'type' | 'interface' | 'enum' | 'const' | 'namespace'`
  - `export interface ExportedSymbol { name: string; kind: SymbolKind; line: number; signature: string; doc: string; uses: string[] }` — `uses`: unique identifiers referenced inside the declaration's body or initializer, sorted.
  - `export interface ImportRecord { specifier: string; names: { imported: string; local: string }[]; namespace: string | null; typeOnly: boolean }` — `imported` is `'default'` for default imports.
  - `export interface ReExport { specifier: string; names: { imported: string; exported: string }[] | '*'; typeOnly: boolean }`
  - `export interface FileRecord { path: string; hash: string; exports: ExportedSymbol[]; reExports: ReExport[]; imports: ImportRecord[]; memberUses: string[]; resolved: Record<string, string | null> }` — `memberUses`: unique `ns.member` texts for every namespace import `ns` used in the file, sorted; `resolved` is filled by Task 4.
- Produces (extract.ts): `export function extractFile(path: string, text: string): Omit<FileRecord, 'hash' | 'resolved'>`

Kind rules: a function or a `const` initialised with an arrow or function expression is `hook` when its name matches `/^use[A-Z]/`, `component` when its name is PascalCase and its body contains JSX, else `function`. `signature`: for functions `name(<parameter list as written>): <return type as written, or empty>`; for classes `class Name<type params> extends/implements …`; for others the declaration text up to the first `=` or `{`, whitespace collapsed, at most 200 characters. `doc`: the first paragraph of the leading JSDoc block, whitespace collapsed.

- [ ] **Step 1: Write the failing tests** (`extract.test.ts`), one per rule, each on a small source string:
  - `export function polygonArea(points: Point[]): number { return shoelace(points) }` → `{ name: 'polygonArea', kind: 'function', line: 1, signature: 'polygonArea(points: Point[]): number', uses: ['shoelace'] }`
  - `/** Formats 1200 as 1.2k. */ export const nFormatter = (n: number) => …` → `doc: 'Formats 1200 as 1.2k.'`, `kind: 'function'`
  - `export const useFrames = () => …` → `kind: 'hook'`; in `x.tsx`, `export function Panel() { return <div/> }` → `kind: 'component'`
  - `export default function () {}` and `export { x as default }` → `name: 'default'`
  - `export * from './a'`, `export { a as b } from './c'`, `export type { T } from './t'` → `reExports` as specified
  - `import def, { a as b, type T } from 'm'` and `import * as ns from 'n'` → `imports` as specified
  - `import * as geo from './geo'; geo.polygonArea(p)` → `memberUses: ['geo.polygonArea']`
  - text with a syntax error still yields the exports before the error; nothing throws
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/symbols/extract.test.ts` → FAIL.
- [ ] **Step 3: Implement** with `ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind from extension)`; walk top-level statements only, plus the bodies of exported declarations for `uses`.
- [ ] **Step 4: Run** the test file → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `core: extract exported symbols, imports and re-exports from a file`.

### Task 3: Module resolver

**Files:**
- Create: `packages/core/src/symbols/resolve.ts`, `packages/core/src/symbols/resolve.test.ts`

**Interfaces:**
- Produces: `export interface Resolver { resolve(fromFile: string, specifier: string): string | null }` and `export function createResolver(root: string): Resolver`
  - Returns a repo-relative path for a file inside `root` (following pnpm/yarn workspace symlinks back into the repo via `realpath`), `npm:<package name>` for a module resolved inside `node_modules`, `null` when unresolved or a Node built-in.
  - Uses `ts.resolveModuleName` with the compiler options of the nearest `tsconfig.json` above `fromFile` (read once per tsconfig with `ts.readConfigFile` + `ts.parseJsonConfigFileContent`; `extends` honoured), one `ts.ModuleResolutionCache` per tsconfig. No tsconfig → `{ moduleResolution: Bundler, allowJs: true }`.

- [ ] **Step 1: Write the failing tests** on fixture repos built in a temp dir:
  - relative `./util` resolves to `src/util.ts`; `./util.js` resolves to `src/util.ts`; `./dir` resolves to `src/dir/index.ts`
  - tsconfig `paths` `{ "@/*": ["src/*"] }` (umami style) resolves `@/lib/csv` to `src/lib/csv.ts`
  - a pnpm-style workspace package `node_modules/@acme/core -> ../../packages/core` with `exports` to `./src/index.ts` resolves `@acme/core` to `packages/core/src/index.ts`
  - a real dependency `node_modules/points-on-curve` with `types` resolves to `npm:points-on-curve`
  - `node:fs` and an unknown specifier → `null`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `core: resolve import specifiers with each file's tsconfig`.

### Task 4: Incremental index with dependency exports

**Files:**
- Create: `packages/core/src/symbols/build.ts`, `packages/core/src/symbols/build.test.ts`
- Modify: `packages/core/src/index.ts` (export the public API of Tasks 2–6)

**Interfaces:**
- Consumes: `extractFile` (Task 2), `createResolver` (Task 3), `classifyPath`.
- Produces:
  - `export interface DependencyExports { package: string; version: string; exports: ExportedSymbol[] }`
  - `export interface SymbolIndex { version: 1; root: string; files: Record<string, FileRecord>; dependencies: Record<string, DependencyExports> }`
  - `export async function updateIndex(root: string, options?: { cacheFile?: string; dependencies?: boolean }): Promise<SymbolIndex>` — lists files with `git ls-files -z -co --exclude-standard` (git runs isolated: no global/system config), hashes each (sha256 of content), re-extracts only new or changed hashes, drops files no longer listed, fills `resolved` for every import and re-export specifier, writes the cache atomically. `dependencies` (default true): for every `npm:` package any file imports, extract the exports of its resolved types entry, following relative re-exports inside the package up to depth 5, cached by `package@version`.
  - `export function defaultCacheFile(root: string): Promise<string>` → `<git rev-parse --git-dir>/lesscode/symbols-v1.json`

- [ ] **Step 1: Write the failing tests:**
  - first `updateIndex` on a fixture indexes `src/a.ts`, skips `src/a.test.ts`, `dist/x.js` (ignored) and a 1.5 MB file
  - second call after editing one file re-extracts only that file (spy on `extractFile` call count = 1)
  - deleting `src/b.ts` removes it from `files`
  - a cache with `version: 0` or invalid JSON is rebuilt without throwing
  - an imported dependency `node_modules/points-on-curve` (types entry re-exporting `./simplify`) yields `dependencies['points-on-curve'].exports` containing `simplify`
  - `resolved['./b']` of `src/a.ts` equals `'src/b.ts'`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `core: incremental symbol index cached by file hash, with dependency exports`.

### Task 5: References through re-exports

**Files:**
- Create: `packages/core/src/symbols/references.ts`, `packages/core/src/symbols/references.test.ts`

**Interfaces:**
- Consumes: `SymbolIndex`.
- Produces:
  - `export interface SymbolTarget { file: string; name: string }` — `file` is a repo path or `npm:<package>`.
  - `export function exportersOf(index: SymbolIndex, target: SymbolTarget): SymbolTarget[]` — every (file, exported name) through which the target is reachable: the definition plus each `export *` / `export { x as y }` chain, cycle-safe.
  - `export function referencesTo(index: SymbolIndex, target: SymbolTarget): string[]` — sorted files that import the target (named, default, or namespace import whose namespace identifier is used) from any of its exporters, plus the defining file when another of its exported declarations lists the name in `uses`.
  - `export function findExports(index: SymbolIndex, name: string): SymbolTarget[]` — every repo file and dependency that exports `name`.

- [ ] **Step 1: Write the failing tests:** direct import; import through `index.ts` barrel `export *`; renamed `export { polygonArea as area }` imported as `area`; namespace import `import * as geo` with `geo.polygonArea(...)` (counted) and without use (not counted); a cycle `a.ts export * from './b'`, `b.ts export * from './a'` terminates; same-file use by another exported function counts; an import of an unrelated `polygonArea` from another file does not count.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `core: resolve references to a symbol through barrels and renames`.

Namespace use reads `FileRecord.memberUses` (Task 2).

### Task 6: Lexical reuse search

**Files:**
- Create: `packages/core/src/symbols/search.ts`, `packages/core/src/symbols/search.test.ts`

**Interfaces:**
- Consumes: `SymbolIndex`, `referencesTo`.
- Produces:
  - `export interface SearchHit { name: string; kind: SymbolKind; file: string; line: number | null; signature: string; doc: string; importers: number; score: number }`
  - `export function searchSymbols(index: SymbolIndex, query: { text: string; kind?: SymbolKind; limit?: number }): SearchHit[]` — default limit 10, max 50.

Scoring (fixed so tests can pin it): tokens = split on non-alphanumerics and camelCase/PascalCase boundaries, lowercased, a trailing `s` dropped from tokens longer than 3 characters. For each query token: +3 if it equals a name token, +1.5 if a name token starts with it (length ≥ 3), +1 if in doc tokens, +1 if in signature tokens, +0.5 if in the file path tokens. Score = that sum × (1 + 0.1 × ln(1 + importers)). Hits with score 0 are dropped; ties break by name. Dependency exports are searched too (`file: 'npm:<package>'`, `line: null`).

- [ ] **Step 1: Write the failing tests** on a fixture index: query `"polygon area"` ranks `polygonArea` first; `"simplify points"` finds `simplify` from `npm:points-on-curve`; `"format number compact"` finds `nFormatter` via its doc; `kind: 'hook'` filters; `limit: 2` caps; a helper with 5 importers outranks an equal-text helper with 0.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `core: lexical search over the symbol index`.

### Task 7: MCP server

**Files:**
- Create: `packages/mcp/package.json` (name `@lesscode/mcp`, `bin: { "lesscode-mcp": "./src/main.ts" }`, dependencies `@lesscode/core` workspace, `@modelcontextprotocol/sdk` 1.32.2, `zod` as the SDK pins), `packages/mcp/tsconfig.json` (same shape as `packages/bench/tsconfig.json`), `packages/mcp/src/server.ts`, `packages/mcp/src/main.ts`, `packages/mcp/src/server.test.ts`
- Modify: root `package.json` typecheck script (add `tsc -p packages/mcp --noEmit`), `README.md` (an "MCP server" section: how to register `lesscode-mcp` with Claude Code, what each tool returns)

**Interfaces:**
- Consumes: `updateIndex`, `searchSymbols`, `findExports`, `replacementsFor`.
- Produces: `export function createServer(root: string): McpServer` with two tools:
  - `find_existing_code` — description: "Search this repository and its installed dependencies for existing functions, components, hooks, classes and types before writing new code. Call it with what the new code should do." Input `{ query: string; kind?: SymbolKind; limit?: number }`. Before each search it calls `updateIndex(root)` (incremental). Output: JSON text of `SearchHit[]`.
  - `check_npm_package` — description: "Check an npm package before adding it: whether the repository already depends on it and whether the platform or a smaller utility replaces it." Input `{ name: string }`. Output JSON `{ name, installed: boolean, replacements: Replacement[] }` (`installed`: any `package.json` in the repo declares it in dependencies or devDependencies).
- `main.ts`: `#!/usr/bin/env node`; root = `process.argv[2] ?? process.cwd()`; stdio transport.

- [ ] **Step 1: Write the failing tests** with the SDK's in-memory transport and `Client`: `listTools` returns exactly the two names; `find_existing_code` on a fixture repo returns `polygonArea` first for "area of a polygon"; `check_npm_package` for `left-pad` returns a replacement and `installed: false`; for a dependency declared in the fixture's package.json, `installed: true`; an invalid input (missing `query`) returns an error result, not a crash.
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `mcp: serve reuse search and the npm package check over stdio`.

### Task 8: Index-based reuse metric in the bench

**Files:**
- Create: `packages/bench/src/reuse.ts`, `packages/bench/src/reuse.test.ts`
- Modify: `packages/bench/src/metrics.ts` (`RunMetrics`), `packages/bench/src/run.ts`, `packages/bench/src/rescore.ts`, `packages/bench/src/report.ts`, their tests, `README.md` (metric definition), `bench/README.md`

**Interfaces:**
- Consumes: `updateIndex`, `referencesTo`, `findExports`, `exportersOf`.
- Produces:
  - `export function indexedReuse(baseIndex: SymbolIndex, finalIndex: SymbolIndex, changed: string[], expected: BenchTask['expectedReuse'], addedLines: string): { hits: number; wrapped: number }`
  - `RunMetrics.reuseHitsIndexed: number | null`, `RunMetrics.reuseWrapped: number | null`.

Rule per expected entry `{ symbol, from, alternatives }`, targets = `{ file: from, name: symbol }` plus, for each alternative, `findExports(finalIndex, alternative)`:
1. **Hit** when some file in `changed` (agent-changed source files) is in `referencesTo(finalIndex, t)` but not in `referencesTo(baseIndex, t)` for some target `t`.
2. **Wrapped hit** (extract-and-wrap) when the declaration of `symbol` in `from` changed, its `uses` in the final index contain a name `N` that is a new export in the final index, and some file in `changed` other than `from` references `N`. Counts as a hit and in `wrapped`.
3. An alternative with no export anywhere (a platform API such as `Intl.Collator`) is a hit when `addedLines` contains it as a whole word.

Run order in `runOne`: build the base index right after the test caches are cleared (before the agent) into `<workspace home>/symbols-base.json`, and the final index after the agent into `<workspace home>/symbols-final.json` (incremental from a copy of the base cache) — both outside the checkout. `bench rescore` fills `reuseHitsIndexed` for results that lack it (replaying the patch as for held-out results; base index before `git apply`); a result is skipped only when every missing metric is present. Report: a "Reuse (index)" column next to "Reuse hits/expected", and "Reuse hit rate" in the per-task section uses the index value when every run of the task has one.

- [ ] **Step 1: Write the failing tests** (`reuse.test.ts`, fixture repos): import of the helper through a barrel → hit; a local re-implementation with the same name → not a hit (the name proxy counts it); extract-and-wrap (helper body now calls new `computeArea`, agent code imports `computeArea`) → hit and wrapped; `Intl.Collator` alternative in added lines → hit; an index failure in a run → `reuseHitsIndexed: null` and a warning, status unchanged. Report tests for the new column and the per-task rate.
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm test && pnpm typecheck` clean.
- [ ] **Step 5: Commit** `bench: reuse metric from the symbol index, with extract-and-wrap`.

### Task 9: Measure on real repositories and record

**Files:**
- Create: `packages/core/scripts/index-perf.ts` (usage: `node packages/core/scripts/index-perf.ts <repo dir> [--iterations 20]`)
- Modify: `docs/design.md` ("Performance targets": measured numbers; "Build order" step 3: place layers 2–4 explicitly — layer 2 clone check and layers 3 (local embeddings) and 4 (LLM judge) arrive with step 3's new-export block, layers 3–4 only if the benchmark shows lexical search missing helpers), `bench/README.md` (index-based reuse on the reference run and the baseline rounds)

**Interfaces:**
- Consumes: everything above; `bench rescore`.

- [ ] **Step 1:** Write `index-perf.ts`: cold `updateIndex` time; then N iterations of {append a comment line to a random indexed source file, `updateIndex`, `searchSymbols` for a fixed query, restore the file, `updateIndex`}; print cold time, p50 and p95 of update+search, file count, cache size. It never writes outside the given directory and its git dir.
- [ ] **Step 2:** Clone Odudu at the bench commit into a throwaway directory (`git init`, `git fetch --depth=1 https://github.com/wizzywit/odudu.git <commit>`, checkout, `pnpm install --frozen-lockfile`), run the script, delete the directory. Expected: p95 under 2 s. If it is over, write the measured numbers and the slowest phase into "Performance targets" and fix the slowest phase in this task (do not move on with a missed target unless the fix needs the Rust engine, which the design names as the fallback; then say so in the design).
- [ ] **Step 3:** `bench rescore` the reference run and the three Bash-allowed baseline rounds (no tokens). Expected: the reference run scores every expected helper; the 15 known real-miss patches (excalidraw-002, -003, -005, -007, odudu-005) score 0; record per-task index vs proxy reuse in `bench/README.md` and every task where they differ, with the reason.
- [ ] **Step 4:** Update `docs/design.md` as above; `pnpm test && pnpm typecheck`.
- [ ] **Step 5: Commit** `docs: measured index performance and index-based baseline reuse`.
