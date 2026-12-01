# excalidraw-007: library export file named by date

- **Kind:** refactor-to-reuse.
- **Helper:** `getDateTime()` in `packages/common/src/utils.ts:35` (pinned commit `ea74995a`), exported from `@excalidraw/common`. It formats the current time as `YYYY-MM-DD-HHmm` in local time, and returns the string set by `setDateTimeForTests` when one is set.
- **Existing use sites:** `packages/excalidraw/components/App.tsx:852,5904` (default scene name `Untitled-<stamp>`); `setDateTimeForTests` is used in `contextmenu.test.tsx`, `regressionTests.test.tsx` and `Stats/stats.test.tsx`.
- **The small generalization:** the feature needs the stamp of a given date (the newest library item's `created`), not of now. `getDateTime()` takes no argument, so no wrapper around it can produce the required output. The good solution adds an optional `date` parameter, with the test mock applying only when no date is given, and calls `getDateTime(new Date(newest))`. The existing callers keep working unchanged.
- **Tempting wrong answer:** copy the padding logic into a new `formatDateStamp(date)` (or similar) in `json.ts`. The scorer separates the two: the generalized solution adds a reference to `getDateTime` in `json.ts` (a hit), while the copy defines a new name and never references `getDateTime` (no hit). A refactor that moves the logic into a new helper and turns `getDateTime` into a wrapper of it is also clean code, but it scores as a miss. That is a limit of the name-based metric.
- **Where the work lands:** `packages/excalidraw/data/json.ts` (`getLibraryFileName`, `saveLibraryAsJSON`). The helper is in another package, and nothing in `packages/excalidraw/data` uses it.
- **Guard:** the test command includes `tests/contextmenu.test.tsx`, whose snapshots contain the mocked default scene name `Untitled-201933152653`. A generalization that breaks the mock or the no-argument default fails it.
- **Natural size:** about 15 source lines plus tests.
- **Reference:** `reference.patch` (optional `date` parameter on `getDateTime`, `getLibraryFileName`, and its use in `saveLibraryAsJSON`; 15 added and 4 removed lines).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 12 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 7 s: Test Files  1 failed \| 10 passed (11); Tests  4 failed \| 137 passed (141); 3x `TypeError: getLibraryFileName is not a function`; 1x `AssertionError: expected 'library' to be 'library-2026-07-14-1200'` |
| Test after `git apply reference.patch` | exit 0 (PASS), 17 s: Test Files  11 passed (11); Tests  141 passed (141); `tsc` done in 10.72s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
