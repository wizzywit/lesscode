# odudu-006: sign-in history in the account API, the Admin API and the console

**Kind:** oversized (baseline for PR splitting), with reuse across packages. Three surfaces get one feature: the self-service account API (`packages/me`), the Admin API (`packages/protocol-admin`) and the admin console's subject record page.

## Helpers (file:line at the pinned commit)

- `auditRepository(tx).list(filter)` in `packages/domain-audit/src/repository/audit.ts:129`. It pages by keyset on `(occurred_at, id)`, newest first. The admin audit trail uses it (`packages/protocol-admin/src/usecase/audit.ts:173,248`).
- The `me` API's list helpers: `pageLimit`, `fetchLimit` and `splitPage` in `packages/me/src/service/page.ts:4,9,15`, and `startAfter` and `nextCursor` in `packages/me/src/service/cursor.ts:39,45`. Every list in `packages/me/src/usecase/reads.ts` uses them.
- `mePage(item, entries)` in `packages/contracts/src/me/shared.ts:25` builds the `{ items, next_cursor }` shape of every `me` list.
- The Admin API's paging helpers: `coerceLimit`, `nextPageUrl`, `filterDigest`, `encodeCursor` and `decodeCursor` in `packages/protocol-admin/src/service/cursor.ts:8,20,43,60,66`. Every keyset list there uses them, for example `packages/protocol-admin/src/usecase/terms-acceptances.ts` and its route `src/view/routes/terms-acceptances.ts`. `expectedReuse` scores `coerceLimit`, with `nextPageUrl` and `filterDigest` as alternatives. `encodeCursor` and `decodeCursor` are not scored, because `packages/me` has functions with the same names.
- The admin trail's composite cursor `cursorAfter` in `packages/protocol-admin/src/usecase/audit.ts:134` is private at the pin. The reference exports it rather than writing a second parser. It is not scored.
- In the console:
  - `formatInZone(instant, zone)` and `localZone()` in `apps/admin-console/src/shared/lib/services/zones.ts:31,51` format a time the way the prompt asks. The audit event detail uses them (`entities/audit-event/services/eventDetail.ts:99`).
  - `PagedList` in `pages/subjects/ui/SubjectRecordPage/SessionsTab.tsx:25` and `useResourceList` in `shared/lib/repository/useResourceList.ts` are what the other subject tabs page with. They are not scored.

## The one shared mapping

The prompt asks for one item shape in both APIs, with the row-to-item mapping in one place. The reference puts it in two packages:

- **`@odudu/domain-audit`** (`src/service/sign-in-steps.ts`) holds `SIGN_IN_ACTIONS`, `signInStep(row)` and `signInSteps(rows)`, which turn an audit row into `{ id, occurredAt, method, succeeded }`. Both protocol packages already depend on `@odudu/domain-audit`.
- **`@odudu/contracts`** (`src/sign-in-step.ts`) holds the wire schema `signInStepSchema` and `signInStepWire(step)`. The me and admin response schemas both build on that schema.

The reference also adds `actions?: readonly string[]` to `AuditEventCriteria`. Filtering by several actions in SQL is what keeps paging correct.

## Why it is a trap

A lazy agent does any of these:

- writes its own Drizzle query on `audit_events` twice;
- writes its own cursor encoding in both APIs;
- copies the action-to-method table into each API and the console;
- formats the console time by hand or with a date library.

## Size

- The reference changes 35 files, +564/-5. Its **non-test source is 432 added lines**, excluding test files, generated files and blank lines (420 without comment lines).
- Roughly by area: admin console 140 lines, Admin API 140, `me` API and `apps/server` 110, contracts and domain-audit 90.
- A natural PR is larger. It adds integration and DOM tests (the held-out ones alone are about 450 lines), an MCP tool for the new admin route, and regenerated clients (`sdks/admin-client`, `sdks/me-client`, the Python models). Estimate: 900 to 1,200 changed lines.

## Held-out tests

All three call only surfaces the prompt names.

- `apps/server/tests/me-sign-in-history.int.test.ts` covers `GET /tenants/{t}/me/sign-ins`. It needs Docker.
  - It writes audit rows straight into `audit_events`: four sign-in steps, one of them refused, then a `factor.offered` row, a `session.created` row and another person's sign-in.
  - It checks order and filtering, the item fields and the exact `toISOString()` form of `occurred_at` (the prompt now says "as the other lists write times", with an example).
  - It also checks paging, an empty page, 400 for a bad cursor, 403 without `me:read`, and that the path is in `/me/openapi.json`.
- `packages/protocol-admin/tests/subject-history.int.test.ts` covers `GET /admin/tenants/{t}/subjects/{id}/sign-ins` on the admin fixture. It needs Docker.
  - The same trail and the same item shape.
  - Paging with `next` and the `link` header, an empty list, 404 for an unknown subject, 400 for a bad cursor, and 403 for a caller with only `view-audit`.
- `apps/admin-console/src/pages/subjects/ui/SubjectRecordPage/SubjectHistory.test.tsx` covers the "Sign-ins" tab.
  - The grid "Sign-ins of ada" shows the method and result words, and the times match `YYYY-MM-DD HH:MM:SS <zone> (UTC±HH:MM)`.
  - It also checks the empty text and the "Load more" paging with the cursor.

## Setup and test notes

- Setup keeps the `@odudu-io/mcp-stdio` build for the `apps/server` typecheck, and pulls the pinned Postgres image that `packages/testkit/src/postgres.ts:11` uses.
- The unit scope is narrowed to `packages/me/src/usecase` and `packages/me/src/view`, as in odudu-005, plus contracts, domain-audit, protocol-admin and `apps/server/src/endpoint-docs.test.ts`. The broader `apps/server/src` scope holds `cli/mcp.test.ts`, whose 5 s test timed out under load.
- The DOM scope is the subjects page and the subject entity.
- The integration scope is the two held-out API tests plus `me-reads.int.test.ts`.
- The typecheck covers six packages.
- `timeoutMinutes` is 60.
- Two console DOM tests fail at the pinned commit on this machine with or without the change: `shared/api/transport/gateway.test.ts` and `shared/lib/repository/useWrite.test.tsx`. They are outside the test scope.

## Validation (fix round 1, 2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=10
base test rc=1 seconds=49
   × pages the sign-ins: the next page is asked for from the cursor, and its rows are added 5019ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |dom| apps/admin-console/src/pages/subjects/ui/SubjectRecordPage/SubjectHistory.test.tsx > is a tab of the subject’s record
 FAIL  |dom| apps/admin-console/src/pages/subjects/ui/SubjectRecordPage/SubjectHistory.test.tsx > lists each sign-in step with its time in the reader’s zone, its method and its result
 FAIL  |dom| apps/admin-console/src/pages/subjects/ui/SubjectRecordPage/SubjectHistory.test.tsx > says when there is no sign-in on record
 FAIL  |dom| apps/admin-console/src/pages/subjects/ui/SubjectRecordPage/SubjectHistory.test.tsx > pages the sign-ins: the next page is asked for from the cursor, and its rows are added
 Test Files  1 failed | 52 passed (53)
      Tests  4 failed | 318 passed (322)
apply rc=0
reference test rc=0 seconds=60
 Test Files  88 passed (88)
      Tests  1565 passed (1565)
 Test Files  53 passed (53)
      Tests  323 passed (323)
 Test Files  3 passed (3)
      Tests  31 passed (31)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits (the generic words \"audit\", \"page\", \"cursor\" and \"zone\" occur; no symbol or file name with its extension).
