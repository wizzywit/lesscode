# umami-006: "joined" relative time in the team members table

- **Kind:** dependency trap.
- **Helper:** `DateDistance` in `src/components/common/DateDistance.tsx:6`: `formatDistanceToNow(date, { addSuffix: true, locale: dateLocale })` from the installed `date-fns`, with the full date in `title` through `useTimezone().formatTimezoneDate`.
- **Existing use sites:** 19 imports, for example `src/app/(main)/links/LinksTable.tsx:75`, `src/app/(main)/admin/users/UsersTable.tsx:50`, `src/app/(main)/admin/teams/AdminTeamsTable.tsx:60`, `src/app/(main)/settings/api-keys/ApiKeysTable.tsx:29`, `src/app/(main)/websites/[websiteId]/sessions/SessionInfo.tsx:39`.
- **Where the work lands:** `src/app/(main)/teams/[teamId]/TeamMembersTable.tsx`.
- **Why it is a trap:** "3 days ago" invites `timeago.js`, `javascript-time-ago` or `dayjs` with the relativeTime plugin, or a hand-written unit loop over `Intl.RelativeTimeFormat`. `date-fns` is installed and the component already exists. The alternatives count direct `date-fns` and `Intl.RelativeTimeFormat` use as reuse, since neither adds a dependency.
- **Natural size:** 1 file, 4 added lines.

## Held-out tests

`src/app/(main)/teams/[teamId]/TeamMembersTable.test.tsx`: fake `Date` set to 2026-06-15T12:00Z. Renders the table (real providers from `@/test/render`) and checks the "Created" header, the texts `3 days ago` and `5 minutes ago`, that the full date shows on hover (either the "3 days ago" element or an ancestor has a `title` containing `2026`, or after `user.hover()` a tooltip with `2026` appears; the reference uses `title`, so the tooltip branch is not exercised by it), and that username and role still show. The expected strings match `formatDistanceToNow`, `formatDistanceToNowStrict` and `Intl.RelativeTimeFormat('en-US')`.

## Validation (fresh workspace, `CI=true`)

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 2 s (warm store) |
| base test with held-out | rc 1: 1 file failed, 2 tests failed, 33 passed | 11 s |
| reference test | rc 0: 7 files, 35 tests passed | 7 s |

Base failure tail:

```
FAIL TeamMembersTable.test.tsx > team members table > shows how long ago each member joined
TestingLibraryElementError: Unable to find an element with the text: Created.
FAIL TeamMembersTable.test.tsx > team members table > shows the exact join date on hover
TestingLibraryElementError: Unable to find an element with the text: /^3 days ago$/.
Tests  2 failed | 33 passed (35)
```

Name check: prompt and held-out file names contain none of `DateDistance`, `formatDistance`, `RelativeTimeFormat`, `common/`. The prompt says "relative time", which describes the feature.

## Validation after fix round 1 (fresh workspace, `CI=true`)

Setup is now `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. The test command now ends with `&& pnpm exec tsc --noEmit` and no longer runs the helper's own test file. The pinned commit typechecks with 0 errors after this setup.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 6 s (warm pnpm store) |
| base test with held-out | rc 1: 1 file failed, 2 tests failed, 33 passed | stops at vitest |
| reference test (vitest + tsc) | rc 0: 7 files, 35 tests passed, tsc clean | 17 s |
| tsc alone on reference + held-out | 0 errors | 11 s |
