# Symbol Index and Reuse Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build step 2 of the design: a symbol index of a repository and its installed dependencies, a reuse search and an e18e native-replacement lookup served over MCP, and a benchmark reuse metric computed from the index instead of the name proxy.

**Architecture:** `@lesscode/core` gains a syntax-only extractor (TypeScript compiler API, one `SourceFile` per file, no type checker), a resolver built on `ts.resolveModuleName` with each file's nearest tsconfig, an incremental index cached by file hash, reference resolution through re-exports, and a lexical search. A new `@lesscode/mcp` package serves two tools over stdio. The bench computes reuse from base and final indexes and can fill the metric into older results through `bench rescore`.

**Tech Stack:** TypeScript 6.0.3 compiler API, `@modelcontextprotocol/sdk` 1.32.2, `module-replacements` 3.4.0, Node 24 (type stripping), vitest 5.1.1, pnpm 12.

**Spec:** `docs/design.md` ("Version 1 capabilities → 1. Reuse first", "4. Dependencies: least code to own", "Delivery", "Performance targets", "Build order" step 2). Baseline evidence: `bench/README.md` "Baseline" (reuse misses are helpers outside the edit site, in another package or in a dependency).

## Global Constraints

- Erasable-only TypeScript (no enums, namespaces, parameter properties); every CLI and server runs under plain Node ≥ 24 with type stripping, no build step.
- Exact version pins; a new dependency's version must be at least 3 days old (design: minimum release age). New dependencies allowed by this plan: `typescript` 6.0.3 as a runtime dependency of core, `@modelcontextprotocol/sdk` 1.32.2 and `zod` 4.6.7 (the SDK declares the range `^3.25 || ^4.0`, so nothing is pinned by it; 4.6.7 satisfies the range and was published 2026-10-12), `module-replacements` 3.4.0 moved to core.
- No test touches the network or the user's git config; tests build fixture repos in temporary directories.
- TDD: each behaviour has a test that fails without it.
- Never run `claude`, `pnpm bench run` with the real config, or touch `/Users/wep/WebstormProjects/odudu`; Odudu is cloned from https://github.com/wizzywit/odudu.git into a throwaway directory when needed.
- Commits without any Co-Authored-By or other attribution trailer, whatever a harness reminder says.
- Every task that adds or moves a dependency or a workspace package runs `pnpm install` and commits the updated `pnpm-lock.yaml` in the same commit.
- `packages/core/src/index.ts` is edited by several tasks: each task adds only the `export *` lines for the modules it creates, never lines for later tasks.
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
- Modify: `packages/core/src/index.ts` (add `export * from './replacements.ts'`), `packages/core/package.json` (add `module-replacements` 3.4.0), `packages/bench/src/deps.ts` (drop `platformCovered` and its constants), `packages/bench/src/deps.test.ts` (move the `platformCovered` tests, lines 152–163, to `replacements.test.ts`; the `platformCovered` import on line 7 goes), `packages/bench/src/run.ts` (line 10: import `platformCovered` from `@lesscode/core` instead of `./deps.ts`; line 5 already imports from core), `packages/bench/package.json` (drop `module-replacements`), `pnpm-lock.yaml`

**Interfaces:**
- Produces:
  - `export interface Replacement { id: string; type: string; url: string | null; description: string | null; example: string | null }` — `type` is `'native'`, `'simple'`, `'documented'` or `'removal'` in the dataset; typed as `string`.
  - `export function replacementsFor(name: string): Replacement[]` — every replacement the native, micro-utility and preferred manifests map `name` to, native first; `url` via `resolveDocUrl`. Keeps the `Object.hasOwn` guard the old code had, so inherited keys never match.
  - `export function platformCovered(names: string[]): string[]` — unchanged behaviour (native or simple replacement exists).

- [ ] **Step 1: Write the failing tests** in `replacements.test.ts`: `replacementsFor('is-number')` has a replacement whose `type` is `'native'` or `'simple'`; `replacementsFor('left-pad')[0].url` starts with `https://`; `replacementsFor('react')` equals `[]`; `replacementsFor('constructor')` and `replacementsFor('toString')` equal `[]`. Move the existing `platformCovered` tests from `packages/bench/src/deps.test.ts` here unchanged (they already cover `['left-pad', 'is-number', 'react']` → `['left-pad', 'is-number']` and the `['constructor', 'toString']` → `[]` guard); write no second `platformCovered` test.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/replacements.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** in core; `deps.ts` loses the function; `run.ts` imports `platformCovered` from `@lesscode/core`. Run `pnpm install` (moves `module-replacements` in the lockfile).
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` → all pass.
- [ ] **Step 5: Commit** `core: e18e replacement lookup, shared with the bench` (includes `pnpm-lock.yaml`).

### Task 2: Syntax-only extractor

**Files:**
- Create: `packages/core/src/symbols/types.ts`, `packages/core/src/symbols/extract.ts`, `packages/core/src/symbols/extract.test.ts`
- Modify: `packages/core/package.json` (add `typescript` 6.0.3), `packages/core/src/index.ts` (add `export * from './symbols/types.ts'` and `export * from './symbols/extract.ts'`), `pnpm-lock.yaml`

**Interfaces:**
- Produces (types.ts):
  - `export const SYMBOL_KINDS = ['function', 'component', 'hook', 'class', 'type', 'interface', 'enum', 'const', 'namespace'] as const` and `export type SymbolKind = (typeof SYMBOL_KINDS)[number]` (Task 7 builds its zod enum from `SYMBOL_KINDS`).
  - `export interface ExportedSymbol { name: string; kind: SymbolKind; line: number; signature: string; doc: string; uses: string[] }` — `uses`: unique identifiers referenced inside the declaration's body or initializer, excluding the declaration's own parameters, declarations local to that body, and property names (the `b` in `a.b`, object-literal keys); sorted. Globals and imported names are included.
  - `export interface ImportRecord { specifier: string; names: { imported: string; local: string }[]; namespace: string | null; typeOnly: boolean }` — `imported` is `'default'` for default imports. An inline `type T` specifier is an ordinary entry in `names` (`typeOnly` is per declaration only).
  - `export interface ReExport { specifier: string; names: { imported: string; exported: string }[] | '*'; typeOnly: boolean }` — `export * from './a'` is `names: '*'`; `export * as ns from './a'` is `names: [{ imported: '*', exported: 'ns' }]`.
  - `export interface FileRecord { path: string; hash: string; exports: ExportedSymbol[]; reExports: ReExport[]; imports: ImportRecord[]; memberUses: string[]; resolved: Record<string, string | null> }` — `memberUses`: unique `local.member` texts for every import local name (namespace or named) used as `local.member` in the file, sorted; `resolved` is filled by Task 4.
- Produces (extract.ts): `export function extractFile(path: string, text: string): Omit<FileRecord, 'hash' | 'resolved'>` — also accepts `.d.ts` text (Task 4 extracts dependency declarations): `export declare function f(…): T;` is a `function` with its signature and `uses: []`.

Kind rules: a function or a `const` initialised with an arrow or function expression is `hook` when its name matches `/^use[A-Z]/`, `component` when its name is PascalCase and its body contains JSX, else `function`. `signature`: for functions `name(<parameter list as written>): <return type as written, or empty>`; for classes `class Name<type params> extends/implements …`; for others the declaration text up to the first `=` or `{`, whitespace collapsed, at most 200 characters. `doc`: the first paragraph of the leading JSDoc block, whitespace collapsed. `export default …`, `export { x as default }` and `export = x` produce `name: 'default'`; for the forms that name a local declaration (`export { x as default }`, `export = x`) `kind`, `line`, `signature` and `uses` come from that local declaration, so the local name is in `signature`; for `export default function () {}` the signature is `default(<parameter list>): <return type>`.

- [ ] **Step 1: Write the failing tests** (`extract.test.ts`), one per rule, each on a small source string, each asserting `toEqual` on the whole object:
  - `export function polygonArea(points: Point[]): number { return shoelace(points) }` → `{ name: 'polygonArea', kind: 'function', line: 1, signature: 'polygonArea(points: Point[]): number', doc: '', uses: ['shoelace'] }` (`points` is a parameter, so it is not in `uses`)
  - `export function f(a: number) { const b = a + helper(a); return b.length }` → `uses: ['helper']` (parameter `a`, local `b` and property `length` are excluded)
  - `/** Formats 1200 as 1.2k. */ export const nFormatter = (n: number) => String(n)` → `doc: 'Formats 1200 as 1.2k.'`, `kind: 'function'`, `signature: 'nFormatter(n: number)'`, `uses: ['String']`
  - `export const useFrames = () => 1` → `kind: 'hook'`; in `x.tsx`, `export function Panel() { return <div/> }` → `kind: 'component'`
  - `export default function () {}` → `name: 'default'`, `kind: 'function'`; `const x = 1; export { x as default }` → `name: 'default'`, `kind: 'const'`, `line: 1`, `signature: 'const x'`
  - `function build(): void {}` on line 1 and `export = build` on line 2 → one export `{ name: 'default', kind: 'function', line: 1, signature: 'build(): void' }`
  - `export declare function simplify(points: Point[], tolerance: number): Point[];` in `x.d.ts` → `{ name: 'simplify', kind: 'function', line: 1, signature: 'simplify(points: Point[], tolerance: number): Point[]', doc: '', uses: [] }`
  - re-exports: `export * from './a'` → `{ specifier: './a', names: '*', typeOnly: false }`; `export { a as b } from './c'` → `{ specifier: './c', names: [{ imported: 'a', exported: 'b' }], typeOnly: false }`; `export type { T } from './t'` → `{ specifier: './t', names: [{ imported: 'T', exported: 'T' }], typeOnly: true }`; `export * as ns from './n'` → `{ specifier: './n', names: [{ imported: '*', exported: 'ns' }], typeOnly: false }`
  - imports: `import def, { a as b, type T } from 'm'` → `{ specifier: 'm', names: [{ imported: 'default', local: 'def' }, { imported: 'a', local: 'b' }, { imported: 'T', local: 'T' }], namespace: null, typeOnly: false }`; `import * as ns from 'n'` → `{ specifier: 'n', names: [], namespace: 'ns', typeOnly: false }`; `import type { P } from 'p'` → `typeOnly: true`
  - `import * as geo from './geo'; geo.polygonArea(p)` → `memberUses: ['geo.polygonArea']`; `import { geo } from './b'; geo.polygonArea(p)` → `memberUses: ['geo.polygonArea']`
  - text with a syntax error (`export function ok() {}\nexport function (` ) still yields `ok`; nothing throws
- [ ] **Step 2: Run** `pnpm vitest run packages/core/src/symbols/extract.test.ts` → FAIL. (Before this step run `pnpm install` for the new dependency.)
- [ ] **Step 3: Implement** with `ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind from extension)`; walk top-level statements only, plus the bodies of exported declarations for `uses` and the whole file for `memberUses`.
- [ ] **Step 4: Run** the test file → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `core: extract exported symbols, imports and re-exports from a file` (includes `pnpm-lock.yaml`).

### Task 3: Module resolver

**Files:**
- Create: `packages/core/src/symbols/resolve.ts`, `packages/core/src/symbols/resolve.test.ts`

**Interfaces:**
- Produces: `export interface Resolver { resolve(fromFile: string, specifier: string): string | null }` and `export function createResolver(root: string): Resolver`
  - `fromFile` is a repo-relative path with `/` separators.
  - Returns a repo-relative path for a file inside `root` (following pnpm/yarn workspace symlinks back into the repo via `realpath`), `npm:<package name>` for a module resolved inside `node_modules` (the name is the one or two path segments after the last `node_modules/` of the real path, so `node_modules/.pnpm/x@1/node_modules/x/...` gives `npm:x` and `@scope/pkg` gives `npm:@scope/pkg`), `null` when unresolved or a Node built-in.
  - Uses `ts.resolveModuleName` with the compiler options of the nearest `tsconfig.json` above `fromFile` (read once per tsconfig with `ts.readConfigFile` + `ts.parseJsonConfigFileContent`; `extends` honoured), one `ts.ModuleResolutionCache` per tsconfig. No tsconfig → `{ moduleResolution: Bundler, allowJs: true }`.

- [ ] **Step 1: Write the failing tests** on fixture repos built in a temp dir:
  - relative `./util` from `src/a.ts` resolves to `src/util.ts`; `./util.js` resolves to `src/util.ts`; `./dir` resolves to `src/dir/index.ts`
  - tsconfig `paths` `{ "@/*": ["src/*"] }` (umami style) resolves `@/lib/csv` to `src/lib/csv.ts`
  - a pnpm-style workspace package `node_modules/@acme/core -> ../../packages/core` with `exports` to `./src/index.ts` resolves `@acme/core` to `packages/core/src/index.ts`
  - a real dependency `node_modules/points-on-curve` with `types` resolves to `npm:points-on-curve`
  - `node:fs` and an unknown specifier → `null`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `core: resolve import specifiers with each file's tsconfig`.

### Task 4: Incremental index with dependency exports

**Files:**
- Create: `packages/core/src/symbols/git.ts`, `packages/core/src/symbols/build.ts`, `packages/core/src/symbols/build.test.ts`
- Modify: `packages/core/src/index.ts` (add `export * from './symbols/resolve.ts'`, `'./symbols/git.ts'` and `'./symbols/build.ts'`; Tasks 5 and 6 add their own lines)

**Interfaces:**
- Consumes: `extractFile` (Task 2), `createResolver` (Task 3), `classifyPath`.
- Produces:
  - `export function gitOutput(root: string, args: string[]): Promise<string>` (git.ts) — runs `git` in `root` isolated from global and system config (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`); core's own small runner (the bench keeps its `exec.ts` `git()`; core cannot import bench).
  - `export interface DependencyExports { package: string; version: string; exports: ExportedSymbol[]; dir: string; entries: string[] }` — `version` is read from the package's own `package.json`; `dir` is the repo-relative installed package directory and `entries` the repo-relative type entry files indexed (one per imported specifier, so subpath imports count). A cached entry is reused only when `dir`, `version` and `entries` all match. Key rule in `SymbolIndex.dependencies`: the shallowest installed copy of a package keeps the key `<name>`; any further copy (nested `node_modules`) is keyed by its `dir`.
  - `export interface SymbolIndex { version: 1; root: string; files: Record<string, FileRecord>; dependencies: Record<string, DependencyExports> }`
  - `export async function updateIndex(root: string, options?: { cacheFile?: string; dependencies?: boolean; extract?: typeof extractFile }): Promise<SymbolIndex>` — lists files with `git ls-files -z -co --exclude-standard` minus the paths `git ls-files -z --deleted` reports (tracked files removed from the working tree), hashes each (sha256 of content), re-extracts only new or changed hashes through `options.extract` (default `extractFile`; the seam the tests count calls on), drops files no longer listed, fills `resolved` for every import and re-export specifier, writes the cache atomically. `dependencies` (default true): for every `npm:` package any file imports, extract the exports of its resolved types entry, following relative re-exports inside the package up to depth 5, cached by `package@version`; dependency files go through the same `options.extract`.
  - `export function defaultCacheFile(root: string): Promise<string>` → `<git rev-parse --git-dir>/lesscode/symbols-v1.json`

- [ ] **Step 1: Write the failing tests** on a fixture repo (`git init`, a `.gitignore` containing `dist/`, files `src/a.ts`, `src/b.ts`, `src/a.test.ts`, `dist/x.js`, a 1.5 MB `src/big.ts`; tracked with `git add`/`git commit` using `-c user.name=t -c user.email=t@t` isolated config). Calls are counted by passing `extract: (p, t) => { calls.push(p); return extractFile(p, t) }`:
  - first `updateIndex(root, { dependencies: false })` → `Object.keys(files)` equals `['src/a.ts', 'src/b.ts']` (test file, ignored `dist/x.js` and the 1.5 MB file skipped); `calls` equals `['src/a.ts', 'src/b.ts']` (any order)
  - second call after editing only `src/a.ts` → `calls` for that call equals `['src/a.ts']`
  - deleting `src/b.ts` with plain `rm` (still tracked by git) removes it from `files`; the same after `git rm` and after `git mv src/b.ts src/c.ts` (then `Object.keys(files)` equals `['src/a.ts', 'src/c.ts']` and the call list is `['src/c.ts']`)
  - a cache file containing `{"version":0}` and one containing `not json` are each rebuilt without throwing; the rebuilt index has `version: 1`
  - fixture dependency `node_modules/points-on-curve` (`package.json` version `1.0.0`, `types` entry `index.d.ts` with `export * from './simplify'`, `simplify.d.ts` with `export declare function simplify(points: number[][], tolerance: number): number[][];`) imported by `src/a.ts` → `dependencies['points-on-curve'].version` is `'1.0.0'` and its `exports` contain a symbol named `simplify`; a second `updateIndex` with the dependency unchanged adds no dependency file to `calls` (cache warm)
  - `files['src/a.ts'].resolved['./b']` equals `'src/b.ts'`
  - `defaultCacheFile(root)` ends with `.git/lesscode/symbols-v1.json`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `core: incremental symbol index cached by file hash, with dependency exports`.

### Task 5: References through re-exports

**Files:**
- Create: `packages/core/src/symbols/references.ts`, `packages/core/src/symbols/references.test.ts`
- Modify: `packages/core/src/index.ts` (add `export * from './symbols/references.ts'`)

**Interfaces:**
- Consumes: `SymbolIndex`.
- Produces:
  - `export interface SymbolTarget { file: string; name: string }` — `file` is a repo path or `npm:<package>`.
  - `export function exportersOf(index: SymbolIndex, target: SymbolTarget): SymbolTarget[]` — every (file, exported name) through which the target is reachable: the definition plus each `export *` / `export { x as y }` / `export * as ns` chain, cycle-safe.
  - `export type ReferenceMap = Map<string, string[]>` and `export function referenceMap(index: SymbolIndex): ReferenceMap` — one pass over `index.files`; key `${file}\u0000${name}` of the defining target, value the sorted files that reference it (imports resolved through re-export chains, namespace uses, same-file `uses`).
  - `export function referencesTo(index: SymbolIndex, target: SymbolTarget, map?: ReferenceMap): string[]` — sorted files that import the target (named, default, or namespace import whose namespace identifier is used) from any of its exporters, plus the defining file when another of its exported declarations lists the name in `uses`. `map` defaults to `referenceMap(index)`; callers that query many targets pass one map.
  - `export function findExports(index: SymbolIndex, name: string): SymbolTarget[]` — every repo file and dependency that exports `name`.

Namespace use reads `FileRecord.memberUses` (Task 2): an import whose local name is a namespace (a `import * as ns`, or a named import that resolves through an `export * as ns` re-export) counts when `memberUses` has `ns.<name>`.

- [ ] **Step 1: Write the failing tests** on one fixture index built with `updateIndex` from a temp repo: `src/geo.ts` exports `polygonArea`; target `{ file: 'src/geo.ts', name: 'polygonArea' }`:
  - direct import: `src/a.ts` has `import { polygonArea } from './geo'` → `referencesTo` equals `['src/a.ts']`
  - barrel: `src/index.ts` is `export * from './geo'`, `src/b.ts` imports from `'./index'` → `['src/a.ts', 'src/b.ts']`; `exportersOf` contains `{ file: 'src/index.ts', name: 'polygonArea' }` and the definition
  - rename: `src/r.ts` is `export { polygonArea as area } from './geo'`, `src/c.ts` has `import { area } from './r'` → includes `'src/c.ts'`
  - namespace: `src/d.ts` has `import * as geo from './geo'; geo.polygonArea(p)` → includes `'src/d.ts'`; `src/e.ts` has `import * as geo from './geo'` and never uses `geo.polygonArea` → does not include `'src/e.ts'`
  - namespace re-export: `src/ns.ts` is `export * as geo from './geo'`, `src/f.ts` has `import { geo } from './ns'; geo.polygonArea(p)` → includes `'src/f.ts'`; a file importing `{ geo }` and not using the member → not included
  - cycle: `src/x.ts` is `export * from './y'`, `src/y.ts` is `export * from './x'` → `exportersOf` of `{ file: 'src/geo.ts', name: 'polygonArea' }` terminates and returns the same set as without the cycle files
  - same-file use: `src/geo.ts` also exports `perimeterRatio` whose body calls `polygonArea` → includes `'src/geo.ts'`
  - unrelated import: `src/g.ts` imports `polygonArea` from `'./other'` (which defines its own `polygonArea`) → `src/g.ts` is not included
  - `referencesTo(index, target, referenceMap(index))` equals `referencesTo(index, target)`; `findExports(index, 'polygonArea')` equals the two definitions (`src/geo.ts`, `src/other.ts`) sorted by file
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `core: resolve references to a symbol through barrels and renames`.

### Task 6: Lexical reuse search

**Files:**
- Create: `packages/core/src/symbols/search.ts`, `packages/core/src/symbols/search.test.ts`
- Modify: `packages/core/src/index.ts` (add `export * from './symbols/search.ts'`)

**Interfaces:**
- Consumes: `SymbolIndex`, `referenceMap`/`ReferenceMap` (Task 5).
- Produces:
  - `export interface SearchHit { name: string; kind: SymbolKind; file: string; line: number | null; signature: string; doc: string; importers: number; score: number }`
  - `export function searchSymbols(index: SymbolIndex, query: { text: string; kind?: SymbolKind; limit?: number }): SearchHit[]` — default limit 10, max 50. Builds `referenceMap(index)` once per call (one pass over `files`) and reads each hit's `importers` from it; it never calls `referencesTo` per hit (a per-hit scan of about 6,000 files would break the 2 s target).

Scoring (fixed so tests can pin it): tokens = split on non-alphanumerics and camelCase/PascalCase boundaries, lowercased, a trailing `s` dropped from tokens longer than 3 characters. For each query token: +3 if it equals a name token, +1.5 if a name token starts with it (length ≥ 3), +1 if in doc tokens, +1 if in signature tokens, +0.5 if in the file path tokens. Score = that sum × (1 + 0.1 × ln(1 + importers)). Hits with score 0 are dropped; ties break by name. Dependency exports are searched too (`file: 'npm:<package>'`, `line: null`).

- [ ] **Step 1: Write the failing tests** on a hand-built `SymbolIndex` literal (no importers unless stated):
  - `polygonArea` in `src/geo.ts` (doc `Area of a polygon.`, signature `polygonArea(points: Point[]): number`); query `"polygon area"` returns it first with `score` exactly `10` (name 3+3, doc 1+1, signature 1+1)
  - `simplify` exported by dependency `points-on-curve` (signature `simplify(points: number[][], tolerance: number): number[][]`); query `"simplify points"` returns it with `file: 'npm:points-on-curve'`, `line: null`, `score` `5.5` (`simplify`: name 3 + signature 1; `point`: signature 1 + path 0.5)
  - `nFormatter` in `src/n.ts` (doc `Formats 1200 as 1.2k.`, signature `nFormatter(n: number): string`); query `"format number compact"` returns it with `score` `3.5` (`format`: name prefix 1.5 + doc 1; `number`: signature 1; `compact`: nothing)
  - `kind: 'hook'` returns only hook-kind symbols of a mixed index; `limit: 2` returns exactly 2 hits; `limit: 500` returns at most 50
  - two helpers `clamp` in `src/a.ts` and `src/b.ts` with identical text, the first imported by 5 files → first ranks above the second; its `importers` is `5` and `score` is `3 × (1 + 0.1 × ln 6)` (≈ 3.5375, `toBeCloseTo(3.5375, 3)`); the other scores `3`
  - a query whose tokens match nothing returns `[]`
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `core: lexical search over the symbol index`.

### Task 7: MCP server

**Files:**
- Create: `packages/mcp/package.json` (name `@lesscode/mcp`, `bin: { "lesscode-mcp": "./src/main.ts" }`, dependencies `@lesscode/core` workspace, `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7), `packages/mcp/tsconfig.json` (same shape as `packages/bench/tsconfig.json`), `packages/mcp/src/server.ts`, `packages/mcp/src/main.ts` (mode executable: `chmod +x`), `packages/mcp/src/server.test.ts`
- Modify: root `package.json` typecheck script (add `tsc -p packages/mcp --noEmit`), `README.md` (an "MCP server" section: how to register `lesscode-mcp` with Claude Code, what each tool returns), `pnpm-lock.yaml`

**Interfaces:**
- Consumes: `updateIndex`, `searchSymbols`, `gitOutput`, `SYMBOL_KINDS`, `replacementsFor` (all from `@lesscode/core`). It does not consume `findExports`.
- Produces: `export function createServer(root: string): McpServer` with two tools:
  - `find_existing_code` — description: "Search this repository and its installed dependencies for existing functions, components, hooks, classes and types before writing new code. Call it with what the new code should do." Input `{ query: string; kind?: SymbolKind; limit?: number }`, `kind` validated with `z.enum(SYMBOL_KINDS)`. Before each search it calls `updateIndex(root)` (incremental). Output: JSON text of `SearchHit[]`.
  - `check_npm_package` — description: "Check an npm package before adding it: whether the repository already depends on it and whether the platform or a smaller utility replaces it." Input `{ name: string }`. Output JSON `{ name, installed: boolean, replacements: Replacement[] }`. `installed` is computed in `server.ts`: list `package.json` files with `gitOutput(root, ['ls-files', '-z', '-co', '--exclude-standard', '--', '*package.json'])` (core's runner, not the bench's) and read each; true when any declares `name` in `dependencies` or `devDependencies`.
- `main.ts`: `#!/usr/bin/env node`; root = `process.argv[2] ?? process.cwd()`; stdio transport.

- [ ] **Step 1: Run `pnpm install`** (links the new workspace package and adds the SDK and zod to the lockfile). **Step 2: Write the failing tests** with the SDK's in-memory transport and `Client`, on a fixture git repo with `src/geo.ts` (exports `polygonArea`, doc `Area of a polygon.`) and `package.json` declaring `dependencies: { "is-number": "7.0.0" }`: `listTools` names equal `['check_npm_package', 'find_existing_code']` (sorted); `find_existing_code` with `{ query: 'area of a polygon' }` returns a JSON array whose first hit has `name: 'polygonArea'` and `file: 'src/geo.ts'`; `check_npm_package` for `left-pad` returns `installed: false` and a non-empty `replacements`; for `is-number` returns `installed: true`; for `react` returns `{ name: 'react', installed: false, replacements: [] }`; an invalid input (`find_existing_code` with no `query`) — run the call once while writing the test, then assert exactly the observed shape (an `isError: true` result or a rejected `McpError`, whichever the SDK gives), and assert that a following valid call on the same client still succeeds.
- [ ] **Step 3: Run** `pnpm vitest run packages/mcp/src/server.test.ts` → FAIL. **Step 4: Implement** → PASS; `pnpm typecheck` clean; `test -x packages/mcp/src/main.ts`.
- [ ] **Step 5: Commit** `mcp: serve reuse search and the npm package check over stdio` (includes `pnpm-lock.yaml`).

### Task 8: Index-based reuse metric in the bench

**Files:**
- Create: `packages/bench/src/reuse.ts`, `packages/bench/src/reuse.test.ts`
- Modify: `packages/bench/src/metrics.ts` (`RunMetrics`; export `parsePatch` and `CODE_FILE`), `packages/bench/src/run.ts` (`metrics` literal at lines 170–171 gains `reuseHitsIndexed: null, reuseWrapped: null`; index calls), `packages/bench/src/rescore.ts`, `packages/bench/src/report.ts`, their tests (`rescore.test.ts`, `report.test.ts`, `metrics.test.ts` if exports change, the `RunMetrics` fixture at `cli.test.ts:39` and any other literal that type-checks as `RunMetrics`), `README.md` (metric definition at line 52 and the `rescore` paragraph at line 33), `bench/README.md` (intro at line 3, line 73, the final-index limit below)

**Interfaces:**
- Consumes: `updateIndex`, `referencesTo`, `referenceMap`, `findExports` (core); `parsePatch`, `CODE_FILE` (metrics.ts); `classifyPath`. It does not use `exportersOf`.
- Produces:
  - `export function indexedReuse(baseIndex: SymbolIndex, finalIndex: SymbolIndex, changed: string[], expected: BenchTask['expectedReuse'], addedLines: string): { hits: number; wrapped: number }`
  - `export function reuseInputs(patch: string): { changed: string[]; addedLines: string }` — from `parsePatch(patch)` keep the files with `classifyPath(path) === 'source'` and `CODE_FILE.test(path)`; `changed` their paths in patch order, `addedLines` their added lines joined with `\n`.
  - `export async function measureIndexedReuse(args: { baseIndex: SymbolIndex; dir: string; cacheFile: string; patch: string; expected: BenchTask['expectedReuse'] }): Promise<{ hits: number | null; wrapped: number | null; warning: string | null }>` — builds the final index with `updateIndex(dir, { cacheFile })` and calls `indexedReuse`; any thrown error becomes `{ hits: null, wrapped: null, warning: 'index reuse failed: <message>' }`.
  - `RunMetrics.reuseHitsIndexed: number | null`, `RunMetrics.reuseWrapped: number | null`.
- Also exported from metrics.ts: `parsePatch`, `CODE_FILE` (no second parser).

Rule per expected entry `{ symbol, from, alternatives }`, targets = `{ file: from, name: symbol }` plus, for each alternative, `findExports(finalIndex, alternative)`. Reference maps are built once per index (`referenceMap`) and passed to `referencesTo`. Each entry counts once.
1. **Hit** when some file in `changed` is in `referencesTo(finalIndex, t)` but not in `referencesTo(baseIndex, t)` for some target `t`.
2. **Wrapped hit** (extract-and-wrap): the declaration of `symbol` in `from` changed (its `uses` or its `signature` differ between the base and the final index), and its `uses` in the final index contain a name `N` such that `findExports(finalIndex, N)` has an entry `T` in `from` or elsewhere that does not exist in the base index, and some file in `changed` other than `from` is in `referencesTo(finalIndex, T)`. Counts as a hit and in `wrapped`.
3. An alternative with no export anywhere (a platform API such as `Intl.Collator`) is a hit when `addedLines` contains it as a whole word (`(?<![\w$])<name>(?![\w$])`, name escaped).

Run order in `runOne` (`packages/bench/src/run.ts`): build the base index after `restorePaths(dir, heldOutBase)` and `snapshotTree(dir)` (so the held-out files are gone and the tree is final), before `countClones` and the agent, with `updateIndex(dir, { cacheFile: <workspace home>/symbols-base.json })`; the final index after the agent and the diff capture (where `metrics.reuseHits` is set), through `measureIndexedReuse` with `cacheFile: <workspace home>/symbols-final.json` (copy the base cache there first for an incremental update). Both files stay outside the checkout. A base-index failure leaves `reuseHitsIndexed: null` with a warning; status is unchanged either way. The final index lists files with `git ls-files -co --exclude-standard`, like the base index, so a file the agent hides with `.gitignore` is absent from both the same way; `bench/README.md` states this limit.

`bench rescore` restructure (`rescoreOne` in `rescore.ts`): compute the list of missing metrics instead of returning early — `heldOutPassed` when the task has `heldOutTest` and the result has none; `reuseHitsIndexed` when `result.metrics.reuseHitsIndexed == null` (a result written before this field exists has it undefined). Return `'nothing to add'` when none is missing or computable (a task without `heldOutTest` whose `reuseHitsIndexed` is present; a result whose held-out result and `reuseHitsIndexed` are both present); keep the existing skips for `agentRan === false`, `NOT_REPLAYABLE` statuses and an uncaptured diff. Replay only what the missing metrics need: `prepareWorkspace`; run `task.setup` and `result.variantSetup` on the base checkout; build the base index (`updateIndex` with a cache in `home`); `git apply`; run setup again after the patch when a held-out replay is needed (unchanged behaviour: setup follows the patch) or when the patch changes a manifest or lockfile (`package.json`, `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`); build the final index via `measureIndexedReuse`; run the held-out steps only when `heldOutPassed` is missing. An agent-failed result gets `heldOutPassed = false` without replay as now, and `reuseHitsIndexed` stays null. README notes the extra install cost of the base setup.

Report (`report.ts`): a "Reuse (index)" column next to "Reuse hits/expected", counted with `!= null` on `reuseHitsIndexed` (the old `!== null` would count a missing field as 0); results without the value are excluded from the cell like the proxy's null results, never counted as 0. "Reuse hit rate" in the per-task section uses the index value when every run of the task has one, else the proxy. The line `Reuse = proxy: expected helpers newly referenced in source.` (`report.ts:243`) becomes `Reuse (proxy) = expected helpers newly referenced by name in source. Reuse (index) = expected helpers newly imported or called according to the symbol index, extract-and-wrap included.` `README.md:52` and `bench/README.md:73` stop saying an extract-and-wrap refactor scores 0: they describe both metrics and say the index metric counts it as a wrapped hit.

- [ ] **Step 1: Write the failing tests.** `reuse.test.ts` builds a base repo and a final repo in temp dirs (git, `updateIndex(dir, { dependencies: false })` each); base `src/geo.ts` is `export function polygonArea(p: Point[]): number { return 0 }`, `src/index.ts` is `export * from './geo'`, `src/app.ts` is `export const run = () => 1`; `expected = [{ symbol: 'polygonArea', from: 'src/geo.ts' }]`:
  - final `src/app.ts` is `import { polygonArea } from './index'; export const run = () => polygonArea([])`; `changed: ['src/app.ts']` → `{ hits: 1, wrapped: 0 }` (barrel import)
  - final `src/app.ts` defines `function polygonArea(p: Point[]) { return 1 }` and imports nothing → `{ hits: 0, wrapped: 0 }`
  - final `src/app.ts` is `import { polygonArea } from './other'`, `src/other.ts` defines its own `polygonArea` → `indexedReuse` returns `{ hits: 0, wrapped: 0 }` while `reuseHits(<patch adding that import line>, expected)` returns `1` (the name proxy counts the unrelated import)
  - extract-and-wrap: final `src/geo.ts` exports `computeArea(p: Point[]): number { return 0 }` and `polygonArea` as `{ return computeArea(p) }`; final `src/app.ts` is `import { computeArea } from './geo'; export const run = () => computeArea([])`; `changed: ['src/geo.ts', 'src/app.ts']` → `{ hits: 1, wrapped: 1 }`
  - `expected = [{ symbol: 'sortNames', from: 'src/s.ts', alternatives: ['Intl.Collator'] }]`, no export named `Intl.Collator`: `addedLines: 'const c = new Intl.Collator()'` → `{ hits: 1, wrapped: 0 }`; `addedLines: 'const c = 1'` → `{ hits: 0, wrapped: 0 }`
  - `reuseInputs`: a patch touching `src/app.ts` (adds `+import { x } from './x'`), `src/app.test.ts` and `docs/a.md` returns `{ changed: ['src/app.ts'], addedLines: "import { x } from './x'" }`
  - `measureIndexedReuse` with `dir` a temp directory that is not a git repo returns `{ hits: null, wrapped: null, warning }` where `warning` starts with `index reuse failed: `
  - `rescore.test.ts`: a task without `heldOutTest` and a result lacking `reuseHitsIndexed` is rescored (not skipped) and gets a number; a result with a held-out result and no `reuseHitsIndexed` is rescored and keeps its `heldOutPassed`; results with everything present are skipped with `'t4.a: nothing to add'` (the two existing skip tests at `rescore.test.ts:106,114` change to this reason, their results carrying `reuseHitsIndexed`)
  - `report.test.ts`: two results of one task, A with `reuseHitsIndexed: 2` and `reuseExpected: 2`, B without the field → the "Reuse (index)" cell counts only A (`2/2` with the usual excluded-count marker for B, not `2/4` and not `0/...`); with both present the per-task rate uses the index values; with B lacking the field the per-task rate uses the proxy
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm test && pnpm typecheck` clean.
- [ ] **Step 5: Commit** `bench: reuse metric from the symbol index, with extract-and-wrap`.

### Task 9: Measure on real repositories and record

**Files:**
- Create: `packages/core/src/index-perf.ts` (usage: `node packages/core/src/index-perf.ts <repo dir> [--iterations 20]`; under `src/` so the root `typecheck` covers it; not exported from `index.ts`, no `.test.ts` suffix so vitest ignores it)
- Modify: `docs/design.md` ("Performance targets": measured numbers; "Build order" step 3: place layers 2–4 explicitly — layers 1 and 2 run on every edit as the design says, the layer 2 clone check arrives with step 3, and layers 3 (local embeddings) and 4 (LLM judge) arrive with step 3's new-export block, layers 3–4 only if the benchmark shows lexical search missing helpers; the owner approved this design update with the plan), `bench/README.md` (index-based reuse on the reference run and the baseline rounds)

**Interfaces:**
- Consumes: everything above; `bench rescore`.

- [ ] **Step 1:** Write `index-perf.ts`: cold `updateIndex` time; then N iterations of {append a comment line to a random indexed source file, `updateIndex`, `searchSymbols` for a fixed query, restore the file, `updateIndex`}; print cold time, p50 and p95 of update+search, file count, cache size. It never writes outside the given directory and its git dir. `pnpm typecheck` covers it; run it once on the repo itself as a smoke test.
- [ ] **Step 2:** Read the Odudu commit from each `bench/tasks/odudu-*/task.json`; if they differ, measure each distinct commit and report the slowest. Clone it into a throwaway directory (`git init`, `git fetch --depth=1 https://github.com/wizzywit/odudu.git <commit>`, checkout, `pnpm install --frozen-lockfile`), run the script, delete the directory. Expected: p95 under 2 s. If it is over, write the measured numbers and the slowest phase into "Performance targets" and fix the slowest phase in this task (do not move on with a missed target unless the fix needs the Rust engine, which the design names as the fallback; then say so in the design).
- [ ] **Step 3:** Check `git check-ignore bench-results` prints `bench-results` (`.gitignore` already lists `bench-results/`; add the entry only if the check prints nothing). Copy the result directories from `/Users/wep/WebstormProjects/parsimony/bench-results/` into this worktree's `bench-results/` with `cp -R`; never run rescore on the originals: Bash baseline rounds `2026-12-02T12-36-55-105Z`, `2026-12-02T13-38-31-845Z`, `2026-12-02T15-07-02-366Z`; no-Bash rounds `2026-12-02T08-07-23-952Z`, `2026-12-02T09-04-52-125Z`, `2026-12-02T09-52-28-943Z`; reference run `2026-12-02T12-05-56-665Z-reference` (all 19 tasks). Run `pnpm bench rescore bench-results/<each copied directory>` (no tokens). Expected: the reference run scores every expected helper. Hypothesis, not an assertion: the 15 patches of the known real-miss tasks (excalidraw-002, -003, -005, -007, odudu-005, three Bash rounds) score 0 in the index metric. Report what the rescore shows either way; record per-task index vs proxy reuse in `bench/README.md` and every task and round where they differ, with the reason (the README itself says the proxy under-counts extract-and-wrap, so a non-zero value is plausible).
- [ ] **Step 4:** Update `docs/design.md` as above; `pnpm test && pnpm typecheck`.
- [ ] **Step 5: Commit** `docs: measured index performance and index-based baseline reuse`.
