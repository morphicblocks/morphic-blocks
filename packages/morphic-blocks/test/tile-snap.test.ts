import { afterEach, describe, expect, test } from "vitest";
import * as Blockly from "blockly";
import { MorphicBlocks } from "../src";
import type { MorphicBlocksFormat } from "../src/morphic/types";
import { settle } from "./settle";

/**
 * A tile let go near a connection connects there, as a block dragged out of
 * Blockly's own flyout does. Without one in reach it lies where it was dropped.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { code: "code" },
  modes: [{ name: "only", elements: ["code"] }],
  blocks: [
    {
      identifier: "repeat",
      elements: { code: "repeat %1 times\n  %2" },
      inputSlots: { "1": { kind: "value", name: "TIMES", check: "Number" }, "2": { kind: "statement", name: "BODY" } },
      shape: "statement",
    },
    {
      identifier: "group",
      elements: { code: "group %1" },
      inputSlots: { "1": { kind: "statement", name: "PARTS", check: "Part", strict: true } },
      shape: "statement",
    },
    { identifier: "say", elements: { code: "say()" }, shape: "statement" },
    { identifier: "five", elements: { code: "5" }, output: "Number" },
    { identifier: "word", elements: { code: "word" }, output: "String" },
  ],
};

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

/** jsdom has no PointerEvent, so a mouse event carries the pointer fields. */
function pointer(type: string, x: number, y: number, pointerType: string): Event {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
  Object.assign(event, { pointerId: 1, pointerType, isPrimary: true });
  return event;
}

async function setUp() {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  const workspaceContainer = div();
  const toolboxContainer = div();
  await engine.mount({ workspaceContainer, toolboxContainer });
  const workspace = engine.getWorkspace()!;
  const make = (type: string, x = 200, y = 200) => {
    const block = workspace.newBlock(`morphic:${type}`) as Blockly.BlockSvg;
    block.moveTo(new Blockly.utils.Coordinate(x, y));
    block.initSvg();
    block.render();
    return block;
  };
  /** Where a connection is on the page (jsdom puts every element at 0, 0). */
  const pageOf = (connection: Blockly.Connection, view = workspace) => ({
    x: connection.x * view.scale + view.scrollX,
    y: connection.y * view.scale + view.scrollY,
  });
  /** Drag a tile to a point of the page, over `under`. */
  const drop = (type: string, at: { x: number; y: number }, under: Element = workspaceContainer, pointerType = "touch") => {
    const tile = toolboxContainer.querySelector(`[data-block-type="${type}"]`)!;
    document.elementFromPoint = () => under;
    tile.dispatchEvent(pointer("pointerdown", at.x - 100, at.y, pointerType));
    tile.dispatchEvent(pointer("pointermove", at.x - 50, at.y, pointerType));
    tile.dispatchEvent(pointer("pointerup", at.x, at.y, pointerType));
  };
  const added = (type: string) => workspace.getAllBlocks(false).filter((block) => block.type === `morphic:${type}`);
  return { engine, workspace, workspaceContainer, make, pageOf, drop, added };
}

describe("a tile dropped near a connection", () => {
  test("goes into the statement slot it was dropped at", async () => {
    const { make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");

    drop("say", pageOf(repeat.getInput("BODY")!.connection!));

    expect(repeat.getInputTargetBlock("BODY")).toBe(added("say")[0]);
  });

  test("goes into the value slot it was dropped at", async () => {
    const { make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");

    drop("five", pageOf(repeat.getInput("TIMES")!.connection!));

    expect(repeat.getInputTargetBlock("TIMES")).toBe(added("five")[0]);
  });

  test("hangs below the block it was dropped under", async () => {
    const { make, pageOf, drop, added } = await setUp();
    const first = make("say");

    drop("say", pageOf(first.nextConnection!));

    expect(first.getNextBlock()).toBe(added("say").find((block) => block !== first));
  });

  test("connects a few pixels off, within Blockly's snap radius", async () => {
    const { make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");
    const at = pageOf(repeat.getInput("BODY")!.connection!);

    drop("say", { x: at.x + 10, y: at.y + 10 });

    expect(repeat.getInputTargetBlock("BODY")).toBe(added("say")[0]);
  });

  test("stays loose where nothing is in reach", async () => {
    const { make, drop, added } = await setUp();
    make("repeat");

    drop("say", { x: 600, y: 600 });

    expect(added("say")[0]!.getParent()).toBeNull();
    expect(added("say")[0]!.getRelativeToSurfaceXY()).toMatchObject({ x: 600, y: 600 });
  });

  test("stays out of a slot whose check it does not have", async () => {
    const { make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");
    const group = make("group", 200, 500);

    drop("word", pageOf(repeat.getInput("TIMES")!.connection!));
    drop("say", pageOf(group.getInput("PARTS")!.connection!));

    expect(repeat.getInputTargetBlock("TIMES")).toBeNull();
    expect(added("word")[0]!.getParent()).toBeNull();
    expect(group.getInputTargetBlock("PARTS")).toBeNull();
    expect(added("say")[0]!.getParent()).toBeNull();
  });

  test("is one undo step: the block is gone, not only loose again", async () => {
    const { workspace, make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");
    await settle();

    drop("say", pageOf(repeat.getInput("BODY")!.connection!));
    await settle();
    workspace.undo(false);
    await settle();

    expect(added("say")).toHaveLength(0);
    expect(added("repeat")).toHaveLength(1);
  });

  test("connects in the program when dropped on an editable added workspace", async () => {
    const { engine, make, pageOf, drop, added } = await setUp();
    const repeat = make("repeat");
    await settle();
    const container = div();
    const view = engine.addView({ kind: "workspace", container, element: "code" });
    await view.ready;
    const shown = (engine as unknown as { views: Set<{ container: HTMLElement; workspace?: Blockly.WorkspaceSvg }> }).views;
    const mirror = [...shown].find((entry) => entry.container === container)!.workspace!;
    const slot = mirror.getBlockById(repeat.id)!.getInput("BODY")!.connection!;

    drop("say", pageOf(slot, mirror), container);

    expect(repeat.getInputTargetBlock("BODY")).toBe(added("say")[0]);
  });
});
