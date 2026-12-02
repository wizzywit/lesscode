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
// itself, compared literally and case-insensitively, or a %...% pattern in which every
// wildcard is escaped.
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

// A parameter that carries the raw text is accepted in two cases only:
// - the SQL escapes it: the parameter goes through a replace(...) chain with replace calls for '%',
//   '_' and the escape character (the backslash, or the character an ESCAPE clause names), the
//   chain sits between like/ilike '%' || and || '%', and no other like/ilike gets the raw parameter;
// - the SQL compares it literally and case-insensitively: strpos(a, b) with lower()/upper() on a,
//   or position(x in y) with lower()/upper() on y, the parameter folded with lower()/upper() or
//   already lowercased before it was passed, and the parameter not inside a like/ilike.
function comparesLiterally(sql: string, name: string, value: string, search: string) {
  const param = `\\{\\{\\s*${name}\\b`;
  const escapeChar = sql.match(/\bescape\s+'(.)'/i)?.[1] ?? '\\';
  const escaped =
    new RegExp(`\\breplace\\s*\\(\\s*(?:replace\\s*\\(\\s*)*${param}`, 'i').test(sql) &&
    /\breplace\s*\([^;]*'%'/i.test(sql) &&
    /\breplace\s*\([^;]*'_'/i.test(sql) &&
    // the escape character itself is escaped too: the backslash, or the character an ESCAPE clause names
    new RegExp(`\\breplace\\s*\\([^;]*,\\s*'${escapeChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*,`, 'i').test(sql) &&
    // the text is matched anywhere in the value: '%' || ... || '%'
    new RegExp(`\\bi?like\\s+'%'\\s*\\|\\|[\\s\\S]*${param}[\\s\\S]*\\|\\|\\s*'%'`, 'i').test(sql) &&
    // and no other like/ilike gets the raw parameter
    !new RegExp(`\\bi?like\\s+(?:(?:lower|upper)\\s*\\(\\s*)?${param}`, 'i').test(sql);

  if (escaped) {
    return true;
  }

  const wildcard = new RegExp(`\\bi?like\\b[^{}]{0,80}${param}`, 'i');
  const folded = new RegExp(`\\b(lower|upper)\\s*\\(\\s*${param}`, 'i').test(sql);
  const loweredBefore = value === search.toLowerCase() && /\blower\s*\(/i.test(sql);
  const columnFolded =
    /\bstrpos\s*\(\s*(lower|upper)\s*\(/i.test(sql) ||
    /\bposition\s*\((?:(?!\s+in\s+)[\s\S])*\s+in\s+(lower|upper)\s*\(/i.test(sql);

  return columnFolded && !wildcard.test(sql) && (folded || loweredBefore);
}

function expectLiteralSearch(sql: string, params: Record<string, any>, search: string, core: string) {
  const names = [...new Set([...sql.matchAll(/\{\{\s*(\w+)/g)].map(m => m[1]))];
  const values = names
    .map(name => ({ name, value: params[name] }))
    .filter(({ value }) => typeof value === 'string' && value.toLowerCase().includes(core));
  const escapeChar = sql.match(/escape\s+'(.)'/i)?.[1] ?? '\\';

  expect(values.length).toBeGreaterThan(0);

  for (const { name, value } of values) {
    const literal = value.toLowerCase() === search.toLowerCase() && comparesLiterally(sql, name, value, search);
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
