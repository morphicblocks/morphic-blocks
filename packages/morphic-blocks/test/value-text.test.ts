import { afterEach, describe, expect, test } from "vitest";
import { MorphicBlocks } from "../src";
import { settle } from "./settle";
import type { MorphicBlocksFormat } from "../src/morphic/types";

/**
 * `loadValueText()` reads one typed value into a slot: the blocks that write
 * it, grouped by the order of operators, in place of what the slot held.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { script: "code", python: "code" },
  modes: [{ name: "tiles", elements: ["script"] }],
  code: {
    script: { highlighting: { keywords: ["let", "function", "true", "false"] } },
    python: { highlighting: { keywords: ["def", "True", "False"] } },
  },
  blocks: [
    { identifier: "print", elements: { script: "print(%1);", python: "print(%1)" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
    {
      identifier: "wait",
      elements: { script: "wait(%1);", python: "wait(%1)" },
      inputSlots: { "1": { kind: "value", name: "SECONDS", check: "Number", strict: true } },
      shape: "statement",
    },
    { identifier: "number", elements: { default: "%NUM" }, fields: { NUM: { type: "number", default: 0 } }, output: "Number" },
    { identifier: "text", elements: { default: '"%TEXT"' }, fields: { TEXT: { type: "text", default: "" } }, output: "String" },
    {
      identifier: "truth",
      elements: { default: "%BOOL" },
      fields: { BOOL: { type: "dropdown", options: [{ value: "true", display: { python: "True" } }, { value: "false", display: { python: "False" } }] } },
      output: "Boolean",
    },
    {
      identifier: "create",
      elements: { script: "let %NAME = %1;", python: "%NAME = %1" },
      fields: { NAME: { type: "text", default: "x" } },
      inputSlots: { "1": { kind: "value", name: "VALUE" } },
      shape: "statement",
    },
    { identifier: "get", elements: { default: "%NAME" }, fields: { NAME: { type: "reference", to: "create.NAME", default: "x" } }, output: "Number" },
    {
      identifier: "math",
      elements: { default: "%1 %OP %2" },
      fields: { OP: { type: "dropdown", options: ["+", "-", "*", "/"] } },
      inputSlots: { "1": { kind: "value", name: "A", check: "Number" }, "2": { kind: "value", name: "B", check: "Number" } },
      output: "Number",
    },
    {
      identifier: "func",
      elements: { script: "function %NAME(%1) {\n  %2\n}", python: "def %NAME(%1):\n  %2" },
      fields: { NAME: { type: "text", default: "f" } },
      inputSlots: { "1": { kind: "value", name: "PARAM", check: "Parameter", strict: true }, "2": { kind: "statement", name: "BODY" } },
      shape: "statement",
    },
    { identifier: "parameter", elements: { default: "%NAME" }, fields: { NAME: { type: "text", default: "n" } }, output: "Parameter", strict: true },
    {
      identifier: "param",
      elements: { default: "%NAME" },
      fields: { NAME: { type: "reference", to: "parameter.NAME", scope: "func", default: "n" } },
      output: "Number",
    },
    { identifier: "list", elements: { default: "[%1]" }, inputSlots: { "1": { kind: "value", name: "ITEMS", repeat: {} } }, output: "List" },
  ],
};

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

/** Mount with a program written in `script`, and hand out its first block of a type. */
async function setUp(program = "let x = 1;\nlet y = 2;\nlet z = 3;\nlet m = 4;\nlet n = 5;\nprint(0);") {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  await engine.mount({ workspaceContainer: div(), codespaceContainer: div() });
  expect(engine.loadText(program, { element: "script" })).toMatchObject({ ok: true });
  await settle();
  const workspace = engine.getWorkspace()!;
  const first = (type: string) => workspace.getBlocksByType(`morphic:${type}`, false)[0]!;
  const type = (text: string, slot = "VALUE", block = first("print"), element = "script") =>
    engine.loadValueText(text, { element, block, slot });
  const script = () => engine.generateText("script");
  return { engine, workspace, first, type, script };
}

describe("a value typed into a slot", () => {
  test("becomes the block that writes it: a number, a text, a truth value, a name", async () => {
    const { first, type } = await setUp();
    const held = () => first("print").getInputTargetBlock("VALUE")!;

    expect(type("42")).toEqual({ ok: true, blocks: 1 });
    expect([held().type, held().getFieldValue("NUM")]).toEqual(["morphic:number", 42]);

    type('"Oslo"');
    expect([held().type, held().getFieldValue("TEXT")]).toEqual(["morphic:text", "Oslo"]);

    type("true");
    expect([held().type, held().getFieldValue("BOOL")]).toEqual(["morphic:truth", "true"]);

    type("x");
    expect([held().type, held().getFieldValue("NAME")]).toEqual(["morphic:get", "x"]);
  });

  test("is read as the view's language writes it", async () => {
    const { first, type } = await setUp();

    expect(type("True", "VALUE", first("print"), "python")).toMatchObject({ ok: true });
    expect(first("print").getInputTargetBlock("VALUE")!.getFieldValue("BOOL")).toBe("true");
    expect(type("True")).toMatchObject({ ok: false, reason: "unknown-name", name: "True" });
  });

  test("becomes an operator with its parts", async () => {
    const { first, type, script } = await setUp();

    expect(type("x + 1")).toEqual({ ok: true, blocks: 3 });

    const sum = first("print").getInputTargetBlock("VALUE")!;
    expect(sum.type).toBe("morphic:math");
    expect(sum.getInputTargetBlock("A")!.getFieldValue("NAME")).toBe("x");
    expect(sum.getInputTargetBlock("B")!.getFieldValue("NUM")).toBe(1);
    expect(script()).toContain("print(x + 1);");
  });

  test("groups by the order of operators", async () => {
    const { first, type, script } = await setUp();

    type("y + 2 + z");
    const chain = first("print").getInputTargetBlock("VALUE")!;
    expect(chain.getInputTargetBlock("A")!.type).toBe("morphic:math");
    expect(chain.getInputTargetBlock("B")!.getFieldValue("NAME")).toBe("z");

    type("3 + m * n");
    const sum = first("print").getInputTargetBlock("VALUE")!;
    expect(sum.getFieldValue("OP")).toBe("+");
    expect(sum.getInputTargetBlock("B")!.getFieldValue("OP")).toBe("*");
    expect(script()).toContain("print(3 + m * n);");

    type("(3 + m) * n");
    expect(first("print").getInputTargetBlock("VALUE")!.getFieldValue("OP")).toBe("*");
    expect(script()).toContain("print((3 + m) * n);");
  });

  test("takes the place of what the slot held, and one undo brings that back", async () => {
    const { workspace, type, script } = await setUp();
    const blocks = workspace.getAllBlocks(false).length;

    type("x + 1");
    await settle();
    expect(workspace.getAllBlocks(false)).toHaveLength(blocks + 2);

    workspace.undo(false);
    await settle();
    expect(script()).toContain("print(0);");
    expect(workspace.getAllBlocks(false)).toHaveLength(blocks);

    workspace.undo(true);
    await settle();
    expect(script()).toContain("print(x + 1);");
  });

  test("goes into an entry of a repeating slot", async () => {
    const { first, type, script } = await setUp("let x = 1;\nprint([0]);");

    expect(type("x + 1", "ITEMS_0", first("list"))).toMatchObject({ ok: true });

    expect(script()).toContain("print([x + 1]);");
  });
});

describe("a typed value that is refused", () => {
  test("changes nothing and is no undo step", async () => {
    const { workspace, type, script } = await setUp();
    const wait = workspace.newBlock("morphic:wait");
    await settle();
    const before = script();
    const blocks = workspace.getAllBlocks(false).length;
    const steps = workspace.getUndoStack().length;

    expect(type("1 +")).toMatchObject({ ok: false, reason: "no-block" });
    expect(type("q + 1")).toMatchObject({ ok: false, reason: "unknown-name" });
    expect(type('"Oslo"', "SECONDS", wait)).toMatchObject({ ok: false, reason: "wrong-slot" });
    await settle();

    expect(script()).toBe(before);
    expect(workspace.getAllBlocks(false)).toHaveLength(blocks);
    expect(workspace.getUndoStack()).toHaveLength(steps);
  });

  test("says that no block writes the text", async () => {
    const { type } = await setUp();

    expect(type("1 +")).toEqual({ ok: false, reason: "no-block", message: 'No block writes "1 +".' });
    expect(type("")).toMatchObject({ ok: false, reason: "no-block" });
  });

  test("names the name nothing declares", async () => {
    const { type } = await setUp();

    expect(type("q + 1")).toEqual({ ok: false, reason: "unknown-name", name: "q", message: '"q" is not declared here.' });
  });

  test("knows a name only where its scope reaches", async () => {
    const { workspace, first, type } = await setUp("function f(k) {\n  print(0);\n}\nprint(1);");
    expect(first("parameter").getFieldValue("NAME")).toBe("k");
    const [inside, outside] = workspace.getBlocksByType("morphic:print", false).sort(
      (a, b) => Number(!!b.getSurroundParent()) - Number(!!a.getSurroundParent()),
    );

    expect(type("k + 1", "VALUE", inside)).toMatchObject({ ok: true });
    expect(first("param").getFieldValue("NAME")).toBe("k");
    expect(type("k + 1", "VALUE", outside)).toMatchObject({ ok: false, reason: "unknown-name", name: "k" });
  });

  test("says that the slot does not take the value", async () => {
    const { workspace, type } = await setUp();
    const wait = workspace.newBlock("morphic:wait");

    expect(type('"Oslo"', "SECONDS", wait)).toEqual({ ok: false, reason: "wrong-slot", message: 'This slot does not take "Oslo".' });
    expect(type("x + 1", "SECONDS", wait)).toMatchObject({ ok: true });
  });

  test("throws for a slot the block does not have", async () => {
    const { type } = await setUp();

    expect(() => type("1", "NOPE")).toThrow('no value slot "NOPE"');
  });
});

describe("a value typed in place of a value block", () => {
  test("takes the place of a block in a slot, without naming the slot", async () => {
    const { engine, first, script } = await setUp();
    const held = first("print").getInputTargetBlock("VALUE")!;

    expect(engine.loadValueText("x + 1", { element: "script", block: held })).toMatchObject({ ok: true });

    expect(script()).toContain("print(x + 1);");
  });

  test("takes the place of a loose value, where it lay, as one undo step", async () => {
    const { engine, workspace, script } = await setUp("let x = 1;\n7");
    const loose = workspace.getBlocksByType("morphic:number", false).find((block) => !block.getParent())!;
    loose.moveBy(300, 200);
    await settle();
    const at = loose.getRelativeToSurfaceXY();

    expect(engine.loadValueText("x * 2", { element: "script", block: loose })).toMatchObject({ ok: true });
    await settle();

    const made = workspace.getBlocksByType("morphic:math", false)[0]!;
    expect(made.getParent()).toBeNull();
    expect(made.getRelativeToSurfaceXY()).toMatchObject({ x: at.x, y: at.y });
    expect(loose.isDisposed()).toBe(true);
    expect(script()).toBe("let x = 1;\nx * 2");

    workspace.undo(false);
    await settle();
    expect(script()).toBe("let x = 1;\n7");
  });

  test("a loose value has no slot that refuses, and knows no name of a scope", async () => {
    const { engine, workspace } = await setUp("function f(k) {\n  print(0);\n}\n7");
    const loose = () => workspace.getTopBlocks(false).find((block) => block.outputConnection)!;

    expect(engine.loadValueText("k + 1", { element: "script", block: loose() })).toMatchObject({ ok: false, reason: "unknown-name", name: "k" });
    expect(loose().type).toBe("morphic:number");

    expect(engine.loadValueText('"Oslo"', { element: "script", block: loose() })).toMatchObject({ ok: true });
    expect(loose().type).toBe("morphic:text");
  });

  test("throws for a block that is no value", async () => {
    const { engine, first } = await setUp();

    expect(() => engine.loadValueText("1", { element: "script", block: first("print") })).toThrow("must be a value");
  });
});
