import { pointFrom } from "@excalidraw/math";
import {
  newArrowElement,
  newElement,
  newFrameElement,
  newLinearElement,
  newMagicFrameElement,
  newTextElement,
} from "@excalidraw/element";

import type { LocalPoint } from "@excalidraw/math";
import type {
  ExcalidrawArrowElement,
  ExcalidrawElement,
  ExcalidrawTextElement,
} from "@excalidraw/element/types";

import { elementsToMermaid } from "../../data/mermaid";

type ShapeType = "rectangle" | "diamond" | "ellipse";

const shape = (
  type: ShapeType,
  extra: Partial<ExcalidrawElement> = {},
): ExcalidrawElement =>
  ({
    ...newElement({
      type,
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      backgroundColor: "transparent",
      strokeColor: "#1e1e1e",
      roundness: null,
    }),
    ...extra,
  } as ExcalidrawElement);

/** binds a text label to `container`, returning [container, text] */
const labelled = <T extends ExcalidrawElement>(
  container: T,
  text: string,
): [T, ExcalidrawTextElement] => {
  const label = newTextElement({
    text,
    x: 0,
    y: 0,
    containerId: container.id,
  });
  return [
    { ...container, boundElements: [{ type: "text", id: label.id }] },
    label,
  ];
};

const arrow = (
  from: ExcalidrawElement | null,
  to: ExcalidrawElement | null,
  extra: Partial<ExcalidrawArrowElement> = {},
): ExcalidrawArrowElement => {
  const base = newArrowElement({
    type: "arrow",
    x: 0,
    y: 0,
    points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(100, 0)],
    endArrowhead: "arrow",
    strokeStyle: "solid",
    strokeWidth: 2,
  });
  return {
    ...base,
    startBinding: from
      ? { elementId: from.id, fixedPoint: [0.5, 0.5], mode: "orbit" }
      : null,
    endBinding: to
      ? { elementId: to.id, fixedPoint: [0.5, 0.5], mode: "orbit" }
      : null,
    ...extra,
  } as ExcalidrawArrowElement;
};

describe("scene as a Mermaid flowchart", () => {
  it("starts with the flowchart header", () => {
    expect(elementsToMermaid([])).toBe("flowchart TD");
    expect(elementsToMermaid([], { direction: "LR" })).toBe("flowchart LR");
  });

  it("writes one node per shape with the shape's label", () => {
    const [start, startLabel] = labelled(shape("ellipse"), "Start");
    const [check, checkLabel] = labelled(shape("diamond"), "Valid?");
    const [save, saveLabel] = labelled(shape("rectangle"), "Save");
    const [retry, retryLabel] = labelled(
      shape("rectangle", { roundness: { type: 3 } }),
      "Retry",
    );
    const empty = shape("rectangle");

    expect(
      elementsToMermaid([
        start,
        startLabel,
        check,
        checkLabel,
        save,
        saveLabel,
        retry,
        retryLabel,
        empty,
      ]),
    ).toBe(
      [
        "flowchart TD",
        '  n1(("Start"))',
        '  n2{"Valid?"}',
        '  n3["Save"]',
        '  n4("Retry")',
        '  n5[""]',
      ].join("\n"),
    );
  });

  it("uses the text as typed, escaping quotes and line breaks", () => {
    const [box, label] = labelled(shape("rectangle"), 'Say "hi"\nthen leave');
    expect(elementsToMermaid([box, label])).toBe(
      ["flowchart TD", '  n1["Say #quot;hi#quot;<br>then leave"]'].join("\n"),
    );
  });

  it("skips deleted elements and elements that are not nodes", () => {
    const deleted = shape("rectangle", { isDeleted: true });
    const line = newLinearElement({
      type: "line",
      x: 0,
      y: 0,
      points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(10, 10)],
    });
    const kept = shape("diamond");
    expect(elementsToMermaid([deleted, line, kept])).toBe(
      ["flowchart TD", '  n1{""}'].join("\n"),
    );
  });

  it("writes free-standing text as a node of its own", () => {
    const note = newTextElement({ text: 'Note "A"\nline 2', x: 0, y: 0 });
    const [box, boxLabel] = labelled(shape("rectangle"), "Box");
    const deletedNote = {
      ...newTextElement({ text: "gone", x: 0, y: 0 }),
      isDeleted: true,
    };

    expect(
      elementsToMermaid([note, box, boxLabel, deletedNote, arrow(note, box)]),
    ).toBe(
      [
        "flowchart TD",
        '  n1>"Note #quot;A#quot;<br>line 2"]',
        '  n2["Box"]',
        "  n1 --> n2",
      ].join("\n"),
    );
  });

  it("writes an edge for each arrow bound to two shapes", () => {
    const a = shape("rectangle");
    const b = shape("rectangle");
    const c = shape("rectangle");
    const [labelledArrow, arrowLabel] = labelled(arrow(b, c), "yes");
    const dangling = arrow(a, null);

    expect(
      elementsToMermaid([
        a,
        b,
        c,
        arrow(a, b),
        labelledArrow,
        arrowLabel,
        dangling,
      ]),
    ).toBe(
      [
        "flowchart TD",
        '  n1[""]',
        '  n2[""]',
        '  n3[""]',
        "  n1 --> n2",
        '  n2 -->|"yes"| n3',
      ].join("\n"),
    );
  });

  it("follows the arrowheads", () => {
    const a = shape("rectangle");
    const b = shape("rectangle");
    const lines = elementsToMermaid([
      a,
      b,
      arrow(a, b, { startArrowhead: null, endArrowhead: null }),
      arrow(a, b, { startArrowhead: "arrow", endArrowhead: "triangle" }),
      arrow(a, b, { startArrowhead: "circle", endArrowhead: null }),
    ]).split("\n");

    expect(lines.slice(3)).toEqual([
      "  n1 --- n2",
      "  n1 <--> n2",
      "  n2 --> n1",
    ]);
  });

  it("draws dashed and dotted arrows dotted, and bold arrows thick", () => {
    const a = shape("rectangle");
    const b = shape("rectangle");
    const lines = elementsToMermaid([
      a,
      b,
      arrow(a, b, { strokeStyle: "dashed" }),
      arrow(a, b, { strokeStyle: "dotted", endArrowhead: null }),
      arrow(a, b, { strokeStyle: "dashed", startArrowhead: "arrow" }),
      arrow(a, b, { strokeWidth: 4 }),
      arrow(a, b, { strokeWidth: 4, endArrowhead: null }),
      arrow(a, b, { strokeWidth: 4, startArrowhead: "bar" }),
      arrow(a, b, { strokeWidth: 4, strokeStyle: "dotted" }),
    ]).split("\n");

    expect(lines.slice(3)).toEqual([
      "  n1 -.-> n2",
      "  n1 -.- n2",
      "  n1 <-.-> n2",
      "  n1 ==> n2",
      "  n1 === n2",
      "  n1 <==> n2",
      "  n1 -.-> n2",
    ]);
  });

  it("colors edges whose arrow is not drawn in the default color", () => {
    const a = shape("rectangle");
    const b = shape("rectangle");
    const lines = elementsToMermaid([
      a,
      b,
      arrow(a, b, { strokeColor: "#e03131" }),
      arrow(a, null, { strokeColor: "#2f9e44" }),
      arrow(a, b),
      arrow(b, a, { strokeColor: "#1971c2", strokeStyle: "dashed" }),
    ]).split("\n");

    expect(lines.slice(3)).toEqual([
      "  n1 --> n2",
      "  n1 --> n2",
      "  n2 -.-> n1",
      "  linkStyle 0 stroke:#e03131",
      "  linkStyle 2 stroke:#1971c2",
    ]);
  });

  it("puts the shapes of each frame in a subgraph", () => {
    const named = newFrameElement({
      x: 0,
      y: 0,
      width: 500,
      height: 500,
      name: 'Login "v2"',
    });
    const unnamed = newFrameElement({ x: 0, y: 0, width: 500, height: 500 });
    const ai = newMagicFrameElement({ x: 0, y: 0, width: 500, height: 500 });
    const outside = shape("ellipse");
    const [inNamed, inNamedLabel] = labelled(
      shape("rectangle", { frameId: named.id }),
      "Form",
    );
    const inUnnamed = shape("diamond", { frameId: unnamed.id });
    const orphan = shape("rectangle", { frameId: "missing-frame" });

    expect(
      elementsToMermaid([
        outside,
        named,
        inNamed,
        inNamedLabel,
        unnamed,
        ai,
        inUnnamed,
        orphan,
        arrow(outside, inNamed),
      ]),
    ).toBe(
      [
        "flowchart TD",
        '  subgraph f1["Login #quot;v2#quot;"]',
        '    n2["Form"]',
        "  end",
        '  subgraph f2["Frame"]',
        '    n3{""}',
        "  end",
        '  subgraph f3["AI Frame"]',
        "  end",
        '  n1((""))',
        '  n4[""]',
        "  n1 --> n2",
      ].join("\n"),
    );
  });

  it("keeps the colors of filled or outlined shapes", () => {
    const plain = shape("rectangle");
    const filled = shape("rectangle", {
      backgroundColor: "#ffc9c9",
      strokeColor: "#e03131",
    });
    const outlined = shape("ellipse", { strokeColor: "#1971c2" });

    expect(elementsToMermaid([plain, filled, outlined]).split("\n")).toEqual([
      "flowchart TD",
      '  n1[""]',
      '  n2[""]',
      '  n3((""))',
      "  style n2 fill:#ffc9c9,stroke:#e03131",
      "  style n3 stroke:#1971c2",
    ]);
  });

  it("links shapes that carry a safe link", () => {
    const linked = shape("rectangle", { link: "https://example.com/docs" });
    const unsafe = shape("rectangle", { link: "javascript:alert(1)" });
    const none = shape("rectangle");

    expect(elementsToMermaid([linked, unsafe, none]).split("\n")).toEqual([
      "flowchart TD",
      '  n1[""]',
      '  n2[""]',
      '  n3[""]',
      '  click n1 href "https://example.com/docs"',
    ]);
  });
});
