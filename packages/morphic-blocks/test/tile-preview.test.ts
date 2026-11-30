import { afterEach, describe, expect, test } from "vitest";
import * as Blockly from "blockly";
import { MorphicBlocks } from "../src";
import type { MorphicBlocksFormat } from "../src/morphic/types";
import { settle } from "./settle";

/**
 * Over a workspace a dragged tile shows as its block, and where the block
 * would go is shown as Blockly shows it in its own drags. Nothing of that is
 * part of the program.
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
    { identifier: "show", elements: { code: "show %1" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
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
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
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

  test("shows the block's place as Blockly does: a gray copy there, gone once out of reach", async () => {
    const { repeat, dragTo, slot } = await setUp();

    await dragTo(slot.x + 5, slot.y + 5);
    expect(repeat.getInputTargetBlock("BODY")?.isInsertionMarker()).toBe(true);

    await dragTo(slot.x + 300, slot.y + 300);
    expect(repeat.getInputTargetBlock("BODY")).toBeNull();
  });

  test("fades the value whose place the block would take", async () => {
    const { workspace, dragTo, shown } = await setUp(undefined, "five");
    const show = workspace.newBlock("morphic:show") as Blockly.BlockSvg;
    const held = workspace.newBlock("morphic:five") as Blockly.BlockSvg;
    for (const block of [show, held]) {
      block.moveTo(new Blockly.utils.Coordinate(200, 500));
      block.initSvg();
      block.render();
    }
    show.getInput("VALUE")!.connection!.connect(held.outputConnection!);
    await settle();
    const value = show.getInput("VALUE")!.connection! as Blockly.RenderedConnection;
    const faded = () => held.getSvgRoot().classList.contains("blocklyReplaceable");

    await dragTo(value.x + 5, value.y + 5);
    expect(faded()).toBe(true);
    // The value stays where it is until the block is let go.
    expect(show.getInputTargetBlock("VALUE")).toBe(held);
    expect(shown()).toHaveLength(2);

    await dragTo(value.x + 300, value.y + 300);
    expect(faded()).toBe(false);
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

  test("let go, is one block in the place that was shown", async () => {
    const { workspace, repeat, dragTo, letGo, shown, slot } = await setUp();

    await dragTo(slot.x + 5, slot.y + 5);
    letGo(slot.x + 5, slot.y + 5);

    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.isInsertionMarker()).toBe(false);
    expect(repeat.getInputTargetBlock("BODY")).toBe(shown()[0]);
    expect(slot.isHighlighted()).toBe(false);

    await settle();
    workspace.undo(false);
    await settle();
    expect(shown()).toHaveLength(0);
  });

  test("goes to the place shown, also when the pointer is let go a little off it", async () => {
    const { workspace, repeat, dragTo, letGo, shown, slot } = await setUp();
    const first = workspace.newBlock("morphic:say") as Blockly.BlockSvg;
    first.initSvg();
    first.render();
    slot.connect(first.previousConnection!);
    await settle();
    const below = first.nextConnection! as Blockly.RenderedConnection;

    // Shown below the first block; let go nearer to the slot above it.
    await dragTo(below.x, below.y);
    letGo(slot.x, slot.y + (below.y - slot.y) / 2 - 1);

    expect(shown()).toHaveLength(2);
    expect(first.getNextBlock()).toBe(shown().find((block) => block !== first));
    expect(repeat.getInputTargetBlock("BODY")).toBe(first);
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

  test("is not pushed away from the place shown: no event, no undo step", async () => {
    // The gray copy of this block has an empty slot, beside the default the held block has in its own.
    const { workspace, repeat, slot, dragTo, shown } = await setUp(undefined, "wait");
    const events: string[] = [];
    workspace.addChangeListener((event) => {
      if (!event.isUiEvent) events.push(event.type);
    });
    const steps = workspace.getUndoStack().length;

    await dragTo(slot.x + 5, slot.y + 5);
    expect(repeat.getInputTargetBlock("BODY")?.isInsertionMarker()).toBe(true);
    // Blockly tracks the connections of a block it made itself a moment later.
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Held right beside the gray copy, which has moved the blocks around it.
    await dragTo(slot.x + 5, slot.y + 5);
    expect(repeat.getInputTargetBlock("BODY")?.isInsertionMarker()).toBe(true);
    const held = shown().find((block) => !block.isInsertionMarker())!;
    const at = held.getRelativeToSurfaceXY();
    repeat.render();
    await settle();

    expect(events).toEqual([]);
    expect(workspace.getUndoStack()).toHaveLength(steps);
    expect(held.getRelativeToSurfaceXY()).toEqual(at);
  });

  test("is in no copy of the program another workspace takes", async () => {
    const { engine, repeat, dragTo, shown } = await setUp();
    const container = div();
    await engine.addView({ kind: "workspace", container, element: "code" }).ready;
    const mirror = Blockly.Workspace.getAll().find((workspace) => (workspace as Blockly.WorkspaceSvg).getInjectionDiv?.().parentElement === container) as Blockly.WorkspaceSvg;

    await dragTo(600, 500);
    expect(shown()).toHaveLength(1);
    // The program changes while the tile is held: the other workspace takes a copy.
    repeat.moveBy(10, 10);
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mirror.getBlockById(repeat.id)!.getRelativeToSurfaceXY()).toMatchObject(repeat.getRelativeToSurfaceXY());
    expect(shown(mirror)).toHaveLength(0);
  });

  test("is not saved with the program", async () => {
    const { engine, dragTo, shown } = await setUp();

    await dragTo(600, 500);
    expect(shown()).toHaveLength(1);

    const saved = engine.serializeWorkspace() as { blocks: { blocks: { type: string }[] } };
    expect(saved.blocks.blocks.map((block) => block.type)).toEqual(["morphic:repeat"]);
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

describe("the block of a dragged tile", () => {
  /** A browser that shows popovers on top of the page. */
  const onTop = async (run: () => Promise<void>) => {
    const proto = HTMLElement.prototype as unknown as { showPopover?: () => void };
    proto.showPopover = () => {};
    try {
      await run();
    } finally {
      delete proto.showPopover;
    }
  };

  test("is shown on top of the page, as a copy of its drawing in a layer inside the workspace", () =>
    onTop(async () => {
      const { workspace, dragTo, shown } = await setUp();

      await dragTo(600, 500);

      const layer = workspace.getInjectionDiv().querySelector<HTMLElement>(".morphic-drag-layer")!;
      expect(layer.getAttribute("popover")).toBe("manual");
      const copy = layer.querySelector<SVGElement>(".morphic-drag-preview")!;
      expect(copy.style.visibility).toBe("");
      expect(copy.getAttribute("transform")).toBe(shown()[0]!.getSvgRoot().getAttribute("transform"));
      // The block itself stays in the workspace, where Blockly needs it, unseen.
      expect(shown()[0]!.getSvgRoot().style.visibility).toBe("hidden");
      expect(layer.contains(shown()[0]!.getSvgRoot())).toBe(false);
      // Only the block answers to its id.
      expect(layer.querySelector("[data-id]")).toBeNull();
    }));

  test("the copy follows the block, and goes with it", () =>
    onTop(async () => {
      const { workspace, toolboxContainer, dragTo, shown } = await setUp();
      const copy = () => workspace.getInjectionDiv().querySelector<SVGElement>(".morphic-drag-layer .morphic-drag-preview");

      await dragTo(600, 500);
      await dragTo(640, 520);
      expect(copy()!.getAttribute("transform")).toBe(shown()[0]!.getSvgRoot().getAttribute("transform"));

      // Drawn again, it is copied again.
      shown()[0]!.getSvgRoot().classList.add("drawn-again");
      await settle();
      expect(copy()!.classList.contains("drawn-again")).toBe(true);

      await dragTo(5, 5, toolboxContainer);
      expect(workspace.getInjectionDiv().querySelector(".morphic-drag-layer")).toBeNull();
    }));

  test("stays in the workspace where the browser has no place on top", async () => {
    const { workspace, dragTo, shown } = await setUp();

    await dragTo(600, 500);

    expect(workspace.getInjectionDiv().querySelector(".morphic-drag-layer")).toBeNull();
    expect(shown()[0]!.getSvgRoot().style.visibility).toBe("");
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

describe("a drag of a tile always ends", () => {
  const left = () => document.querySelectorAll(".morphic-drag-ghost, .morphic-drag-layer, .morphic-drag-text, .morphic-drag-preview").length;

  test("when the pointer is let go over anything, also when the tile no longer holds it", async () => {
    const { workspaceContainer, dragTo, shown, slot } = await setUp();
    await dragTo(slot.x + 5, slot.y + 5);

    // A browser can take the pointer from the tile: the release then goes to what is under it.
    workspaceContainer.dispatchEvent(pointer("pointerup", slot.x + 5, slot.y + 5));

    expect(left()).toBe(0);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.isInsertionMarker()).toBe(false);
  });

  test("when the pointer comes back with nothing pressed, and adds no block", async () => {
    const { workspace, dragTo } = await setUp();
    const blocks = workspace.getAllBlocks(false).length;
    await dragTo(600, 500);
    expect(left()).toBeGreaterThan(0);

    // Let go where the page was not told: the next move says so.
    document.body.dispatchEvent(Object.assign(new MouseEvent("pointermove", { bubbles: true, clientX: 20, clientY: 20, buttons: 0 }), { pointerId: 1, pointerType: "mouse", isPrimary: true }));

    expect(left()).toBe(0);
    expect(workspace.getAllBlocks(false)).toHaveLength(blocks);
  });

  test("a view stays the tile's target a little past its edge, not on the divider between two views", async () => {
    const { workspaceContainer, dragTo, shown, ghost } = await setUp();
    // jsdom lays nothing out, so the test says where the view is.
    workspaceContainer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    await dragTo(600, 500);
    expect(shown()).toHaveLength(1);

    // Just past the edge, over a divider: still the view, the block at its edge.
    await dragTo(806, 500, document.body);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.getRelativeToSurfaceXY().x).toBe(799);
    expect(ghost()!.style.visibility).toBe("hidden");

    // Clearly away from it: the tile again.
    await dragTo(840, 500, document.body);
    expect(shown()).toHaveLength(0);
    expect(ghost()!.style.visibility).toBe("");
  });

  test("when the next one starts", async () => {
    const { toolboxContainer, dragTo } = await setUp();
    await dragTo(600, 500);
    expect(document.querySelectorAll(".morphic-drag-ghost")).toHaveLength(1);

    toolboxContainer.querySelector('[data-block-type="repeat"]')!.dispatchEvent(pointer("pointerdown", 10, 10));
    expect(left()).toBe(0);
  });
});

describe("a read only workspace", () => {
  test("shows the block without a place for it, says that it takes none, and takes none", async () => {
    const { workspaceContainer, toolboxContainer, slot, dragTo, letGo, shown, ghost } = await setUp({
      workspace: { kind: "workspace", editable: false },
      codespace: "codespace",
    });
    const tile = toolboxContainer.querySelector('[data-block-type="say"]')!;
    const refused = (element: Element) => element.classList.contains("morphic-drag-refused");

    await dragTo(slot.x + 5, slot.y + 5);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.isInsertionMarker()).toBe(false);
    expect(slot.isHighlighted()).toBe(false);
    expect(ghost()!.style.visibility).toBe("hidden");
    expect([refused(tile), refused(workspaceContainer)]).toEqual([true, true]);

    letGo(slot.x + 5, slot.y + 5);
    expect(shown()).toHaveLength(0);
    expect([refused(tile), refused(workspaceContainer)]).toEqual([false, false]);
  });

  test("is no longer marked once the tile has left it", async () => {
    const { workspaceContainer, toolboxContainer, dragTo } = await setUp({ workspace: { kind: "workspace", editable: false }, codespace: "codespace" });
    const tile = toolboxContainer.querySelector('[data-block-type="say"]')!;

    await dragTo(600, 500);
    await dragTo(5, 5, toolboxContainer);

    expect(tile.classList.contains("morphic-drag-refused")).toBe(false);
    expect(workspaceContainer.classList.contains("morphic-drag-refused")).toBe(false);
  });

  test("an editable one is not marked", async () => {
    const { workspaceContainer, toolboxContainer, dragTo } = await setUp();

    await dragTo(600, 500);

    expect(toolboxContainer.querySelector(".morphic-drag-refused")).toBeNull();
    expect(workspaceContainer.classList.contains("morphic-drag-refused")).toBe(false);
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
    // The text stands at its place in the codespace, so it is not shown beside the pointer as well.
    expect(codespaceContainer.querySelector(".morphic-drop-preview")?.textContent).toBe("say();");
    expect(text()!.style.visibility).toBe("hidden");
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

  test("shows what the language puts into a body without blocks, as the codespace will write it", async () => {
    const engine = new MorphicBlocks(
      {
        elementTypes: { shapes: "code", script: "code" },
        code: { script: { emptyStatement: "pass" } },
        modes: [{ name: "only", elements: ["shapes"] }],
        presets: [{ name: "both", toolbox: "only", views: { workspace: "shapes", codespace: "script" } }],
        blocks: [
          { identifier: "loop", elements: { shapes: "loop %1", script: "loop:\n  %1" }, inputSlots: { "1": { kind: "statement", name: "BODY" } }, shape: "statement" },
        ],
      },
      {},
    );
    engines.push(engine);
    const toolboxContainer = div();
    const codespaceContainer = div();
    await engine.mount({ workspaceContainer: div(), toolboxContainer, codespaceContainer });
    const tile = toolboxContainer.querySelector('[data-block-type="loop"]')!;
    document.elementFromPoint = () => codespaceContainer;

    tile.dispatchEvent(pointer("pointerdown", 200, 40));
    tile.dispatchEvent(pointer("pointermove", 300, 40));
    await frame();

    expect(document.querySelector(".morphic-drag-text")?.textContent).toBe("loop:\n  pass");
    expect(codespaceContainer.querySelector(".morphic-drop-preview")?.textContent).toBe("loop:\n  pass");
    tile.dispatchEvent(pointer("pointerup", 300, 40));
    await settle();
    // The same as the codespace writes after the drop.
    expect(engine.generateText("script")).toBe("loop:\n  pass");
  });

  test("a read only codespace shows the text too, says that it takes none, and takes none", async () => {
    const engine = new MorphicBlocks({ ...written, views: { workspace: "workspace", codespace: { kind: "codespace", editable: false } } }, {});
    engines.push(engine);
    const toolboxContainer = div();
    const codespaceContainer = div();
    await engine.mount({ workspaceContainer: div(), toolboxContainer, codespaceContainer });
    const tile = toolboxContainer.querySelector('[data-block-type="say"]')!;
    document.elementFromPoint = () => codespaceContainer;

    tile.dispatchEvent(pointer("pointerdown", 200, 40));
    tile.dispatchEvent(pointer("pointermove", 300, 40));
    await frame();
    expect(document.querySelector(".morphic-drag-text")?.textContent).toBe("say();");
    expect(codespaceContainer.querySelector(".morphic-drop-preview")).toBeNull();
    expect(tile.classList.contains("morphic-drag-refused")).toBe(true);
    expect(codespaceContainer.classList.contains("morphic-drag-refused")).toBe(true);

    tile.dispatchEvent(pointer("pointerup", 300, 40));
    await settle();
    expect(engine.getWorkspace()!.getAllBlocks(false)).toHaveLength(0);
    expect(codespaceContainer.classList.contains("morphic-drag-refused")).toBe(false);
  });
});
