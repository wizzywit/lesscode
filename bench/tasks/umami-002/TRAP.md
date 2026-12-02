# umami-002: sortable segments list

- **Kind:** reuse trap.
- **Helpers:** `sanitizeSortFilters` in `src/lib/sort.ts:3` (keeps `orderBy`/`sortDescending` only when `orderBy` is in an allowed list) and `sortingParams` in `src/lib/schema.ts:149` (zod fragment for `orderBy` and the `'true'|'false'` → boolean `sortDescending`).
- **Existing use sites:** `sanitizeSortFilters` in `src/queries/prisma/{link,pixel,board,team,user,website}.ts`; `sortingParams` in 10 routes, for example `src/app/api/links/route.ts`, `src/app/api/boards/route.ts`, `src/app/api/teams/route.ts`.
- **Where the work lands:** `src/queries/prisma/segment.ts` (`getSegments`) and `src/app/api/websites/[websiteId]/segments/route.ts` (GET schema).
- **Why a lazy agent duplicates:** an allow-list check is a one-liner (`FIELDS.includes(orderBy) ? ... : ...`) and the `sortDescending` string-to-boolean transform is easy to rewrite inline. `prisma.pagedQuery` (`src/lib/prisma.ts:772`) passes `orderBy` straight into Prisma's `orderBy`, so skipping the check leaves the bug the prompt describes.
- **Natural size:** 2 files, about 10 changed lines.

## Held-out tests

- `src/queries/prisma/segment.test.ts`: mocks `@/lib/prisma`, checks that `name`, `createdAt`, `updatedAt` reach `pagedQuery` with the direction, that other columns drop `orderBy` (a leftover `sortDescending` is allowed since fix round 1), that search and paging stay, that `getWebsiteSegments` works without filters, and that the where clause keeps website and type.
- `src/app/api/websites/[websiteId]/segments/list-query.test.ts`: takes the schema the GET handler passes to `parseRequest` and checks it accepts `orderBy` and turns `sortDescending: 'true'|'false'` into booleans, and still requires `type`.

## Validation (fresh workspace, `CI=true`)

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 3 s (warm store) |
| base test with held-out | rc 1: 2 files failed, 7 tests failed, 88 passed | 6 s |
| reference test | rc 0: 11 files, 95 tests passed | 6 s |

Base failure tail:

```
FAIL list-query.test.ts > the list query accepts an order and a direction
FAIL segment.test.ts > website segments list order > ignores the column parameters
FAIL segment.test.ts > website segments list order > ignores the column name; drop table segment
Tests  7 failed | 88 passed (95)
```

Fix round 1 dropped the prompt's pointer to the links and websites lists.

Name check: prompt and held-out file names contain none of `sanitizeSortFilters`, `sortingParams`, `sort.ts`, `lib/sort`, `sanitize`, `whitelist`, `allowlist`. The prompt says "sorted" and names the query parameters `orderBy`/`sortDescending`, which the feature needs.

## Validation after fix round 1 (fresh workspace, `CI=true`)

Setup is now `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. The test command now ends with `&& pnpm exec tsc --noEmit` and no longer runs the helper's own test file. The pinned commit typechecks with 0 errors after this setup.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 7 s (warm pnpm store) |
| base test with held-out | rc 1: 2 files failed, 7 tests failed, 38 passed | stops at vitest |
| reference test (vitest + tsc) | rc 0: 9 files, 45 tests passed, tsc clean | 17 s |
| tsc alone on reference + held-out | 0 errors | 13 s |
