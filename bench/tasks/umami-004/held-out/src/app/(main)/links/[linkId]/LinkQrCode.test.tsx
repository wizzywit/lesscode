import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@/test/render';
import { getLinkQrCode, LinkQrCode } from './LinkQrCode';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngBytes(dataUrl: string) {
  const prefix = 'data:image/png;base64,';

  expect(dataUrl.startsWith(prefix)).toBe(true);

  return Uint8Array.from(atob(dataUrl.slice(prefix.length)), c => c.charCodeAt(0));
}

describe('short link image', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('is a PNG made without network access', async () => {
    const bytes = pngBytes(await getLinkQrCode('https://go.example.test/a1b2c3d4'));

    expect(Array.from(bytes.slice(0, 8))).toEqual(PNG_SIGNATURE);
    expect(bytes.length).toBeGreaterThan(200);
    expect(fetch).not.toHaveBeenCalled();
  });

  test('is the same for the same address and differs for another one', async () => {
    const first = await getLinkQrCode('https://go.example.test/a1b2c3d4');
    const again = await getLinkQrCode('https://go.example.test/a1b2c3d4');
    const other = await getLinkQrCode('https://go.example.test/zzzzzzzz');

    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  test('shows the image and saves it under the slug', async () => {
    const names: string[] = [];
    const hrefs: string[] = [];

    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
      hrefs.push(this.href);
    });

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:qr'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });

    const url = 'https://go.example.test/a1b2c3d4';
    const expected = await getLinkQrCode(url);
    const { user } = render(<LinkQrCode url={url} slug="a1b2c3d4" />);

    await waitFor(() => {
      expect(screen.getByRole('img')).toHaveAttribute('src', expected);
    });

    // The Download control may be a button that clicks a temporary anchor, or a rendered
    // anchor with a download attribute.
    const link = screen.queryByRole('link', { name: /download/i });

    if (link?.getAttribute('download')) {
      names.push(link.getAttribute('download') ?? '');
      hrefs.push(link.getAttribute('href') ?? '');
    } else {
      await user.click(screen.getByRole('button', { name: /download/i }));
    }

    expect(names).toEqual(['a1b2c3d4.png']);
    expect(hrefs[0]?.startsWith('data:image/png') || hrefs[0]?.startsWith('blob:')).toBe(true);
  });
});
