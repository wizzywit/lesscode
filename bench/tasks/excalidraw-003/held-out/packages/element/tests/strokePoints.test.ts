import {
  distanceToLineSegment,
  lineSegment,
  pointFrom,
} from "@excalidraw/math";

import type { LocalPoint } from "@excalidraw/math";

import { reduceFreedrawPoints } from "../src/freedraw";
import { newFreeDrawElement } from "../src/newElement";

const pts = (coords: [number, number][]) =>
  coords.map(([x, y]) => pointFrom<LocalPoint>(x, y));

const distanceToPolyline = (point: LocalPoint, line: readonly LocalPoint[]) => {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    best = Math.min(
      best,
      distanceToLineSegment(point, lineSegment(line[i], line[i + 1])),
    );
  }
  return best;
};

const stroke = (
  coords: [number, number][],
  extra: { pressures?: number[]; simulatePressure?: boolean } = {},
) => {
  const points = pts(coords);
  const xs = coords.map(([x]) => x);
  const ys = coords.map(([, y]) => y);
  return newFreeDrawElement({
    type: "freedraw",
    x: 100,
    y: 200,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    points,
    pressures: extra.pressures ?? [],
    simulatePressure: extra.simulatePressure ?? true,
  });
};

describe("freedraw point reduction", () => {
  it("collapses a straight stroke to its two ends", () => {
    const coords: [number, number][] = [];
    for (let i = 0; i <= 100; i++) {
      coords.push([i * 2, i]);
    }
    const element = stroke(coords);
    const result = reduceFreedrawPoints(element, 0.5);

    expect(result.points).toEqual(
      pts([
        [0, 0],
        [200, 100],
      ]),
    );
    expect(result.x).toBe(100);
    expect(result.y).toBe(200);
    expect(result.width).toBe(200);
    expect(result.height).toBe(100);
  });

  it("keeps corners that stick out further than the tolerance", () => {
    const coords: [number, number][] = [];
    for (let i = 0; i <= 50; i++) {
      coords.push([i, 0]);
    }
    for (let i = 1; i <= 50; i++) {
      coords.push([50, i]);
    }
    const result = reduceFreedrawPoints(stroke(coords), 1);

    expect(result.points).toEqual(
      pts([
        [0, 0],
        [50, 0],
        [50, 50],
      ]),
    );
  });

  it("keeps every original point within the tolerance of the result", () => {
    const coords: [number, number][] = [];
    for (let i = 0; i <= 400; i++) {
      const t = i / 400;
      coords.push([
        Math.round(300 * t * 100) / 100,
        Math.round(
          (60 * Math.sin(t * Math.PI * 3) + (i % 2 ? 0.3 : -0.3)) * 100,
        ) / 100,
      ]);
    }
    const element = stroke(coords);
    const tolerance = 2;
    const result = reduceFreedrawPoints(element, tolerance);

    expect(result.points.length).toBeLessThan(element.points.length / 4);
    expect(result.points.length).toBeGreaterThan(3);
    expect(result.points[0]).toEqual(element.points[0]);
    expect(result.points[result.points.length - 1]).toEqual(
      element.points[element.points.length - 1],
    );
    for (const point of element.points) {
      expect(distanceToPolyline(point, result.points)).toBeLessThanOrEqual(
        tolerance + 1e-9,
      );
    }
    // kept points are a subsequence of the original points
    let cursor = 0;
    for (const point of result.points) {
      while (
        cursor < element.points.length &&
        (element.points[cursor][0] !== point[0] ||
          element.points[cursor][1] !== point[1])
      ) {
        cursor++;
      }
      expect(cursor).toBeLessThan(element.points.length);
      cursor++;
    }
  });

  it("keeps the pressure of each kept point", () => {
    const coords: [number, number][] = [
      [0, 0],
      [10, 0.1],
      [20, 0],
      [20, 10],
      [20.1, 20],
      [20, 30],
    ];
    const element = stroke(coords, {
      pressures: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
      simulatePressure: false,
    });
    const result = reduceFreedrawPoints(element, 1);

    expect(result.points).toEqual(
      pts([
        [0, 0],
        [20, 0],
        [20, 30],
      ]),
    );
    expect(result.pressures).toEqual([0.1, 0.3, 0.6]);
  });

  it("leaves simulated-pressure strokes without pressures", () => {
    const result = reduceFreedrawPoints(
      stroke([
        [0, 0],
        [5, 0],
        [10, 0],
      ]),
      1,
    );
    expect(result.points).toEqual(
      pts([
        [0, 0],
        [10, 0],
      ]),
    );
    expect(result.pressures).toEqual([]);
  });

  it("updates the size when an extreme point is dropped", () => {
    const result = reduceFreedrawPoints(
      stroke([
        [0, 0],
        [50, -0.5],
        [100, 0],
      ]),
      1,
    );
    expect(result.points).toEqual(
      pts([
        [0, 0],
        [100, 0],
      ]),
    );
    expect(result.width).toBe(100);
    expect(result.height).toBe(0);
  });

  it("does not change the original element", () => {
    const element = stroke([
      [0, 0],
      [5, 0],
      [10, 0],
    ]);
    reduceFreedrawPoints(element, 1);
    expect(element.points).toHaveLength(3);
  });

  it("leaves strokes with fewer than three points as they are", () => {
    const element = stroke([
      [0, 0],
      [10, 10],
    ]);
    const result = reduceFreedrawPoints(element, 5);
    expect(result.points).toEqual(element.points);
  });
});
