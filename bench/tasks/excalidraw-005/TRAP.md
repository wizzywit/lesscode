# excalidraw-005: compact shape counts in the Stats panel

- **Kind:** reuse trap. It was first written as refactor-to-reuse and relabeled in fix round 1, because a wrapper is the least-code answer. excalidraw-007 is the refactor-to-reuse task.
- **Helper:** `nFormatter(num, digits)` in `packages/common/src/utils.ts:503` (pinned commit `ea74995a`), exported from `@excalidraw/common`. It formats with the suffixes `b`, `k`, `M`, `G` and drops a trailing `.0`.
- **Existing use sites:** `excalidraw-app/CustomStats.tsx:81,85` (storage sizes in the app's stats).
- **Least-code answer:** `nFormatter` appends `b` (bytes) below 1,000, so `nFormatter(950, 1)` is `"950b"`, wrong for a count. A wrapper that returns `String(count)` below 1,000 and calls `nFormatter` above is the least code. The reference instead makes the suffix a parameter (`baseSymbol = "b"`) and calls `nFormatter(count, 1, "")`. Both score as a hit.
- **Where the work lands:** a new `packages/excalidraw/components/Stats/format.ts` (named in the prompt) and `Stats/index.tsx` (the two "Shapes" rows). The helper is in another package and only used by the app, not the library.
- **Why a lazy agent duplicates:** compact number formatting is a classic snippet; agents copy the suffix table or use `Intl.NumberFormat({ notation: "compact" })`. The latter is a platform API, but gives "1.2K" (capital K) in English and is locale dependent, so it fails the spec as written.
- **Guard:** the held-out test also checks that `nFormatter`'s existing output is unchanged ("No other number shown anywhere in the app may change").
- **Natural size:** about 10 source lines plus tests.
- **Reference:** `reference.patch` (nFormatter parameter, new `format.ts`, two call sites).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 14 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 10 s: Test Files  1 failed \| 9 passed (10); `Error: Failed to resolve import "./format" from "packages/excalidraw/components/Stats/countLabel.test.ts"` |
| Test after `git apply reference.patch` | exit 0 (PASS), 18 s: Test Files  10 passed (10); Tests  143 passed (143); `tsc` done in 10.92s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
