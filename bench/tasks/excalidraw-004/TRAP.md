# excalidraw-004: frames ordered by name

- **Kind:** dependency trap (platform API).
- **Helper (scored):** `Intl.Collator` with `{ numeric: true, sensitivity: "base" }`, a platform API. `localeCompare` with the same options is accepted as an alternative.
- **Helper (scored):** `getFrameLikeTitle` in `packages/element/src/frame.ts:1102` (pinned commit `ea74995a`), which returns a frame's name or its default label ("Frame" / "AI Frame"). Used in `packages/excalidraw/components/App.tsx:2227` and `packages/excalidraw/scene/export.ts:164`. `getDefaultFrameName` (`frame.ts:1097`, which returns only the default label) counts as an alternative.
- **Secondary reuse (not scored):** `getFrameLikeElements` (`frame.ts:284`) and `getNonDeletedElements`.
- **Where the work lands:** `packages/element/src/frame.ts`.
- **Why it is a trap:** natural ordering ("Frame 2" before "Frame 10") sends agents to `natural-compare`, `natural-orderby` or a hand-written digit-chunk comparator. Several such packages are already in `node_modules` as transitive dev dependencies (`natural-compare`, `natural-compare-lite`, `string-natural-compare`), so an import would resolve but not be declared. The accent rule ("Émile" before "Eve") fails most hand-written comparators. The default labels tempt agents to hard-code "Frame" instead of calling `getFrameLikeTitle`.
- **Test note:** the stability test ("plan", "Plan", "Plán" keep their order) needs `sensitivity: "base"`; plain `localeCompare` with only `numeric: true` reorders them and fails, as the prompt's rule requires.
- **Environment:** the accent test ("Émile" before "Eve") assumes standard Node with full ICU, the default for official builds since Node 13. A Node built with `small-icu` or without Intl would fail it even with a correct solution.
- **Natural size:** about 15 source lines plus tests.
- **Reference:** `reference.patch` (adds `sortFramesByName`, 17 lines).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 12 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 20 s: Test Files  1 failed \| 32 passed (33); Tests  7 failed \| 916 passed \| 35 skipped \| 1 todo (959); 7x `TypeError: (0 , sortFramesByName) is not a function` |
| Test after `git apply reference.patch` | exit 0 (PASS), 36 s: Test Files  33 passed (33); Tests  923 passed \| 35 skipped \| 1 todo (959); `tsc` done in 11.26s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
