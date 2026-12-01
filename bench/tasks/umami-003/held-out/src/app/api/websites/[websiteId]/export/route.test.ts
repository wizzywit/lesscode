import JSZip from 'jszip';
import Papa from 'papaparse';
import { beforeEach, expect, test, vi } from 'vitest';
import { protectCsvCells } from '@/lib/csv';
import { getQueryFilters, parseRequest } from '@/lib/request';
import { canViewAuthenticatedWebsite } from '@/permissions';
import { getEventMetrics, getPageviewMetrics, getSessionMetrics } from '@/queries/sql';
import { GET } from './route';

vi.mock('@/lib/csv', () => ({
  // Marks every text cell so the test can tell which code touched the rows.
  protectCsvCells: vi.fn((rows: Record<string, unknown>[]) =>
    rows.map(row =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'string' ? `P:${value}` : value,
        ]),
      ),
    ),
  ),
}));

vi.mock('@/lib/request', () => ({
  getQueryFilters: vi.fn(),
  parseRequest: vi.fn(),
}));

vi.mock('@/permissions', () => ({
  canViewAuthenticatedWebsite: vi.fn(),
}));

vi.mock('@/queries/sql', () => ({
  getEventMetrics: vi.fn(),
  getPageviewMetrics: vi.fn(),
  getSessionMetrics: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(protectCsvCells).mockClear();
  vi.mocked(parseRequest).mockResolvedValue({
    auth: { user: { id: 'user-1' } },
    query: {},
    error: undefined,
  } as any);
  vi.mocked(getQueryFilters).mockResolvedValue({} as any);
  vi.mocked(canViewAuthenticatedWebsite).mockResolvedValue(true);
  vi.mocked(getEventMetrics).mockResolvedValue([{ x: '=evil', y: 1 }] as any);
  vi.mocked(getPageviewMetrics).mockResolvedValue([{ x: '/home', y: 2 }] as any);
  vi.mocked(getSessionMetrics).mockResolvedValue([{ x: '+chrome', y: 3 }] as any);
});

test('the website export protects its cells with the shared function', async () => {
  const response = await GET(new Request('http://localhost/api/websites/website-1/export'), {
    params: Promise.resolve({ websiteId: 'website-1' }),
  });
  const { zip } = await response.json();
  const archive = await JSZip.loadAsync(zip, { base64: true });

  expect(protectCsvCells).toHaveBeenCalledTimes(7);

  const events = Papa.parse((await archive.file('events.csv')?.async('string')) ?? '', {
    header: true,
  }).data as Record<string, string>[];
  const browsers = Papa.parse((await archive.file('browsers.csv')?.async('string')) ?? '', {
    header: true,
  }).data as Record<string, string>[];

  expect(events[0]).toEqual({ x: 'P:=evil', y: '1' });
  expect(browsers[0]).toEqual({ x: 'P:+chrome', y: '3' });
});
