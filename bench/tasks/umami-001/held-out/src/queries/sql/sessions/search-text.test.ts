import { afterEach, describe, expect, test, vi } from 'vitest';

type Mode = 'prisma' | 'clickhouse';

const parsed = {
  filterQuery: '',
  dateQuery: '',
  cohortQuery: '',
  joinSessionQuery: '',
  excludeBounceQuery: '',
};

async function load(mode: Mode, path: string) {
  vi.resetModules();

  const prismaPaged = vi.fn().mockResolvedValue({ data: [], count: 0 });
  const clickhousePaged = vi.fn().mockResolvedValue({ data: [], count: 0 });

  vi.doMock('@/lib/db', () => ({
    CLICKHOUSE: 'clickhouse',
    PRISMA: 'prisma',
    runQuery: vi.fn((queries: Record<string, () => unknown>) => queries[mode]()),
  }));

  vi.doMock('@/lib/prisma', () => ({
    default: {
      pagedRawQuery: prismaPaged,
      rawQuery: vi.fn().mockResolvedValue([]),
      parseFilters: vi.fn((filters: Record<string, any>) => ({
        ...parsed,
        queryParams: { ...filters },
      })),
    },
  }));

  vi.doMock('@/lib/clickhouse', () => ({
    default: {
      pagedRawQuery: clickhousePaged,
      rawQuery: vi.fn().mockResolvedValue([]),
      getDateStringSQL: vi.fn(() => 'created_at'),
      parseFilters: vi.fn((filters: Record<string, any>) => ({
        ...parsed,
        queryParams: { ...filters },
      })),
    },
  }));

  const mod = await import(path);

  return { mod, prismaPaged, clickhousePaged };
}

// The search may be compared with (i)like, or literally (strpos, position). Each query
// parameter that carries the search text must match exactly that text: either the text
// itself, or a %...% pattern in which every wildcard is escaped.
function decodePattern(value: string, escapeChar: string) {
  if (!value.startsWith('%') || !value.endsWith('%') || value.length < 2) {
    return null;
  }

  const inner = value.slice(1, -1);
  let text = '';

  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];

    if (c === escapeChar) {
      i++;
      text += inner[i] ?? '';
    } else if (c === '%' || c === '_') {
      return null;
    } else {
      text += c;
    }
  }

  return text;
}

function expectLiteralSearch(sql: string, params: Record<string, any>, search: string, core: string) {
  const names = [...new Set([...sql.matchAll(/\{\{\s*(\w+)/g)].map(m => m[1]))];
  const values = names
    .map(name => params[name])
    .filter(value => typeof value === 'string' && value.toLowerCase().includes(core));
  const escapeChar = sql.match(/escape\s+'(.)'/i)?.[1] ?? '\\';

  expect(values.length).toBeGreaterThan(0);

  for (const value of values) {
    const literal = value.toLowerCase() === search.toLowerCase();
    const decoded = decodePattern(value, escapeChar);

    expect(literal || decoded?.toLowerCase() === search.toLowerCase(), value).toBe(true);
  }
}

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const cases = [
  ['sessions list', '@/queries/sql/sessions/getWebsiteSessions', 'getWebsiteSessions'],
  ['replays list', '@/queries/sql/replays/getSessionReplays', 'getSessionReplays'],
] as const;

describe.each(cases)('%s search on Postgres', (_name, path, fn) => {
  const filters = {
    startDate: new Date('2026-01-01T00:00:00Z'),
    endDate: new Date('2026-01-31T23:59:59Z'),
  };

  test.each([
    ['percent and underscore', '50%_off', '50'],
    ['a backslash', 'qq\\zz', 'qq'],
    ['plain text', 'Chrome', 'chrome'],
  ])('matches %s literally', async (_label, search, core) => {
    const { mod, prismaPaged } = await load('prisma', path);

    await mod[fn]('website-1', { ...filters, search });

    const [sql, params] = prismaPaged.mock.calls[0];

    expectLiteralSearch(sql, params, search, core);
  });

  test('adds no search text without a search', async () => {
    const { mod, prismaPaged } = await load('prisma', path);

    await mod[fn]('website-1', { ...filters });

    const [sql, params] = prismaPaged.mock.calls[0];

    expect(sql).not.toMatch(/undefined/);
    expect(Object.values(params).filter(v => typeof v === 'string' && v.includes('undefined'))).toEqual([]);
  });
});

describe.each(cases)('%s search on ClickHouse', (_name, path, fn) => {
  test('passes the text through unchanged', async () => {
    const { mod, clickhousePaged } = await load('clickhouse', path);

    await mod[fn]('website-1', {
      startDate: new Date('2026-01-01T00:00:00Z'),
      endDate: new Date('2026-01-31T23:59:59Z'),
      search: '50%_off',
    });

    const [sql, params] = clickhousePaged.mock.calls[0];

    expect(sql).toMatch(/positionCaseInsensitive/);
    expect(params.search).toBe('50%_off');
  });
});
