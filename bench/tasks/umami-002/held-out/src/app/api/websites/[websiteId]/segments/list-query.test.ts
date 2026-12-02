import { beforeEach, expect, test, vi } from 'vitest';
import { getQueryFilters, parseRequest } from '@/lib/request';
import { canViewSharedWebsiteFilters } from '@/permissions';
import { getWebsiteSegments } from '@/queries/prisma';
import { GET } from './route';

vi.mock('@/lib/request', () => ({
  getQueryFilters: vi.fn(),
  parseRequest: vi.fn(),
}));

vi.mock('@/permissions', () => ({
  canUpdateWebsite: vi.fn(),
  canViewSharedWebsiteFilters: vi.fn(),
}));

vi.mock('@/queries/prisma', () => ({
  createSegment: vi.fn(),
  getWebsiteSegments: vi.fn(),
}));

const parseRequestMock = vi.mocked(parseRequest);

async function getSchema() {
  parseRequestMock.mockResolvedValue({
    auth: { user: { id: 'user-1' } },
    query: { type: 'segment' },
    error: undefined,
  } as any);

  await GET(new Request('http://localhost/api/websites/website-1/segments?type=segment'), {
    params: Promise.resolve({ websiteId: 'website-1' }),
  });

  return parseRequestMock.mock.calls[0][1] as {
    safeParse: (value: unknown) => { success: boolean; data?: Record<string, any> };
  };
}

beforeEach(() => {
  parseRequestMock.mockReset();
  vi.mocked(getQueryFilters).mockReset().mockResolvedValue({} as any);
  vi.mocked(canViewSharedWebsiteFilters).mockReset().mockResolvedValue(true);
  vi.mocked(getWebsiteSegments).mockReset().mockResolvedValue({ data: [], count: 0 } as any);
});

test('the list query accepts an order and a direction', async () => {
  const schema = await getSchema();
  const result = schema.safeParse({ type: 'segment', orderBy: 'name', sortDescending: 'true' });

  expect(result.success).toBe(true);
  expect(result.data).toMatchObject({ type: 'segment', orderBy: 'name', sortDescending: true });
});

test('the direction defaults to ascending when given as false', async () => {
  const schema = await getSchema();
  const result = schema.safeParse({ type: 'cohort', orderBy: 'createdAt', sortDescending: 'false' });

  expect(result.success).toBe(true);
  expect(result.data).toMatchObject({ orderBy: 'createdAt', sortDescending: false });
});

test('the list query still requires a type', async () => {
  const schema = await getSchema();

  expect(schema.safeParse({ orderBy: 'name' }).success).toBe(false);
});
