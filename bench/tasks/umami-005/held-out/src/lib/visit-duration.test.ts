import { describe, expect, test } from 'vitest';
import { getVisitDurationLabel, VISIT_DURATION_BUCKETS } from './visit-duration';

describe('visit length buckets', () => {
  test('start at these second marks', () => {
    expect([...VISIT_DURATION_BUCKETS]).toEqual([0, 10, 30, 60, 180, 600, 1800]);
  });

  test('have readable labels', () => {
    expect(VISIT_DURATION_BUCKETS.map((_, i) => getVisitDurationLabel(i))).toEqual([
      '0s–10s',
      '10s–30s',
      '30s–1m',
      '1m–3m',
      '3m–10m',
      '10m–30m',
      '30m+',
    ]);
  });
});
