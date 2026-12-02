import { pointFrom } from "@excalidraw/math";

import type { LocalPoint } from "@excalidraw/math";

import {
  newArrowElement,
  newElement,
  newFreeDrawElement,
  newLinearElement,
  newTextElement,
} from "../src/newElement";
import { getElementArea } from "../src/sizeHelpers";

const pts = (...coords: [number, number][]) =>
  coords.map(([x, y]) => pointFrom<LocalPoint>(x, y));

describe("element area", () => {
  it("measures rectangles, diamonds and ellipses from their size", () => {
    const base = { x: 10, y: 20, width: 100, height: 50 };
    expect(getElementArea(newElement({ type: "rectangle", ...base }))).toBe(
      5000,
    );
    expect(getElementArea(newElement({ type: "diamond", ...base }))).toBe(2500);
    expect(
      getElementArea(newElement({ type: "ellipse", ...base })),
    ).toBeCloseTo(Math.PI * 50 * 25, 6);
  });

  it("ignores rounded corners", () => {
    const rect = newElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 40,
      height: 30,
      roundness: { type: 3 },
    });
    expect(getElementArea(rect)).toBe(1200);
  });

  it("measures the region enclosed by a closed line", () => {
    const square = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      polygon: true,
      points: pts([0, 0], [100, 0], [100, 100], [0, 100], [0, 0]),
    });
    expect(getElementArea(square)).toBeCloseTo(10000, 6);
  });

  it("closes an open line back to its first point", () => {
    const triangle = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      points: pts([0, 0], [100, 0], [0, 100]),
    });
    expect(getElementArea(triangle)).toBeCloseTo(5000, 6);
  });

  it("does not depend on the drawing direction", () => {
    const clockwise = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      points: pts([0, 0], [0, 60], [80, 60], [80, 0]),
    });
    const counterClockwise = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      points: pts([0, 0], [80, 0], [80, 60], [0, 60]),
    });
    expect(getElementArea(clockwise)).toBeCloseTo(4800, 6);
    expect(getElementArea(counterClockwise)).toBeCloseTo(4800, 6);
  });

  it("measures a freedraw stroke by the region its points enclose", () => {
    const stroke = newFreeDrawElement({
      type: "freedraw",
      x: 0,
      y: 0,
      simulatePressure: true,
      points: pts([0, 0], [30, 0], [60, 0], [60, 40], [30, 40], [0, 40]),
    });
    expect(getElementArea(stroke)).toBeCloseTo(2400, 6);
  });

  it("has no area for a line with fewer than three points", () => {
    const segment = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      points: pts([0, 0], [100, 100]),
    });
    expect(getElementArea(segment)).toBeCloseTo(0, 6);
  });

  it("returns null for elements without a fillable area", () => {
    const arrow = newArrowElement({
      type: "arrow",
      x: 0,
      y: 0,
      points: pts([0, 0], [100, 0], [100, 100]),
    });
    expect(getElementArea(arrow)).toBeNull();
    expect(
      getElementArea(newTextElement({ text: "hello", x: 0, y: 0 })),
    ).toBeNull();
  });
});
