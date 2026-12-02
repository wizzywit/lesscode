# odudu-002: file size in the audit export message

**Kind:** reuse trap (React app). The helper is in `shared/lib`, not next to the audit page. **This is an easy trap:** Odudu's `CLAUDE.md` ("Reuse before writing", line 647) tells agents to search `shared/` before adding console code, and its example is a byte formatter with the search words `KiB`, `MiB`, `toFixed` and `formatBytes`. An agent that reads `CLAUDE.md` gets the search terms for this exact helper.

## Helper

- `bytesText(bytes)` in `apps/admin-console/src/shared/lib/services/format.ts:201`.
- Existing use sites at the pinned commit: `features/branding-editor/services/imageRefusals.ts:23,28`, `features/branding-editor/services/imageSlots.ts:35,39`, `features/branding-editor/services/templateParts.ts:30`, `pages/tenants/services/document.ts:22,40`.
- Byte count (not scored): `utf8Length(text)` in the same file (`format.ts:124`), used by `pages/tenants/services/export.ts:26` and `features/branding-editor/services/stylesheet.ts:27`. `new Blob([text]).size` or `TextEncoder` give the same number. `text.length` does not (UTF-16 units).

## Why a lazy agent duplicates it

Formatting bytes as "1.2 MiB" is a classic utility that agents write from memory. The audit page has no size display today, so nothing next to the edit site points at the helper.

## What the work touches

`pages/audit/services/auditExport.ts` (`savedText` gains `bytes`), `pages/audit/repository/useAuditExport.ts` (returns the byte count of the saved text), `pages/audit/use-cases/useExportEvents.ts`, and the existing `ui/AuditPage/AuditPage.test.tsx` expectation. Natural size: about 15 to 40 changed lines. The reference changes 4 files, +16/-8 (the two held-out test files are not in it).

## Held-out tests

They replace two existing test files:

- `apps/admin-console/src/pages/audit/services/auditExport.test.ts`: `savedText(fileName, events, bytes)` for 300 bytes, 1.2 MiB, 2 KiB, 1.5 KiB and 5 MiB. The prompt names `savedText` and its third argument, and gives "300 bytes", "2 KiB" and "1.2 MiB" as examples, so the expected format follows from the prompt.
- `apps/admin-console/src/pages/audit/use-cases/useExportEvents.test.tsx`: the hook's message for an ASCII export ("24 bytes") and for an export with 751 accented characters (785 UTF-16 units, 1,536 bytes, so "1.5 KiB"). The second case fails a solution that counts `text.length`.

The test also runs the admin console typecheck (about 9 s), which checks the held-out tests' call to `savedText` against the new signature.

## Validation (2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=4
base test rc=1 seconds=27
   × gives the size of the file in bytes as saved, not in characters 5006ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |dom| apps/admin-console/src/pages/audit/services/auditExport.test.ts > the file an export is saved as > says what was saved and how large it is
 FAIL  |dom| apps/admin-console/src/pages/audit/services/auditExport.test.ts > the file an export is saved as > gives a size in the unit it reads best in
 FAIL  |dom| apps/admin-console/src/pages/audit/use-cases/useExportEvents.test.tsx > names the file saved, how many events it holds and its size, asking for the filters applied
 FAIL  |dom| apps/admin-console/src/pages/audit/use-cases/useExportEvents.test.tsx > gives the size of the file in bytes as saved, not in characters
 Test Files  2 failed | 15 passed (17)
      Tests  4 failed | 126 passed (130)
apply rc=0
reference test rc=0 seconds=26
 Test Files  17 passed (17)
      Tests  130 passed (130)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits.
