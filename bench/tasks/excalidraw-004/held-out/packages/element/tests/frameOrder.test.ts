import {
  newElement,
  newFrameElement,
  newMagicFrameElement,
} from "../src/newElement";
import { sortFramesByName } from "../src/frame";

import type { ExcalidrawElement } from "../src/types";

const frame = (name?: string) =>
  newFrameElement({ x: 0, y: 0, width: 100, height: 100, name });

const titles = (elements: readonly ExcalidrawElement[]) =>
  sortFramesByName(elements).map((f) => f.name);

describe("frames ordered by name", () => {
  it("orders numbers inside names by value", () => {
    expect(
      titles([frame("Frame 10"), frame("Frame 2"), frame("Frame 1")]),
    ).toEqual(["Frame 1", "Frame 2", "Frame 10"]);
    expect(
      titles([frame("Step 100b"), frame("Step 9"), frame("Step 20a")]),
    ).toEqual(["Step 9", "Step 20a", "Step 100b"]);
  });

  it("ignores letter case", () => {
    expect(titles([frame("beta"), frame("Gamma"), frame("Alpha")])).toEqual([
      "Alpha",
      "beta",
      "Gamma",
    ]);
  });

  it("sorts accented letters next to their base letters", () => {
    expect(titles([frame("Zoo"), frame("Eve"), frame("Émile")])).toEqual([
      "Émile",
      "Eve",
      "Zoo",
    ]);
  });

  it("keeps the order of names that differ only in case or accents", () => {
    const first = frame("plan");
    const second = frame("Plan");
    const third = frame("Plán");
    expect(sortFramesByName([first, second, third])).toEqual([
      first,
      second,
      third,
    ]);
    expect(sortFramesByName([third, second, first])).toEqual([
      third,
      second,
      first,
    ]);
  });

  it("places unnamed frames by the name they show", () => {
    const unnamed = frame();
    const unnamedAi = newMagicFrameElement({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    const result = sortFramesByName([
      frame("Frame 3"),
      unnamed,
      frame("Zeta"),
      unnamedAi,
      frame("Beta"),
    ]);
    expect(result.map((f) => f.id)).toEqual([
      unnamedAi.id,
      result[1].id,
      unnamed.id,
      result[3].id,
      result[4].id,
    ]);
    expect(result.map((f) => f.name)).toEqual([
      null,
      "Beta",
      null,
      "Frame 3",
      "Zeta",
    ]);
  });

  it("leaves out other elements and deleted frames", () => {
    const rect = newElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
    });
    const deleted = { ...frame("Aardvark"), isDeleted: true };
    expect(titles([rect, frame("B"), deleted, frame("A")])).toEqual(["A", "B"]);
  });

  it("does not reorder the list it is given", () => {
    const elements = [frame("b"), frame("a")];
    sortFramesByName(elements);
    expect(elements.map((f) => f.name)).toEqual(["b", "a"]);
  });
});
