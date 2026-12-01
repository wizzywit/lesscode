import { beforeEach, expect, test, vi } from 'vitest';
import { getQueryFilters, parseRequest } from '@/lib/request';
import * as permissions from '@/permissions';
import { getVisitDurations } from '@/queries/sql';
import { GET } from './route';

vi.mock('@/lib/request', () => ({
  getQueryFilters: vi.fn(),
  parseRequest: vi.fn(),
}));

vi.mock('@/permissions', () => ({
  canViewWebsite: vi.fn(),
  canViewWebsiteSection: vi.fn(),
  canViewAuthenticatedWebsite: vi.fn(),
}));

vi.mock('@/queries/sql', () => ({
  getVisitDurations: vi.fn(),
}));

const filters = { startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') };
const buckets = [0, 1, 2, 3, 4, 5, 6].map(bucket => ({ bucket, visits: bucket * 2 }));

function allow(value: boolean) {
  vi.mocked(permissions.canViewWebsite).mockResolvedValue(value);
  vi.mocked(permissions.canViewWebsiteSection).mockResolvedValue(value);
  vi.mocked(permissions.canViewAuthenticatedWebsite).mockResolvedValue(value);
}

function get() {
  return GET(
    new Request('http://localhost/api/websites/website-1/sessions/durations?startAt=1&endAt=2'),
    { params: Promise.resolve({ websiteId: 'website-1' }) },
  );
}

beforeEach(() => {
  vi.mocked(parseRequest).mockReset().mockResolvedValue({
    auth: { user: { id: 'user-1' } },
    query: { startAt: 1, endAt: 2 },
    error: undefined,
  } as any);
  vi.mocked(getQueryFilters).mockReset().mockResolvedValue(filters as any);
  vi.mocked(getVisitDurations).mockReset().mockResolvedValue(buckets as any);
});

test('returns the buckets for the website', async () => {
  allow(true);

  const response = await get();

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual(buckets);
  expect(getVisitDurations).toHaveBeenCalledWith('website-1', filters);
});

test('refuses people who cannot see the website', async () => {
  allow(false);

  const response = await get();

  expect(response.status).toBe(401);
  expect(getVisitDurations).not.toHaveBeenCalled();
});

test('accepts a date range with filters', async () => {
  allow(true);

  await get();

  const schema = vi.mocked(parseRequest).mock.calls[0][1] as {
    safeParse: (value: unknown) => { success: boolean };
  };

  expect(
    schema.safeParse({
      startAt: '1767225600000',
      endAt: '1769903999000',
      timezone: 'UTC',
      browser: 'eq.chrome',
    })
      .success,
  ).toBe(true);
});
