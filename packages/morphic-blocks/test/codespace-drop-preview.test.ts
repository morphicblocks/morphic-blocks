import { afterEach, describe, expect, test, vi } from "vitest";
import { MorphicBlocks } from "../src";
import type { MorphicBlocksFormat } from "../src/morphic/types";
import { settle } from "./settle";

/**
 * A tile dragged over an editable codespace shows the block's text where the
 * block would go: the lines after it move down, a value gives way. It is no
 * text of the program, and the tile let go goes where the text was shown.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { script: "code" },
  modes: [{ name: "tiles", elements: ["script"] }],
  blocks: [
    { identifier: "loop", elements: { script: "loop {\n  %1\n}" }, inputSlots: { "1": { kind: "statement", name: "BODY" } }, shape: "statement" },
    { identifier: "say", elements: { script: "say();" }, shape: "statement" },
    { identifier: "ask", elements: { script: "ask(\n  why\n);" }, shape: "statement" },
    { identifier: "show", elements: { script: "show(%1);" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
    { identifier: "five", elements: { script: "5" }, output: "Number" },
    { identifier: "seven", elements: { script: "7" }, output: "Number" },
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

/** Where the pointer is in the code; jsdom lays nothing out, so the test says it. */
interface Pointer {
  line: number;
  lowerHalf?: boolean;
  char?: number | null;
  belowLastLine?: boolean;
}

async function setUp(program: string) {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  const toolboxContainer = div();
  const codespaceContainer = div();
  await engine.mount({ workspaceContainer: div(), toolboxContainer, codespaceContainer });
  expect(engine.loadText(program, { element: "script" })).toMatchObject({ ok: true });
  await settle();
  const editor = (engine as unknown as { codespace: Record<string, unknown> & { editorView: { state: { doc: { toString(): string } } } } }).codespace;
  // The codespace writes the program a moment after it changes.
  const written = () => vi.waitFor(() => expect(editor.editorView.state.doc.toString().trim()).toBe(engine.generateText("script")), { timeout: 3000 });
  await written();
  const at = (where: Pointer) =>
    Object.assign(editor, {
      isBelowLastLine: () => where.belowLastLine === true,
      getLineAtCoords: () => where.line,
      charAtCoords: () => where.char ?? null,
      isInLowerHalfOfLine: () => where.lowerHalf === true,
    });
  const tile = (type: string) => toolboxContainer.querySelector(`[data-block-type="${type}"]`)!;
  /** Drag a tile over the codespace, with the pointer at a place in the code. */
  const dragOver = async (type: string, where: Pointer) => {
    at(where);
    document.elementFromPoint = () => codespaceContainer;
    if (!document.querySelector(".morphic-drag-ghost")) tile(type).dispatchEvent(pointer("pointerdown", 0, 40));
    tile(type).dispatchEvent(pointer("pointermove", 300, 40));
    await frame();
  };
  const letGo = async (type: string) => {
    tile(type).dispatchEvent(pointer("pointerup", 300, 40));
    await settle();
  };
  const preview = () => codespaceContainer.querySelector<HTMLElement>(".morphic-drop-preview");
  const lines = () => Array.from(codespaceContainer.querySelectorAll(".cm-content > *"), (row) => row.textContent);
  const script = () => engine.generateText("script");
  return { engine, toolboxContainer, codespaceContainer, editor, dragOver, letGo, preview, lines, script, tile };
}

describe("a tile dragged over a codespace", () => {
  test("shows its text on a line of its own, indented like the block it goes beside", async () => {
    const { editor, dragOver, preview, lines } = await setUp("loop {\n  say();\n}");

    await dragOver("say", { line: 2, lowerHalf: true });

    expect(preview()?.classList.contains("morphic-drop-preview-line")).toBe(true);
    // The line that marks the place is the upper edge of the text.
    expect(preview()?.classList.contains("morphic-drop-indicator-above")).toBe(true);
    expect(lines()).toEqual(["loop {", "  say();", "  say();", "}"]);
    // What is shown is no text of the program.
    expect(editor.editorView.state.doc.toString().trim()).toBe("loop {\n  say();\n}");
  });

  test("goes above the line of a block when the pointer is on its upper half", async () => {
    const { dragOver, lines } = await setUp("say();\nloop {\n  say();\n}");

    await dragOver("show", { line: 2 });

    expect(lines()).toEqual(["say();", "show([VALUE]);", "loop {", "  say();", "}"]);
  });

  test("goes below the last line of a stack when the pointer is below the code", async () => {
    const { engine, dragOver, lines } = await setUp("say();\nloop {\n  say();\n}");
    expect(engine.getWorkspace()!.getTopBlocks(false)).toHaveLength(1);

    await dragOver("show", { line: 4, belowLastLine: true });

    expect(lines()).toEqual(["say();", "loop {", "  say();", "}", "show([VALUE]);"]);
  });

  test("indents every line of a text of several lines", async () => {
    const { dragOver, preview } = await setUp("loop {\n  say();\n}");

    await dragOver("ask", { line: 2, lowerHalf: true });

    expect(preview()?.textContent).toBe("  ask(\n    why\n  );");
  });

  test("fills the empty line of a body", async () => {
    const { dragOver, preview, lines } = await setUp("loop {\n}");

    await dragOver("say", { line: 2 });

    expect(preview()?.classList.contains("morphic-drop-preview-fill")).toBe(true);
    // The text stands in the line, so the line carries the mark of the place.
    expect(preview()?.closest(".cm-line")?.classList.contains("morphic-drop-indicator-above")).toBe(true);
    expect(lines()).toEqual(["loop {", "  say();", "}"]);
  });

  test("takes the place of what a language writes for a body without blocks", async () => {
    const { editor, dragOver, lines } = await setUp("loop {\n}");
    const view = editor.editorView as unknown as { dispatch(change: unknown): void; state: { doc: { line(n: number): { to: number } } } };
    // As a language that writes `pass` there would have it.
    view.dispatch({ changes: { from: view.state.doc.line(2).to, insert: "pass" } });
    expect(lines()).toEqual(["loop {", "  pass", "}"]);

    await dragOver("say", { line: 2 });

    expect(lines()).toEqual(["loop {", "  say();", "}"]);
  });

  test("stands in the place of the value it would take", async () => {
    const { dragOver, preview, lines } = await setUp("show(5);");

    await dragOver("seven", { line: 1, char: 5 });

    expect(preview()?.classList.contains("morphic-drop-preview-value")).toBe(true);
    expect(document.querySelector(".morphic-drop-indicator-above, .morphic-drop-indicator-below")).toBeNull();
    expect(lines()).toEqual(["show(7);"]);
  });

  test("shows nothing where the block would not go", async () => {
    const { engine, dragOver, preview } = await setUp("loop {\n  say();\n}");
    const blocks = engine.getWorkspace()!.getAllBlocks(false).length;

    // A value is no line in a body.
    await dragOver("seven", { line: 2, lowerHalf: true });

    expect(preview()).toBeNull();
    expect(engine.getWorkspace()!.getAllBlocks(false)).toHaveLength(blocks);
  });

  test("is gone when the tile leaves, and when Escape ends the drag", async () => {
    const { toolboxContainer, dragOver, preview, tile } = await setUp("loop {\n  say();\n}");

    await dragOver("say", { line: 2, lowerHalf: true });
    document.elementFromPoint = () => toolboxContainer;
    tile("say").dispatchEvent(pointer("pointermove", 5, 5));
    await frame();
    expect(preview()).toBeNull();

    await dragOver("say", { line: 2, lowerHalf: true });
    expect(preview()).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(preview()).toBeNull();
  });
});

describe("a tile let go over a codespace", () => {
  test("goes where its text was shown, and the text shown is gone", async () => {
    const { dragOver, letGo, preview, script } = await setUp("loop {\n  say();\n}");

    await dragOver("show", { line: 2, lowerHalf: true });
    await letGo("show");

    expect(preview()).toBeNull();
    expect(script()).toBe("loop {\n  say();\n  show([VALUE]);\n}");
  });

  test("a text on lines of its own stays while the pointer is read: a line is where it is seen", async () => {
    const { editor, dragOver, preview } = await setUp("say();\nloop {\n  say();\n}");
    await dragOver("show", { line: 3, lowerHalf: true });
    expect(preview()).not.toBeNull();

    // Taken away for the reading, the lines after it would jump up under the pointer.
    const shownWhileRead: boolean[] = [];
    editor.getLineAtCoords = () => {
      shownWhileRead.push(preview() !== null);
      return 3;
    };
    document.querySelector('[data-block-type="show"]')!.dispatchEvent(pointer("pointermove", 301, 41));
    await frame();

    expect(shownWhileRead).toEqual([true]);
    expect(preview()).not.toBeNull();
  });

  test("keeps its place while the pointer is on the text shown", async () => {
    const { editor, dragOver, lines } = await setUp("say();\nloop {\n  say();\n}");
    await dragOver("show", { line: 1 });
    expect(lines()).toEqual(["show([VALUE]);", "say();", "loop {", "  say();", "}"]);

    // The text has pushed the code down: under the pointer is the text now, whatever line was there.
    editor.isOnDropPreview = () => true;
    await dragOver("show", { line: 4, lowerHalf: true });

    expect(lines()).toEqual(["show([VALUE]);", "say();", "loop {", "  say();", "}"]);
  });

  test("a text inside a line is taken away while the pointer is read", async () => {
    const { editor, dragOver, preview } = await setUp("show(5);");
    await dragOver("seven", { line: 1, char: 5 });
    expect(preview()?.classList.contains("morphic-drop-preview-value")).toBe(true);

    // It can be shorter than what it stands for: the pointer would be past the line's end.
    const shownWhileRead: boolean[] = [];
    editor.getLineAtCoords = () => {
      shownWhileRead.push(preview() !== null);
      return 1;
    };
    document.querySelector('[data-block-type="seven"]')!.dispatchEvent(pointer("pointermove", 301, 41));
    await frame();

    expect(shownWhileRead).toEqual([false]);
    expect(preview()).not.toBeNull();
  });

  test("the text beside the pointer is not shown as well while the text stands at its place", async () => {
    const { dragOver, tile } = await setUp("loop {\n  say();\n}");
    const beside = () => document.querySelector<HTMLElement>(".morphic-drag-text")!;

    await dragOver("say", { line: 2, lowerHalf: true });
    expect(beside().style.visibility).toBe("hidden");
    expect(tile("say").classList.contains("morphic-drag-no-place")).toBe(false);
  });

  test("where the block would not go, the text beside the pointer shows, and the tile says that the spot takes none", async () => {
    const { dragOver, letGo, preview, tile } = await setUp("loop {\n  say();\n}");
    const beside = () => document.querySelector<HTMLElement>(".morphic-drag-text")!;

    // A value is no line in a body.
    await dragOver("seven", { line: 2, lowerHalf: true });
    expect(preview()).toBeNull();
    expect(beside().style.visibility).toBe("");
    expect(tile("seven").classList.contains("morphic-drag-no-place")).toBe(true);
    // The codespace itself takes tiles.
    expect(document.querySelector(".morphic-drag-refused")).toBeNull();

    await letGo("seven");
    expect(tile("seven").classList.contains("morphic-drag-no-place")).toBe(false);
  });

  test("follows the pointer to another place", async () => {
    const { dragOver, letGo, script } = await setUp("say();\nloop {\n  say();\n}");

    await dragOver("show", { line: 3, lowerHalf: true });
    await dragOver("show", { line: 1 });
    await letGo("show");

    expect(script()).toBe("show([VALUE]);\nsay();\nloop {\n  say();\n}");
  });
});
