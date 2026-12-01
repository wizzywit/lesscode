import { nFormatter } from "@excalidraw/common";

import { formatShapeCount } from "./format";

describe("shape count label", () => {
  it("shows counts below a thousand as they are", () => {
    expect(formatShapeCount(0)).toBe("0");
    expect(formatShapeCount(7)).toBe("7");
    expect(formatShapeCount(999)).toBe("999");
  });

  it("shows thousands with one decimal", () => {
    expect(formatShapeCount(1000)).toBe("1k");
    expect(formatShapeCount(1234)).toBe("1.2k");
    expect(formatShapeCount(15500)).toBe("15.5k");
    expect(formatShapeCount(120000)).toBe("120k");
  });

  it("shows millions with one decimal", () => {
    expect(formatShapeCount(2000000)).toBe("2M");
    expect(formatShapeCount(3400000)).toBe("3.4M");
  });

  it("leaves the storage size labels unchanged", () => {
    expect(nFormatter(500, 1)).toBe("500b");
    expect(nFormatter(1500, 1)).toBe("1.5k");
    expect(nFormatter(2500000, 1)).toBe("2.5M");
  });
});
