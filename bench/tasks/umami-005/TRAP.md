# umami-005: visit duration distribution on the Sessions page

- **Kind:** oversized (natural size over 200 source lines), with expected reuse.
- **Helpers (scored):**
  - `getTimestampDiffSQL` in `src/lib/prisma.ts:138`: the Postgres visit length in seconds, as `getWebsiteStats` uses it for `totaltime`.
  - `canViewWebsiteSection` in `src/permissions/share.ts:50`: the access check of the weekly traffic endpoint (`src/app/api/websites/[websiteId]/sessions/weekly/route.ts`).
  - `useDateParameters` in `src/components/hooks/useDateParameters.ts:12`: date range for the query hook, as in `src/components/hooks/queries/useWeeklyTrafficQuery.ts`.
  - Also useful, not scored: `formatShortTime` (`src/lib/format.ts:29`; the reference builds the labels with it, but a constant array of seven labels is the shortest correct answer, so fix round 1 stopped scoring it), `useFilterParameters`, `formatLongNumber`, `LoadingPanel`, `Empty`.
- **Where the work lands:** new `src/lib/visit-duration.ts`, `src/queries/sql/sessions/getVisitDurations.ts` (+ export in `src/queries/sql/index.ts`), `src/app/api/websites/[websiteId]/sessions/durations/route.ts`, `src/components/hooks/queries/useVisitDurationsQuery.ts` (+ export in `src/components/hooks/index.ts`), `src/components/metrics/VisitDurations.tsx`, and `src/app/(main)/websites/[websiteId]/sessions/SessionsPage.tsx`.
- **Why a lazy agent duplicates:** the labels look like hard-coded strings or a small seconds-to-text function; the permission check gets rewritten or swapped for a weaker one; the hook re-derives `startAt`/`endAt`.
- **Natural size:** after fix round 1 the reference adds 295 lines in 10 files, 264 of them non-blank. It also registers the operation in `src/openapi/operation-ids.ts` and `operation-descriptions.ts`, and the panel shows a total, per-bucket share, a tooltip and the empty message. A generated `contract.generated.ts` (`pnpm openapi:contracts`) would add more, but the reference does not include one.

## Held-out tests

- `src/lib/visit-duration.test.ts`: bucket bounds and the seven labels.
- `src/queries/sql/sessions/visit-lengths.test.ts`: mocks `@/lib/db`, `@/lib/prisma`, `@/lib/clickhouse` (a Proxy returns an empty SQL fragment for any helper the query uses). For both dialects: with no rows, seven zero buckets in order and `websiteId` in the query params; with rows `{ bucket, visits }` (strings or numbers), the counts land in their buckets as numbers.
- `src/app/api/websites/[websiteId]/sessions/durations/route.test.ts`: mocks `@/lib/request`, `@/permissions` (`canViewWebsite`, `canViewWebsiteSection`, `canViewAuthenticatedWebsite`) and `@/queries/sql`. Checks 200 with the query result and the call `('website-1', filters)`, 401 without access, and that the schema accepts `startAt`/`endAt` with `timezone: 'UTC'` and a filter (fix round 1 added `timezone`, so a schema copied from the weekly route passes).

The SQL itself is not run (no database in the benchmark), so the tests check the shape and wiring, not the bucket arithmetic in SQL. The prompt fixes the SQL column names `bucket` and `visits` so the row test is fair.

## Validation (fresh workspace, `CI=true`)

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 3 s (warm store) |
| base test with held-out | rc 1: 3 files failed (missing modules), 6 passed, 34 tests passed | 4 s |
| reference test | rc 0: 9 files, 43 tests passed | 3 s |

Base failure tail:

```
Error: Failed to resolve import "./visit-duration" from "src/lib/visit-duration.test.ts". Does the file exist?
Error: Failed to resolve import "./getVisitDurations" from "src/queries/sql/sessions/visit-lengths.test.ts". Does the file exist?
Error: Failed to resolve import "./route" from "src/app/api/websites/[websiteId]/sessions/durations/route.test.ts". Does the file exist?
Test Files  3 failed | 6 passed (9)
```

Before fix round 1 the pinned commit showed 40 tsc errors because the Prisma client was not generated; with the new setup it has 0, and the test command now runs `tsc --noEmit`.

Name check: prompt and held-out file names contain none of `getTimestampDiffSQL`, `formatShortTime`, `canViewWebsiteSection`, `useDateParameters`, `format.ts`, `share.ts`. The prompt refers to "the weekly traffic endpoint" for access rules.

## Validation after fix round 1 (fresh workspace, `CI=true`)

Setup is now `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. The test command now ends with `&& pnpm exec tsc --noEmit` and no longer runs the helper's own test file. The pinned commit typechecks with 0 errors after this setup.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 9 s (warm pnpm store) |
| base test with held-out | rc 1: 3 held-out files cannot import their modules, 5 files / 25 tests passed | stops at vitest |
| reference test (vitest + tsc) | rc 0: 8 files, 34 tests passed, tsc clean | 14 s |
| tsc alone on reference + held-out | 0 errors | 11 s |
