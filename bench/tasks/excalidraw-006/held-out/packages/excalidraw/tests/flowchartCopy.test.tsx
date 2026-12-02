import React from "react";
import { vi } from "vitest";

// jsdom has no clipboard; give the copy actions one that records writes, through writeText or
// through write([new ClipboardItem({ "text/plain": ... })])
const { copied } = vi.hoisted(() => {
  const copied: string[] = [];
  const readText = async (value: string | Blob): Promise<string> => {
    if (typeof value === "string") {
      return value;
    }
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(value);
    });
  };
  if (!("ClipboardItem" in window)) {
    Object.defineProperty(window, "ClipboardItem", {
      value: class {
        constructor(
          readonly data: Record<string, string | Blob | Promise<string | Blob>>,
        ) {}
        async getType(type: string) {
          return new Blob([await readText(await this.data[type])], { type });
        }
      },
      configurable: true,
    });
  }
  Object.defineProperty(window.navigator, "clipboard", {
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
      write: async (
        items: { getType: (type: string) => Promise<Blob> }[],
      ) => {
        for (const item of items) {
          copied.push(await readText(await item.getType("text/plain")));
        }
      },
    },
    configurable: true,
  });
  return { copied };
});

import { actionCopyAsMermaid } from "../actions";
import { Excalidraw } from "../index";
import en from "../locales/en.json";

import { API } from "./helpers/api";
import { UI } from "./helpers/ui";
import {
  GlobalTestState,
  fireEvent,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";

const { h } = window;

unmountComponent();

describe("copy scene as Mermaid", () => {
  beforeEach(async () => {
    copied.length = 0;
    await render(<Excalidraw handleKeyboardGlobally={true} />);
  });

  it("is a named action with an English label", () => {
    expect(actionCopyAsMermaid.name).toBe("copyAsMermaid");
    expect(actionCopyAsMermaid.label).toBe("labels.copyAsMermaid");
    expect(typeof en.labels.copyAsMermaid).toBe("string");
    expect(en.labels.copyAsMermaid.length).toBeGreaterThan(0);
  });

  it("copies the whole scene when nothing is selected", async () => {
    const a = API.createElement({
      type: "rectangle",
      backgroundColor: "transparent",
      strokeColor: "#1e1e1e",
    });
    const b = API.createElement({
      type: "diamond",
      backgroundColor: "transparent",
      strokeColor: "#1e1e1e",
    });
    API.setElements([a, b]);
    API.setSelectedElements([]);

    h.app.actionManager.executeAction(actionCopyAsMermaid);

    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toBe(["flowchart TD", '  n1[""]', '  n2{""}'].join("\n"));
  });

  it("copies only the selection when something is selected", async () => {
    const a = API.createElement({
      type: "rectangle",
      backgroundColor: "transparent",
      strokeColor: "#1e1e1e",
    });
    const b = API.createElement({
      type: "ellipse",
      backgroundColor: "transparent",
      strokeColor: "#1e1e1e",
    });
    API.setElements([a, b]);
    API.setSelectedElements([b]);

    h.app.actionManager.executeAction(actionCopyAsMermaid);

    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toBe(["flowchart TD", '  n1((""))'].join("\n"));
  });

  it("is offered in the canvas context menu", () => {
    API.setElements([API.createElement({ type: "rectangle", x: 500, y: 500 })]);
    API.setSelectedElements([]);

    fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
      button: 2,
      clientX: 1,
      clientY: 1,
    });
    const contextMenu = UI.queryContextMenu();
    expect(
      contextMenu?.querySelector('li[data-testid="copyAsMermaid"]'),
    ).not.toBeNull();
  });
});
