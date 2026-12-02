import Papa from 'papaparse';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@/test/render';
import { DownloadButton } from './DownloadButton';

let blobs: Blob[] = [];
let names: string[] = [];

beforeEach(() => {
  blobs = [];
  names = [];

  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:download';
    }),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });

  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function download(data: Record<string, unknown>[], filename = 'pages') {
  const { user } = render(<DownloadButton filename={filename} data={data} />);

  await user.click(screen.getByRole('button'));

  expect(blobs).toHaveLength(1);

  return blobs[0].text();
}

function cells(csv: string) {
  return Papa.parse(csv.trim(), { header: false }).data as string[][];
}

describe('table download', () => {
  test('saves the rows as a CSV file with a header', async () => {
    const csv = await download([
      { x: '/pricing', y: 12 },
      { x: '/docs, guides', y: 3 },
    ]);

    expect(names).toEqual(['pages.csv']);
    expect(cells(csv)).toEqual([
      ['x', 'y'],
      ['/pricing', '12'],
      ['/docs, guides', '3'],
    ]);
  });

  test.each([
    '=HYPERLINK("http://evil.test")',
    '+1+1',
    '-2+3',
    '@SUM(A1)',
    '\tcmd',
  ])('stops spreadsheets from running %j as a formula', async value => {
    const csv = await download([{ x: value, y: 1 }]);

    expect(cells(csv)[1]).toEqual([`'${value}`, '1']);
  });

  test('leaves numbers and ordinary text alone', async () => {
    const csv = await download([{ x: 'a=b', y: -5 }]);

    expect(cells(csv)[1]).toEqual(['a=b', '-5']);
  });
});
