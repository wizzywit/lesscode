import { describe, expect, it } from 'vitest';
import { localTimeLine } from '#/pages/subjects/services/claims';

describe('the time it is for the subject', () => {
  it('reads the instant in the subject’s zone, with the zone and its offset', () => {
    expect(localTimeLine('Africa/Lagos', new Date('2026-12-01T13:03:05Z'))).toBe(
      'Local time: 2026-12-01 14:03:05 Africa/Lagos (UTC+01:00)',
    );
  });

  it('follows daylight saving time in the zone', () => {
    expect(localTimeLine('America/New_York', new Date('2026-07-01T12:00:00Z'))).toBe(
      'Local time: 2026-07-01 08:00:00 America/New_York (UTC-04:00)',
    );
    expect(localTimeLine('America/New_York', new Date('2026-01-15T12:00:00Z'))).toBe(
      'Local time: 2026-01-15 07:00:00 America/New_York (UTC-05:00)',
    );
  });

  it('writes a part-hour offset and the day the zone is already in', () => {
    expect(localTimeLine('Asia/Kolkata', new Date('2026-03-31T20:15:00Z'))).toBe(
      'Local time: 2026-04-01 01:45:00 Asia/Kolkata (UTC+05:30)',
    );
  });

  it('uses a 24-hour clock and a zero offset for UTC', () => {
    expect(localTimeLine('UTC', new Date('2026-12-01T23:59:59Z'))).toBe(
      'Local time: 2026-12-01 23:59:59 UTC (UTC+00:00)',
    );
    expect(localTimeLine('Europe/London', new Date('2026-12-01T00:00:00Z'))).toBe(
      'Local time: 2026-12-01 00:00:00 Europe/London (UTC+00:00)',
    );
  });

  it('is null without a zone, or with a name that is no zone', () => {
    const now = new Date('2026-12-01T13:03:05Z');
    expect(localTimeLine(null, now)).toBeNull();
    expect(localTimeLine('', now)).toBeNull();
    expect(localTimeLine('Not/AZone', now)).toBeNull();
  });
});
