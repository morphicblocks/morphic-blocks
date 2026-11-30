import type * as Blockly from "blockly";
import { ensureCodeDragStyles, ensureRejectedValueStyles } from "./styles";
import { buildHighlightExtensions } from "./syntax-highlight";
import type {
  MorphicCodeEditorOptions,
  MorphicCodeEditorTheme,
  MorphicCodeGenerationResult,
  MorphicCodeMetadata,
  MorphicHighlightDefinition,
  MorphicPlaceholderRange,
  MorphicRepeatRange,
} from "./types";

// Re-export the type so MorphicBlocks.ts doesn't need to import CodeMirror types.
type EditorView = import("@codemirror/view").EditorView;
type Extension = import("@codemirror/state").Extension;
type StateEffect<T = unknown> = import("@codemirror/state").StateEffect<T>;
type StateEffectType<T> = import("@codemirror/state").StateEffectType<T>;

/** A single span of 1-based lines. */
export interface LineSpan { fromLine: number; toLine: number }

/** One or more line spans to highlight, or `null` to clear. */
export type HighlightRange = LineSpan | LineSpan[] | null;

/** Drop-indicator position relative to a line. */
export interface DropIndicator { line: number; position: "above" | "below" }

/**
 * Where the text of a block that is dragged in is shown, as it would stand
 * after the drop: on a line of its own above or below a line, indented like
 * `indentLine` (the first line of the block it goes beside); on the empty
 * line of a body, which holds the body's indentation; or in a value's place.
 */
export type DropPreviewPlace =
  | { kind: "line"; line: number; position: "above" | "below"; indentLine?: number }
  | { kind: "fill"; line: number }
  | { kind: "value"; from: number; to: number };

/**
 * The place code is dragged away from: the lines of a block that has lines of
 * its own (1-based, inclusive), or the characters of a value inside a line.
 */
export type DragSource = { lines: { from: number; to: number } } | { range: { from: number; to: number } };

/**
 * The block that is moved in a codespace right now. Read while a place for
 * it is looked up, so the block itself is no place to go (a drop on its own
 * line would else change nothing).
 */
let activeGripDragSourceId: string | undefined;

/** Numbers the lists of choices of value editors, so their ids stay unique on the page. */
let valueListCount = 0;

/**
 * The lines a selection covers, or `null` when nothing is selected. A
 * selection ending at the start of a line leaves that line out.
 */
function selectedLines(state: import("@codemirror/state").EditorState): { first: number; last: number } | null {
  const { from, to, empty } = state.selection.main;
  if (empty) return null;
  const first = state.doc.lineAt(from).number;
  const end = state.doc.lineAt(to);
  const last = end.from === to && end.number > first ? end.number - 1 : end.number;
  return { first, last };
}

export function getActiveGripDragSourceId(): string | undefined {
  return activeGripDragSourceId;
}
/** Say which block is moved, or that none is any more. */
export function setActiveGripDragSourceId(id: string | undefined): void {
  activeGripDragSourceId = id;
}

const DEFAULT_FONT = { fontSize: "14px", fontFamily: "monospace", lineHeight: 1.5 };

const DEFAULT_THEME: Required<Omit<MorphicCodeEditorTheme, "codemirror">> = {
  ...DEFAULT_FONT,
  background: "#1e1e1e",
  foreground: "#d4d4d4",
  gutterBackground: "#1e1e1e",
  gutterForeground: "#858585",
  selectionBackground: "#264f78",
  dropIndicator: "#5a86bc",
};

/**
 * CodeMirror measures its lines only on its own updates. CSS that changes
 * their height from outside (a gap between groups, a font size) would leave
 * the line numbers and gutter markers behind, so the rendered lines are
 * watched and measured again when one changes size.
 */
function buildLineResizeExtensions(cmView: typeof import("@codemirror/view")): Extension[] {
  if (typeof ResizeObserver === "undefined") return [];
  return [
    cmView.ViewPlugin.fromClass(
      class {
        private readonly observer: ResizeObserver;
        private readonly watched = new Set<Element>();
        constructor(private readonly view: import("@codemirror/view").EditorView) {
          this.observer = new ResizeObserver(() => {
            // A plain measure skips line heights unless CodeMirror changed its
            // own content; this flag (not public API) asks for them too.
            const state = (this.view as unknown as { viewState?: { mustMeasureContent?: boolean } }).viewState;
            if (state) state.mustMeasureContent = true;
            this.view.requestMeasure();
          });
          queueMicrotask(() => this.watch());
        }
        update() {
          // Called before CodeMirror redraws its lines; watch them once drawn.
          queueMicrotask(() => this.watch());
        }
        destroy() {
          this.destroyed = true;
          this.observer.disconnect();
        }
        private destroyed = false;
        private watch() {
          if (this.destroyed) return;
          const lines = new Set(Array.from(this.view.contentDOM.children));
          for (const line of this.watched) {
            if (!lines.has(line)) {
              this.observer.unobserve(line);
              this.watched.delete(line);
            }
          }
          for (const line of lines) {
            if (!this.watched.has(line)) {
              // The border box, so padding and borders count too.
              this.observer.observe(line, { box: "border-box" });
              this.watched.add(line);
            }
          }
        }
      },
    ),
  ];
}

const mix = (color: string, pct: number) =>
  `color-mix(in srgb, ${color} ${pct}%, transparent)`;

/**
 * Inject the framework-shipped code-editor CSS once per document. Mirrors
 * `MorphicStyleManager.ensureToolbarStyles()`: the stylesheet lives at
 * `code-editor.css` and is imported as a string via Vite's `?inline` query so
 * consumers don't need a separate CSS import. Holds only theme-independent
 * rules; theme-colour-derived styles stay in `buildThemeExtension()`.
 */
let codeEditorStylesLoaded = false;
async function ensureCodeEditorStyles(): Promise<void> {
  if (codeEditorStylesLoaded) return;
  codeEditorStylesLoaded = true;
  const mod = await import("./code-editor.css?inline");
  const css = (mod as { default: string }).default;
  const styleEl = document.createElement("style");
  styleEl.dataset.morphicSource = "code-editor";
  styleEl.textContent = css;
  document.head.appendChild(styleEl);
}

const SYNC_DEBOUNCE_MS = 150;

/** Blockly event types that can change generated code. */
const CODE_AFFECTING_EVENTS = new Set([
  "create",           // block created
  "delete",           // block deleted
  "move",             // block moved / connected / disconnected
  "change",           // field value changed
]);

function isCodeAffectingEvent(event: Blockly.Events.Abstract): boolean {
  return CODE_AFFECTING_EVENTS.has(event.type);
}

/**
 * Dynamically imports CodeMirror. JavaScript language support is loaded only
 * for the code editor, which shows the generated JavaScript; codespace and
 * preview show the developer's own languages. Throws a helpful error when a
 * package is missing.
 */
async function loadCodeMirror(javascript: boolean) {
  let view: typeof import("@codemirror/view");
  let state: typeof import("@codemirror/state");
  try {
    [view, state] = await Promise.all([import("@codemirror/view"), import("@codemirror/state")]);
  } catch {
    throw new Error(
      "CodeMirror is required for the codespace, preview and code editor. Install it:\n" +
        "  npm install @codemirror/view @codemirror/state",
    );
  }
  if (!javascript) return { view, state, langJs: undefined };
  try {
    return { view, state, langJs: await import("@codemirror/lang-javascript") };
  } catch {
    throw new Error(
      "The code editor also needs JavaScript language support. Install it:\n" +
        "  npm install @codemirror/lang-javascript",
    );
  }
}

function buildThemeExtension(
  cmView: typeof import("@codemirror/view"),
  theme: MorphicCodeEditorTheme,
): Extension {
  // With a CodeMirror theme, the colours the app leaves out are the theme's.
  const t: MorphicCodeEditorTheme = { ...(theme.codemirror ? DEFAULT_FONT : DEFAULT_THEME), ...theme };
  const foreground = t.foreground ?? "currentColor";
  const own = cmView.EditorView.theme({
    "&": {
      fontSize: t.fontSize ?? null,
      fontFamily: t.fontFamily ?? null,
      // A colour left to the CodeMirror theme is not written (null).
      backgroundColor: t.background ?? null,
      color: t.foreground ?? null,
      // The line that marks where dragged code would go takes its colour from here.
      "--morphic-drop-indicator": t.dropIndicator ?? null,
    },
    // CodeMirror's own theme sets monospace on the scroller, which the text
    // would inherit instead of the font set on the editor above.
    ".cm-scroller": {
      fontFamily: t.fontFamily ?? null,
    },
    ".cm-content": {
      lineHeight: String(t.lineHeight),
    },
    ".cm-gutters": {
      backgroundColor: t.gutterBackground ?? null,
      color: t.gutterForeground ?? null,
      ...(theme.codemirror ? {} : { border: "none" }),
    },
    ...(t.selectionBackground
      ? {
          "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
            backgroundColor: `${t.selectionBackground} !important`,
          },
        }
      : {}),
    // Note: theme-independent placeholder-marker styling (border-radius,
    // padding, italic/opacity) lives in code-editor.css, injected once by
    // ensureCodeEditorStyles(). Only theme-colour-derived rules remain here.
    ".morphic-delete-marker": {
      color: mix(foreground, 70),
      backgroundColor: mix(foreground, 12),
    },
    ".morphic-delete-marker:hover": {
      color: foreground,
      backgroundColor: mix(foreground, 22),
    },
    ".morphic-grip-marker": {
      color: mix(foreground, 75),
    },
    ".morphic-grip-marker:hover": {
      color: foreground,
    },
    // The buttons of a repeating slot wait until their line is pointed at or selected.
    ".morphic-repeat-buttons": {
      display: "none",
      gap: "2px",
      margin: "0 2px",
      verticalAlign: "middle",
    },
    ".cm-line:hover .morphic-repeat-buttons, .cm-line.morphic-highlight .morphic-repeat-buttons": {
      display: "inline-flex",
    },
    ".morphic-repeat-button": {
      width: "16px",
      height: "16px",
      padding: "0",
      border: "none",
      borderRadius: "50%",
      font: "inherit",
      fontSize: "12px",
      lineHeight: "16px",
      cursor: "pointer",
      color: mix(foreground, 70),
      backgroundColor: mix(foreground, 12),
    },
    ".morphic-repeat-button:hover": {
      color: foreground,
      backgroundColor: mix(foreground, 22),
    },
  });
  // Earlier extensions take precedence, so colours the app sets win.
  return theme.codemirror ? [own, theme.codemirror as Extension] : own;
}

export class MorphicCodeEditor {
  private editorView?: EditorView;
  private container: HTMLElement;
  private options: MorphicCodeEditorOptions;
  private workspace: Blockly.WorkspaceSvg;
  private generateWithMetadata: () => MorphicCodeGenerationResult;

  private visible = true;
  private syncTimer?: ReturnType<typeof setTimeout>;
  private changeListener?: (event: Blockly.Events.Abstract) => void;
  private lastCode = "";

  /** Latest metadata from the most recent code generation. */
  public metadata: MorphicCodeGenerationResult["metadata"] = new Map();

  /**
   * Latest placeholder ranges. Sorted by `start` ascending. Used to suppress
   * block-line highlighting when the cursor lands inside a value-slot range
   * (a placeholder is its own selectable target).
   */
  private placeholders: MorphicPlaceholderRange[] = [];

  /** Read-only view of the latest placeholder ranges. */
  public getPlaceholders(): readonly MorphicPlaceholderRange[] {
    return this.placeholders;
  }

  /**
   * Find the placeholder that covers `pos`. End is inclusive so a click that
   * lands just past a single-digit marker still resolves; when ranges nest
   * (e.g. "0 < 0" outer with two inner "0" markers) the narrowest match wins
   * so clicks resolve to the editable inner range. Returns `null` when the
   * editor has placeholder markers disabled (e.g. the preview editor) so
   * clicks fall through to the block-line selection path instead.
   */
  private findPlaceholderAtPos(pos: number): MorphicPlaceholderRange | null {
    if (this.options.showPlaceholderMarkers === false) return null;
    let best: MorphicPlaceholderRange | null = null;
    let bestSize = Infinity;
    for (const p of this.placeholders) {
      if (p.start > pos) break;
      if (pos >= p.start && pos <= p.end) {
        const size = p.end - p.start;
        if (size < bestSize) {
          bestSize = size;
          best = p;
        }
      }
    }
    return best;
  }

  /** DOM root of the active inline placeholder editor (input/select), if open. */
  private placeholderEditorEl?: HTMLElement;
  private placeholderEditorList?: HTMLElement;
  private placeholderEditorScrollHandler?: () => void;
  private placeholderEditorOutsideHandler?: (e: MouseEvent) => void;

  private closePlaceholderEditor(): void {
    // Clear state references BEFORE calling .remove(): removal of a focused
    // element synchronously fires a blur event, whose handler re-enters this
    // method. Without the early bailout, the second call tries to remove an
    // element that's already detached and throws NotFoundError — which then
    // leaves the editor in a stuck state where new placeholders can't open.
    const el = this.placeholderEditorEl;
    if (!el) return;
    this.placeholderEditorEl = undefined;
    if (this.placeholderEditorScrollHandler && this.editorView) {
      this.editorView.scrollDOM.removeEventListener("scroll", this.placeholderEditorScrollHandler);
      this.placeholderEditorScrollHandler = undefined;
    }
    if (this.placeholderEditorOutsideHandler) {
      document.removeEventListener("mousedown", this.placeholderEditorOutsideHandler);
      this.placeholderEditorOutsideHandler = undefined;
    }
    this.placeholderEditorList?.remove();
    this.placeholderEditorList = undefined;
    if (el.parentNode) el.parentNode.removeChild(el);
  }

  /**
   * Open an inline editor (input/select) over the placeholder range and call
   * `onPlaceholderApply` when the user commits. Read-only CodeMirror stays
   * read-only; this overlay is a separate DOM element positioned via
   * `coordsAtPos`. Closed on Enter/blur (apply), Escape (cancel), or doc
   * change / scroll.
   *
   * A whole value (a number, a name) and an empty slot are typed as text:
   * any value the view's language writes, `x + 1` as well as `42`. A value
   * that is not taken stays in the input, marked with
   * `morphic-value-rejected`, until it is changed or Escape closes it.
   *
   * An emptied input follows the blocks: Enter leaves a text empty, makes a
   * number 0, and leaves a name as it was. Taking the value away is a second
   * step, Backspace in the already empty input.
   */
  private openPlaceholderEditor(range: MorphicPlaceholderRange): void {
    if (!this.editorView) return;
    const edit = range.edit;
    const emptySlot = edit ? undefined : range.emptySlot;
    const onApply = this.options.onPlaceholderApply;
    const onValue = this.options.onValueApply;
    if (edit ? !onApply : !emptySlot || !onValue) return;
    // A text is edited as the text it holds, not as a value.
    const typed = !edit || (edit.value === true && edit.fieldType !== "text");

    this.closePlaceholderEditor();

    const view = this.editorView;
    const startCoords = view.coordsAtPos(range.start);
    const endCoords = view.coordsAtPos(range.end);
    if (!startCoords || !endCoords) return;
    const scrollerRect = view.scrollDOM.getBoundingClientRect();

    const currentText = view.state.doc.sliceString(range.start, range.end);

    let inputEl: HTMLInputElement | HTMLSelectElement;
    if (typed) {
      const input = document.createElement("input");
      input.type = "text";
      input.spellcheck = false;
      input.autocapitalize = "off";
      // An empty slot shows what it is waiting for; a value is there to be changed.
      if (edit) input.value = currentText;
      else input.placeholder = currentText;
      if (edit?.options?.length) {
        // The choices the value has (the declared names) stay one pick away.
        const list = document.createElement("datalist");
        list.id = `morphic-value-choices-${++valueListCount}`;
        for (const [label] of edit.options) list.appendChild(document.createElement("option")).value = label;
        input.setAttribute("list", list.id);
        this.placeholderEditorList = list;
      }
      inputEl = input;
    } else if (edit!.fieldType === "dropdown") {
      const select = document.createElement("select");
      for (const [label, value] of edit!.options ?? []) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        select.appendChild(opt);
      }
      inputEl = select;
    } else {
      const input = document.createElement("input");
      input.type = edit!.fieldType === "number" ? "number" : "text";
      // A text is edited as the field holds it: between quote marks the view shows it with backslashes.
      const held = this.workspace.getBlockById(edit!.blockId)?.getField(edit!.fieldName)?.getValue();
      input.value = edit!.fieldType === "text" && typeof held === "string" ? held : currentText;
      inputEl = input;
    }

    const computed = getComputedStyle(view.contentDOM);
    // Inherit the editor's own background so the input matches the active
    // theme. The CodeMirror theme's `&` selector targets `view.dom` (the
    // editor root), so that's where the opaque background lives; walk up
    // from contentDOM if needed in case the theme set it elsewhere.
    const editorBg = (() => {
      let el: HTMLElement | null = view.dom;
      while (el) {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return bg;
        el = el.parentElement;
      }
      return "#fff";
    })();
    Object.assign(inputEl.style, {
      position: "absolute",
      left: `${startCoords.left - scrollerRect.left + view.scrollDOM.scrollLeft}px`,
      top: `${startCoords.top - scrollerRect.top + view.scrollDOM.scrollTop}px`,
      minWidth: `${Math.max(40, endCoords.right - startCoords.left + 8)}px`,
      height: `${startCoords.bottom - startCoords.top}px`,
      font: computed.font,
      lineHeight: computed.lineHeight,
      padding: "0 2px",
      margin: "0",
      border: `1px solid ${computed.color}`,
      borderRadius: "2px",
      background: editorBg,
      color: computed.color,
      boxSizing: "border-box",
      zIndex: "20",
    });

    // A text input is as wide as what it holds (the browser's default is about 20 characters), and
    // grows while typing; a list of choices adds room for the browser's arrow.
    if (inputEl instanceof HTMLInputElement) {
      const input = inputEl;
      const arrow = input.hasAttribute("list") ? 20 : 0;
      const fit = (): void => {
        const chars = Math.max(input.value.length, input.placeholder.length, 1) + 1;
        input.style.width = `calc(${chars}ch + ${6 + arrow}px)`;
      };
      fit();
      input.addEventListener("input", fit);
    }

    view.scrollDOM.appendChild(inputEl);
    if (this.placeholderEditorList) view.scrollDOM.appendChild(this.placeholderEditorList);
    this.placeholderEditorEl = inputEl;

    // A value that was refused is said once; the text stays as it is.
    let refused: string | undefined;
    let applying = false;
    let removing = false;
    const apply = (): void => {
      // Taking the value away redraws the text, which closes this editor and asks.
      if (removing) return;
      const newValue = inputEl.value;
      if (!typed) {
        this.closePlaceholderEditor();
        onApply!(edit!, newValue);
        return;
      }
      // Taking the value redraws the text, which closes this editor and asks again.
      if (applying || newValue === refused) return;
      // Nothing typed, or nothing changed: there is nothing to read. A number
      // left empty is 0, as in a number field on a block.
      if (newValue.trim() === "" || (edit && newValue === currentText)) {
        this.closePlaceholderEditor();
        if (edit?.fieldType === "number" && newValue.trim() === "") onApply!(edit, "0");
        return;
      }
      applying = true;
      const taken = edit ? onApply!(edit, newValue) : onValue!(emptySlot!, newValue);
      applying = false;
      if (taken === false) {
        refused = newValue;
        ensureRejectedValueStyles();
        inputEl.classList.add("morphic-value-rejected");
        inputEl.setAttribute("aria-invalid", "true");
        return;
      }
      this.closePlaceholderEditor();
    };
    inputEl.addEventListener("input", () => {
      refused = undefined;
      inputEl.classList.remove("morphic-value-rejected");
      inputEl.removeAttribute("aria-invalid");
    });
    const cancel = (): void => {
      this.closePlaceholderEditor();
    };

    inputEl.addEventListener("keydown", (e) => {
      const key = (e as KeyboardEvent).key;
      if (key === "Enter") { e.preventDefault(); apply(); }
      else if (key === "Escape") { e.preventDefault(); cancel(); }
      else if (key === "Backspace" && inputEl.value === "" && edit?.value && this.options.onValueRemove) {
        // The input was empty already: this takes the value itself away.
        e.preventDefault();
        removing = true;
        const removed = this.options.onValueRemove(edit);
        removing = false;
        if (removed !== false) this.closePlaceholderEditor();
      }
    });
    // Don't let clicks on the input bubble into CodeMirror's pointer handling
    // — otherwise CodeMirror would try to position its cursor in the doc and
    // could steal focus before the input commits. `click` is stopped too: it
    // would otherwise reach the scrollDOM click listener, which reopens the
    // editor (close+open) and kills a just-opened native <select> popup.
    inputEl.addEventListener("mousedown", (e) => e.stopPropagation());
    inputEl.addEventListener("click", (e) => e.stopPropagation());
    if (inputEl instanceof HTMLSelectElement) {
      // A <select> commits on `change`, NOT on blur: opening its native popup
      // fires a blur on the select on some platforms, which would apply-and-
      // close the editor the instant it opened. Dismissal without a change is
      // handled by the outside-pointer listener below.
      inputEl.addEventListener("change", () => apply());
      // The codespace renders the dropdown's display label (e.g. "=="), but
      // <option> values carry the stored key (e.g. "EQ"). Pre-select using
      // the field's actual stored value so the current option is highlighted.
      const block = this.workspace.getBlockById(edit!.blockId);
      const field = block?.getField(edit!.fieldName);
      const currentValue = field?.getValue();
      if (currentValue != null) {
        (inputEl as HTMLSelectElement).value = String(currentValue);
      }
      // Clicking anywhere outside the open dropdown cancels it (e.g. the user
      // reopened it and picked the same value, so no `change` fires). Register
      // on the next frame so the click that opened the editor doesn't trip it.
      requestAnimationFrame(() => {
        this.placeholderEditorOutsideHandler = (e: MouseEvent) => {
          if (e.target instanceof Node && !inputEl.contains(e.target)) cancel();
        };
        document.addEventListener("mousedown", this.placeholderEditorOutsideHandler);
      });
    } else {
      // Text/number inputs commit on blur (and Enter).
      inputEl.addEventListener("blur", () => apply());
    }

    // Close on editor scroll — repositioning is more work than re-opening.
    this.placeholderEditorScrollHandler = () => this.closePlaceholderEditor();
    view.scrollDOM.addEventListener("scroll", this.placeholderEditorScrollHandler);

    // Defer focus to the next paint frame — `setTimeout(0)` runs before
    // CodeMirror has finished its own pointer/focus handling on the click
    // that opened us, so focus would land on the editor instead of the input
    // (especially noticeable right after a drag-in, when Blockly's drag
    // sequence is still settling). One requestAnimationFrame is enough.
    // Without `preventScroll`, focusing an input near the edge of a narrow
    // view scrolls it, and the scroll handler above closes the editor again.
    requestAnimationFrame(() => {
      inputEl.focus({ preventScroll: true });
      if (inputEl instanceof HTMLInputElement) inputEl.select();
    });
  }

  /** Called when the user's cursor line changes in the editor. */
  public onCursorLine?: (line: number) => void;

  /**
   * Called when the user clicks in the empty area below the last rendered
   * line. CodeMirror snaps the cursor to end-of-doc on such clicks, which
   * isn't enough to detect "user wants to deselect" — the cursor often lands
   * on a line that's still inside the currently selected block's range.
   */
  public onEmptyClick?: () => void;

  // Cached CodeMirror modules (loaded once on first mount).
  private cm?: Awaited<ReturnType<typeof loadCodeMirror>>;
  private themeCompartment?: import("@codemirror/state").Compartment;
  private syntaxHighlightCompartment?: import("@codemirror/state").Compartment;
  private highlightEffect?: StateEffect<HighlightRange>;
  /** The host's highlight colour; without one, the theme's selection colour is used. */
  private themeSelection = DEFAULT_THEME.selectionBackground;
  /** The lines highlighted now, drawn again when the colour changes. */
  private activeHighlight?: LineSpan | LineSpan[];
  private metadataEffect?: StateEffectType<MorphicCodeMetadata>;
  private placeholderEffect?: StateEffectType<MorphicPlaceholderRange[]>;
  private repeatEffect?: StateEffectType<MorphicRepeatRange[]>;
  private dropIndicatorEffect?: StateEffectType<DropIndicator | null>;
  private dropPreviewEffect?: StateEffectType<{ text: string; place: DropPreviewPlace } | null>;
  private dragSourceEffect?: StateEffectType<DragSource | null>;
  private valueSlotHighlightEffect?: StateEffectType<{ from: number; to: number } | null>;
  private hoverHighlightEffect?: StateEffectType<{ from: number; to: number } | null>;
  /** Hands the code view the line ranges of the groups of blocks. */
  private groupsEffect?: StateEffectType<{ startLine: number; endLine: number }[]>;
  private editableHoverHighlightEffect?: StateEffectType<{ from: number; to: number } | null>;
  private emptyClickListener?: (e: MouseEvent) => void;
  // Set by dispose(); a mount still waiting for CodeMirror then stops.
  private disposed = false;

  constructor(
    container: HTMLElement,
    workspace: Blockly.WorkspaceSvg,
    generateWithMetadata: () => MorphicCodeGenerationResult,
    options: MorphicCodeEditorOptions = {},
    /** Use JavaScript language support; only the code editor does. */
    private readonly javascript = false,
  ) {
    this.container = container;
    this.workspace = workspace;
    this.generateWithMetadata = generateWithMetadata;
    this.options = options;
  }

  async mount(): Promise<void> {
    void ensureCodeEditorStyles();
    ensureCodeDragStyles();
    this.cm = await loadCodeMirror(this.javascript);
    if (this.disposed) return;
    const { view: cmView, state: cmState, langJs } = this.cm;

    this.themeCompartment = new cmState.Compartment();
    this.syntaxHighlightCompartment = new cmState.Compartment();

    const themeExt = buildThemeExtension(cmView, this.options.theme ?? {});
    this.themeSelection = this.options.theme?.selectionBackground ?? DEFAULT_THEME.selectionBackground;
    const initialHighlightExt = buildHighlightExtensions(
      cmView,
      cmState,
      this.options.highlightRules,
    );

    // Shared effects — dispatched together in syncNow. Declared up front so
    // both fields below can close over the same handles.
    const metadataEffect = cmState.StateEffect.define<MorphicCodeMetadata>();
    this.metadataEffect = metadataEffect;
    const placeholderEffect = cmState.StateEffect.define<MorphicPlaceholderRange[]>();
    this.placeholderEffect = placeholderEffect;
    const repeatEffect = cmState.StateEffect.define<MorphicRepeatRange[]>();
    this.repeatEffect = repeatEffect;

    // ── Repeating slot buttons ──
    // A minus and a plus after the last entry of each repeating slot. They
    // are widgets, not text, so copied code stays code.
    const onRepeat = this.options.onRepeat;
    class RepeatButtons extends cmView.WidgetType {
      constructor(readonly range: MorphicRepeatRange) {
        super();
      }
      override eq(other: RepeatButtons): boolean {
        return (
          other.range.blockId === this.range.blockId &&
          other.range.slotName === this.range.slotName &&
          other.range.count === this.range.count
        );
      }
      override toDOM(): HTMLElement {
        const wrap = document.createElement("span");
        wrap.className = "morphic-repeat-buttons";
        const { blockId, slotName, count } = this.range;
        const button = (action: "add" | "remove", sign: string, delta: number) => {
          const el = document.createElement("button");
          el.type = "button";
          el.className = `morphic-repeat-button morphic-repeat-${action}`;
          el.textContent = sign;
          // Keep the editor's cursor and selection where they are.
          el.addEventListener("mousedown", (event) => event.preventDefault());
          el.addEventListener("click", (event) => {
            event.stopPropagation();
            onRepeat?.(blockId, slotName, delta);
          });
          wrap.appendChild(el);
        };
        if (count > 0) button("remove", "−", -1);
        button("add", "+", 1);
        return wrap;
      }
      override ignoreEvent(): boolean {
        return true;
      }
    }
    const repeatField = cmState.StateField.define<import("@codemirror/view").DecorationSet>({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(repeatEffect)) {
            const docLen = tr.state.doc.length;
            return cmView.Decoration.set(
              effect.value
                .filter((range) => range.at <= docLen)
                .sort((a, b) => a.at - b.at)
                .map((range) => cmView.Decoration.widget({ widget: new RepeatButtons(range), side: 1 }).range(range.at)),
            );
          }
        }
        return tr.changes.empty ? decorations : cmView.Decoration.none;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    // ── Placeholder marker state field ──
    // Codespace overlays an always-on underline on every value position.
    // Ranges with kind: "default" get an additional dim-italic style; "set"
    // ranges (placeholder or user-attached real block) keep normal style.
    const placeholderField = cmState.StateField.define<import("@codemirror/view").DecorationSet>({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(placeholderEffect)) {
            const ranges = effect.value;
            if (!ranges || ranges.length === 0) return cmView.Decoration.none;
            const docLen = tr.state.doc.length;
            const sorted = [...ranges]
              .filter((r) => r.start < r.end && r.end <= docLen)
              .sort((a, b) => a.start - b.start || a.end - b.end);
            const builder = new cmState.RangeSetBuilder<import("@codemirror/view").Decoration>();
            // Placeholder marks are visual-only now — drag affordance lives
            // on the per-block drag layer above, which wraps every block in
            // metadata regardless of whether it's inline-editable.
            const defaultMark = cmView.Decoration.mark({ class: "morphic-placeholder-default" });
            const setMark = cmView.Decoration.mark({ class: "morphic-placeholder-set" });
            // A reference whose name nothing declares.
            const missingMark = cmView.Decoration.mark({ class: "morphic-placeholder-set morphic-reference-missing" });
            for (const r of sorted) {
              builder.add(r.start, r.end, r.missing ? missingMark : r.kind === "default" ? defaultMark : setMark);
            }
            return builder.finish();
          }
        }
        if (!tr.changes.empty) {
          return cmView.Decoration.none;
        }
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    // ── Highlight state field (line decorations driven by StateEffect) ──
    const setHighlight = cmState.StateEffect.define<HighlightRange>();
    this.highlightEffect = setHighlight as unknown as StateEffect<HighlightRange>;

    const editor = this;
    const highlightField = cmState.StateField.define<import("@codemirror/view").DecorationSet>({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(setHighlight)) {
            const value = effect.value;
            if (!value) return cmView.Decoration.none;

            const spans = Array.isArray(value) ? value : [value];
            if (spans.length === 0) return cmView.Decoration.none;

            const doc = tr.state.doc;
            const mark = cmView.Decoration.mark({
              class: "morphic-highlight",
              // The theme's selection colour, a little lighter, unless the
              // app's CSS sets --morphic-highlight-color.
              attributes: { style: `background: var(--morphic-highlight-color, ${mix(editor.themeSelection, 60)})` },
            });
            const ranges = spans
              .map((s) => {
                const from = doc.line(Math.min(s.fromLine, doc.lines)).from;
                const to = doc.line(Math.min(s.toLine, doc.lines)).to;
                return mark.range(from, to);
              })
              .sort((a, b) => a.from - b.from);
            return cmView.Decoration.set(ranges);
          }
        }
        // Drop stale highlights whenever the doc changes; selection sync will
        // re-apply fresh ones on the next block-selection event.
        if (!tr.changes.empty) {
          return cmView.Decoration.none;
        }
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    // ── Cursor activity listener ──
    // Pointer clicks are handled by the mousedown listener below — that path
    // works even when the cursor doesn't move (e.g. clicking the same line
    // again) and lets us distinguish "click below content" cleanly. Here we
    // only react to non-pointer movements (keyboard, programmatic).
    const cursorListener = cmView.EditorView.updateListener.of((update) => {
      // Doc replacements (codespace re-sync after a Blockly change) snap the
      // cursor to a new position. That's not a user-initiated cursor move —
      // treating it as one would spuriously select the first block whenever
      // the user commits an edit or drops a new block into the workspace.
      if (update.docChanged) return;
      if (update.transactions.some((tr) => tr.isUserEvent("select.pointer"))) {
        return;
      }
      const pos = update.state.selection.main.head;
      const prevPos = update.startState.selection.main.head;
      if (pos === prevPos) return;
      // Cursor inside a placeholder: clear block highlight rather than re-selecting
      // the enclosing block. The placeholder is the selectable target here.
      if (editor.findPlaceholderAtPos(pos)) {
        editor.onEmptyClick?.();
        return;
      }
      if (!editor.onCursorLine) return;
      const line = update.state.doc.lineAt(pos).number;
      editor.onCursorLine(line);
    });

    // Tell the host when the selected lines change, e.g. to enable a button.
    let lastSelected = "";
    const lineSelectionListener = cmView.EditorView.updateListener.of((update) => {
      if (!update.selectionSet && !update.docChanged) return;
      const lines = selectedLines(update.state);
      const key = lines ? `${lines.first}-${lines.last}` : "";
      if (key === lastSelected) return;
      lastSelected = key;
      editor.options.onLineSelection?.();
    });

    const showPlaceholderMarkers = this.options.showPlaceholderMarkers !== false;
    const extensions: Extension[] = [
      cmView.lineNumbers(),
      cmView.highlightSpecialChars(),
      cmState.EditorState.readOnly.of(true),
      ...(langJs ? [langJs.javascript()] : []),
      highlightField,
      ...(showPlaceholderMarkers ? [placeholderField] : []),
      ...(onRepeat ? [repeatField] : []),
      cursorListener,
      lineSelectionListener,
      this.themeCompartment.of(themeExt),
      this.syntaxHighlightCompartment.of(initialHighlightExt),
      ...this.buildDeleteExtensions(cmView, cmState, metadataEffect),
      ...this.buildGripExtensions(cmView, cmState, metadataEffect),
      ...this.buildDropIndicatorExtensions(cmView, cmState),
      ...this.buildDropPreviewExtensions(cmView, cmState),
      ...this.buildDragSourceExtensions(cmView, cmState),
      ...this.buildValueSlotHighlightExtensions(cmView, cmState),
      ...this.buildHoverHighlightExtensions(cmView, cmState),
      ...this.buildGroupExtensions(cmView, cmState),
      ...buildLineResizeExtensions(cmView),
      ...this.buildEditableHoverHighlightExtensions(cmView, cmState),
      ...(this.options.extensions ?? []) as Extension[],
    ];

    const result = this.generateWithMetadata();
    this.lastCode = result.code;
    this.metadata = result.metadata;
    this.placeholders = [...result.placeholders].sort((a, b) => a.start - b.start);

    this.editorView = new cmView.EditorView({
      parent: this.container,
      state: cmState.EditorState.create({
        doc: this.lastCode,
        extensions,
      }),
    });


    if (this.groupsEffect && result.groups?.length) {
      this.editorView.dispatch({ effects: this.groupsEffect.of(result.groups) });
    }

    // Populate the delete gutter with initial metadata (if onDelete is configured).
    if (this.metadataEffect && this.metadata.size > 0) {
      this.editorView.dispatch({
        effects: this.metadataEffect.of(this.metadata),
      });
    }

    if (result.repeats?.length) {
      this.editorView.dispatch({ effects: repeatEffect.of(result.repeats) });
    }

    // Populate placeholder decorations for the initial doc.
    if (this.placeholderEffect && result.placeholders.length > 0) {
      this.editorView.dispatch({
        effects: this.placeholderEffect.of(result.placeholders),
      });
    }

    this.emptyClickListener = (e: MouseEvent) => {
      if (this.isBelowLastLine(e.clientY)) {
        this.onEmptyClick?.();
        return;
      }
      // Click inside a placeholder: clear block highlight (placeholder is the
      // selectable target). If the placeholder is editable, open inline editor.
      const pos = this.editorView?.posAtCoords({ x: e.clientX, y: e.clientY });
      if (typeof pos === "number") {
        const range = this.findPlaceholderAtPos(pos);
        if (range) {
          this.onEmptyClick?.();
          if (range.edit ? this.options.onPlaceholderApply : range.emptySlot && this.options.onValueApply) {
            // Defer to the next frame so CodeMirror's own focus/cursor
            // handling doesn't immediately steal focus from the input.
            requestAnimationFrame(() => this.openPlaceholderEditor(range));
          }
          return;
        }
      }
      // Resolve the click directly so block selection still fires when the
      // CodeMirror cursor would otherwise stay put (e.g. clicking the line
      // it's already parked on after a re-render).
      if (this.onCursorLine) {
        const line = this.getLineAtCoords(e.clientX, e.clientY);
        if (line !== null) {
          this.onCursorLine(line);
        }
      }
    };
    // Use `click` rather than `mousedown` so a mousedown-then-drag never opens
    // the inline editor. The browser fires `click` only after mouseup without
    // a preceding drag — exactly the gesture we want for "edit this value".
    this.editorView.scrollDOM.addEventListener("click", this.emptyClickListener);

    this.attachSyncListener();
  }

  private buildDeleteExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
    metadataEffect: StateEffectType<MorphicCodeMetadata>,
  ): Extension[] {
    const onDelete = this.options.onDelete;
    if (!onDelete) return [];

    class DeleteMarker extends cmView.GutterMarker {
      toDOM() {
        const el = document.createElement("span");
        el.textContent = "✕";
        el.className = "morphic-delete-marker";
        el.style.cssText = [
          "display: inline-flex",
          "align-items: center",
          "justify-content: center",
          "width: 16px",
          "height: 16px",
          "margin: 0 4px",
          "border-radius: 50%",
          "font-size: 10px",
          "line-height: 1",
          "cursor: pointer",
          "transition: background 0.15s, color 0.15s",
        ].join(";");
        return el;
      }
    }
    const marker = new DeleteMarker();

    const markersField = cmState.StateField.define<import("@codemirror/state").RangeSet<import("@codemirror/view").GutterMarker>>({
      create() {
        return cmState.RangeSet.empty;
      },
      update(markers, tr) {
        for (const effect of tr.effects) {
          if (effect.is(metadataEffect)) {
            const meta = effect.value;
            const doc = tr.state.doc;
            const lines = new Set<number>();
            for (const { startLine } of meta.values()) {
              if (startLine >= 1 && startLine <= doc.lines) {
                lines.add(startLine);
              }
            }
            const ranges = Array.from(lines)
              .sort((a, b) => a - b)
              .map((line) => marker.range(doc.line(line).from));
            return cmState.RangeSet.of(ranges, true);
          }
        }
        return markers.map(tr.changes);
      },
    });

    const deleteGutter = cmView.gutter({
      class: "morphic-delete-gutter",
      markers(view) {
        return view.state.field(markersField);
      },
      initialSpacer: () => marker,
      domEventHandlers: {
        click(view, gutterBlock) {
          const line = view.state.doc.lineAt(gutterBlock.from).number;
          onDelete(line);
          return true;
        },
      },
    });

    // With lines selected, the keys delete the blocks of all of them, else
    // the block of the cursor's line.
    const deleteAtSelection = (view: import("@codemirror/view").EditorView): boolean => {
      const lines = selectedLines(view.state);
      if (lines) {
        onDelete(lines.first, lines.last);
      } else {
        onDelete(view.state.doc.lineAt(view.state.selection.main.head).number);
      }
      return true;
    };
    const deleteKeymap = cmView.keymap.of([
      { key: "Delete", run: deleteAtSelection },
      { key: "Backspace", run: deleteAtSelection },
    ]);

    return [
      ...(this.options.deleteButtons !== false ? [markersField, deleteGutter] : []),
      ...(this.options.deleteKeys !== false ? [cmState.Prec.highest(deleteKeymap)] : []),
    ];
  }

  private buildGripExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
    metadataEffect: StateEffectType<MorphicCodeMetadata>,
  ): Extension[] {
    const canDragBlock = this.options.canDragBlock;
    if (!canDragBlock) return [];
    const onGrab = this.options.onBlockGrab;

    class GripMarker extends cmView.GutterMarker {
      constructor(public readonly blockId: string) {
        super();
      }
      override eq(other: import("@codemirror/view").GutterMarker): boolean {
        return other instanceof GripMarker && other.blockId === this.blockId;
      }
      toDOM() {
        const el = document.createElement("span");
        el.textContent = "⠿";
        el.className = "morphic-grip-marker";
        el.style.cssText = [
          "display: inline-flex",
          "align-items: center",
          "justify-content: center",
          "width: 16px",
          "height: 16px",
          "margin: 0 2px",
          "font-size: 14px",
          "line-height: 1",
          "user-select: none",
          // A finger on the grip moves the block, not the page.
          "touch-action: none",
          "transition: color 0.15s",
        ].join(";");
        const blockId = this.blockId;
        // The host moves the block. The browser's own drag and drop is not
        // used: it shows one fixed picture all the way, no cursor of ours,
        // and takes no finger.
        el.addEventListener("pointerdown", (press) => {
          if (!press.isPrimary || (press.pointerType === "mouse" && press.button !== 0)) return;
          press.preventDefault();
          onGrab?.(blockId, press, el);
        });
        return el;
      }
    }

    const markersField = cmState.StateField.define<
      import("@codemirror/state").RangeSet<import("@codemirror/view").GutterMarker>
    >({
      create() {
        return cmState.RangeSet.empty;
      },
      update(markers, tr) {
        for (const effect of tr.effects) {
          if (effect.is(metadataEffect)) {
            const meta = effect.value;
            const doc = tr.state.doc;
            // One marker per startLine, preferring the *outermost* block on
            // that line (widest char range). Without this, an inline value
            // child (e.g. an inner `m_math_number` in `1 + 2`) would steal
            // the grip from its parent `math_arithmetic`, leaving the user
            // unable to grip the whole expression.
            const lineToBest = new Map<number, { id: string; width: number }>();
            for (const [id, { startLine, startChar, endChar }] of meta) {
              if (startLine < 1 || startLine > doc.lines) continue;
              if (!canDragBlock(id)) continue;
              const width = (endChar ?? 0) - (startChar ?? 0);
              const existing = lineToBest.get(startLine);
              if (!existing || width > existing.width) {
                lineToBest.set(startLine, { id, width });
              }
            }
            const ranges = Array.from(lineToBest.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([line, { id }]) => new GripMarker(id).range(doc.line(line).from));
            return cmState.RangeSet.of(ranges, true);
          }
        }
        return markers.map(tr.changes);
      },
    });

    const gripGutter = cmView.gutter({
      class: "morphic-grip-gutter",
      markers(view) {
        return view.state.field(markersField);
      },
      initialSpacer: () => new GripMarker(""),
    });

    return [markersField, gripGutter];
  }

  private buildDropIndicatorExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setIndicator = cmState.StateEffect.define<DropIndicator | null>();
    this.dropIndicatorEffect = setIndicator as unknown as StateEffectType<DropIndicator | null>;

    const indicatorField = cmState.StateField.define<
      import("@codemirror/view").DecorationSet
    >({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(setIndicator)) {
            const v = effect.value;
            if (!v) return cmView.Decoration.none;
            const doc = tr.state.doc;
            const line = Math.max(1, Math.min(v.line, doc.lines));
            const lineRef = doc.line(line);
            const cls =
              v.position === "above"
                ? "morphic-drop-indicator-above"
                : "morphic-drop-indicator-below";
            const deco = cmView.Decoration.line({ class: cls });
            return cmView.Decoration.set([deco.range(lineRef.from)]);
          }
        }
        if (!tr.changes.empty) return cmView.Decoration.none;
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    // The look of the line is in the page's styles (`ensureCodeDragStyles`).
    return [indicatorField];
  }

  /**
   * The text of a block that is dragged in, shown where it would stand: the
   * lines after it move down and the rest of a line moves aside, so the view
   * reads as it would after the drop. It is a widget, not text of the
   * program, and goes with the next change.
   */
  private buildDropPreviewExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setPreview = cmState.StateEffect.define<{ text: string; place: DropPreviewPlace } | null>();
    this.dropPreviewEffect = setPreview as unknown as StateEffectType<{ text: string; place: DropPreviewPlace } | null>;

    class DropText extends cmView.WidgetType {
      constructor(readonly text: string, readonly kind: DropPreviewPlace["kind"]) {
        super();
      }
      override eq(other: DropText): boolean {
        return other.text === this.text && other.kind === this.kind;
      }
      override toDOM(view: EditorView): HTMLElement {
        const el = document.createElement(this.kind === "line" ? "div" : "span");
        el.className = `morphic-drop-preview morphic-drop-preview-${this.kind}`;
        el.textContent = this.text;
        if (this.kind === "line") {
          // The line that marks the place is the upper edge of the text.
          el.classList.add("morphic-drop-indicator-above");
          // A line of its own starts where the lines of the code start.
          const line = view.contentDOM.querySelector(".cm-line");
          if (line) el.style.paddingLeft = getComputedStyle(line).paddingLeft;
        }
        return el;
      }
      override ignoreEvent(): boolean {
        return true;
      }
    }

    const leading = (text: string) => /^[ \t]*/.exec(text)![0];
    const indented = (text: string, indent: string, first = indent) =>
      text.split("\n").map((line, index) => (index === 0 ? first : indent) + line).join("\n");

    const previewField = cmState.StateField.define<import("@codemirror/view").DecorationSet>({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (!effect.is(setPreview)) continue;
          const shown = effect.value;
          if (!shown) return cmView.Decoration.none;
          const doc = tr.state.doc;
          const lineAt = (number: number) => doc.line(Math.max(1, Math.min(number, doc.lines)));
          const { text, place } = shown;
          if (place.kind === "value") {
            const from = Math.max(0, Math.min(place.from, doc.length));
            const to = Math.max(from, Math.min(place.to, doc.length));
            const widget = new DropText(text, "value");
            return cmView.Decoration.set([
              from === to
                ? cmView.Decoration.widget({ widget, side: 1 }).range(from)
                : cmView.Decoration.replace({ widget }).range(from, to),
            ]);
          }
          if (place.kind === "fill") {
            // The empty line holds the body's indentation: the first line goes
            // behind it, every further line gets the same. What a language
            // writes for a body without blocks (`pass`) gives way.
            const line = lineAt(place.line);
            const indent = leading(line.text);
            const widget = new DropText(indented(text, indent, ""), "fill");
            const from = line.from + indent.length;
            return cmView.Decoration.set([
              // The text stands in the line, so the line carries the mark of the place.
              cmView.Decoration.line({ class: "morphic-drop-indicator-above" }).range(line.from),
              from < line.to
                ? cmView.Decoration.replace({ widget }).range(from, line.to)
                : cmView.Decoration.widget({ widget, side: 1 }).range(line.to),
            ], true);
          }
          const line = lineAt(place.line);
          const indent = place.indentLine ? leading(lineAt(place.indentLine).text) : "";
          const above = place.position === "above";
          const widget = new DropText(indented(text, indent), "line");
          return cmView.Decoration.set([
            cmView.Decoration.widget({ widget, block: true, side: above ? -1 : 1 }).range(above ? line.from : line.to),
          ]);
        }
        if (!tr.changes.empty) return cmView.Decoration.none;
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    const previewTheme = cmView.EditorView.baseTheme({
      ".morphic-drop-preview": {
        whiteSpace: "pre",
        opacity: "0.55",
        backgroundColor: "rgba(90, 134, 188, 0.18)",
        borderRadius: "2px",
      },
      ".morphic-drop-preview-line": { boxSizing: "border-box" },
    });

    return [previewField, previewTheme];
  }

  /**
   * The place code is dragged away from. The lines of a block close up, with
   * their line numbers and markers, so the code reads as it would without the
   * block; a value inside a line fades. Both are classes on what is there
   * (`morphic-drag-source`, `morphic-drag-source-value`), nothing is taken out
   * of the page: the grip that is dragged has to stay in it for the drag to
   * go on. Gone with the next change of the text.
   */
  private buildDragSourceExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setSource = cmState.StateEffect.define<DragSource | null>();
    this.dragSourceEffect = setSource as unknown as StateEffectType<DragSource | null>;

    const gutterMark = new (class extends cmView.GutterMarker {
      override elementClass = "morphic-drag-source";
    })();
    type Marks = {
      text: import("@codemirror/view").DecorationSet;
      gutter: import("@codemirror/state").RangeSet<import("@codemirror/view").GutterMarker>;
    };
    const none: Marks = { text: cmView.Decoration.none, gutter: cmState.RangeSet.empty };

    const sourceField = cmState.StateField.define<Marks>({
      create() {
        return none;
      },
      update(marks, tr) {
        for (const effect of tr.effects) {
          if (!effect.is(setSource)) continue;
          const source = effect.value;
          if (!source) return none;
          const doc = tr.state.doc;
          if ("range" in source) {
            const from = Math.max(0, Math.min(source.range.from, doc.length));
            const to = Math.max(from, Math.min(source.range.to, doc.length));
            if (from === to) return none;
            return { text: cmView.Decoration.set([cmView.Decoration.mark({ class: "morphic-drag-source-value" }).range(from, to)]), gutter: cmState.RangeSet.empty };
          }
          const first = Math.max(1, Math.min(source.lines.from, doc.lines));
          const last = Math.max(first, Math.min(source.lines.to, doc.lines));
          const starts: number[] = [];
          for (let line = first; line <= last; line++) starts.push(doc.line(line).from);
          const lineMark = cmView.Decoration.line({ class: "morphic-drag-source" });
          return {
            text: cmView.Decoration.set(starts.map((from) => lineMark.range(from))),
            gutter: cmState.RangeSet.of(starts.map((from) => gutterMark.range(from))),
          };
        }
        if (!tr.changes.empty) return none;
        return marks;
      },
      provide(field) {
        return [
          cmView.EditorView.decorations.from(field, (marks) => marks.text),
          cmView.gutterLineClass.from(field, (marks) => marks.gutter),
        ];
      },
    });

    return [sourceField];
  }

  /**
   * Highlight the char range of the value slot a dragged block would land in.
   * Distinct from `dropIndicator` (a horizontal line above/below a line) so the
   * user can tell at a glance that the drop will be value-typed, not statement.
   */
  private buildValueSlotHighlightExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setHighlight = cmState.StateEffect.define<{ from: number; to: number } | null>();
    this.valueSlotHighlightEffect =
      setHighlight as unknown as StateEffectType<{ from: number; to: number } | null>;

    const mark = cmView.Decoration.mark({ class: "morphic-value-slot-target" });
    const highlightField = cmState.StateField.define<
      import("@codemirror/view").DecorationSet
    >({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(setHighlight)) {
            const v = effect.value;
            if (!v) return cmView.Decoration.none;
            const docLen = tr.state.doc.length;
            const from = Math.max(0, Math.min(v.from, docLen));
            const to = Math.max(from, Math.min(v.to, docLen));
            if (from === to) return cmView.Decoration.none;
            return cmView.Decoration.set([mark.range(from, to)]);
          }
        }
        if (!tr.changes.empty) return cmView.Decoration.none;
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    const highlightTheme = cmView.EditorView.baseTheme({
      ".morphic-value-slot-target": {
        outline: "1px solid #5a86bc",
        outlineOffset: "1px",
        borderRadius: "2px",
      },
    });

    return [highlightField, highlightTheme];
  }

  /**
   * Hover-time hint: when the mouse moves over a block in the codespace, the
   * innermost block under the cursor gets a subtle background tint so the
   * user can see what "click to edit" or "right-click drag" will target
   * before they act. Driven from `setHoverHighlight` (called by MorphicBlocks
   * on the codespace container's `mousemove`/`mouseleave`).
   */
  /**
   * Classes on the lines of each group of connected blocks, and on their
   * gutter (line numbers, delete, grip): `morphic-group-start`, `-end`,
   * `-line` (groups of more than one line), `-odd` / `-even` (every other
   * group) and `-hover` (the group under the mouse). They change nothing
   * visible; the app styles them.
   */
  private buildGroupExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    type Groups = { startLine: number; endLine: number }[];
    const setGroups = cmState.StateEffect.define<Groups>();
    const setHover = cmState.StateEffect.define<number | null>();
    this.groupsEffect = setGroups;

    class GroupMarker extends cmView.GutterMarker {
      constructor(readonly elementClass: string) {
        super();
      }
      eq(other: GroupMarker): boolean {
        return other.elementClass === this.elementClass;
      }
    }

    const field = cmState.StateField.define<{ groups: Groups; hover: number | null }>({
      create: () => ({ groups: [], hover: null }),
      update(value, tr) {
        let next = value;
        for (const effect of tr.effects) {
          if (effect.is(setGroups)) next = { groups: effect.value, hover: null };
          if (effect.is(setHover)) next = { ...next, hover: effect.value };
        }
        return next;
      },
    });

    // One class string per line of every group.
    const classesByLine = (state: import("@codemirror/state").EditorState): Map<number, string> => {
      const { groups, hover } = state.field(field);
      const classes = new Map<number, string>();
      groups.forEach(({ startLine, endLine }, index) => {
        for (let line = startLine; line <= Math.min(endLine, state.doc.lines); line++) {
          const names = [index % 2 === 0 ? "morphic-group-odd" : "morphic-group-even"];
          if (line === startLine) names.push("morphic-group-start");
          if (line === endLine) names.push("morphic-group-end");
          if (endLine > startLine) names.push("morphic-group-line");
          if (index === hover) names.push("morphic-group-hover");
          classes.set(line, names.join(" "));
        }
      });
      return classes;
    };

    const lineDecorations = cmView.EditorView.decorations.compute([field, "doc"], (state) => {
      const ranges = [...classesByLine(state)].map(([line, cls]) =>
        cmView.Decoration.line({ class: cls }).range(state.doc.line(line).from),
      );
      return cmView.Decoration.set(ranges);
    });
    const gutterClasses = cmView.gutterLineClass.compute([field, "doc"], (state) =>
      cmState.RangeSet.of(
        [...classesByLine(state)].map(([line, cls]) => new GroupMarker(cls).range(state.doc.line(line).from)),
      ),
    );

    // The group under the mouse, on the text or its gutter.
    const groupAt = (view: import("@codemirror/view").EditorView, event: MouseEvent): number | null => {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      const line = view.state.doc.lineAt(pos).number;
      const index = view.state.field(field).groups.findIndex((g) => line >= g.startLine && line <= g.endLine);
      return index === -1 ? null : index;
    };
    const hoverHandlers = cmView.EditorView.domEventHandlers({
      mousemove(event, view) {
        const index = groupAt(view, event);
        if (index !== view.state.field(field).hover) view.dispatch({ effects: setHover.of(index) });
      },
      mouseleave(_event, view) {
        if (view.state.field(field).hover !== null) view.dispatch({ effects: setHover.of(null) });
      },
    });

    return [field, lineDecorations, gutterClasses, hoverHandlers];
  }

  private buildHoverHighlightExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setHover = cmState.StateEffect.define<{ from: number; to: number } | null>();
    this.hoverHighlightEffect =
      setHover as unknown as StateEffectType<{ from: number; to: number } | null>;

    const mark = cmView.Decoration.mark({ class: "morphic-hover-target" });
    const hoverField = cmState.StateField.define<
      import("@codemirror/view").DecorationSet
    >({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(setHover)) {
            const v = effect.value;
            if (!v) return cmView.Decoration.none;
            const docLen = tr.state.doc.length;
            const from = Math.max(0, Math.min(v.from, docLen));
            const to = Math.max(from, Math.min(v.to, docLen));
            if (from === to) return cmView.Decoration.none;
            return cmView.Decoration.set([mark.range(from, to)]);
          }
        }
        if (!tr.changes.empty) return cmView.Decoration.none;
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    const hoverTheme = cmView.EditorView.baseTheme({
      ".morphic-hover-target": {
        backgroundColor: "rgba(127, 127, 127, 0.10)",
        borderRadius: "2px",
      },
    });

    return [hoverField, hoverTheme];
  }

  /** Highlight the char range of the block currently under the mouse cursor. */
  setHoverHighlight(range: { from: number; to: number } | null): void {
    if (!this.editorView || !this.hoverHighlightEffect) return;
    this.editorView.dispatch({
      effects: this.hoverHighlightEffect.of(range),
    });
  }

  /**
   * Editable-hover layer: a single outline around the innermost editable
   * placeholder under the cursor. Mirrors the structure of the value-slot /
   * hover layers above — separate from the placeholder marks themselves so
   * we don't double-render outlines for nested wrappers.
   */
  private buildEditableHoverHighlightExtensions(
    cmView: typeof import("@codemirror/view"),
    cmState: typeof import("@codemirror/state"),
  ): Extension[] {
    const setEditableHover = cmState.StateEffect.define<{ from: number; to: number } | null>();
    this.editableHoverHighlightEffect =
      setEditableHover as unknown as StateEffectType<{ from: number; to: number } | null>;

    const mark = cmView.Decoration.mark({ class: "morphic-editable-hover" });
    const editableHoverField = cmState.StateField.define<
      import("@codemirror/view").DecorationSet
    >({
      create() {
        return cmView.Decoration.none;
      },
      update(decorations, tr) {
        for (const effect of tr.effects) {
          if (effect.is(setEditableHover)) {
            const v = effect.value;
            if (!v) return cmView.Decoration.none;
            const docLen = tr.state.doc.length;
            const from = Math.max(0, Math.min(v.from, docLen));
            const to = Math.max(from, Math.min(v.to, docLen));
            if (from === to) return cmView.Decoration.none;
            return cmView.Decoration.set([mark.range(from, to)]);
          }
        }
        if (!tr.changes.empty) return cmView.Decoration.none;
        return decorations;
      },
      provide(field) {
        return cmView.EditorView.decorations.from(field);
      },
    });

    const editableHoverTheme = cmView.EditorView.baseTheme({
      ".morphic-editable-hover": {
        outline: "1px solid #5a86bc",
        outlineOffset: "1px",
        borderRadius: "2px",
      },
    });

    return [editableHoverField, editableHoverTheme];
  }

  /** Outline the innermost editable placeholder under the cursor (one only). */
  setEditableHoverHighlight(range: { from: number; to: number } | null): void {
    if (!this.editorView || !this.editableHoverHighlightEffect) return;
    this.editorView.dispatch({
      effects: this.editableHoverHighlightEffect.of(range),
    });
  }

  show(): void {
    if (this.visible) return;
    this.visible = true;
    this.container.style.display = "";
    this.syncNow();
    this.attachSyncListener();
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.container.style.display = "none";
    this.detachSyncListener();
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Highlight one or more ranges of 1-based lines in the editor. */
  highlightLines(spans: LineSpan | LineSpan[]): void {
    if (!this.editorView || !this.highlightEffect) return;
    this.activeHighlight = spans;
    this.editorView.dispatch({
      effects: (this.highlightEffect as any).of(spans satisfies HighlightRange),
    });
  }

  /** Remove all line highlights. */
  clearHighlight(): void {
    if (!this.editorView || !this.highlightEffect) return;
    this.activeHighlight = undefined;
    this.editorView.dispatch({
      effects: (this.highlightEffect as any).of(null),
    });
  }

  /** Show a drop-position indicator above (or below) the given 1-based line. */
  showDropIndicator(line: number, position: "above" | "below" = "above"): void {
    if (!this.editorView || !this.dropIndicatorEffect) return;
    this.editorView.dispatch({
      effects: this.dropIndicatorEffect.of({ line, position }),
    });
  }

  /** Hide the drop-position indicator if currently shown. */
  hideDropIndicator(): void {
    if (!this.editorView || !this.dropIndicatorEffect) return;
    this.editorView.dispatch({
      effects: this.dropIndicatorEffect.of(null),
    });
  }

  /** Show the text of a block that is dragged in where it would stand after the drop. */
  showDropPreview(text: string, place: DropPreviewPlace): void {
    if (!this.editorView || !this.dropPreviewEffect) return;
    this.editorView.dispatch({ effects: this.dropPreviewEffect.of({ text, place }) });
  }

  /**
   * Whether a point of the page is on the text shown by `showDropPreview()`:
   * in the band of lines it takes up.
   */
  isOnDropPreview(x: number, y: number): boolean {
    const shown = this.editorView?.dom.querySelector(".morphic-drop-preview");
    if (!shown) return false;
    const band = shown.getBoundingClientRect();
    const all = this.editorView!.dom.getBoundingClientRect();
    return band.height > 0 && y >= band.top && y < band.bottom && x >= all.left && x < all.right;
  }

  /** Take the text shown by `showDropPreview()` away. */
  hideDropPreview(): void {
    if (!this.editorView || !this.dropPreviewEffect) return;
    this.editorView.dispatch({ effects: this.dropPreviewEffect.of(null) });
  }

  /** Mark the place code is dragged away from, or take the mark away (`null`). */
  setDragSource(source: DragSource | null): void {
    if (!this.editorView || !this.dragSourceEffect) return;
    this.editorView.dispatch({ effects: this.dragSourceEffect.of(source) });
  }

  /** Outline the char range of the value slot the drop would land in. */
  showValueSlotHighlight(from: number, to: number): void {
    if (!this.editorView || !this.valueSlotHighlightEffect) return;
    this.editorView.dispatch({
      effects: this.valueSlotHighlightEffect.of({ from, to }),
    });
  }

  /** Clear the value-slot highlight if currently shown. */
  hideValueSlotHighlight(): void {
    if (!this.editorView || !this.valueSlotHighlightEffect) return;
    this.editorView.dispatch({
      effects: this.valueSlotHighlightEffect.of(null),
    });
  }

  /** Return the 1-based line number at the given client coordinates, or null. */
  getLineAtCoords(x: number, y: number): number | null {
    if (!this.editorView) return null;
    const pos = this.editorView.posAtCoords({ x, y });
    if (pos === null) return null;
    return this.editorView.state.doc.lineAt(pos).number;
  }

  /** Return the 0-based char offset at the given client coordinates, or null. */
  charAtCoords(x: number, y: number): number | null {
    if (!this.editorView) return null;
    const pos = this.editorView.posAtCoords({ x, y });
    return pos ?? null;
  }

  /** Total line count of the editor's current document. */
  getLineCount(): number {
    return this.editorView?.state.doc.lines ?? 0;
  }

  /** Whether the given clientY is past the bottom of the last rendered line. */
  isBelowLastLine(clientY: number): boolean {
    if (!this.editorView) return false;
    const doc = this.editorView.state.doc;
    const endPos = doc.line(doc.lines).to;
    const coords = this.editorView.coordsAtPos(endPos);
    if (!coords) return false;
    return clientY > coords.bottom;
  }

  /** Whether clientY is in the lower half of the given 1-based line's bbox. */
  isInLowerHalfOfLine(line: number, clientY: number): boolean {
    if (!this.editorView) return false;
    const doc = this.editorView.state.doc;
    if (line < 1 || line > doc.lines) return false;
    const lineRef = doc.line(line);
    const top = this.editorView.coordsAtPos(lineRef.from);
    const bottom = this.editorView.coordsAtPos(lineRef.to);
    if (!top || !bottom) return false;
    return clientY > (top.top + bottom.bottom) / 2;
  }

  setTheme(theme: MorphicCodeEditorTheme): void {
    if (!this.editorView || !this.cm || !this.themeCompartment) return;
    this.themeSelection = theme.selectionBackground ?? DEFAULT_THEME.selectionBackground;
    // The highlight's colour is fixed when it is drawn, so draw it again.
    if (this.activeHighlight) this.highlightLines(this.activeHighlight);
    const themeExt = buildThemeExtension(this.cm.view, theme);
    this.editorView.dispatch({
      effects: this.themeCompartment.reconfigure(themeExt),
    });
  }

  /**
   * Swap the active token-highlight rules. Pass `undefined` to clear. Used by
   * MorphicBlocks on `setModes()` so the codespace and preview re-tokenize for
   * the new mode's source element.
   */
  setHighlightRules(rules: MorphicHighlightDefinition | undefined): void {
    if (!this.editorView || !this.cm || !this.syntaxHighlightCompartment) return;
    const ext = buildHighlightExtensions(this.cm.view, this.cm.state, rules);
    this.editorView.dispatch({
      effects: this.syntaxHighlightCompartment.reconfigure(ext),
    });
  }

  dispose(): void {
    this.disposed = true;
    this.detachSyncListener();
    if (this.syncTimer !== undefined) {
      clearTimeout(this.syncTimer);
      this.syncTimer = undefined;
    }
    if (this.emptyClickListener && this.editorView) {
      this.editorView.scrollDOM.removeEventListener("click", this.emptyClickListener);
      this.emptyClickListener = undefined;
    }
    this.editorView?.destroy();
    this.editorView = undefined;
    this.metadata = new Map();
    this.placeholders = [];
    this.lastCode = "";
  }

  /** Force a regeneration now (e.g. after the underlying template source changes). */
  public refresh(): void {
    this.syncNow();
  }

  /** Current editor text. Empty string when the editor is not mounted yet. */
  public getValue(): string {
    return this.editorView?.state.doc.toString() ?? this.lastCode ?? "";
  }

  /** The 1-based lines the selection covers, or `null` when nothing is selected. */
  public getSelectedLines(): { first: number; last: number } | null {
    return this.editorView ? selectedLines(this.editorView.state) : null;
  }

  /**
   * Drop the selection, also the browser's: while the editor is not focused
   * (e.g. a toolbar button was clicked), the browser keeps showing it on
   * whatever text moves into its place.
   */
  public clearSelection(): void {
    const view = this.editorView;
    if (!view) return;
    view.dispatch({ selection: { anchor: view.state.selection.main.from } });
    const selection = document.getSelection();
    if (selection?.anchorNode && view.contentDOM.contains(selection.anchorNode)) selection.removeAllRanges();
  }

  /** 1-based line number under the cursor. Returns 1 when no cursor / not mounted. */
  public getCursorLine(): number {
    if (!this.editorView) return 1;
    const head = this.editorView.state.selection.main.head;
    return this.editorView.state.doc.lineAt(head).number;
  }

  /**
   * Adjust the editor's zoom by reconfiguring the theme compartment with a
   * scaled font-size. `"fit"` resets to the theme's configured default.
   * One step = 1.2× / 0.83× — matches CodeMirror's natural rhythm.
   */
  public adjustZoom(direction: "in" | "out" | "fit"): void {
    if (!this.editorView || !this.cm || !this.themeCompartment) return;
    const theme = this.options.theme ?? {};
    const baseSize = parseFloat(theme.fontSize ?? DEFAULT_THEME.fontSize);
    if (direction === "fit") {
      this.zoomFactor = 1;
    } else if (direction === "in") {
      this.zoomFactor = Math.min(4, this.zoomFactor * 1.2);
    } else {
      this.zoomFactor = Math.max(0.25, this.zoomFactor / 1.2);
    }
    const scaledTheme: MorphicCodeEditorTheme = {
      ...theme,
      fontSize: `${(baseSize * this.zoomFactor).toFixed(2)}px`,
    };
    const themeExt = buildThemeExtension(this.cm.view, scaledTheme);
    this.editorView.dispatch({
      effects: this.themeCompartment.reconfigure(themeExt),
    });
  }
  private zoomFactor = 1;

  private syncNow(): void {
    if (!this.editorView || !this.cm) return;
    const result = this.generateWithMetadata();
    if (result.code === this.lastCode) return;
    // Code is changing — close any open inline placeholder editor; its anchor
    // ranges no longer exist after the doc is replaced.
    this.closePlaceholderEditor();
    this.lastCode = result.code;
    this.metadata = result.metadata;
    this.placeholders = [...result.placeholders].sort((a, b) => a.start - b.start);
    const effects: StateEffect<unknown>[] = [];
    if (this.metadataEffect) effects.push(this.metadataEffect.of(result.metadata));
    if (this.placeholderEffect) effects.push(this.placeholderEffect.of(result.placeholders));
    if (this.repeatEffect) effects.push(this.repeatEffect.of(result.repeats ?? []));
    if (this.groupsEffect) effects.push(this.groupsEffect.of(result.groups ?? []));
    this.editorView.dispatch({
      changes: {
        from: 0,
        to: this.editorView.state.doc.length,
        insert: result.code,
      },
      effects: effects.length > 0 ? effects : undefined,
    });
  }

  private scheduleDebouncedSync(): void {
    if (this.syncTimer !== undefined) {
      clearTimeout(this.syncTimer);
    }
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined;
      this.syncNow();
    }, SYNC_DEBOUNCE_MS);
  }

  private attachSyncListener(): void {
    if (this.changeListener) return;
    this.changeListener = (event: Blockly.Events.Abstract) => {
      if (isCodeAffectingEvent(event)) {
        this.scheduleDebouncedSync();
      }
    };
    this.workspace.addChangeListener(this.changeListener);
  }

  private detachSyncListener(): void {
    if (!this.changeListener) return;
    this.workspace.removeChangeListener(this.changeListener);
    this.changeListener = undefined;
    if (this.syncTimer !== undefined) {
      clearTimeout(this.syncTimer);
      this.syncTimer = undefined;
    }
  }
}
