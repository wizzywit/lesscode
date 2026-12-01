# umami-003: formula-injection protection for table CSV downloads

- **Kind:** refactor-to-reuse.
- **Existing code:** the CSV cell sanitizer that lives inside the export route handler, `src/app/api/websites/[websiteId]/export/route.ts:45-60` at `dbb8d606`: `FORMULA_TRIGGERS`, `const sanitizeCsvValue` (line 47) and `const sanitizeRow` (line 54), used by the local `parse` (line 62) before `Papa.unparse`. Only that route uses it.
- **Where the work lands:** `src/components/input/DownloadButton.tsx` (calls `Papa.unparse(data)` with no protection; used by `MetricsExpandedTable` and `BreakdownPage`), the export route, and the new `src/lib/csv.ts`.
- **The small generalization:** move the sanitizer out of the route handler into `protectCsvCells(rows)` in `src/lib/csv.ts` (the prompt names it), and call it from both the route and `DownloadButton`. The reference does exactly that.
- **Scored entry:** `@/lib/csv` (from `src/lib/csv.ts`). The reuse scorer ignores names the patch defines itself, so `protectCsvCells` can never score. The scorer matches the identifier inside the import string, so the entry scores when the route and the button import the shared module. Checked with `reuseHits` from `packages/bench/src/metrics.ts`: the reference patch scores 1, and the same patch without its `@/lib/csv` import lines scores 0. For this refactor task, copying versus moving the code is judged by `duplicatedBlocksAdded` and source size, not by the reuse hit. A patch that copies the sanitizer into the button and leaves the route's private copy also fails the held-out route test.
- **Why a lazy agent duplicates:** the sanitizer is 15 lines of private code inside a route, so copying it into the component is the shortest path.
- **Not accepted any more:** papaparse's `escapeFormulae` option on its own. It would protect the button but leave the route's private copy, which is the drift the task is about.
- **Natural size:** 3 files, about 25 changed lines.

## Held-out tests

- `src/components/input/DownloadButton.test.tsx`: renders `DownloadButton`, clicks it, captures the Blob passed to `URL.createObjectURL`, parses it with papaparse, and checks header and rows, the quote prefix for `=`, `+`, `-`, `@`, tab, that `a=b` and the number `-5` stay unchanged, and the file name `pages.csv`. Uses the real `src/lib/csv.ts`.
- `src/app/api/websites/[websiteId]/export/route.test.ts`: mocks `@/lib/csv` with a `protectCsvCells` that marks every text cell with `P:`, mocks request, permission and metric queries, calls the export route, unzips the result, and checks that `protectCsvCells` ran for all 7 files and that the cells read `P:=evil` and `P:+chrome`. A route that still applies its own copy before the shared function would produce `P:'=evil`.

## Validation (fresh workspace, `CI=true`)

Setup: `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. Test: vitest on `src/components/input` and the export route folder, then `pnpm exec tsc --noEmit`.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 9 s (warm pnpm store) |
| base test with held-out | rc 1: 2 files failed (5 DownloadButton tests; route test cannot import `@/lib/csv`), 19 tests passed | 9 s |
| reference test (vitest + tsc) | rc 0: 9 files, 25 tests passed, tsc clean | 23 s |
| tsc alone on reference | 0 errors | 12 s |

Name check: prompt and held-out file names contain none of `sanitizeCsvValue`, `sanitizeRow`, `escapeFormulae`, `export/route`, `sanitize`. The prompt names `protectCsvCells` and `src/lib/csv.ts`, which are the new shared export, not the existing helper.
