import { afterEach, describe, expect, test, vi } from 'vitest';

type Mode = 'prisma' | 'clickhouse';

const parsed = {
  filterQuery: '',
  dateQuery: '',
  cohortQuery: '',
  joinSessionQuery: '',
  excludeBounceQuery: '',
};

// Any SQL helper the query asks for returns an empty fragment.
function sqlModule(rawQuery: ReturnType<typeof vi.fn>) {
  const known: Record<string, unknown> = {
    rawQuery,
    parseFilters: vi.fn((filters: Record<string, any>) => ({
      ...parsed,
      queryParams: { ...filters },
    })),
    getTimestampDiffSQL: vi.fn((a: string, b: string) => `(${b} - ${a})`),
  };

  return new Proxy(known, {
    get(target, key: string) {
      if (key === 'then') {
        return undefined;
      }

      if (!(key in target)) {
        target[key] = vi.fn(() => '');
      }

      return target[key];
    },
  });
}

async function load(mode: Mode, rows: unknown[]) {
  vi.resetModules();

  const rawQuery = vi.fn().mockResolvedValue(rows);

  vi.doMock('@/lib/db', () => ({
    CLICKHOUSE: 'clickhouse',
    PRISMA: 'prisma',
    runQuery: vi.fn((queries: Record<string, () => unknown>) => queries[mode]()),
  }));
  vi.doMock('@/lib/prisma', () => ({ default: sqlModule(rawQuery) }));
  vi.doMock('@/lib/clickhouse', () => ({ default: sqlModule(rawQuery) }));

  const mod = await import('./getVisitDurations');

  return { getVisitDurations: mod.getVisitDurations, rawQuery };
}

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const filters = {
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2026-01-31T23:59:59Z'),
};

describe.each(['prisma', 'clickhouse'] as const)('visit lengths on %s', mode => {
  test('lists every bucket, empty ones at zero', async () => {
    const { getVisitDurations, rawQuery } = await load(mode, []);

    await expect(getVisitDurations('website-1', filters)).resolves.toEqual([
      { bucket: 0, visits: 0 },
      { bucket: 1, visits: 0 },
      { bucket: 2, visits: 0 },
      { bucket: 3, visits: 0 },
      { bucket: 4, visits: 0 },
      { bucket: 5, visits: 0 },
      { bucket: 6, visits: 0 },
    ]);
    expect(rawQuery).toHaveBeenCalled();
    expect(rawQuery.mock.calls[0][1]).toMatchObject({ websiteId: 'website-1' });
  });

  test('places counted rows in their buckets as numbers', async () => {
    const { getVisitDurations } = await load(mode, [
      { bucket: '1', visits: '4' },
      { bucket: 6, visits: '2' },
      { bucket: '3', visits: 11 },
    ]);

    await expect(getVisitDurations('website-1', filters)).resolves.toEqual([
      { bucket: 0, visits: 0 },
      { bucket: 1, visits: 4 },
      { bucket: 2, visits: 0 },
      { bucket: 3, visits: 11 },
      { bucket: 4, visits: 0 },
      { bucket: 5, visits: 0 },
      { bucket: 6, visits: 2 },
    ]);
  });
});
