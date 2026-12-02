# odudu-001: expired flag on the account API's credentials

**Kind:** reuse trap. The helper lives in another package (`@odudu/domain-identity`) than the edit site (`packages/me`, `apps/server`).

## Helper

- `passwordExpired(credential, maxAgeDays, now)` in `packages/domain-identity/src/service/password-age.ts:9`, exported from `@odudu/domain-identity` (`packages/domain-identity/src/index.ts:74`).
- Existing use sites at the pinned commit:
  - `packages/authn-flows/src/usecase/update-password.ts:337` (the update-password required action at sign-in).
  - `packages/protocol-admin/src/usecase/subjects.ts:1063` (the Admin API's credential list already sets `expired` this way).

## Why a lazy agent duplicates it

The check looks like one line (`now - createdAt > days * 86_400_000`), so it is easy to write inline in `packages/me`. The helper also holds the rule that a maximum age of 0 means "off" (the default for every tenant) and uses `>=` at the boundary. An inline version that misses the 0 rule marks every password as expired on tenants that never set a maximum age; the held-out test "is false for every credential where the tenant sets no maximum age" catches that.

## What the work touches

`packages/contracts/src/me/credentials.ts` (schema + description), `packages/me` (credential view, wire DTO, `MeReads.credentials` result), `apps/server/src/me-deps.ts` (read `tenants.password_max_age_days` beside `recovery_code_warn_below`), `apps/server/src/endpoint-docs.ts`, and the existing unit tests whose fakes and expected bodies change (`reads.test.ts`, `routes.test.ts`, `credential-view.test.ts`, `writes.test.ts`, `contracts/src/me/me.test.ts`, and `apps/server/tests/me-reads.int.test.ts`, which asserts the exact `MeReads.credentials` result).

Natural size: about 60 to 100 changed lines. The reference changes 13 files, +76/-14.

## Held-out test

`apps/server/tests/me-credential-flags.int.test.ts` drives the real app against a Postgres test container (`@odudu/testkit`, needs Docker). It ages the person's credentials and sets `password_max_age_days` with the owner connection, then reads `GET /tenants/{t}/me/credentials` and checks `expired` per credential type: past the maximum, under it, with no maximum (0), and after the setting changes. It checks only the HTTP body, so any internal design passes.

## Setup and test notes

- Setup keeps the `@odudu-io/mcp-stdio` build: the `apps/server` typecheck resolves `@odudu-io/oidc` and `@odudu-io/mcp-stdio` through their built `dist/` types.
- The test runs the `me` and `contracts` unit tests, the held-out integration test with `me-reads.int.test.ts`, and the `apps/server` typecheck.
- The integration tests need a running Docker daemon (testcontainers). Setup pulls the pinned image `postgres:17-alpine@sha256:b0f9…2b24` (`packages/testkit/src/postgres.ts:11`), so the first test run does not wait on a download.


## Validation (fix round 1, 2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=10
base test rc=1 seconds=21
     × follows a change to the tenant’s setting on the next read 222ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |integration| apps/server/tests/me-credential-flags.int.test.ts > the expired flag on each listed credential > is true for a password older than the tenant’s maximum age, false for the rest
 FAIL  |integration| apps/server/tests/me-credential-flags.int.test.ts > the expired flag on each listed credential > is false for a password younger than the maximum age
 FAIL  |integration| apps/server/tests/me-credential-flags.int.test.ts > the expired flag on each listed credential > is false for every credential where the tenant sets no maximum age
 FAIL  |integration| apps/server/tests/me-credential-flags.int.test.ts > the expired flag on each listed credential > follows a change to the tenant’s setting on the next read
 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 20 passed (24)
apply rc=0
reference test rc=0 seconds=25
 Test Files  42 passed (42)
      Tests  704 passed (704)
 Test Files  2 passed (2)
      Tests  24 passed (24)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits.
- An earlier validation run of this task hit an infrastructure flake (testcontainers port-binding timeout); its rerun and this run passed.
