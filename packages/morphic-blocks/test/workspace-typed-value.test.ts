import { afterEach, describe, expect, test } from "vitest";
import * as Blockly from "blockly";
import { MorphicBlocks } from "../src";
import { settle } from "./settle";
import type { MorphicBlocksFormat, MorphicRejectedValue } from "../src/morphic/types";

/**
 * On blocks, a number in a slot takes any value typed into its editor: a
 * number changes the field, anything else is read as a value in the view's
 * language and takes the number's place.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { script: "code", python: "code" },
  modes: [{ name: "tiles", elements: ["script"] }],
  presets: [
    { name: "script-preset", toolbox: "tiles", views: { workspace: "script" } },
    { name: "python-preset", toolbox: "tiles", views: { workspace: "python" } },
  ],
  blocks: [
    { identifier: "print", elements: { script: "print(%1);", python: "print(%1)" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
    { identifier: "number", elements: { default: "%NUM" }, fields: { NUM: { type: "number", default: 0 } }, output: "Number" },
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
      identifier: "wait",
      elements: { script: "wait(%1);", python: "wait(%1)" },
      inputSlots: { "1": { kind: "value", name: "SECONDS", check: "Number", default: { shadow: "math_number" } } },
      shape: "statement",
    },
  ],
};

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  Blockly.WidgetDiv.hide();
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

async function setUp(program = "let x = 1;\nprint(2);", views?: MorphicBlocksFormat["views"], definitions = format) {
  const rejected: MorphicRejectedValue[] = [];
  const engine = new MorphicBlocks({ ...definitions, ...(views ? { views } : {}) }, {});
  engines.push(engine);
  await engine.mount({ workspaceContainer: div(), onValueRejected: (value) => rejected.push(value) });
  expect(engine.loadText(program, { element: "script" })).toMatchObject({ ok: true });
  await settle();
  const workspace = engine.getWorkspace()!;
  /** Open the editor of a block's number, as a click on it does, and hand out its input. */
  const edit = (block: Blockly.Block, view = workspace) => {
    view.getInjectionDiv().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    (block.getField("NUM") as Blockly.FieldNumber).showEditor();
    return document.querySelector<HTMLInputElement>(".blocklyHtmlInput")!;
  };
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = async (input: HTMLInputElement, key: string) => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await settle();
  };
  const number = () => workspace.getBlocksByType("morphic:number", false).find((block) => block.getParent()?.type === "morphic:print")!;
  const script = () => engine.generateText("script");
  return { engine, workspace, edit, type, press, number, script, rejected };
}

describe("a value typed into a number on a block", () => {
  test("a number still changes the number", async () => {
    const { edit, type, press, number, script } = await setUp();
    const id = number().id;

    const input = edit(number());
    type(input, "42");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nprint(42);");
    expect(number().id).toBe(id);
  });

  test("a name or a sum takes the number's place", async () => {
    const { workspace, edit, type, press, number, script } = await setUp();

    const input = edit(number());
    type(input, "x + 1");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nprint(x + 1);");
    expect(document.querySelector(".blocklyHtmlInput")).toBeNull();

    workspace.undo(false);
    await settle();
    expect(script()).toBe("let x = 1;\nprint(2);");
  });

  test("is read as the view's language writes it", async () => {
    const { engine, edit, type, press, number, script } = await setUp("let True = 1;\nprint(2);");

    const input = edit(number());
    type(input, "True");
    await press(input, "Enter");
    expect(script()).toBe("let True = 1;\nprint(True);");

    engine.getWorkspace()!.undo(false);
    engine.applyPreset("python-preset");
    await settle();
    const again = edit(number());
    type(again, "True");
    await press(again, "Enter");

    expect(script()).toBe("let True = 1;\nprint(true);");
  });

  test("a loose number takes a value in its place", async () => {
    const { workspace, edit, type, press, script } = await setUp("let x = 1;\n7");
    const loose = workspace.getBlocksByType("morphic:number", false).find((block) => !block.getParent())!;

    const input = edit(loose);
    type(input, "x + 1");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nx + 1");
  });

  test("Blockly's own number block takes values too", async () => {
    const { workspace, edit, type, press, script } = await setUp("let x = 1;");
    const wait = workspace.newBlock("morphic:wait") as Blockly.BlockSvg;
    wait.initSvg();
    wait.render();
    await settle();
    const shadow = wait.getInputTargetBlock("SECONDS")!;
    expect(shadow.type).toBe("math_number");

    const input = edit(shadow);
    type(input, "x * 2");
    await press(input, "Enter");

    expect(script()).toContain("wait(x * 2);");
  });

  test("is taken when the editor closes another way", async () => {
    const { edit, type, number, script } = await setUp();

    type(edit(number()), "x + 1");
    Blockly.WidgetDiv.hide();
    await settle();

    expect(script()).toBe("let x = 1;\nprint(x + 1);");
  });
});

describe("a typed value a block does not take", () => {
  test("stays in the editor, marked, and changes nothing", async () => {
    const { workspace, edit, type, press, number, rejected } = await setUp();

    const blocks = workspace.getAllBlocks(false).length;
    const input = edit(number());
    type(input, "y + 1");
    await press(input, "Enter");

    // The open editor shows what was typed; the number below it is what it was.
    expect(number().getFieldValue("NUM")).toBe(2);
    expect(workspace.getAllBlocks(false)).toHaveLength(blocks);
    expect(document.querySelector(".blocklyHtmlInput")).toBe(input);
    expect(input.value).toBe("y + 1");
    expect(input.classList.contains("morphic-value-rejected")).toBe(true);
    expect(rejected).toEqual([
      { view: "workspace", text: "y + 1", reason: "unknown-name", name: "y", message: '"y" is not declared here.' },
    ]);
  });

  test("is said once, and Escape leaves the number as it was", async () => {
    const { edit, type, press, number, script, rejected } = await setUp();

    const input = edit(number());
    type(input, "2 +");
    await press(input, "Enter");
    await press(input, "Enter");
    await press(input, "Escape");

    expect(rejected).toHaveLength(1);
    expect(document.querySelector(".blocklyHtmlInput")).toBeNull();
    expect(script()).toBe("let x = 1;\nprint(2);");
  });

  test("is not marked as a wrong number while it is typed", async () => {
    const { edit, type, number } = await setUp();

    const input = edit(number());
    type(input, "x +");

    expect(input.classList.contains("blocklyInvalidInput")).toBe(false);
    expect(input.classList.contains("morphic-value-rejected")).toBe(false);
  });

  test("goes to the app when the editor closes another way, and the number stays", async () => {
    const { edit, type, number, script, rejected } = await setUp();

    type(edit(number()), "y + 1");
    Blockly.WidgetDiv.hide();
    await settle();

    expect(rejected.map((value) => value.name)).toEqual(["y"]);
    expect(script()).toBe("let x = 1;\nprint(2);");
  });
});

describe("typed values in other workspaces", () => {
  test("an editable added workspace reads them in its own language", async () => {
    const { engine, edit, type, press, number, script } = await setUp();
    const container = div();
    const view = engine.addView({ kind: "workspace", container, element: "python" });
    await view.ready;
    const views = (engine as unknown as { views: Set<{ container: HTMLElement; workspace?: Blockly.WorkspaceSvg }> }).views;
    const mirror = [...views].find((entry) => entry.container === container)!.workspace!;

    const input = edit(mirror.getBlockById(number().id)!, mirror);
    type(input, "True");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nprint(true);");
  });

  test("a read only workspace leaves its numbers as Blockly has them", async () => {
    const { edit, type, number, rejected } = await setUp("let x = 1;\nprint(2);", {
      workspace: { kind: "workspace", editable: false },
    });

    const field = number().getField("NUM") as Blockly.FieldNumber;
    edit(number());
    const input = document.querySelector<HTMLInputElement>(".blocklyHtmlInput");
    if (input) type(input, "y + 1");
    Blockly.WidgetDiv.hide();
    await settle();

    expect(rejected).toEqual([]);
    expect(field.getValue()).toBe(2);
  });
});

describe("blocks that show words", () => {
  const words: MorphicBlocksFormat = {
    elementTypes: { words: "code", script: "code" },
    modes: [{ name: "tiles", elements: ["words"] }],
    blocks: [
      { identifier: "print", elements: { words: "say %1", script: "print(%1);" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
      { identifier: "number", elements: { default: "%NUM" }, fields: { NUM: { type: "number", default: 0 } }, output: "Number" },
      {
        identifier: "create",
        elements: { words: "set %NAME to %1", script: "let %NAME = %1;" },
        fields: { NAME: { type: "text", default: "x" } },
        inputSlots: { "1": { kind: "value", name: "VALUE" } },
        shape: "statement",
      },
      {
        identifier: "get",
        elements: { words: "value of %NAME", script: "%NAME" },
        fields: { NAME: { type: "reference", to: "create.NAME", default: "x" } },
        output: "Number",
      },
      {
        identifier: "math",
        elements: { default: "%1 %OP %2" },
        fields: { OP: { type: "dropdown", options: ["+", "-", "*", "/"] } },
        inputSlots: { "1": { kind: "value", name: "A", check: "Number" }, "2": { kind: "value", name: "B", check: "Number" } },
        output: "Number",
      },
    ],
  };

  test("take their own words", async () => {
    const { edit, type, press, number, script } = await setUp(undefined, undefined, words);

    const input = edit(number());
    type(input, "value of x + 1");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nprint(x + 1);");
  });

  test("take the code of another element where the words do not fit", async () => {
    const { edit, type, press, number, script, rejected } = await setUp(undefined, undefined, words);

    const input = edit(number());
    type(input, "x + 1");
    await press(input, "Enter");

    expect(script()).toBe("let x = 1;\nprint(x + 1);");
    expect(rejected).toEqual([]);
  });

  test("say what the code is missing, not that no block writes it", async () => {
    const { edit, type, press, number, script, rejected } = await setUp(undefined, undefined, words);

    const input = edit(number());
    type(input, "y + 1");
    await press(input, "Enter");

    expect(rejected).toEqual([{ view: "workspace", text: "y + 1", reason: "unknown-name", name: "y", message: '"y" is not declared here.' }]);
    // The open editor shows what was typed; closed, the number is what it was.
    await press(input, "Escape");
    expect(script()).toBe("let x = 1;\nprint(2);");
  });
});
