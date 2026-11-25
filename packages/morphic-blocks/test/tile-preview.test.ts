import { afterEach, describe, expect, test } from "vitest";
import * as Blockly from "blockly";
import { MorphicBlocks } from "../src";
import type { MorphicBlocksFormat } from "../src/morphic/types";
import { settle } from "./settle";

/**
 * Over a workspace a dragged tile shows as its block, and the connection the
 * block would take is outlined. The block shown is no part of the program.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { code: "code" },
  modes: [{ name: "only", elements: ["code"] }],
  blocks: [
    {
      identifier: "repeat",
      elements: { code: "repeat\n  %1" },
      inputSlots: { "1": { kind: "statement", name: "BODY" } },
      shape: "statement",
    },
    { identifier: "say", elements: { code: "say()" }, shape: "statement" },
    { identifier: "five", elements: { code: "5" }, output: "Number" },
    {
      identifier: "wait",
      elements: { code: "wait %1" },
      inputSlots: { "1": { kind: "value", name: "SECONDS", default: { shadow: "five" } } },
      shape: "statement",
    },
  ],
};

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

/** jsdom has no PointerEvent, so a mouse event carries the pointer fields. */
function pointer(type: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.assign(event, { pointerId: 1, pointerType: "mouse", isPrimary: true });
  return event;
}
/** The drag follows the pointer once per frame. */
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function setUp(views?: MorphicBlocksFormat["views"], type = "say") {
  const engine = new MorphicBlocks({ ...format, ...(views ? { views } : {}) }, {});
  engines.push(engine);
  const workspaceContainer = div();
  const toolboxContainer = div();
  await engine.mount({ workspaceContainer, toolboxContainer });
  const workspace = engine.getWorkspace()!;
  const repeat = workspace.newBlock("morphic:repeat") as Blockly.BlockSvg;
  repeat.moveTo(new Blockly.utils.Coordinate(200, 200));
  repeat.initSvg();
  repeat.render();
  await settle();
  const tile = toolboxContainer.querySelector(`[data-block-type="${type}"]`)!;
  const slot = repeat.getInput("BODY")!.connection! as Blockly.RenderedConnection;
  /** Press the tile and move it to a point of the page, over `under`. */
  const dragTo = async (x: number, y: number, under: Element | null = workspaceContainer) => {
    document.elementFromPoint = () => under;
    if (!document.querySelector(".morphic-drag-ghost")) tile.dispatchEvent(pointer("pointerdown", x - 100, y));
    tile.dispatchEvent(pointer("pointermove", x, y));
    await frame();
  };
  const letGo = (x: number, y: number) => tile.dispatchEvent(pointer("pointerup", x, y));
  const shown = (view = workspace) => view.getAllBlocks(false).filter((block) => block.type === `morphic:${type}`) as Blockly.BlockSvg[];
  const ghost = () => document.querySelector<HTMLElement>(".morphic-drag-ghost");
  return { engine, workspace, workspaceContainer, toolboxContainer, repeat, slot, dragTo, letGo, shown, ghost };
}

describe("a tile dragged over a workspace", () => {
  test("shows as its block under the pointer, in place of the tile's copy", async () => {
    const { dragTo, shown, ghost } = await setUp();

    await dragTo(600, 500);

    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.getRelativeToSurfaceXY()).toMatchObject({ x: 600, y: 500 });
    expect(shown()[0]!.getSvgRoot().classList.contains("morphic-drag-preview")).toBe(true);
    expect(ghost()!.style.visibility).toBe("hidden");
  });

  test("follows the pointer", async () => {
    const { dragTo, shown } = await setUp();

    await dragTo(600, 500);
    await dragTo(640, 520);

    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.getRelativeToSurfaceXY()).toMatchObject({ x: 640, y: 520 });
  });

  test("outlines the connection in reach, and no longer once out of reach", async () => {
    const { dragTo, slot } = await setUp();

    await dragTo(slot.x + 5, slot.y + 5);
    expect(slot.isHighlighted()).toBe(true);

    await dragTo(slot.x + 300, slot.y + 300);
    expect(slot.isHighlighted()).toBe(false);
  });

  test("is no part of the program: no event, no undo step", async () => {
    const { workspace, dragTo, slot } = await setUp();
    const events: string[] = [];
    workspace.addChangeListener((event) => {
      if (!event.isUiEvent) events.push(event.type);
    });
    const steps = workspace.getUndoStack().length;

    await dragTo(slot.x, slot.y);
    await settle();

    expect(events).toEqual([]);
    expect(workspace.getUndoStack()).toHaveLength(steps);
  });

  test("becomes the tile again where it leaves the workspace", async () => {
    const { toolboxContainer, dragTo, shown, slot, ghost } = await setUp();

    await dragTo(slot.x, slot.y);
    await dragTo(5, 5, toolboxContainer);

    expect(shown()).toHaveLength(0);
    expect(slot.isHighlighted()).toBe(false);
    expect(ghost()!.style.visibility).toBe("");
  });

  test("leaves nothing behind when Escape ends the drag", async () => {
    const { dragTo, shown, slot } = await setUp();

    await dragTo(slot.x, slot.y);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(shown()).toHaveLength(0);
    expect(slot.isHighlighted()).toBe(false);
  });

  test("let go, is one block in the connection that was outlined", async () => {
    const { repeat, dragTo, letGo, shown, slot } = await setUp();

    await dragTo(slot.x + 5, slot.y + 5);
    letGo(slot.x + 5, slot.y + 5);

    expect(shown()).toHaveLength(1);
    expect(repeat.getInputTargetBlock("BODY")).toBe(shown()[0]);
    expect(slot.isHighlighted()).toBe(false);
  });

  test("shows in an editable added workspace, not in the program", async () => {
    const { engine, repeat, dragTo, shown } = await setUp();
    const container = div();
    const view = engine.addView({ kind: "workspace", container, element: "code" });
    await view.ready;
    const views = (engine as unknown as { views: Set<{ container: HTMLElement; workspace?: Blockly.WorkspaceSvg }> }).views;
    const mirror = [...views].find((entry) => entry.container === container)!.workspace!;
    const slot = mirror.getBlockById(repeat.id)!.getInput("BODY")!.connection! as Blockly.RenderedConnection;

    await dragTo(slot.x, slot.y, container);

    expect(shown(mirror)).toHaveLength(1);
    expect(shown()).toHaveLength(0);
    expect(slot.isHighlighted()).toBe(true);
  });

  test("has its slot defaults in an added workspace too, as the block let go there has", async () => {
    const { engine, dragTo, shown } = await setUp(undefined, "wait");
    const container = div();
    await engine.addView({ kind: "workspace", container, element: "code" }).ready;
    const mirror = Blockly.Workspace.getAll().find((workspace) => (workspace as Blockly.WorkspaceSvg).getInjectionDiv?.().parentElement === container) as Blockly.WorkspaceSvg;
    const steps = engine.getWorkspace()!.getUndoStack().length;

    await dragTo(600, 500, container);

    expect(shown(mirror)).toHaveLength(1);
    expect(shown(mirror)[0]!.getInputTargetBlock("SECONDS")?.type).toBe("morphic:five");
    // Made as the program makes it, and nothing of that stays in the program.
    expect(engine.getWorkspace()!.getAllBlocks(false).map((block) => block.type)).toEqual(["morphic:repeat"]);
    expect(engine.getWorkspace()!.getUndoStack()).toHaveLength(steps);
  });
});

describe("the copy of a dragged tile", () => {
  test("sits in a layer of its own inside the toolbox, gone after the drag", async () => {
    const { toolboxContainer, dragTo, letGo, ghost } = await setUp();

    await dragTo(5, 5, toolboxContainer);

    const layer = ghost()!.parentElement!;
    expect(layer.classList.contains("morphic-drag-layer")).toBe(true);
    expect(layer.parentElement).toBe(toolboxContainer);

    letGo(5, 5);
    expect(toolboxContainer.querySelector(".morphic-drag-layer")).toBeNull();
  });

  test("is shown on top of the page where the browser can do that", async () => {
    const { toolboxContainer, dragTo, letGo, ghost } = await setUp();
    const proto = HTMLElement.prototype as unknown as { showPopover?: () => void };
    let shownOnTop: Element | undefined;
    proto.showPopover = function (this: Element) {
      shownOnTop = this;
    };
    try {
      await dragTo(5, 5, toolboxContainer);

      expect(shownOnTop).toBe(ghost()!.parentElement);
      expect(ghost()!.parentElement!.getAttribute("popover")).toBe("manual");
      expect(toolboxContainer.classList.contains("morphic-toolbox-dragging")).toBe(false);
      letGo(5, 5);
    } finally {
      delete proto.showPopover;
    }
  });

  test("else the toolbox drops the fade at its edges for as long as the drag lasts", async () => {
    const { toolboxContainer, dragTo, letGo } = await setUp();

    await dragTo(5, 5, toolboxContainer);
    expect(toolboxContainer.classList.contains("morphic-toolbox-dragging")).toBe(true);

    letGo(5, 5);
    expect(toolboxContainer.classList.contains("morphic-toolbox-dragging")).toBe(false);
  });
});

describe("a read only workspace", () => {
  test("shows no block and takes none", async () => {
    const { dragTo, letGo, shown, ghost } = await setUp({ workspace: { kind: "workspace", editable: false }, codespace: "codespace" });

    await dragTo(600, 500);
    expect(shown()).toHaveLength(0);
    expect(ghost()!.style.visibility).toBe("");

    letGo(600, 500);
    expect(shown()).toHaveLength(0);
  });
});

describe("a tile dragged over a codespace", () => {
  const written: MorphicBlocksFormat = {
    elementTypes: { shapes: "code", script: "code" },
    modes: [{ name: "only", elements: ["shapes"] }],
    presets: [{ name: "both", toolbox: "only", views: { workspace: "shapes", codespace: "script" } }],
    code: { script: { highlighting: { keywords: ["say"] } } },
    blocks: [{ identifier: "say", elements: { shapes: "say", script: "say();" }, shape: "statement" }],
  };

  async function setUpCodespace() {
    const engine = new MorphicBlocks(written, {});
    engines.push(engine);
    const toolboxContainer = div();
    const codespaceContainer = div();
    await engine.mount({ workspaceContainer: div(), toolboxContainer, codespaceContainer });
    const tile = toolboxContainer.querySelector('[data-block-type="say"]')!;
    const dragTo = async (x: number, y: number, under: Element) => {
      document.elementFromPoint = () => under;
      if (!document.querySelector(".morphic-drag-ghost")) tile.dispatchEvent(pointer("pointerdown", x - 100, y));
      tile.dispatchEvent(pointer("pointermove", x, y));
      await frame();
    };
    const text = () => document.querySelector<HTMLElement>(".morphic-drag-text");
    const ghost = () => document.querySelector<HTMLElement>(".morphic-drag-ghost");
    return { tile, toolboxContainer, codespaceContainer, dragTo, text, ghost };
  }

  test("shows as the text the codespace writes for the block, in place of the tile's copy", async () => {
    const { codespaceContainer, dragTo, text, ghost } = await setUpCodespace();

    await dragTo(300, 40, codespaceContainer);

    expect(text()?.textContent).toBe("say();");
    expect(text()!.classList.contains("morphic-drag-text-script")).toBe(true);
    expect(text()!.querySelector(".morphic-tok-keyword")?.textContent).toBe("say");
    expect(ghost()!.style.visibility).toBe("hidden");
  });

  test("becomes the tile again where it leaves the codespace", async () => {
    const { toolboxContainer, codespaceContainer, dragTo, text, ghost } = await setUpCodespace();

    await dragTo(300, 40, codespaceContainer);
    await dragTo(5, 5, toolboxContainer);

    expect(text()).toBeNull();
    expect(ghost()!.style.visibility).toBe("");
  });

  test("is gone once the tile is let go", async () => {
    const { tile, codespaceContainer, dragTo, text } = await setUpCodespace();

    await dragTo(300, 40, codespaceContainer);
    tile.dispatchEvent(pointer("pointerup", 300, 40));

    expect(text()).toBeNull();
  });
});
