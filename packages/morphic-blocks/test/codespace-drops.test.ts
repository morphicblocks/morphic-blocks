import { afterEach, describe, expect, test } from "vitest";
import type * as Blockly from "blockly";
import { MorphicBlocks } from "../src";
import type { MorphicBlocksFormat } from "../src/morphic/types";

/**
 * A drop into the codespace makes only connections the workspace would make,
 * and a refused drop changes nothing.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { code: "code" },
  modes: [{ name: "only", elements: ["code"] }],
  blocks: [
    {
      identifier: "select",
      elements: { code: "SELECT" },
      previousStatement: false,
      nextStatement: "Clause",
    },
    { identifier: "where", elements: { code: "WHERE" }, previousStatement: "Clause", nextStatement: "Clause" },
    { identifier: "print", elements: { code: "print(%1)" }, inputSlots: { "1": { kind: "value", name: "VALUE", check: "Number" } }, shape: "statement" },
    { identifier: "draw", elements: { code: "draw()" }, previousStatement: "Pen", nextStatement: "Pen" },
    { identifier: "number", elements: { code: "1" }, output: "Number" },
    { identifier: "text", elements: { code: '"a"' }, output: "String" },
  ],
};

type Target =
  | { kind: "statement"; targetBlockId: string; position: "before" | "after"; topIndex?: number }
  | { kind: "value-slot"; parentBlockId: string; inputName: string };

const engines: MorphicBlocks[] = [];

async function setUp() {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  await engine.mount({ workspaceContainer: document.body.appendChild(document.createElement("div")) });
  const workspace = engine.getWorkspace()!;
  const create = (type: string) => workspace.newBlock(`morphic:${type}`) as Blockly.BlockSvg;
  // Private: the rule every codespace drop passes before it changes anything.
  const allowed = (block: Blockly.BlockSvg, target: Target): boolean =>
    (engine as unknown as {
      codespaceDropAllowed(ws: Blockly.WorkspaceSvg, block: Blockly.BlockSvg, target: Target): boolean;
    }).codespaceDropAllowed(workspace, block, target);
  // Private: applies a drop the way a right button drag in the codespace does.
  const move = (block: Blockly.BlockSvg, target: Target) =>
    (engine as unknown as {
      applyRightDragMove(ws: Blockly.WorkspaceSvg, block: Blockly.BlockSvg, drop: { target: Target }): void;
    }).applyRightDragMove(workspace, block, { target });
  return { create, allowed, move };
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

describe("codespace drops follow the workspace's connection checks", () => {
  test("a statement goes only where its connections fit", async () => {
    const { create, allowed } = await setUp();
    const select = create("select");

    expect(allowed(create("where"), { kind: "statement", targetBlockId: select.id, position: "after" })).toBe(true);
    expect(allowed(create("draw"), { kind: "statement", targetBlockId: select.id, position: "after" })).toBe(false);
  });

  test("a value goes only into a slot that accepts its type", async () => {
    const { create, allowed } = await setUp();
    const print = create("print");
    const slot = { kind: "value-slot", parentBlockId: print.id, inputName: "VALUE" } as const;

    expect(allowed(create("number"), slot)).toBe(true);
    expect(allowed(create("text"), slot)).toBe(false);
  });
});

test("a refused drop leaves the chain as it was", async () => {
  const { create, move } = await setUp();
  const select = create("select");
  const where = create("where");
  select.nextConnection!.connect(where.previousConnection!);
  const draw = create("draw");

  move(draw, { kind: "statement", targetBlockId: where.id, position: "before" });

  expect(select.getNextBlock()).toBe(where);
  expect(draw.getParent()).toBeNull();
});

test("a block that fits goes into a top level chain, as in the workspace", async () => {
  const { create, move } = await setUp();
  const select = create("select");
  const where = create("where");
  select.nextConnection!.connect(where.previousConnection!);
  const print = create("print");

  move(print, { kind: "statement", targetBlockId: select.id, position: "after", topIndex: 0 });

  expect(select.getNextBlock()).toBe(print);
  expect(print.getNextBlock()).toBe(where);
});

test("a block that does not fit a top level chain lands as its own stack", async () => {
  const { create, move } = await setUp();
  const select = create("select");
  const draw = create("draw");

  move(draw, { kind: "statement", targetBlockId: select.id, position: "after", topIndex: 1 });

  expect(select.getNextBlock()).toBeNull();
  expect(draw.getParent()).toBeNull();
  expect(draw.workspace.getTopBlocks(true)).toContain(draw);
});

test("the first block of a stack moves alone: the blocks after it stay", async () => {
  const { create, move } = await setUp();
  const [first, second, third] = [create("where"), create("where"), create("where")];
  first.nextConnection!.connect(second.previousConnection!);
  second.nextConnection!.connect(third.previousConnection!);

  // To the end of its own stack: taken along, the stack would be put into itself.
  move(first, { kind: "statement", targetBlockId: third.id, position: "after" });

  expect(second.getPreviousBlock()).toBeNull();
  expect(second.getNextBlock()).toBe(third);
  expect(third.getNextBlock()).toBe(first);
  expect(first.getNextBlock()).toBeNull();
});

test("a line of a top level chain is a place to connect", async () => {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  const div = () => document.body.appendChild(document.createElement("div"));
  await engine.mount({ workspaceContainer: div(), codespaceContainer: div() });
  const workspace = engine.getWorkspace()!;
  const select = workspace.newBlock("morphic:select") as Blockly.BlockSvg;
  const where = workspace.newBlock("morphic:where") as Blockly.BlockSvg;
  select.nextConnection!.connect(where.previousConnection!);
  // The codespace writes the blocks after a short debounce.
  await new Promise((resolve) => setTimeout(resolve, 300));

  // jsdom lays nothing out, so the pointer is placed on line 2 (WHERE), upper half.
  const internals = engine as unknown as {
    codespace: Record<string, unknown>;
    computeCodespaceDrop(editor: unknown, x: number, y: number): { target: Target } | null;
  };
  Object.assign(internals.codespace, {
    isBelowLastLine: () => false,
    getLineAtCoords: () => 2,
    charAtCoords: () => null,
    isInLowerHalfOfLine: () => false,
  });

  expect(internals.computeCodespaceDrop(internals.codespace, 0, 0)?.target).toEqual({
    kind: "statement",
    targetBlockId: where.id,
    position: "before",
    topIndex: 0,
  });
});

describe("a line of a block that is none of a body's", () => {
  /**
   * A block with three bodies, and one with a body to put inside it: the rule
   * knows no block by name, only where the bodies are in the text.
   */
  const bodies: MorphicBlocksFormat = {
    elementTypes: { code: "code" },
    modes: [{ name: "only", elements: ["code"] }],
    blocks: [
      {
        identifier: "three",
        elements: { code: "first {\n  %1\n} second {\n  %2\n} third {\n  %3\n}" },
        inputSlots: { "1": { kind: "statement", name: "A" }, "2": { kind: "statement", name: "B" }, "3": { kind: "statement", name: "C" } },
        shape: "statement",
      },
      { identifier: "loop", elements: { code: "loop {\n  %1\n}" }, inputSlots: { "1": { kind: "statement", name: "BODY" } }, shape: "statement" },
      { identifier: "say", elements: { code: "say();" }, shape: "statement" },
      { identifier: "long", elements: { code: "ask(\n  why\n);" }, shape: "statement" },
    ],
  };

  async function at(program: string) {
    const engine = new MorphicBlocks(bodies, {});
    engines.push(engine);
    const div = () => document.body.appendChild(document.createElement("div"));
    await engine.mount({ workspaceContainer: div(), codespaceContainer: div() });
    expect(engine.loadText(program, { element: "code" })).toMatchObject({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const internals = engine as unknown as {
      codespace: Record<string, unknown>;
      computeCodespaceDrop(editor: unknown, x: number, y: number): { target: Record<string, unknown>; indicator: Record<string, unknown> } | null;
    };
    const block = (type: string, nth = 0) => engine.getWorkspace()!.getBlocksByType(`morphic:${type}`, true)[nth]!;
    /** The place for a pointer on a line, in its upper or its lower half. */
    const place = (line: number, half: "upper" | "lower") => {
      Object.assign(internals.codespace, {
        isBelowLastLine: () => false,
        getLineAtCoords: () => line,
        charAtCoords: () => null,
        isInLowerHalfOfLine: () => half === "lower",
      });
      return internals.computeCodespaceDrop(internals.codespace, 0, 0)!;
    };
    return { block, place };
  }

  // 1 first {   2 (empty)   3 } second {   4 (empty)   5 } third {   6 (empty)   7 }
  const empty = "first {\n} second {\n} third {\n}";

  test("the first line: before the block, or the start of its first body", async () => {
    const { block, place } = await at(empty);
    const three = block("three");

    expect(place(1, "upper").target).toMatchObject({ kind: "statement", targetBlockId: three.id, position: "before" });
    expect(place(1, "lower").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "A" });
  });

  test("a line between two bodies: the end of the one above, or the start of the one below", async () => {
    const { block, place } = await at(empty);
    const three = block("three");

    expect(place(3, "upper").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "A" });
    expect(place(3, "lower").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "B" });
    expect(place(5, "upper").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "B" });
    expect(place(5, "lower").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "C" });
  });

  test("the last line: the end of the last body, or after the block", async () => {
    const { block, place } = await at(empty);
    const three = block("three");

    expect(place(7, "upper").target).toEqual({ kind: "into-slot", parentBlockId: three.id, inputName: "C" });
    expect(place(7, "lower").target).toMatchObject({ kind: "statement", targetBlockId: three.id, position: "after" });
  });

  test("in a body that holds blocks: before its first block, or after its last, marked at their lines", async () => {
    // 1 first {  2 say  3 say  4 } second {  5 say  6 } third {  7 (empty)  8 }
    const { block, place } = await at("first {\n  say();\n  say();\n} second {\n  say();\n} third {\n}");
    const three = block("three");

    expect(place(1, "lower")).toEqual({
      indicator: { kind: "line", line: 2, position: "above" },
      target: { kind: "statement", targetBlockId: block("say", 0).id, position: "before" },
    });
    expect(place(4, "upper")).toEqual({
      indicator: { kind: "line", line: 3, position: "below" },
      target: { kind: "into-slot", parentBlockId: three.id, inputName: "A" },
    });
    expect(place(4, "lower").target).toEqual({ kind: "statement", targetBlockId: block("say", 2).id, position: "before" });
  });

  test("holds for a block inside a body, with its own body", async () => {
    // 1 first {  2 loop {  3 say  4 }  5 } second {  6 (empty)  7 } third {  8 (empty)  9 }
    const { block, place } = await at("first {\n  loop {\n    say();\n  }\n} second {\n} third {\n}");
    const loop = block("loop");

    expect(place(2, "upper").target).toEqual({ kind: "statement", targetBlockId: loop.id, position: "before" });
    expect(place(2, "lower").target).toEqual({ kind: "statement", targetBlockId: block("say").id, position: "before" });
    expect(place(4, "upper").target).toEqual({ kind: "into-slot", parentBlockId: loop.id, inputName: "BODY" });
    expect(place(4, "lower").target).toEqual({ kind: "statement", targetBlockId: loop.id, position: "after" });
  });

  test("a block without a body is entered from above until the lower half of its last line", async () => {
    // 1 ask(  2 why  3 );
    const { block, place } = await at("ask(\n  why\n);");
    const long = block("long");

    expect(place(1, "lower").target).toMatchObject({ targetBlockId: long.id, position: "before" });
    expect(place(2, "lower").target).toMatchObject({ targetBlockId: long.id, position: "before" });
    expect(place(3, "upper").target).toMatchObject({ targetBlockId: long.id, position: "before" });
    expect(place(3, "lower").target).toMatchObject({ targetBlockId: long.id, position: "after" });
  });
});

test("top level blocks stacked by the codespace do not overlap", async () => {
  const { create } = await setUp();
  const engine = engines[engines.length - 1]!;
  const workspace = engine.getWorkspace()!;
  const select = create("select");
  for (let i = 0; i < 5; i++) {
    const where = create("where");
    let tail: Blockly.Block = select;
    while (tail.getNextBlock()) tail = tail.getNextBlock()!;
    tail.nextConnection!.connect(where.previousConnection!);
  }
  for (const block of workspace.getAllBlocks(false) as Blockly.BlockSvg[]) {
    block.initSvg();
    block.render();
  }
  const draw = create("draw");
  draw.initSvg();
  draw.render();

  // What reordering top level lines in the codespace does.
  (engine as unknown as { applyTopBlockOrder(ws: unknown, ids: string[]): void }).applyTopBlockOrder(workspace, [
    select.id,
    draw.id,
  ]);

  const tallBottom = select.getRelativeToSurfaceXY().y + select.getHeightWidth().height;
  expect(draw.getRelativeToSurfaceXY().y).toBeGreaterThanOrEqual(tallBottom);
});

