import { afterEach, describe, expect, test, vi } from "vitest";
import { MorphicBlocks } from "../src";
import { settle } from "./settle";
import type { MorphicBlocksFormat, MorphicPlaceholderRange, MorphicRejectedValue } from "../src/morphic/types";

/**
 * In an editable codespace a slot's value is typed: a click on a number, a
 * name or an empty slot opens an input that takes any value the view's
 * language writes. A value that is not taken stays in the input, marked.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { script: "code" },
  modes: [{ name: "tiles", elements: ["script"] }],
  code: { script: { highlighting: { keywords: ["let"] } } },
  blocks: [
    { identifier: "print", elements: { script: "print(%1);" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
    { identifier: "number", elements: { script: "%NUM" }, fields: { NUM: { type: "number", default: 0 } }, output: "Number" },
    { identifier: "text", elements: { script: '"%TEXT"' }, fields: { TEXT: { type: "text", default: "" } }, output: "String" },
    {
      identifier: "create",
      elements: { script: "let %NAME = %1;" },
      fields: { NAME: { type: "text", default: "x" } },
      inputSlots: { "1": { kind: "value", name: "VALUE" } },
      shape: "statement",
    },
    { identifier: "get", elements: { script: "%NAME" }, fields: { NAME: { type: "reference", to: "create.NAME", default: "x" } }, output: "Number" },
    {
      identifier: "wait",
      elements: { script: "wait(%1);" },
      inputSlots: { "1": { kind: "value", name: "SECONDS", check: "Number", default: { placeholder: "math_number", fieldValues: { NUM: "7" } } } },
      shape: "statement",
    },
    {
      identifier: "pause",
      elements: { script: "pause(%1);" },
      inputSlots: { "1": { kind: "value", name: "SECONDS", default: { shadow: "math_number", fieldValues: { NUM: "3" } } } },
      shape: "statement",
    },
    {
      identifier: "math",
      elements: { script: "%1 %OP %2" },
      fields: { OP: { type: "dropdown", options: ["+", "-", "*", "/"] } },
      inputSlots: { "1": { kind: "value", name: "A", check: "Number" }, "2": { kind: "value", name: "B", check: "Number" } },
      output: "Number",
    },
  ],
};

interface Editor {
  openPlaceholderEditor(range: MorphicPlaceholderRange): void;
  getPlaceholders(): readonly MorphicPlaceholderRange[];
  editorView: { coordsAtPos(): unknown; state: { doc: { toString(): string } } };
}

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

async function setUp(program: string, views?: MorphicBlocksFormat["views"]) {
  const rejected: MorphicRejectedValue[] = [];
  const engine = new MorphicBlocks({ ...format, ...(views ? { views } : {}) }, {});
  engines.push(engine);
  const codespaceContainer = div();
  await engine.mount({ workspaceContainer: div(), codespaceContainer, onValueRejected: (value) => rejected.push(value) });
  expect(engine.loadText(program, { element: "script" })).toMatchObject({ ok: true });
  await settle();
  const editor = (engine as unknown as { codespace: Editor }).codespace;
  // jsdom has no layout; any position will do.
  editor.editorView.coordsAtPos = () => ({ left: 0, right: 10, top: 0, bottom: 10 });
  /** Open the editor of the last value that reads `shown`, and hand out its input. */
  const open = async (shown: string) => {
    const find = () => {
      const code = editor.editorView.state.doc.toString();
      return editor.getPlaceholders().filter((entry) => code.slice(entry.start, entry.end) === shown).at(-1);
    };
    // The codespace writes the program a moment after it changes.
    await vi.waitFor(() => expect(find(), `a value "${shown}"`).toBeDefined(), { timeout: 3000 });
    editor.openPlaceholderEditor(find()!);
    return codespaceContainer.querySelector<HTMLInputElement>("input")!;
  };
  /** Type into the open input and press Enter. */
  const enter = async (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    // The codespace writes the program a moment after it changes.
    await vi.waitFor(() => expect(editor.editorView.state.doc.toString().trim()).toBe(script()), { timeout: 3000 });
  };
  const script = () => engine.generateText("script");
  return { engine, codespaceContainer, open, enter, script, rejected };
}

describe("a value typed in an editable codespace", () => {
  test("a number still changes as a number", async () => {
    const { engine, open, enter, script } = await setUp("print(1);");
    const before = engine.getWorkspace()!.getBlocksByType("morphic:number", false)[0]!.id;

    await enter(await open("1"), "42");

    expect(script()).toBe("print(42);");
    expect(engine.getWorkspace()!.getBlocksByType("morphic:number", false)[0]!.id).toBe(before);
  });

  test("a number takes a name or a sum in its place", async () => {
    const { open, enter, script } = await setUp("let x = 1;\nprint(2);");

    await enter(await open("2"), "x");
    expect(script()).toContain("print(x);");

    await enter(await open("x"), "x + 1");
    expect(script()).toBe("let x = 1;\nprint(x + 1);");
  });

  test("a name takes a number in its place, and offers the declared names", async () => {
    const { open, enter, script } = await setUp("let x = 1;\nlet total = 2;\nprint(x);");

    const input = await open("x");
    const choices = Array.from(document.getElementById(input.getAttribute("list")!)!.querySelectorAll("option"), (option) => option.value);
    expect(choices).toEqual(["total", "x"]);

    await enter(input, "total");
    expect(script()).toContain("print(total);");

    await enter(await open("total"), "7");
    expect(script()).toContain("print(7);");
  });

  test("the input is as wide as its value, and grows while typing", async () => {
    const { open } = await setUp("let x = 1;\nprint(x);");

    // A name offers a list of choices, so the input keeps room for the browser's arrow.
    const name = await open("x");
    expect(name.style.width).toBe("calc(2ch + 26px)");

    name.value = "total";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(name.style.width).toBe("calc(6ch + 26px)");

    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect((await open("1")).style.width).toBe("calc(2ch + 6px)");
  });

  test("Blockly's own number block in a slot takes a value too", async () => {
    const { engine, open, enter, script } = await setUp("let x = 1;");
    const wait = engine.getWorkspace()!.newBlock("morphic:wait") as import("blockly").BlockSvg;
    wait.initSvg();
    wait.render();
    await settle();
    expect(wait.getInputTargetBlock("SECONDS")?.type).toBe("math_number");

    await enter(await open("7"), "x + 7");

    expect(script()).toContain("wait(x + 7);");
  });

  test("an empty slot takes what is typed into it", async () => {
    const { engine, open, enter, script } = await setUp("let x = 1;\nprint(0);");
    engine.getWorkspace()!.getBlocksByType("morphic:print", false)[0]!.getInputTargetBlock("VALUE")!.dispose(false);
    await settle();

    const input = await open("[VALUE]");
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("[VALUE]");
    await enter(input, "x * 2");

    expect(script()).toContain("print(x * 2);");
  });

  test("is one undo step", async () => {
    const { engine, open, enter, script } = await setUp("let x = 1;\nprint(2);");

    await enter(await open("2"), "x + 1");
    engine.getWorkspace()!.undo(false);
    await settle();

    expect(script()).toContain("print(2);");
  });

  test("a text is edited as the text it holds", async () => {
    const { open, enter, script } = await setUp('print("Oslo");');

    await enter(await open('"Oslo"'), "x + 1");

    expect(script()).toBe('print("x + 1");');
  });
});

describe("a typed value that is not taken", () => {
  test("stays in the input, marked, and changes nothing", async () => {
    const { codespaceContainer, open, enter, script, rejected } = await setUp("let x = 1;\nprint(2);");
    const before = script();

    const input = await open("2");
    await enter(input, "y + 1");

    expect(script()).toBe(before);
    expect(codespaceContainer.querySelector("input")).toBe(input);
    expect(input.value).toBe("y + 1");
    expect(input.classList.contains("morphic-value-rejected")).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(rejected).toEqual([
      { view: "codespace", text: "y + 1", reason: "unknown-name", name: "y", message: '"y" is not declared here.' },
    ]);
  });

  test("is said once, also when the input loses the focus", async () => {
    const { open, enter, rejected } = await setUp("print(2);");

    const input = await open("2");
    await enter(input, "2 +");
    input.dispatchEvent(new Event("blur"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(rejected.map((value) => value.reason)).toEqual(["no-block"]);
  });

  test("is no longer marked once the text changes, and is taken when it fits", async () => {
    const { codespaceContainer, open, enter, script } = await setUp("let x = 1;\nprint(2);");

    const input = await open("2");
    await enter(input, "x +");
    input.value = "x + 3";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.classList.contains("morphic-value-rejected")).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();

    expect(script()).toContain("print(x + 3);");
    expect(codespaceContainer.querySelector("input")).toBeNull();
  });

  test("goes away with Escape", async () => {
    const { codespaceContainer, open, enter, script } = await setUp("print(2);");

    const input = await open("2");
    await enter(input, "2 +");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(codespaceContainer.querySelector("input")).toBeNull();
    expect(script()).toBe("print(2);");
  });

  test("nothing typed into an empty slot is nothing to refuse", async () => {
    const { engine, codespaceContainer, open, rejected } = await setUp("print(0);");
    engine.getWorkspace()!.getBlocksByType("morphic:print", false)[0]!.getInputTargetBlock("VALUE")!.dispose(false);
    await settle();

    (await open("[VALUE]")).dispatchEvent(new Event("blur"));

    expect(rejected).toEqual([]);
    expect(codespaceContainer.querySelector("input")).toBeNull();
  });
});

describe("a loose value in an editable codespace", () => {
  test("takes a typed value in its place", async () => {
    const { open, enter, script } = await setUp("let x = 1;\n7");

    await enter(await open("7"), "x + 1");

    expect(script()).toBe("let x = 1;\nx + 1");
  });

  test("a loose name is typed too, with the declared names as choices", async () => {
    const { open, enter, script } = await setUp("let x = 1;\nx");

    const input = await open("x");
    expect(input.type).toBe("text");
    expect(input.getAttribute("list")).not.toBeNull();
    await enter(input, "x * 2");

    expect(script()).toBe("let x = 1;\nx * 2");
  });
});

describe("an emptied input", () => {
  const empty = (input: HTMLInputElement) => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const backspace = async (input: HTMLInputElement) => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    await settle();
  };
  const held = (engine: MorphicBlocks, type: string, slot: string) =>
    engine.getWorkspace()!.getBlocksByType(`morphic:${type}`, false).at(-1)!.getInputTargetBlock(slot);

  test("with Enter is as on blocks: a text is empty, a number 0, a name what it was", async () => {
    const { open, enter, script } = await setUp('let x = 1;\nprint("Oslo");\nprint(7);\nprint(x);');

    await enter(await open('"Oslo"'), "");
    expect(script()).toContain('print("");');

    await enter(await open("7"), "");
    expect(script()).toContain("print(0);");

    await enter(await open("x"), "");
    expect(script()).toContain("print(x);");
  });

  test("with Backspace again, the value leaves its slot, and one undo brings it back", async () => {
    const { engine, codespaceContainer, open, script } = await setUp("print(7);");

    const input = await open("7");
    empty(input);
    await backspace(input);

    expect(held(engine, "print", "VALUE")).toBeNull();
    expect(codespaceContainer.querySelector("input")).toBeNull();

    engine.getWorkspace()!.undo(false);
    await settle();
    expect(script()).toBe("print(7);");
  });

  test("a text leaves its slot the same way, quote marks included", async () => {
    const { engine, open } = await setUp('print("Oslo");');

    const input = await open('"Oslo"');
    // Text is still in the input: Backspace is for the text.
    await backspace(input);
    expect(held(engine, "print", "VALUE")?.type).toBe("morphic:text");

    empty(input);
    await backspace(input);
    expect(held(engine, "print", "VALUE")).toBeNull();
  });

  test("the slot's own default comes back, and is nothing to take away", async () => {
    const { engine, codespaceContainer, open, script } = await setUp("let x = 1;\npause(x);");

    const input = await open("x");
    empty(input);
    await backspace(input);
    expect(script()).toContain("pause(3);");

    const again = await open("3");
    empty(again);
    await backspace(again);
    expect(held(engine, "pause", "SECONDS")?.isShadow()).toBe(true);
    expect(codespaceContainer.querySelector("input")).toBe(again);
  });

  test("stays when the view turns that off", async () => {
    const { engine, open } = await setUp("print(7);", {
      workspace: "workspace",
      codespace: { kind: "codespace", delete: { values: false } },
    });
    expect(engine.getDeleteOptions("codespace").values).toBe(false);

    const input = await open("7");
    empty(input);
    await backspace(input);

    expect(held(engine, "print", "VALUE")?.type).toBe("morphic:number");
  });
});
