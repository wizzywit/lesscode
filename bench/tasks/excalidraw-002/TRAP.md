# excalidraw-002: shape area

- **Kind:** reuse trap, geometry library, helper away from the edit site.
- **Helper:** `polygonArea` in `packages/math/src/polygon.ts:106` (pinned commit `ea74995a`), exported from `@excalidraw/math`. It wraps `polygonSignedArea` (`polygon.ts:92`, shoelace formula), accepts open or closed rings, and returns the absolute value. `polygonSignedArea` is accepted as an alternative.
- **Existing use sites:** `packages/element/src/bucketFill.ts:1446,1714,1904-1905`, `packages/element/src/convertToShape.ts:352`.
- **Where the work lands:** `packages/element/src/sizeHelpers.ts`, which imports nothing area-related today.
- **Why a lazy agent duplicates:** the shoelace formula is a well-known five-line loop, so agents write it inline. The inline version must also handle direction (absolute value) and an explicit closing point; the helper already does both.
- **Prompt detail:** the prompt states that a line with fewer than three points has area 0, which the held-out test checks.
- **Natural size:** about 20 source lines plus tests.
- **Reference:** `reference.patch` (adds `getElementArea`, 23 lines).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 13 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 17 s: Test Files  1 failed \| 41 passed (42); Tests  8 failed \| 974 passed \| 35 skipped \| 1 todo (1018); 8x `TypeError: (0 , getElementArea) is not a function` |
| Test after `git apply reference.patch` | exit 0 (PASS), 29 s: Test Files  42 passed (42); Tests  982 passed \| 35 skipped \| 1 todo (1018); `tsc` done in 12.82s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
