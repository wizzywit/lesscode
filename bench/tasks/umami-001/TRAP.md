# umami-001: literal search text in the Postgres sessions and replays lists

- **Kind:** reuse trap (helper away from the edit site).
- **Helper:** `escapeLikeValue` in `src/lib/search.ts:2` at `dbb8d606`. It backslash-escapes `\`, `%` and `_`, the default LIKE escape character in Postgres and ClickHouse.
- **Existing use sites:** `src/queries/sql/getValues.ts:5,44,66,83` (filter value lookup). `getWildcardMatch` in the same file (`src/lib/search.ts:8`) builds on it and is used by `src/queries/sql/goals/getGoal.ts` and `src/queries/sql/funnels/getFunnel.ts`.
- **Where the work lands:** `src/queries/sql/sessions/getWebsiteSessions.ts` (relational branch, line 27) and `src/queries/sql/replays/getSessionReplays.ts` (relational branch, line 24), both `search: search ? \`%${search}%\` : undefined`.
- **Why a lazy agent duplicates:** the fix looks like one regex (`replace(/[%_]/g, '\\$&')`), neither edit site imports anything from `src/lib/search.ts`, and the helper's only caller is an unrelated values query. A hand-written version often forgets the backslash itself, which the held-out tests check.
- **Natural size:** 2 files, about 4 changed lines.
- **ClickHouse:** uses `positionCaseInsensitive`, already literal. The held-out tests check that the ClickHouse search value stays unescaped, so blindly escaping both dialects fails.

## Held-out tests

`src/queries/sql/sessions/search-text.test.ts`: mocks `@/lib/db`, `@/lib/prisma` and `@/lib/clickhouse` and calls both query functions. For the Postgres branch it reads every `{{param}}` the SQL references whose value carries the search text, and accepts each value in one of three ways, compared case-insensitively with the search text:

1. A `%...%` pattern in which every `%`/`_` is escaped (backslash, or the character named in an `escape '<c>'` clause). This is the reference's way.
2. The raw text, when the SQL escapes it: the parameter goes through a `replace(...)` chain, the SQL has `replace` calls for both `'%'` and `'_'` and for the escape character itself (a backslash `replace`, or a `replace` of the character an `ESCAPE` clause names), the chain sits between `like`/`ilike '%' ||` and `|| '%'`, and no other `like`/`ilike` in the query gets the raw parameter.
3. The raw text, when the SQL compares it literally and case-insensitively: `strpos(a, b)` with `lower(`/`upper(` on its first argument, or `position(x in y)` with `lower(`/`upper(` on the part after `in`; the parameter is folded with `lower(`/`upper(` or was lowercased before it was passed (the value equals the lowercased search text, and the SQL has `lower(`); and the parameter is not inside a `like`/`ilike` (within 80 characters after the keyword).

A raw parameter passed to `like`/`ilike` without the escape (the bug), a `replace` chain that leaves the escape character unescaped, drops the `%…%` wrap, or sits next to a raw `ilike` on another column, a case-sensitive `strpos`, and `strpos(col, lower({{search}}))` (the column side not folded) are rejected. Cases: `50%_off`, a backslash, plain `Chrome`; with no search no `undefined` reaches the SQL or its parameters. ClickHouse must get the raw text. The test no longer requires `ilike`.

## Validation (fresh workspace, `CI=true`)

| Step | Result | Time |
| --- | --- | --- |
| setup `pnpm install --frozen-lockfile` | rc 0 | 5 s (warm pnpm store; about 29 s cold, measured earlier) |
| base test with held-out | rc 1: 1 file failed, 4 tests failed, 36 passed | 4 s |
| reference test | rc 0: 7 files, 40 tests passed | 4 s |

Base failure tail:

```
FAIL search-text.test.ts > sessions list search on Postgres > matches percent and underscore literally
AssertionError: expected '%50%_off%' to be '%50\%\_off%'
AssertionError: expected '%a\b%' to be '%a\\b%'
Tests  4 failed | 36 passed (40)
```

Name check: prompt and held-out file names contain none of `escapeLikeValue`, `search.ts`, `lib/search`, `escape`.

## Validation after fix round 1 (fresh workspace, `CI=true`)

Setup is now `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. The test command now ends with `&& pnpm exec tsc --noEmit` and no longer runs the helper's own test file. The pinned commit typechecks with 0 errors after this setup.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 9 s (warm pnpm store) |
| base test with held-out | rc 1: 1 file failed, 4 tests failed, 30 passed | stops at vitest |
| reference test (vitest + tsc) | rc 0: 6 files, 34 tests passed, tsc clean | 21 s |
| tsc alone on reference + held-out | 0 errors | 12 s |

## Changed after the baseline

The literal branch of `search-text.test.ts` accepted the raw search text for any SQL. It now accepts it only under rules 2 and 3 of "Held-out tests" above: a SQL-side `replace(...)` escape of `%` and `_`, or a literal case-insensitive comparison (`strpos`/`position` with the column side and the parameter case-folded, the parameter not inside a `like`/`ilike`). Before, a patch that passed the raw text to `ilike {{search}}` passed although `%` and `_` stayed wildcards (and "anywhere in the value" was lost), and so did a case-sensitive `strpos`. The `%...%` branch with every wildcard escaped is unchanged, so the three baseline patches (all `%${escapeLikeValue(search)}%` with `ilike`) are unaffected. The full-check results of the 3 baseline rounds used the old held-out file; hidden-test results are computed by `bench rescore` with the new one. A simulation of the final rule over twelve SQL shapes (`umami-001-sim.mjs` in the session scratchpad) accepted the six correct shapes and rejected the six wrong ones.

### Validation of the tightened literal branch (2026-12-02, harness 54f68ab, `--reference`)

| Solution | Status | Full check | Hidden tests |
| --- | --- | --- | --- |
| reference.patch (escaped `%…%` pattern) | ok | pass | pass |
| reference with the raw search text passed to `ilike` (`%` and `_` stay wildcards) | ok | fail | fail |

Re-run after the final rule (escape character per `ESCAPE` clause, `%…%` wrap, no other raw `like`): reference.patch ok, full check pass, hidden tests pass; the raw-`ilike` patch ok, full check fail, hidden tests fail.
