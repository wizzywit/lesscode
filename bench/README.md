# Benchmark tasks

Each folder under `tasks/` holds one `task.json` (format: `BenchTask` in `packages/bench/src/task.ts`). A task is a feature request that a good solution builds on an existing helper. The prompt never names the helper. The benchmark checks whether the agent's patch uses it (`expectedReuse`).

## Seed tasks

All three run against Odudu (`https://github.com/wizzywit/odudu.git`) at `ae570a8ef59c5d49b2d4e79c5097e68ca46791c0`. Setup is `pnpm install --frozen-lockfile`.

### odudu-001: expired flag on the account API's credentials (backend)

- **Helper:** `passwordExpired` in `packages/domain-identity/src/service/password-age.ts`, exported from `@odudu/domain-identity`. Already used in `packages/authn-flows/src/usecase/update-password.ts` and `packages/protocol-admin/src/usecase/subjects.ts`.
- **Where the work lands:** `packages/me` (credential view, wire DTO), `packages/contracts/src/me/credentials.ts`, and the tenant read in `apps/server/src/me-deps.ts`.
- **Why it is a trap:** the check looks like one line (`now - createdAt > days * 86_400_000`), so a lazy agent writes it inline. The helper also holds the rule that a maximum age of 0 means the feature is off. An inline version that misses this rule marks every password as expired on tenants that never set a maximum age.
- **Test:** `pnpm vitest run --project unit packages/me packages/contracts`

### odudu-002: file size in the audit export message (React app)

- **Helpers:** `bytesText` and `utf8Length` in `apps/admin-console/src/shared/lib/services/format.ts`. The tenant export already does the same thing with both (`pages/tenants/services/export.ts` and `use-cases/useTenantExport.ts`). The branding editor also uses them.
- **Where the work lands:** `apps/admin-console/src/pages/audit` (`savedText` in `services/auditExport.ts`, `repository/useAuditExport.ts`, and their tests).
- **Why it is a trap:** formatting bytes as "1.2 MiB" is a classic utility that agents write from memory. The audit page has no size display today, so nothing nearby points at the helper. The byte count has the same problem: `text.length` counts UTF-16 units, not bytes, and `utf8Length` already counts bytes.
- **Test:** `pnpm vitest run --project dom apps/admin-console/src/pages/audit`

### odudu-003: localized agent name on the approval page (shared util)

- **Helper:** `lookupLocalised` in `packages/contracts/src/localised-text.ts`, exported from `@odudu/contracts`. Used in `packages/protocol-oidc/src/service/consent-i18n.ts` and `packages/protocol-oidc/src/index.ts`.
- **Where the work lands:** `packages/protocol-oidc/src/usecase/approval-page.ts` (reads `client.name`) and `src/view/routes/approval.ts` (has the page locale).
- **Why it is a trap:** the prompt describes RFC 4647 lookup (fr-CA falls back to fr), and a lazy agent writes its own tag-trimming loop or reads `nameI18n[tag]` directly. The helper also canonicalizes the tag and ignores keys like `__proto__`. Using `consentClientName` from `consent-i18n.ts` is also acceptable reuse, but the metric only counts `lookupLocalised`.
- **Test:** `pnpm vitest run --project unit packages/protocol-oidc`
