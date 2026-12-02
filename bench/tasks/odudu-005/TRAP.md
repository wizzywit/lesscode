# odudu-005: Admin API refuses removing a person's last way to sign in

**Kind:** refactor-to-reuse. The rule exists for one caller (the self-service API in `packages/me`); the Admin API (`packages/protocol-admin`) needs it too, and cannot import it where it is. The helper sits in a different package from the edit site.

## Helper

- `canRemove(held, target, tenantRequiresSecondFactor)` in `packages/me/src/service/removal-rule.ts:23`, with `HELD_LIMIT`, `holdsSecondFactor`, `isRemovable` and `SECOND_FACTOR_ACR` in the same file.
- Existing use sites: `packages/me/src/usecase/writes.ts:184` (`DELETE /me/credentials/{id}`), and `HELD_LIMIT`/`holdsSecondFactor` in `packages/me/src/usecase/freshness-gate.ts`.

## The small generalization

`@odudu/protocol-admin` does not depend on `@odudu/me` (and should not: `me` is a protocol surface, not a domain package). The rule is about credentials, so its owner is `@odudu/domain-identity`, which both packages already depend on. The good solution moves `removal-rule.ts` (and its test) to `packages/domain-identity/src/service/`, exports it from `@odudu/domain-identity`, points `packages/me` at the new import, and calls `canRemove(held, target, false)` from `deleteCredential` in `packages/protocol-admin/src/usecase/subjects.ts`. Passing `false` for `tenantRequiresSecondFactor` is what the prompt asks: an administrator may still remove the last second factor. No logic changes, with one adjustment the move needs: `domain-identity`'s dependency rules keep a `service/` file a leaf (`service-is-a-leaf` in `.dependency-cruiser.cjs`), so the moved rule takes a structural `HeldCredential` (`{ id, type }`, `type` from `#/service/credential-secret`) instead of importing `CredentialSummary` from `#/repository/credentials`. `CredentialSummary` still satisfies it.

## Why a lazy agent duplicates it

The check reads as two lines ("is this a password or passkey, and is there another?"), so the quick fix writes it inline in `deleteCredential`, or copies `removal-rule.ts` into protocol-admin. Both leave two copies of the rule about which credential types sign a person in alone.

## What the work touches

Moving the file (2 files renamed), `packages/domain-identity/src/index.ts`, two imports in `packages/me`, `deleteCredential` in `packages/protocol-admin/src/usecase/subjects.ts`, the endpoint description in `packages/protocol-admin/src/service/capability.ts`, and one existing integration test (`packages/protocol-admin/tests/recovery-lifecycle.int.test.ts`, "keeps the set while another TOTP could use it"), whose subject held only a TOTP and a passkey and now needs a password for the passkey removal to be allowed. Natural size: about 40 to 80 changed lines. The reference changes 8 files, +62/-16.

## Held-out test

`packages/protocol-admin/tests/credential-delete-guard.int.test.ts` (admin fixture on a Postgres test container, needs Docker) calls `DELETE /admin/tenants/{t}/subjects/{id}/credentials/{credentialId}`, which the prompt names. Cases: 409 for the only passkey, 409 for a passkey with only a TOTP left, 204 for a passkey beside a password, 204 for one of two passkeys, 204 for a TOTP, and 204 for the last TOTP on a tenant with `otp_required`. The two 409 cases fail at base.

Setup pulls the pinned Postgres image that `packages/testkit/src/postgres.ts:11` uses. The test runs:

- the unit tests in `packages/me/src/usecase`, `packages/me/src/view` and protocol-admin. It does not run `removal-rule.test.ts`, which a good solution moves.
- the held-out test with `recovery-lifecycle.int.test.ts` and `subjects.int.test.ts`.
- the typecheck of the three packages.
- `depcruise` over protocol-admin, me and domain-identity. This fails a solution that imports `@odudu/me` from protocol-admin (`me-imported-only-by-server`), both through a package dependency and through a relative path. Both cases were checked against the reference: each gives that error, and the reference alone gives none.


## Validation (fix round 1, 2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=7
base test rc=1 seconds=43
      Tests  1174 passed (1174)
     × is refused with 409 for the passkey that is the person’s only way to sign in 180ms
     × is refused for that passkey when an authenticator app is all that would remain 148ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |integration| packages/protocol-admin/tests/credential-delete-guard.int.test.ts > an administrator removing one of a person’s credentials > is refused with 409 for the passkey that is the person’s only way to sign in
 FAIL  |integration| packages/protocol-admin/tests/credential-delete-guard.int.test.ts > an administrator removing one of a person’s credentials > is refused for that passkey when an authenticator app is all that would remain
 Test Files  1 failed | 2 passed (3)
      Tests  2 failed | 132 passed (134)
apply rc=0
reference test rc=0 seconds=51
 Test Files  65 passed (65)
      Tests  1174 passed (1174)
 Test Files  3 passed (3)
      Tests  134 passed (134)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits.
- With the reference, the test command ends with depcruise reporting "no dependency violations found (1035 modules, 4648 dependencies cruised)".
