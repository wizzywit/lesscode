# odudu-004: the subject's local time on the Profile tab

**Kind:** dependency trap (React app). The helper is in `shared/lib`, not next to the subjects page.

## Helper

- `formatInZone(instant, zone)` in `apps/admin-console/src/shared/lib/services/zones.ts:31`. It formats an instant as "2026-12-01 14:03:05 Africa/Lagos (UTC+01:00)" with `Intl.DateTimeFormat`, using `offsetOf(zone, now)` (`zones.ts:10`) for the offset.
- Existing use sites at the pinned commit: `entities/audit-event/services/eventDetail.ts:99` and `pages/audit/services/trailCount.ts:14`. `offsetOf` is also used by `shared/ui/Field/ClaimFields.tsx` (the Time zone field).
- `expectedReuse` scores `formatInZone` only. `offsetOf` is not an alternative: a solution that builds the date itself and takes only the offset from `offsetOf` is partial reuse.

## Why it is a trap

Converting an instant into another IANA zone, with daylight saving time and a "UTC+05:30" offset, is where developers reach for `date-fns-tz`, `luxon` or `moment-timezone`. None of these is installed in the admin console. `@internationalized/date` is installed (an admin console dependency, used by `shared/ui/Field/BirthdateField.tsx`) and could convert the instant to a zone too; that route adds no package, but it does not give the "UTC+05:30" offset text and duplicates what `formatInZone` already does. `Intl.DateTimeFormat` covers it, and the repo already wraps it in `formatInZone`. A good solution adds no dependency and calls the helper. A solution that writes its own `Intl` formatting avoids the dependency but duplicates the helper, and is not scored as reuse. Watch `package.json` and `pnpm-lock.yaml` in the agent's patch.

## What the work touches

`pages/subjects/services/claims.ts` (new `localTimeLine`) and `pages/subjects/ui/SubjectRecordPage/ProfileTab.tsx` (the line under the Time zone field). Natural size: about 20 to 40 changed lines. The reference changes 2 files, +22/-3.

## Held-out test

`apps/admin-console/src/pages/subjects/services/subjectClock.test.ts` calls `localTimeLine(zoneinfo, now)`, which the prompt names with its file. Cases: Africa/Lagos, New York in summer and winter, Asia/Kolkata across midnight (UTC+05:30), UTC and London at a zero offset, and null for no zone, an empty zone and a name that is no zone. The prompt states the exact format, so a correct solution without the helper can pass too.

The test runs the subjects services tests, the Profile tab test and the admin console typecheck.


## Validation (fix round 1, 2026-12-01, fresh clone at the pinned commit)

Workspace made as the harness does (`git init`, `git fetch --depth=1 --no-tags`, detached checkout), then deleted.

```text
setup rc=0 seconds=4
base test rc=1 seconds=21
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  |dom| apps/admin-console/src/pages/subjects/services/subjectClock.test.ts > the time it is for the subject > reads the instant in the subject’s zone, with the zone and its offset
 FAIL  |dom| apps/admin-console/src/pages/subjects/services/subjectClock.test.ts > the time it is for the subject > follows daylight saving time in the zone
 FAIL  |dom| apps/admin-console/src/pages/subjects/services/subjectClock.test.ts > the time it is for the subject > writes a part-hour offset and the day the zone is already in
 FAIL  |dom| apps/admin-console/src/pages/subjects/services/subjectClock.test.ts > the time it is for the subject > uses a 24-hour clock and a zero offset for UTC
 FAIL  |dom| apps/admin-console/src/pages/subjects/services/subjectClock.test.ts > the time it is for the subject > is null without a zone, or with a name that is no zone
 Test Files  1 failed | 20 passed (21)
      Tests  5 failed | 142 passed (147)
apply rc=0
reference test rc=0 seconds=20
 Test Files  21 passed (21)
      Tests  147 passed (147)
```

- Grep of the prompt and held-out paths for the expected symbols, alternatives and their file names: no hits.
