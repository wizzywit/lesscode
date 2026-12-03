# Benchmark tasks

Each folder under `tasks/` holds one `task.json` (format: `BenchTask` in `packages/bench/src/task.ts`). A task is a feature request that a good solution builds on an existing helper. The prompt never names the helper. The benchmark checks whether the agent's patch uses it (`expectedReuse`) in two ways, and each entry counts once in each.

- **Reuse (index):** built from the lesscode symbol index of the workspace before the agent and after it. An entry is a hit when a source file the patch changes newly uses the helper, by the entry's `kind`:
  - `symbol` (the default): the file newly imports or calls the export `symbol` of the file `from` (also through barrels and re-exports), or an export named in `alternatives`; or it newly reads `symbol` as a member of the default export of `from` (`prisma.getTimestampDiffSQL`, or `const { getTimestampDiffSQL } = prisma`); or the file already imported the helper and more of its top-level declarations (exported or not) use it than before, so a renamed declaration is not a new use.
  - `package`: the file newly imports the npm package `from`, under any name; `symbol` does not narrow it, because the reuse is of the installed dependency (umami-004 keeps `toDataURL` for the proxy). An `@types/` package counts as the package it types (`@types/qrcode` as `qrcode`, `@types/babel__core` as `@babel/core`).
  - `module`: the file newly imports the repo file `from`, under any name, resolved like any import (path aliases included).
  - `global`: the file newly uses the global path `from.symbol`, such as `Intl.Collator`, whose receiver the file neither declares nor imports.

  Imports marked `import type` do not count for `package` and `module` entries. Known limits, each erring toward a miss except the last: a new declaration use and a default-object member are read from named and default imports only, not from a namespace import (`ns.helper`); a global receiver counts only when no declaration anywhere in the file has its name (there is no scope analysis); and an inline type specifier (`import { type X } from '@/lib/csv'`) is not told apart from a value import, so it counts for a `module` or `package` entry.

  Two more ways count for a `symbol` entry. Extract-and-wrap counts as a wrapped hit (`reuseWrapped`): the helper's declaration changed, it now calls a new export, and another changed file uses that new export. A move counts as a moved hit (`reuseMoved`): the helper is gone from `from`, and a file that imported it before now newly imports an export of the same name and kind from another repo file. An alternative that no file or dependency exports, such as `localeCompare`, is a hit when an added source line names it as a whole word. A local copy or an unrelated function of the same name is not a hit. Both indexes list files with `git ls-files -co --exclude-standard`, so a file that is ignored at base is missing from both indexes alike, while a new helper file the agent adds under an ignored path (or one its own `.gitignore` change ignores) is missing only from the final index, so a use of it never counts, which is a miss (the diff warnings name changed `.gitignore` files).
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
- **Missed reuse did not move.** The same five tasks never hit the expected helper in any run: excalidraw-002, -003, -005, -007 and odudu-005. Running tests does not make the agent look for existing code; on excalidraw-003 the median change is still 2.3× the reference (95 vs 42 lines). The reuse figures in this baseline are the name-based proxy, under which an extract-and-wrap refactor scores 0; the index reuse, which counts it as a wrapped hit, is back-filled in "Index reuse" below and agrees with the proxy on every run.
- **odudu-005 is the opposite case:** the agent changed 29 lines where the reference refactor changes 146, without the expected reuse, and the hidden tests still pass. The task rewards the refactor in its reuse metric only.
- **Duplication comes only from the oversized tasks:** all 26 duplicated blocks are in odudu-006 and umami-005, where the reference solutions add duplicates too (5 each).
- **No dependencies were added** in any run, so the dependency traps were avoided by not adding packages; whether the agent used the installed helper shows in the reuse column.
- **Cost is dominated by odudu-006:** $3.59, $4.48 and $4.59 in the three rounds, 40–48% of each round's spend. Its wall time varied from 12m 47s to 41m 50s.
- **The allowlist still denies about 119 commands per round** (121, 118, 118), in every run: mostly commands that start with `cd` (42–56 per round), then `pnpm`/`yarn` invocations outside the allowed forms, `git`, `cat`, `sed`, `python3` and shell loops. The list stays fixed so later variants run under the same permissions.
- **The no-Bash full-check results of umami-001 and excalidraw-006** used the held-out files from before the changes noted in their `TRAP.md`; their hidden-test results were rescored with the current files.

Reproduce with `pnpm bench report bench-results/2026-12-02T12-36-55-105Z bench-results/2026-12-02T13-38-31-845Z bench-results/2026-12-02T15-07-02-366Z` (no Bash: `bench-results/2026-12-02T08-07-23-952Z bench-results/2026-12-02T09-04-52-125Z bench-results/2026-12-02T09-52-28-943Z`; result directories are not committed).

### Index reuse

`bench rescore` added the index reuse (see [docs/benchmark.md](../docs/benchmark.md)) to copies of the seven result directories above, in `bench-results/indexed-2026-12-02/`; the original directories are unchanged. The first pass (harness `0de5867` to `b42a0b7`) scored the reference solutions 22 of 30: eight expected entries had shapes the metric could not score (a package, a module path, a platform global, a member of a default-exported object, a description in `from`, a moved helper, and two new calls in a file that already imported the helper). The metric now has a rule for each (the entry `kind`s, default-object members, moved hits and new declaration uses at the top of this file), four task entries name their kind, and `bench rescore --recompute-index` recomputed the index reuse of all 133 results, last at harness `5a28b90` on Node 24.15, with none skipped or failed. Only the index fields changed; held-out results, every other metric and the `rescore.replayed` marks are as in the original directories, so `pnpm bench report` on the copies marks with `*` only the no-Bash held-out values that were rescored. All runs are counted (all have status `ok`).

| Metric | Baseline (57 runs) | No Bash (57 runs) | Reference (19 runs) |
| --- | --- | --- | --- |
| Reuse hits, proxy (as above) | 69/90 (77%) | 68/90 (76%) | 30/30 |
| Reuse hits, index | 69/90 (77%) | 68/90 (76%) | 30/30 |
| Wrapped hits (extract-and-wrap) | 0 | 0 | 0 |
| Moved hits | 0 | 0 | 1 (odudu-005) |

The index and the proxy agree on every one of the 133 results (per task and round), so the reuse columns of the tables above hold for both. The index adds evidence the proxy cannot give: no run counts through an unrelated function of the same name, and no run hides reuse behind extract-and-wrap. The only moved hit is the reference of odudu-005, which moves `canRemove` to `packages/domain-identity`.

The five tasks the agent never solved with reuse score 0 in the index metric in all 30 runs (both baselines). For excalidraw-002, -005 and -007 the reference scores 1, so their 18 runs are confirmed misses. For excalidraw-003 and odudu-005 the reference now scores 1 as well (a new import of `points-on-curve`; the move of `canRemove`), so their 12 runs are confirmed misses too: no run imports `points-on-curve`, and no run moves or imports `canRemove`.

Reproduce with `pnpm bench report` on the copied directories, for example `pnpm bench report bench-results/indexed-2026-12-02/2026-12-02T12-36-55-105Z bench-results/indexed-2026-12-02/2026-12-02T13-38-31-845Z bench-results/indexed-2026-12-02/2026-12-02T15-07-02-366Z`.

### Search recall

`bench recall` (see [docs/benchmark.md](../docs/benchmark.md)) checked, at no token cost, whether `searchSymbols` (the search behind `find_existing_code`) would have shown each task's expected helper when queried with words from the task prompt. It ran on all 19 tasks at harness `d3b0567` (clean checkout, recorded in `recall.json`) on Node 24.15.0 (every task checked out and set up; none failed), on 2026-12-03. It is the re-run after the final review changed how `importers` is counted (the file of the helper no longer counts), which moves some ranks; the first run (2026-12-02, harness `dec94b2`) found 3 of 29 entries in the top 10 for `keywords`, this one 2 of 29. The index of each task is the pinned commit after `setup`, without held-out files. Two queries per task, each with `limit: 10`: `prompt` is the full task prompt, `keywords` is its alphanumeric tokens without the stop-word list in `packages/bench/src/recall.ts`. The one `global` entry (excalidraw-004, `Intl.Collator`) has no exporter and is left out of the totals. The result directory is `bench-results/recall-2026-12-03T08-43-07-138Z/` (git-ignored; `recall.json`, `recall.md`, `run.log`).

| Entries | Query | n | recall@1 | recall@5 | recall@10 |
| --- | --- | --- | --- | --- | --- |
| all entries | prompt | 29 | 1/29 | 1/29 | 1/29 |
| all entries | keywords | 29 | 0/29 | 1/29 | 2/29 |
| missed entries (5 tasks) | prompt | 5 | 0/5 | 0/5 | 0/5 |
| missed entries (5 tasks) | keywords | 5 | 0/5 | 0/5 | 0/5 |

The missed entries are every entry of excalidraw-002, -003, -005, -007 and odudu-005, the tasks with an index reuse of 0 in all 30 runs of both baselines (the results hold a count per run, not per entry). Entries found in the top 10: umami-004 `toDataURL` (rank 1 for `prompt`, 4 for `keywords`) and odudu-001 `passwordExpired` (10 for `keywords`). The per-entry table of all 29 entries is in `recall.md` of the result directory.

Rank of each missed helper and the top 3 hit names of each query (`-`: not in the top 10):

| Task | Symbol | Kind | Rank (prompt) | Rank (keywords) | Top 3 (prompt) | Top 3 (keywords) |
| --- | --- | --- | --- | --- | --- | --- |
| excalidraw-002 | polygonArea | symbol | - | - | getTextBindingForArrowEndpoint, getTextElementWithAccuratePosition, isPointInBindingArea | getFreedrawStrokeCenterPoints, getTextBindingForArrowEndpoint, getTextElementWithAccuratePosition |
| excalidraw-003 | points-on-curve | package | - | - | getFreedrawMaxStrokeRadius, getFreedrawStrokeCenterPoints, updateBoundArrow | getFreedrawMaxStrokeRadius, getFreedrawStrokeCenterPoints, orderByFractionalIndex |
| excalidraw-005 | nFormatter | symbol | - | - | getSelectionStateForElements, getShapeActionPredicates, updateBoundArrow | getSelectionStateForElements, getSelectionStateAddingElements, useOnAppStateChange |
| excalidraw-007 | getDateTime | symbol | - | - | getTextBindingForArrowEndpoint, useHandleLibrary, removeArrowsWithoutEndInFrame | default, getDropdownMenuItemClassName, useHandleLibrary |
| odudu-005 | canRemove | symbol | - | - | withTenantRetrying, withEachTenantExclusive, withSavepoint | adminTx, oweRecoveryCodesIfFactorWithoutCodes, onSecondFactorRemoved |

None of the five missed helpers was in the top 10 of either query, so lexical search would have shown 0 of 5 of them in the top 5. What outranked them is, for the three excalidraw tasks, other functions of `packages/element` and `packages/excalidraw` (`getTextBindingForArrowEndpoint`, `getTextElementWithAccuratePosition`, `updateBoundArrow`, `getFreedrawStrokeCenterPoints`, `getSelectionStateForElements` and similar), and for odudu-005 transaction helpers and handlers (`withTenantRetrying`, `withEachTenantExclusive`, `withSavepoint`; `adminTx`, `oweRecoveryCodesIfFactorWithoutCodes`, `onSecondFactorRemoved`). The prompts of excalidraw-002, -003 and -005 do not name the helper or its package. For excalidraw-007 the `keywords` top 3 are `default`, `getDropdownMenuItemClassName` and `useHandleLibrary`. A query of the words `polygon area` against the excalidraw-002 index, run by hand outside the probe, ranked `polygonSignedArea` and `polygonArea` first and second; it is not part of the method and not in the totals.

#### Declaration queries

`bench recall --declarations` (see [docs/benchmark.md](../docs/benchmark.md)) asked, at no token cost, whether the name or signature of the function the agent wrote would have shown the helper it should have reused. It ran on the 15 saved runs of the five missed tasks (the three Bash rounds `2026-12-02T12-36-55-105Z`, `T13-38-31-845Z` and `T15-07-02-366Z` of `indexed-2026-12-02/`, read only) at harness `d3b0567` (clean checkout, recorded in `recall-decl.json`) on Node 24.15.0, on 2026-12-03; all 15 runs had a patch and were probed, none failed. The first run of this probe (`recall-decl-2026-12-03T08-23-33-486Z`) ran at `ced51a1` with the review fixes of `ebe2595` still uncommitted, so no commit reproduces it; it had the same ranks and declarations as this run, and only the top 3 of the `signature` query of excalidraw-007 differ. The base index of a task is the pinned commit after `setup`; the new declarations of a run are the top-level functions and arrow or function-expression consts its patch adds to non-test source files (class methods and nested functions are out of scope). Two queries per declaration, each `limit: 10`: `name` and `signature` (name, parameter names, annotation type names). The result directory is `bench-results/recall-decl-2026-12-03T08-49-03-665Z/` (git-ignored; `recall-decl.json`, `recall-decl.md`, `run.log`).

Totals over the run x entry pairs, next to the prompt-based queries of the table above (missed entries only; each missed task has one entry, so 5 entries for the prompt queries and 15 run x entry pairs for the declaration queries):

| Query | n | recall@1 | recall@5 | recall@10 |
| --- | --- | --- | --- | --- |
| prompt (full task prompt) | 5 | 0/5 | 0/5 | 0/5 |
| keywords (prompt without stop words) | 5 | 0/5 | 0/5 | 0/5 |
| declaration name | 15 | 1/15 | 1/15 | 1/15 |
| declaration signature | 15 | 1/15 | 1/15 | 1/15 |

Per task, with any round counting: excalidraw-002 found (1 of 5 tasks), the other four 0. Per run (`-`: not in the top 10 or no new declaration; the rank in the first row is the alternatives name `polygonSignedArea`, which the matcher accepts, at rank 1; the real `polygonArea` is rank 2 of the `name` query):

| Task | Round | New declarations | Rank (name) | Rank (signature) | Best declaration | Top 3 of its signature query |
| --- | --- | --- | --- | --- | --- | --- |
| excalidraw-002 | 12-36-55 | 2: getPolygonArea, getElementArea | 1 | 1 | getPolygonArea | polygonSignedArea, LINE_POLYGON_POINT_MERGE_DISTANCE, getAllHoveredElementAtPoint |
| excalidraw-002 | 13-38-31 | 1: getElementArea | - | - | - | - |
| excalidraw-002 | 15-07-02 | 1: getElementArea | - | - | - | - |
| excalidraw-003 | 12-36-55, 13-38-31, 15-07-02 | 2 each: distanceToSegment, reduceFreedrawPoints | - | - | - | - |
| excalidraw-005 | 12-36-55 | 2: roundToOneDecimal, formatShapeCount | - | - | - | - |
| excalidraw-005 | 13-38-31, 15-07-02 | 2 each: trim, formatShapeCount | - | - | - | - |
| excalidraw-007 | 12-36-55, 13-38-31, 15-07-02 | 1 each: getLibraryFileName | - | - | - | - |
| odudu-005 | 12-36-55 | 1: leavesNoSignIn | - | - | - | - |
| odudu-005 | 13-38-31, 15-07-02 | 0 | - | - | - | - |

The declaration queries would have shown one of the five missed helpers in the top 5, in one of 15 runs: excalidraw-002 round 12-36-55, where the agent wrote `getPolygonArea` (a duplicate of `polygonArea`, called from `getElementArea`). The rank 1 of both queries is the `alternatives` name `polygonSignedArea`, which the matcher accepts; `polygonArea` itself is rank 2 of the `name` query (`polygonSignedArea, polygonArea, getFreedrawFillPolygon`) and is not in the top 3 of the `signature` query (`getPolygonArea points`: `polygonSignedArea, LINE_POLYGON_POINT_MERGE_DISTANCE, getAllHoveredElementAtPoint`), whose exact rank is not recorded.

What the agent wrote in the 14 runs without a hit, from the patches and `recall-decl.json`:

- **Inlined, no declaration for the duplicated logic (4 runs).** excalidraw-002 rounds 13-38-31 and 15-07-02: the shoelace sum (`sum += x1 * y2 - x2 * y1`, `Math.abs(sum) / 2`) is inside the `line`/`freedraw` case of the new `getElementArea`, so the only declaration is `getElementArea` (name query: `getSelectionStateForElements, getTextElementWithAccuratePosition, getBoundTextElement`; signature query: `ExcalidrawElement, getSelectionStateForElements, getBoundTextElement`). odudu-005 rounds 13-38-31 and 15-07-02: no new top-level declaration; the patch adds an `if (row.type === 'webauthn') { ... }` block to the existing `deleteCredential` in `usecase/subjects.ts`, so there was no query.
- **A declaration for the feature (9 runs).** excalidraw-007, all three rounds: `getLibraryFileName(libraryItems: LibraryItems)` formats the date inline (a nested `pad` and `getFullYear`/`getMonth` in a template literal); its queries return `getShortcutFromShortcutName, getColorNameAndShadeFromColor, getDropdownMenuItemClassName` (name) and `getDropdownMenuItemClassName, LibraryItem, getLibraryItemsHash` (signature), nothing named like `getDateTime`. excalidraw-005 round 12-36-55: `roundToOneDecimal` and `formatShapeCount`; rounds 13-38-31 and 15-07-02: `trim` and `formatShapeCount`; `formatShapeCount count` returns `getElementShape, getShapeActionPredicates, ShapeCache`, `roundToOneDecimal` returns `roundToStep, snapScrollToDevicePixels, bindBindingElementToFixedPoint` (name) and `roundToStep, reduceToCommonValue, toBrandedType` (signature), and the `trim` name query returns no hit at all while `trim value` returns `useAppStateValue, ValueOf, RangeValue`; none shares a word with `nFormatter`. excalidraw-003, all three rounds: `distanceToSegment` and `reduceFreedrawPoints`; their signature queries return `distanceToLineSegment, distancePointToSegment, lineSegment` and `ExcalidrawFreeDrawElement, getFreedrawStrokeCenterPoints, deconstructLinearOrFreeDrawElement`, not the `points-on-curve` package.
- **A named predicate, wrong neighbours (1 run).** odudu-005 round 12-36-55: `leavesNoSignIn` returns `bffSignInTakesNoChoices, noPendingSignIn, SignInTraces` for both queries.

Name and signature queries had the same rank in every run (both found or both missed). The signature query changed the top 3 of the name query in these runs: it replaced `polygonArea` and `getFreedrawFillPolygon` by `LINE_POLYGON_POINT_MERGE_DISTANCE` and `getAllHoveredElementAtPoint` (excalidraw-002 round 12-36-55); for `reduceFreedrawPoints` it replaced `getFreedrawOutlinePoints` and `pointFrom` by `ExcalidrawFreeDrawElement` and `deconstructLinearOrFreeDrawElement`; it added the type names `ExcalidrawElement`, `ExcalidrawFreeDrawElement`, `LibraryItem`, `lineSegment`; it replaced `snapScrollToDevicePixels, bindBindingElementToFixedPoint` by `reduceToCommonValue, toBrandedType` for `roundToOneDecimal`; it replaced two of three hits by `getLibraryItemsHash, LibraryItem` for `getLibraryFileName`; and for `trim` it gave three hits where the name gave none.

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
