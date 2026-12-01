import { getStickyNoteTextColor } from "../src/stickyNote";

const DARK_TEXT = "#1e1e1e";
const LIGHT_TEXT = "#ffffff";

describe("sticky note label color", () => {
  it("keeps the default text color on light notes", () => {
    expect(getStickyNoteTextColor("#ffdf6b")).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor("#ffec99")).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor("#ffffff")).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor("rgb(240, 240, 240)")).toBe(DARK_TEXT);
  });

  it("uses white text on dark notes", () => {
    expect(getStickyNoteTextColor("#1e1e1e")).toBe(LIGHT_TEXT);
    expect(getStickyNoteTextColor("#000000")).toBe(LIGHT_TEXT);
    expect(getStickyNoteTextColor("#343a40")).toBe(LIGHT_TEXT);
    expect(getStickyNoteTextColor("navy")).toBe(LIGHT_TEXT);
    expect(getStickyNoteTextColor("rgb(20, 20, 60)")).toBe(LIGHT_TEXT);
  });

  it("treats a missing or transparent background as the default note color", () => {
    expect(getStickyNoteTextColor(null)).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor(undefined)).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor("")).toBe(DARK_TEXT);
    expect(getStickyNoteTextColor("transparent")).toBe(DARK_TEXT);
  });
});
