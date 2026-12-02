import { vi } from "vitest";

import type { LibraryItem } from "../types";

const { saved } = vi.hoisted(() => ({ saved: [] as { name: string }[] }));

vi.mock("./filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./filesystem")>();
  return {
    ...actual,
    fileSave: vi.fn(async (_blob: Blob, opts: { name: string }) => {
      saved.push(opts);
      return null;
    }),
  };
});

const { getLibraryFileName, saveLibraryAsJSON } = await import("./json");

const item = (created: number, id = `item-${created}`): LibraryItem => ({
  id,
  status: "unpublished",
  elements: [],
  created,
});

describe("library export file name", () => {
  beforeEach(() => {
    saved.length = 0;
  });

  it("stamps the name with the newest item's local date and time", () => {
    const older = new Date(2025, 10, 3, 8, 5).getTime();
    const newest = new Date(2026, 0, 9, 17, 42).getTime();
    const middle = new Date(2025, 11, 31, 23, 59).getTime();
    expect(getLibraryFileName([item(older), item(newest), item(middle)])).toBe(
      "library-2026-01-09-1742",
    );
  });

  it("pads single-digit months, days, hours and minutes", () => {
    expect(
      getLibraryFileName([item(new Date(2024, 1, 3, 4, 5).getTime())]),
    ).toBe("library-2024-02-03-0405");
  });

  it("falls back to a plain name for an empty library", () => {
    expect(getLibraryFileName([])).toBe("library");
  });

  it("saves the library under that name", async () => {
    const items = [item(new Date(2026, 6, 14, 12, 0).getTime())];
    await saveLibraryAsJSON(items);
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("library-2026-07-14-1200");
  });
});
