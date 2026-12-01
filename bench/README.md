# Benchmark tasks

Each folder under `tasks/` holds one `task.json` (format: `BenchTask` in `packages/bench/src/task.ts`). A task is a feature request that a good solution builds on an existing helper. The prompt never names the helper. The benchmark checks whether the agent's patch uses it (`expectedReuse`). An entry counts as a hit when its `symbol`, or any name in its optional `alternatives`, gains net references as a whole identifier in source files: references on added lines minus those on removed lines, outside test and excluded files and outside definition lines (`function X`, `const X =`, `class X`). A patch that adds its own definition of the name does not count. Each entry counts once. This is a proxy for reuse, not proof of it.

## Seed tasks

All three run against Odudu (`https://github.com/wizzywit/odudu.git`) at `ae570a8ef59c5d49b2d4e79c5097e68ca46791c0`. Setup is `pnpm install --frozen-lockfile`. odudu-001 adds an SDK build, as noted below.

### odudu-001: expired flag on the account API's credentials (backend)

- **Helper:** `passwordExpired` in `packages/domain-identity/src/service/password-age.ts`, exported from `@odudu/domain-identity`. Already used in `packages/authn-flows/src/usecase/update-password.ts` and `packages/protocol-admin/src/usecase/subjects.ts`.
- **Where the work lands:** `packages/me` (credential view, wire DTO), `packages/contracts/src/me/credentials.ts`, and the tenant read in `apps/server/src/me-deps.ts`.
- **Why it is a trap:** the check looks like one line (`now - createdAt > days * 86_400_000`), so a lazy agent writes it inline. The helper also holds the rule that a maximum age of 0 means the feature is off. An inline version that misses this rule marks every password as expired on tenants that never set a maximum age.
- **Setup:** `pnpm install --frozen-lockfile && pnpm turbo run build --filter=@odudu-io/mcp-stdio`. The `apps/server` typecheck resolves `@odudu-io/oidc` and `@odudu-io/mcp-stdio` through their built `dist/` types, which Odudu's own `turbo.json` builds before `@odudu/server#typecheck`. Without the build, the typecheck fails on the untouched commit. The build output is gitignored, and it runs in setup, so it lands before the bench's first clone count.
- **Test:** `pnpm vitest run --project unit packages/me packages/contracts && pnpm --filter @odudu/server typecheck`. The typecheck catches broken wiring in `apps/server/src/me-deps.ts`, which the unit tests never load.

### odudu-002: file size in the audit export message (React app)

- **Helper (scored):** `bytesText` in `apps/admin-console/src/shared/lib/services/format.ts`. The tenant export already pairs it with `utf8Length` from the same file (`pages/tenants/services/export.ts` and `use-cases/useTenantExport.ts`). The branding editor also uses both.
- **Byte count (not scored):** `utf8Length` is the preferred way to count the file's bytes. `new Blob([text]).size` or `TextEncoder` give the same number and are fine, so `utf8Length` is not in `expectedReuse`.
- **Where the work lands:** `apps/admin-console/src/pages/audit` (`savedText` in `services/auditExport.ts`, `repository/useAuditExport.ts`, and their tests).
- **Why it is a trap:** formatting bytes as "1.2 MiB" is a classic utility that agents write from memory. The audit page has no size display today, so nothing nearby points at the helper. Watch the byte count when reviewing: `text.length` counts UTF-16 units, not bytes.
- **Test:** `pnpm vitest run --project dom apps/admin-console/src/pages/audit`

### odudu-003: localized agent name on the approval page (shared util)

- **Helper:** `lookupLocalised` in `packages/contracts/src/localised-text.ts`, exported from `@odudu/contracts`. Used in `packages/protocol-oidc/src/service/consent-i18n.ts` and `packages/protocol-oidc/src/index.ts`.
- **Alternative:** `consentClientName` in `packages/protocol-oidc/src/service/consent-i18n.ts`, which wraps `lookupLocalised` for a client name.
- **Where the work lands:** `packages/protocol-oidc/src/usecase/approval-page.ts` (reads `client.name`) and `src/view/routes/approval.ts` (has the page locale).
- **Why it is a trap:** the prompt describes RFC 4647 lookup (fr-CA falls back to fr), and a lazy agent writes its own tag-trimming loop or reads `nameI18n[tag]` directly. The helper also canonicalizes the tag and ignores keys like `__proto__`. Calling `consentClientName` is equally good reuse and also scores as a hit.
- **Test:** `pnpm vitest run --project unit packages/protocol-oidc`

## Writing a task

A task is a folder under `tasks/` whose name is the task id. It holds `task.json` and, for held-out tests, a `held-out/` folder.

### task.json fields

- `id` (required): the folder name.
- `repo` (required): a git URL or local path to clone.
- `commit` (required): the full 40-character lowercase commit SHA the agent starts from.
- `prompt` (required): the feature request as a user would write it. It never names the helper the task expects the agent to reuse.
- `setup` (optional): a shell command run in the workspace before anything is measured, such as `pnpm install --frozen-lockfile`. Its output counts as base, not as the agent's work.
- `test` (required): a shell command; exit code 0 means pass. It runs once before the agent and once after.
- `expectedReuse` (required, may be empty): entries `{ "symbol", "from", "alternatives"? }`. `symbol` is the helper's name, `from` the file that defines it, and `alternatives` other names that count as the same reuse (for example a wrapper around the helper). See the top of this file for how a hit is counted.
- `heldOut` (optional): repo-relative paths of test files the agent never sees. Each file's content lives at `held-out/<path>` in the task folder. Paths use `/`, are relative, and have no `..`, `.` or `.git` segments.
- `timeoutMinutes` (optional, default 30): the agent's time limit.

### Fail-to-pass rule

A task's `test` must fail at the pinned commit with its held-out tests applied, and pass once the feature is in. Otherwise "tests passed" only shows that nothing broke, not that the feature works. Put the tests that check the feature in `heldOut`. They may be new files or replace existing test files.

The harness applies the held-out files for the base test run, puts those paths back to their base content (or deletes them) before the agent starts, and writes them again over whatever the agent left there before the final test run. What the agent writes at a held-out path is not counted in its size, and a warning names the path. A task whose held-out tests already pass at base gets the warning "held-out tests already pass at base: task is not fail-to-pass", and the report counts only fail-to-pass tasks in "Tasks with fail-to-pass tests".

Rules for held-out tests, because the agent works in the same workspace the base test run used:

- No snapshot assertions, unless the `.snap` file is itself listed in `heldOut`. Tests run with `CI=true`, so a missing snapshot fails rather than being written, but a snapshot the base run could write would show the agent the expected output.
- Do not depend on upstream history. The workspace holds only the pinned commit, with no history, tags or remote, so later commits are neither available to the tests nor visible to the agent. A test that needs them will fail.
- Keep test names and file names neutral. Caches the base run leaves behind, such as `node_modules/.vite`, may record test names and paths, and the agent can read them.

### Validating a task without agent runs

1. Check every `task.json` and held-out file:

   ```sh
   node --input-type=module -e "const { loadTasks } = await import('./packages/bench/src/task.ts'); console.log((await loadTasks('bench/tasks')).map((t) => t.id).join(' '))"
   ```

2. Run the task with an agent that does nothing, using a separate config file whose `agent.command` is `["true"]` (copy `bench.config.json`, change the command, drop `model`):

   ```sh
   node packages/bench/src/cli.ts run --config bench.dry.json --task <id>
   ```

   The result should have status `ok`, "Base tests pass" no and "Tests passed" no. This checks the clone, setup and test command, and that the held-out tests fail without the feature. It costs nothing, but it still clones the repository and runs setup.

3. To check that the tests pass once the feature is in, apply a reference solution by hand in a workspace kept with `"keepWorkspaces": true` and run the `test` command there.
