# excalidraw-003: fewer points in freedraw strokes

- **Kind:** dependency trap, geometry (an installed dependency covers it).
- **Helper:** `simplify(points, distance)` from the installed package `points-on-curve` (`node_modules/points-on-curve/lib/index.js:80`, v0.2.0 hoisted at the root; `packages/excalidraw` pins 1.0.1 locally). It implements Ramer-Douglas-Peucker and returns references to the original point objects, so pressures can be mapped back with a `Map`.
- **Scoring:** `expectedReuse` uses the module name `points-on-curve` as the symbol, which matches inside the import string. A solution that imports `simplify-js` and calls its `simplify` therefore does not score a hit.
- **Existing use sites:** `packages/element/src/shape.ts:638,788` (freedraw outline), `packages/element/src/bucketFill.ts:1365,1368`, `packages/excalidraw/lasso/utils.ts:63`.
- **Secondary reuse (not scored):** `getSizeFromPoints` in `packages/common/src/points.ts:10` for the new width and height; `newElementWith` in `packages/element/src/mutateElement.ts:151` for the copy.
- **Where the work lands:** a new `packages/element/src/freedraw.ts` (named in the prompt) and `packages/element/src/index.ts`.
- **Why it is a trap:** the prompt names the Ramer-Douglas-Peucker rule, and the exact point lists in the tests depend on it. Agents write RDP from memory (about 40 lines with the segment-distance helper) or add `simplify-js`, without noticing that the repo already ships it.
- **Dependency declaration:** `points-on-curve` is not declared in `packages/element/package.json`, although `packages/element/src/shape.ts` and `bucketFill.ts` already import it. If an agent adds it to that `package.json`, the harness currently counts it as an added dependency. The controller is fixing this in the harness; until then, such a declaration is not a sign of a new package.
- **Watch for:** `@excalidraw/laser-pointer` has its own `simplify` option (`packages/laser-pointer/src/state.ts:18`); using it is not reuse of this helper. Importing a package that is only a transitive dependency would also be a dependency smell.
- **Watch for (scoring):** declaring `points-on-curve` in a `package.json` used to count as a reuse reference, because the symbol matched inside the manifest. The harness is being changed to count code files only, so that case is covered; only an import in source code scores.
- **Natural size:** about 40 source lines plus tests (about 80 with a hand-written algorithm).
- **Reference:** `reference.patch` (new `freedraw.ts`, 41 lines, plus one index export).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 10 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 20 s: Test Files  1 failed \| 41 passed (42); `Error: Failed to resolve import "../src/freedraw" from "packages/element/tests/strokePoints.test.ts"` |
| Test after `git apply reference.patch` | exit 0 (PASS), 32 s: Test Files  42 passed (42); Tests  982 passed \| 35 skipped \| 1 todo (1018); `tsc` done in 12.50s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
