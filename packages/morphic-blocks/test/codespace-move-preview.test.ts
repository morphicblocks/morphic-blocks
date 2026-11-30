import { afterEach, describe, expect, test, vi } from "vitest";
import { MorphicBlocks } from "../src";
import { getActiveGripDragSourceId } from "../src/morphic/code-editor";
import type { MorphicBlocksFormat } from "../src/morphic/types";
import { settle } from "./settle";

/**
 * Code that is moved in a codespace behaves as a block that is dragged on a
 * workspace: its text leaves its place, in every codespace, follows the
 * pointer, and stands where it would go, with the line that marks the place.
 * Let go, it goes there. It stays in the codespace it is taken in.
 */

const format: MorphicBlocksFormat = {
  elementTypes: { script: "code", words: "code" },
  modes: [{ name: "tiles", elements: ["script"] }],
  blocks: [
    { identifier: "loop", elements: { script: "loop {\n  %1\n}", words: "LOOP\n  %1\nEND" }, inputSlots: { "1": { kind: "statement", name: "BODY" } }, shape: "statement" },
    { identifier: "say", elements: { script: "say();", words: "SAY" }, shape: "statement" },
    { identifier: "ask", elements: { script: "ask();", words: "ASK" }, shape: "statement" },
    { identifier: "show", elements: { script: "show(%1);", words: "SHOW %1" }, inputSlots: { "1": { kind: "value", name: "VALUE" } }, shape: "statement" },
    { identifier: "five", elements: { script: "5", words: "FIVE" }, output: "Number" },
    { identifier: "seven", elements: { script: "7", words: "SEVEN" }, output: "Number" },
  ],
};

const engines: MorphicBlocks[] = [];
const div = () => document.body.appendChild(document.createElement("div"));

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  document.body.innerHTML = "";
});

type Editor = Record<string, unknown> & { editorView: { state: { doc: { toString(): string } } }; metadata: Map<string, { startLine: number; startChar?: number }> };

/** Where the pointer is in the code; jsdom lays nothing out, so the test says it. */
interface Pointer {
  line: number;
  lowerHalf?: boolean;
  char?: number | null;
  belowLastLine?: boolean;
}

/** jsdom has no PointerEvent, so a mouse event carries the pointer fields. */
function pointer(type: string, x: number, y: number, buttons = type === "pointerup" ? 0 : 1): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons });
  Object.assign(event, { pointerId: 1, pointerType: "mouse", isPrimary: true });
  return event;
}

async function setUp(program: string) {
  const engine = new MorphicBlocks(format, {});
  engines.push(engine);
  const codespaceContainer = div();
  await engine.mount({ workspaceContainer: div(), toolboxContainer: div(), codespaceContainer });
  expect(engine.loadText(program, { element: "script" })).toMatchObject({ ok: true });
  // A second codespace, which writes the same program in other words.
  const otherContainer = div();
  await engine.addView({ kind: "codespace", container: otherContainer, element: "words" }).ready;
  await settle();
  const views = (engine as unknown as { views: Set<{ container: HTMLElement; editor?: Editor }> }).views;
  const editorOf = (container: HTMLElement) => [...views].find((view) => view.container === container)!.editor!;
  const editor = editorOf(codespaceContainer);
  const other = editorOf(otherContainer);
  // The codespaces write the program a moment after it changes.
  const written = () =>
    vi.waitFor(
      () => {
        expect(editor.editorView.state.doc.toString().trim()).toBe(engine.generateText("script"));
        expect(other.editorView.state.doc.toString().trim()).toBe(engine.generateText("words"));
      },
      { timeout: 3000 },
    );
  await written();
  const at = (where: Pointer, of: Editor = editor) =>
    Object.assign(of, {
      isBelowLastLine: () => where.belowLastLine === true,
      getLineAtCoords: () => where.line,
      charAtCoords: () => where.char ?? null,
      isInLowerHalfOfLine: () => where.lowerHalf === true,
    });
  const grips = () => Array.from(codespaceContainer.querySelectorAll<HTMLElement>(".morphic-grip-marker"));
  /** Press the grip of the block of a type and move it a little: the block's text leaves its place. */
  const take = (type: string) => {
    // Still over the line numbers: no place in the code yet.
    document.elementFromPoint = () => document.body;
    for (const grip of grips()) {
      grip.dispatchEvent(pointer("pointerdown", 10, 40));
      const blockId = getActiveGripDragSourceId();
      if (blockId && engine.getWorkspace()!.getBlockById(blockId)?.type === `morphic:${type}`) {
        window.dispatchEvent(pointer("pointermove", 30, 40));
        return { blockId, grip };
      }
      window.dispatchEvent(pointer("pointerup", 10, 40));
    }
    throw new Error(`no grip for ${type}`);
  };
  /** Move the pointer to a place in the code of a view. */
  const over = (where: Pointer, container: HTMLElement = codespaceContainer) => {
    at(where, editorOf(container));
    document.elementFromPoint = () => container;
    window.dispatchEvent(pointer("pointermove", 300, 40));
  };
  const letGo = () => window.dispatchEvent(pointer("pointerup", 300, 40));
  const rows = (container = codespaceContainer) => Array.from(container.querySelectorAll<HTMLElement>(".cm-content > *"));
  const lines = (container = codespaceContainer) => rows(container).filter((row) => !row.classList.contains("morphic-drag-source")).map((row) => row.textContent);
  const away = (container = codespaceContainer) => rows(container).filter((row) => row.classList.contains("morphic-drag-source")).map((row) => row.textContent);
  const preview = (container = codespaceContainer) => container.querySelector<HTMLElement>(".morphic-drop-preview");
  const held = () => document.querySelector<HTMLElement>(".morphic-drag-text");
  return { engine, codespaceContainer, otherContainer, editor, at, grips, take, over, letGo, lines, away, preview, held, written };
}

describe("code moved by its grip", () => {
  test("leaves its place in its codespace; another one shows the program as it is until the drop", async () => {
    const { engine, otherContainer, take, over, letGo, lines, away, written } = await setUp("say();\nloop {\n  ask();\n}");

    take("loop");

    expect(away()).toEqual(["loop {", "  ask();", "}"]);
    expect(lines()).toEqual(["say();"]);
    // As another workspace: it follows when the block is let go.
    expect(away(otherContainer)).toEqual([]);
    expect(lines(otherContainer)).toEqual(["SAY", "LOOP", "  ASK", "END"]);

    over({ line: 1 });
    letGo();
    await settle();
    await written();
    expect(engine.generateText("words")).toBe("LOOP\n  ASK\nEND\nSAY");
    expect(lines(otherContainer)).toEqual(["LOOP", "  ASK", "END", "SAY"]);
  });

  test("does not leave its place for a press that moves nowhere", async () => {
    const { grips, away, held } = await setUp("say();\nask();");

    grips()[0]!.dispatchEvent(pointer("pointerdown", 10, 40));
    window.dispatchEvent(pointer("pointermove", 11, 40));
    expect(away()).toEqual([]);
    expect(held()).toBeNull();

    window.dispatchEvent(pointer("pointerup", 11, 40));
    expect(away()).toEqual([]);
  });

  test("takes the line numbers and markers of its lines along", async () => {
    const { codespaceContainer, take } = await setUp("say();\nask();");
    const cells = () => codespaceContainer.querySelectorAll(".cm-gutterElement.morphic-drag-source").length;
    expect(cells()).toBe(0);

    take("say");

    expect(cells()).toBeGreaterThan(0);
  });

  test("follows the pointer as its text, as the codespace writes it", async () => {
    const { codespaceContainer, take, letGo, held } = await setUp("say();\nloop {\n  ask();\n}");

    take("loop");

    expect(held()?.textContent).toBe("loop {\n  ask();\n}");
    expect(held()!.style.visibility).toBe("");
    expect(held()!.classList.contains("morphic-drag-text-script")).toBe(true);
    // In a layer inside the codespace, so the codespace's styles reach it.
    expect(held()!.parentElement!.classList.contains("morphic-drag-layer")).toBe(true);
    expect(codespaceContainer.contains(held())).toBe(true);

    letGo();
    expect(held()).toBeNull();
    expect(codespaceContainer.querySelector(".morphic-drag-layer")).toBeNull();
  });

  test("stands where it would go, with the line that marks the place", async () => {
    const { editor, take, over, lines, preview } = await setUp("say();\nask();");
    take("say");

    over({ line: 2, lowerHalf: true });

    expect(lines()).toEqual(["ask();", "say();"]);
    expect(preview()!.classList.contains("morphic-drop-indicator-above")).toBe(true);
    // What is shown is no text of the program.
    expect(editor.editorView.state.doc.toString().trim()).toBe("say();\nask();");
  });

  test("is not shown beside the pointer as well while it stands at its place", async () => {
    const { take, over, preview, held } = await setUp("say();\nask();");
    const { grip } = take("say");

    over({ line: 2, lowerHalf: true });

    expect(preview()).not.toBeNull();
    expect(held()!.style.visibility).toBe("hidden");
    expect(grip.classList.contains("morphic-drag-no-place")).toBe(false);
  });

  test("is indented as its new place is", async () => {
    const { take, over, preview } = await setUp("say();\nloop {\n  ask();\n}");
    take("say");

    over({ line: 3, lowerHalf: true });

    expect(preview()?.textContent).toBe("  say();");
  });

  test("stays in its codespace: another view shows no place, says that it takes none, and takes none", async () => {
    const { engine, codespaceContainer, otherContainer, take, over, letGo, away, preview } = await setUp("say();\nask();");
    const { grip } = take("say");
    over({ line: 2, lowerHalf: true });
    expect(preview()).not.toBeNull();

    over({ line: 2, lowerHalf: true }, otherContainer);

    expect(preview()).toBeNull();
    expect(preview(otherContainer)).toBeNull();
    expect(otherContainer.classList.contains("morphic-drag-refused")).toBe(true);
    // The grip holds the pointer, so the cursor is the grip's.
    expect(grip.classList.contains("morphic-drag-refused")).toBe(true);
    // That view shows the program as it is.
    expect(away(otherContainer)).toEqual([]);

    // Back over its own codespace, nothing is refused.
    over({ line: 2, lowerHalf: true });
    expect(document.querySelector(".morphic-drag-refused")).toBeNull();
    expect(preview()).not.toBeNull();

    over({ line: 2, lowerHalf: true }, otherContainer);
    letGo();
    await settle();
    expect(engine.generateText("script")).toBe("say();\nask();");
    expect(document.querySelector(".morphic-drag-refused")).toBeNull();
    expect(away()).toEqual([]);
    expect(codespaceContainer.querySelector(".morphic-drop-preview")).toBeNull();
  });

  test("shows nothing where it would not go", async () => {
    const { take, over, preview } = await setUp("show(5);\nsay();");
    take("say");

    // A line is no value: not in the place of the 5.
    over({ line: 1, char: 5 });

    expect(preview()).toBeNull();
  });

  test("where it would not go, its text is back beside the pointer, and the grip says that the spot takes none", async () => {
    const { codespaceContainer, take, over, letGo, held } = await setUp("show(5);\nsay();");
    const { grip } = take("say");
    over({ line: 1, lowerHalf: true });
    expect(held()!.style.visibility).toBe("hidden");

    over({ line: 1, char: 5 });

    expect(held()!.style.visibility).toBe("");
    expect(grip.classList.contains("morphic-drag-no-place")).toBe(true);
    // The codespace itself takes the block: it is not the view that refuses.
    expect(codespaceContainer.classList.contains("morphic-drag-refused")).toBe(false);
    expect(grip.classList.contains("morphic-drag-refused")).toBe(false);

    letGo();
    expect(grip.classList.contains("morphic-drag-no-place")).toBe(false);
  });

  test("let go, goes where its text was shown", async () => {
    const { engine, take, over, letGo, away, preview, written } = await setUp("say();\nask();\nloop {\n}");
    take("say");

    // The empty line of the loop's body: the text stands in it, and the line is marked.
    over({ line: 4 });
    expect(preview()?.textContent).toBe("say();");
    expect(preview()!.closest(".cm-line")!.classList.contains("morphic-drop-indicator-above")).toBe(true);
    letGo();
    await settle();
    await written();

    expect(engine.generateText("script")).toBe("ask();\nloop {\n  say();\n}");
    expect(preview()).toBeNull();
    expect(away()).toEqual([]);
  });

  test("moves alone when it is the first of its stack: the blocks after it stay", async () => {
    const { engine, take, over, letGo, written } = await setUp("say();\nask();\nshow(5);");
    expect(engine.getWorkspace()!.getTopBlocks(false)).toHaveLength(1);
    take("say");

    over({ line: 3, lowerHalf: true });
    letGo();
    await settle();
    await written();

    expect(engine.generateText("script")).toBe("ask();\nshow(5);\nsay();");
  });

  test("is back in its place after Escape, and nothing has moved", async () => {
    const { engine, take, over, lines, away, preview, held } = await setUp("say();\nask();");
    take("say");
    over({ line: 2, lowerHalf: true });
    expect(preview()).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(preview()).toBeNull();
    expect(held()).toBeNull();
    expect(away()).toEqual([]);
    expect(lines()).toEqual(["say();", "ask();"]);
    expect(engine.generateText("script")).toBe("say();\nask();");
  });

  test("is back in its place with the first move that nothing presses", async () => {
    const { take, away, held } = await setUp("say();\nask();");
    take("say");
    expect(away()).toEqual(["say();"]);

    // Let go where the page was not told: the next move says so.
    window.dispatchEvent(pointer("pointermove", 300, 40, 0));

    expect(away()).toEqual([]);
    expect(held()).toBeNull();
  });

  test("ends where the next move starts", async () => {
    const { grips, take, away, held } = await setUp("say();\nask();");
    take("say");
    expect(away()).toEqual(["say();"]);

    grips()[1]!.dispatchEvent(pointer("pointerdown", 10, 60));

    expect(away()).toEqual([]);
    expect(held()).toBeNull();
  });
});

describe("a value moved with the right mouse button", () => {
  test("fades where it was and stands where it would go, and goes there", async () => {
    const { engine, codespaceContainer, editor, at, preview, written } = await setUp("show(5);\nshow(7);");
    const text = () => editor.editorView.state.doc.toString();
    document.elementFromPoint = () => codespaceContainer;

    // Pressed on the 5, moved to the 7.
    at({ line: 1, char: text().indexOf("5") });
    codespaceContainer.querySelector(".cm-content")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: 100, clientY: 40 }));
    at({ line: 2, char: text().indexOf("7") });
    window.dispatchEvent(pointer("pointermove", 200, 40, 2));

    expect(codespaceContainer.querySelector(".morphic-drag-source-value")?.textContent).toBe("5");
    expect(preview()?.classList.contains("morphic-drop-preview-value")).toBe(true);
    expect(preview()?.textContent).toBe("5");

    window.dispatchEvent(pointer("pointerup", 200, 40));
    await settle();
    await written();

    expect(engine.generateText("script")).toContain("show(5);");
    expect(engine.generateText("script").match(/show\(5\);/g)).toHaveLength(1);
    expect(codespaceContainer.querySelector(".morphic-drag-source-value")).toBeNull();
    expect(preview()).toBeNull();
  });
});
