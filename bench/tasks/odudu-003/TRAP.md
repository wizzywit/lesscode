# odudu-003: localized agent name on the approval page

**Kind:** reuse trap. The helper is in another package (`@odudu/contracts`) than the edit site (`packages/protocol-oidc`). **This is an easy trap:** a trial run showed Sonnet finds `lookupLocalised` without trouble, because `packages/protocol-oidc/src/index.ts:875` already localizes a client name the same way a few hundred lines from the approval code.

## Helper

- `lookupLocalised(map, tag)` in `packages/contracts/src/localised-text.ts:96`, exported from `@odudu/contracts`.
- Alternative (also scored): `consentClientName(base, i18n, tag)` in `packages/protocol-oidc/src/service/consent-i18n.ts:16`, which wraps `lookupLocalised` for a client name.
- Existing use sites: `packages/protocol-oidc/src/service/consent-i18n.ts:17,32`, `packages/protocol-oidc/src/index.ts:875`, `packages/protocol-oidc/src/view/consent-html.ts:138` (through `consentClientName`).

## Why a lazy agent duplicates it

The prompt describes RFC 4647 lookup (fr-CA falls back to fr), so a lazy agent writes its own tag-trimming loop or reads `nameI18n[tag]` directly. The helper also canonicalizes the tag and ignores keys such as `__proto__`.

## What the work touches

`packages/protocol-oidc/src/usecase/approval-page.ts` (reads `client.name`) and `src/view/routes/approval.ts` (has the page locale, which the reference now negotiates before `showApproval`). Natural size: about 10 to 30 changed lines. The reference changes 2 files, +14/-6.

## Held-out test

`packages/protocol-oidc/tests/approval-agent-name.int.test.ts` (Postgres test container, needs Docker) seeds a CIBA world, sets the tenant's `supported_locales` and the agent client's `name_i18n`, asks alice for an approval, and opens `GET /tenants/{t}/approval/{id}` with an `Accept-Language` header. Cases: exact language (de), regional fallback (fr-CA to fr), exact regional name preferred over the base language's, and the base name when no translation fits. The last case also passes at base, as a guard; the other three fail at base.

The prompt names the page's URL, which is the surface the test calls. Setup pulls the pinned Postgres image (`packages/testkit/src/postgres.ts:11`). The test runs the protocol-oidc unit tests in `src/usecase` and `src/view`, the held-out test with `approval-page.int.test.ts`, and the protocol-oidc typecheck.


## Validation (fix round 1, 2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=6
base test rc=1 seconds=17
     × falls back from a regional language to its base language 250ms
     × prefers the exact regional name over the base language’s 236ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |integration| packages/protocol-oidc/tests/approval-agent-name.int.test.ts > the agent named on the approval page > is the name in the page’s language when the client has one
 FAIL  |integration| packages/protocol-oidc/tests/approval-agent-name.int.test.ts > the agent named on the approval page > falls back from a regional language to its base language
 FAIL  |integration| packages/protocol-oidc/tests/approval-agent-name.int.test.ts > the agent named on the approval page > prefers the exact regional name over the base language’s
 Test Files  1 failed | 1 passed (2)
      Tests  3 failed | 20 passed (23)
apply rc=0
reference test rc=0 seconds=21
 Test Files  48 passed (48)
      Tests  676 passed (676)
 Test Files  2 passed (2)
      Tests  23 passed (23)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits.
