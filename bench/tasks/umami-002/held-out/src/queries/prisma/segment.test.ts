import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getWebsiteSegments } from './segment';

const { pagedQueryMock } = vi.hoisted(() => ({
  pagedQueryMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    getSearchParameters: vi.fn(() => ({})),
    pagedQuery: pagedQueryMock,
    client: {},
  },
}));

function lastFilters() {
  const call = pagedQueryMock.mock.calls.at(-1);

  expect(call?.[0]).toBe('segment');

  return call?.[2] ?? {};
}

describe('website segments list order', () => {
  beforeEach(() => {
    pagedQueryMock.mockReset().mockResolvedValue({ data: [], count: 0 });
  });

  test.each(['name', 'createdAt', 'updatedAt'])('orders by %s when asked', async field => {
    await getWebsiteSegments('website-1', 'segment', { orderBy: field, sortDescending: true });

    expect(lastFilters()).toMatchObject({ orderBy: field, sortDescending: true });
  });

  test.each(['parameters', 'websiteId', 'name; drop table segment', 'website'])(
    'ignores the column %s',
    async field => {
      await getWebsiteSegments('website-1', 'cohort', { orderBy: field, sortDescending: true });

      const filters = lastFilters();

      expect(filters.orderBy).toBeUndefined();
    },
  );

  test('keeps search and paging', async () => {
    await getWebsiteSegments('website-1', 'segment', {
      search: 'us',
      page: 2,
      pageSize: 5,
      orderBy: 'bogus',
    });

    expect(lastFilters()).toMatchObject({ search: 'us', page: 2, pageSize: 5 });
  });

  test('works without filters', async () => {
    await getWebsiteSegments('website-1', 'segment');

    expect(lastFilters().orderBy).toBeUndefined();
  });

  test('keeps the website and type in the criteria', async () => {
    await getWebsiteSegments('website-1', 'cohort', { orderBy: 'name' });

    expect(pagedQueryMock.mock.calls.at(-1)?.[1]).toMatchObject({
      where: { websiteId: 'website-1', type: 'cohort' },
    });
  });
});
