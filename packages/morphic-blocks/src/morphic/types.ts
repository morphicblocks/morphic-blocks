import type * as Blockly from "blockly";

export type MorphicModeName = string;

/**
 * The rendering type of a named element.
 * - "text"  — rendered as an HTML label; never shown in the workspace
 * - "code"  — template with %N placeholders; rendered as a Blockly block in the workspace or as text in the codespace
 * - "image" — rendered as an <img> in the toolbox tile; never shown in the workspace
 * - "custom" — drawn on the toolbox tile by the app's renderer (`toolbox.custom`); never shown in the workspace
 */
export type MorphicElementType = "text" | "code" | "image" | "custom";

/** What a renderer of a `custom` element is drawing. */
export interface MorphicElementRenderContext {
  /** The block's identifier. */
  block: string;
  /** The element's name. */
  element: string;
  /** The toolbox mode. */
  mode: string;
}

/**
 * Draws a `custom` element on a toolbox tile from the block's content for it:
 * a button, a player, anything. A string is shown as text. Called again on
 * every redraw of the toolbox.
 */
export type MorphicElementRenderer = (content: string, context: MorphicElementRenderContext) => Node | string;

/**
 * Configuration for a value slot's empty-state default. Keyed by slot
 * `check` in `code[element].empty[check]`, or set per-slot via
 * `inputSlot.default`. Both `shadow` and `placeholder` are optional; when
 * both are configured, the placeholder is created first and Blockly's
 * native shadow restoration brings the shadow up if the user removes the
 * placeholder.
 */
export interface MorphicEmptyDefaultConfig {
  /**
   * Blockly block type used as a *shadow* — ghosted, immutable, auto-replaced
   * when a real block connects, restored when the user disconnects.
   * Standard examples: `"math_number"`, `"text"`, `"logic_boolean"`.
   * The shadow's output type must be compatible with the slot's `check`,
   * otherwise Blockly silently rejects the connection.
   */
  shadow?: string;
  /**
   * Blockly block type used as a *placeholder* — a real (non-shadow) block
   * attached on render. Movable, editable, deletable. When both `shadow`
   * and `placeholder` are configured, the placeholder takes priority on
   * the visible slot.
   */
  placeholder?: string;
  /**
   * Initial values applied to the chosen block's internal Blockly fields
   * (e.g. `{ NUM: "0" }` for `math_number`, `{ TEXT: "text" }` for `text`).
   * Plural because a single shadow/placeholder block can carry multiple
   * fields (`{ MIN: "0", MAX: "100", STEP: "1" }` for a range picker).
   */
  fieldValues?: Record<string, string>;
}

/**
 * Optional per-element configuration. Used in place of a bare type string in
 * `elementTypes` when an image element needs its display `size`. How a code
 * element's language is written lives in the `code` section instead.
 */
export interface MorphicElementTypeConfig {
  type: MorphicElementType;
  /**
   * Display size for `type: "image"` elements. Used when the element value is
   * a file path (e.g. `"assets/icon.svg"`) and the framework auto-wraps it as
   * an `<img>` tag. Accepted formats:
   *   - number: square, e.g. `32` → 32×32
   *   - `"32"`: square
   *   - `"32x32"`: explicit width × height
   * Defaults to 16×16 if omitted. Ignored for non-image element types and for
   * values that are already `<img>` HTML.
   */
  size?: number | string;
}

/** Either a bare type or a config object with extras. */
/**
 * How one code element's language is written, in the `code` section keyed by
 * element name: the literals the framework writes into empty slots and how
 * the codespace and preview colour it.
 */
export interface MorphicCodeElementConfig {
  /**
   * Per-slot-check defaults for empty value inputs. Keys are the slot's
   * `check` string (e.g. `"Number"`, `"String"`, or any developer-defined
   * check name). Slots without a matching key get no default — the codespace
   * renders a `[TYPE]` marker (e.g. `[NUMBER]`) and the workspace shows an empty
   * socket. Per-slot overrides via `inputSlots[i].default` take priority.
   */
  empty?: Record<string, MorphicEmptyDefaultConfig>;
  /**
   * String delimiter used to wrap framework-supplied literals (shadow values
   * and empty-slot fallbacks) in `String`-checked value slots, so the
   * codespace renders e.g. `print("hello")` rather than `print(hello)`. The
   * quotes are emitted around the value but outside the editable marker, so
   * inline editing targets only the inner text. Only applies to literals the
   * framework supplies; user-attached real blocks render via their own
   * templates (a `var_get` stays bare, a `text_value` quotes itself).
   * Language-specific (`"\""` for most languages); omit to disable quoting.
   */
  stringQuote?: string;
  /**
   * Written by the codespace and preview into an empty statement slot, for
   * languages where an empty body is invalid (`"pass"` for Python). Omit to
   * leave empty bodies empty.
   */
  emptyStatement?: string;
  /**
   * Names written for `%1:type`, keyed by the value's type (its block's
   * `output` check, or the slot's `check` while empty), e.g. Java:
   * `{ "Number": "int", "String": "String", "Boolean": "boolean", "default": "var" }`.
   * `default` is used when no key fits; without it nothing is written.
   */
  types?: Record<string, string>;
  /**
   * The order of this language's operators, by the sign as it is written:
   * `{ "**": { "rank": 80, "direction": "right" }, "//": 60 }`. Text views
   * write brackets only where the order needs them, and `loadText()` reads
   * `2 + 3 * 4` as the language means it. The common signs have an order
   * without this setting (see the docs); an entry here changes one sign,
   * `null` takes a sign's order away, and `false` turns the order off, so
   * every value built from others is written in brackets.
   */
  operators?: false | Record<string, MorphicOperatorOrder | null>;
  /** Token highlighting for the codespace and preview showing this element. */
  highlighting?: MorphicHighlightDefinition;
  /**
   * How `runJavaScript()` writes printed values while the codespace shows this
   * element. Programs run as JavaScript, so values otherwise read like it.
   */
  values?: MorphicValueFormat;
}

/**
 * Where an operator stands among the others: a rank (the higher, the tighter
 * it binds), or the rank with more about it. `direction` says how the same
 * rank reads without brackets: from the `"left"` (`10 - 4 - 3`, the default),
 * from the `"right"` (`2 ** 3 ** 2`), or not at all (`"none"`: `1 < x < 5`
 * needs brackets). `"any"` is for a sign whose grouping does not matter
 * (`out << a << b`): no brackets are written between two of it, and text
 * reads from the left. `prefix` is the rank of the sign in front of one
 * value (`-x`, `not x`).
 */
export type MorphicOperatorOrder =
  | number
  | { rank?: number; direction?: "left" | "right" | "none" | "any"; prefix?: number };

/**
 * Printed values in a language's own spelling, e.g. Python:
 * `{ "true": "True", "false": "False", "null": "None", "list": { "quote": "'" } }`.
 * Each entry replaces JavaScript's text for that value; left out, it stays.
 */
export interface MorphicValueFormat {
  true?: string;
  false?: string;
  null?: string;
  undefined?: string;
  NaN?: string;
  Infinity?: string;
  "-Infinity"?: string;
  /** Lists: brackets, separator and quotes around texts in them. Left out, lists read `1,2,3`. */
  list?: { open?: string; close?: string; separator?: string; quote?: string };
}

export type MorphicElementTypeEntry = MorphicElementType | MorphicElementTypeConfig;
export type MorphicConnectionSpec = boolean | string | string[];

/**
 * How a statement block connects above and below, in one word:
 * - "statement"  connects above and below (`print`, `if`)
 * - "start"      connects below only (a "when program starts" block)
 * - "end"        connects above only (`return`, `stop`)
 * - "standalone" connects neither way
 *
 * It only fills `previousStatement` / `nextStatement` where the block does not
 * set them itself, so an explicit flag still wins (e.g. to add a connection
 * type). Value blocks use `output` instead and take no shape.
 */
export type MorphicBlockShape = "statement" | "start" | "end" | "standalone";
export type MorphicInputKind = "value" | "statement";
export type MorphicInputAlign = "left" | "centre" | "right";

/**
 * One choice in a declared `dropdown` field. The `value` is the source of
 * truth: it is what the block *generates*, serializes, and executes. The
 * optional `label` is a display-only override shown on the workspace block
 * (e.g. show `÷` while generating `/`); when omitted the value is shown.
 *
 * `display` makes the *shown* text mode-aware without touching the value: it
 * maps an **element name** (like `highlighting` is keyed) to the text shown
 * when that element is rendered — so a Python source shows `True` while
 * JavaScript shows `true`, both storing/executing the same value. Resolution
 * when rendering element `E`: block text `display[E] ?? label ?? value`;
 * codespace/preview text `display[E] ?? value` (`label` stays block-only).
 * Only the representation axis — natural-language translation is separate.
 *
 * Forms:
 *   - `"=="`                        → value = label = `"=="`
 *   - `["-", "−"]`                  → value `"-"`, shown as `"−"` on the block
 *   - `{ value, label?, display? }` → explicit object form
 *
 * `label` can also be an image ({@link MorphicDropdownImage}): the block shows
 * the picture, text views still write the value.
 */
export type MorphicDropdownOption =
  | string
  | [value: string, label: string]
  | { value: string; label?: string | MorphicDropdownImage; display?: Record<string, string> };

/**
 * A picture shown as a dropdown choice on the block: an image file (`src`) or
 * a swatch the framework draws in a CSS color (`color`, e.g. `"#e53935"`).
 * `alt` (what screen readers say) defaults to the option's value; the size
 * defaults to 16 × 16.
 */
export type MorphicDropdownImage = ({ src: string; color?: never } | { color: string; src?: never }) & {
  alt?: string;
  width?: number;
  height?: number;
};

/**
 * A field declared directly on a block (rendered at the `%FIELDNAME` token
 * position). Lets dropdown / reference / text / number / checkbox fields live
 * in the definitions file instead of requiring a behavior's `onViewApplied`.
 * Fields outside these (Blockly's variables, colour, plugin/custom) still use
 * `onViewApplied` — the `%FIELDNAME` token is skipped when no declaration
 * exists, leaving the behavior to supply the field.
 */
export type MorphicFieldDefinition =
  | { type: "dropdown"; options: MorphicDropdownOption[]; default?: string }
  /**
   * A dropdown of the names the program declares: `to` names a block and one
   * of its fields (`"class_define.NAME"`, or a list of them), and the field
   * lists what that field holds on every such block. Renaming a declaration
   * renames the references to it. `default` is the name a new block starts
   * with; in a program that declares other names it takes the first of them.
   * `scope` names a block (or several): the field then lists only what is
   * declared inside the nearest such block around it, e.g. the fields of the
   * class a method is in.
   */
  | { type: "reference"; to: string | string[]; default?: string; scope?: string | string[] }
  | { type: "text"; default?: string }
  | { type: "number"; default?: number; min?: number; max?: number; precision?: number }
  | { type: "checkbox"; default?: boolean };

/** How a repeating slot behaves. */
export interface MorphicRepeatConfig {
  /**
   * What is written between two entries: one text for every element, or a
   * text per element name (`{ "python": ", ", "concept": " and " }`). `, ` by default.
   */
  separator?: string | Record<string, string>;
  /** How many entries a new block starts with (1 by default). */
  count?: number;
}

export interface MorphicInputSlotDefinition {
  kind?: MorphicInputKind;
  name?: string;
  check?: string | string[];
  /**
   * Take only blocks whose check matches `check`. Without it, a block that has
   * no check fits every slot (Blockly's rule); with it, such a block is
   * refused, here and below the blocks already in the slot. Needs a `check`.
   */
  strict?: boolean;
  /**
   * Let the slot hold any number of values, e.g. the parameters of a function
   * or the items of a list. The template names the slot once (`def f(%1):`);
   * the entries are written one after the other with `separator` between
   * them. Value slots only.
   */
  repeat?: MorphicRepeatConfig;
  align?: MorphicInputAlign;
  label?: string;
  /**
   * Block-level override for this slot's empty-state default. Highest
   * priority: when set, takes precedence over the elementType-level
   * `empty[check]` lookup. Lets a specific block (e.g. a tutorial's first
   * `print` block) supply richer defaults than its language's generic ones.
   */
  default?: MorphicEmptyDefaultConfig;
}

/**
 * Named visual parts of a Morphic Block.
 * Keys are element names (e.g. "icon", "block", "code", "text") — free-form, not enforced.
 * Values are template strings (same syntax as before: %1 placeholders, <img> tags, plain text).
 * The "block" element is used as the Blockly workspace template.
 */
export type MorphicBlockElements = Record<string, string>;

/**
 * A named per-view mode configuration. Presence of a view key means that view
 * is part of the preset: `toolbox` is required, and at least one editing
 * space (`workspace` or `codespace`) must be set; `preview` is optional.
 */
/** How a mode's code element is drawn on a tile: as a block, or as its text. */
export type MorphicTileRender = "block-based" | "text-based";

export interface MorphicPresetDefinition {
  name: string;
  /** Display label (e.g. for buttons). Falls back to `name`. */
  label?: string;
  /** The mode of the toolbox tiles; the mode's `render` says how they are drawn. */
  toolbox: MorphicModeName;
  /**
   * The code element each view shows, by view name, e.g. `{ "blocks": "concept", "code": "python" }`.
   * The views it lists are the ones the preset shows; showing and hiding
   * their containers is the app's job (`onPresetApplied`). Views it leaves
   * out keep what they show.
   */
  views: Record<string, string>;
  /**
   * The block set whose blocks the toolbox shows. Without it, the toolbox
   * shows all of its blocks.
   */
  blockSet?: string;
  /**
   * Whether the toolbox groups its tiles under the categories. Default `true`;
   * `false` shows them as one list, e.g. for a level with few blocks. Blocks
   * keep their category colors either way.
   */
  categories?: boolean;
}

/**
 * Blocks for the toolbox, by name in `blockSets`: a list of block
 * identifiers, or another set with blocks added at the end and removed.
 */
export type MorphicBlockSet = string[] | { extends: string; add?: string[]; remove?: string[] };

/** Kinds of view: blocks, or the program as text. */
export type MorphicViewKind = "workspace" | "codespace";

/** A view in the definitions' `views`, by name. A bare kind is the short form. */
export interface MorphicViewDeclaration {
  kind: MorphicViewKind;
  /**
   * Whether the program can be changed in the view. Default `true`. A
   * codespace that cannot be edited shows the program as text, read only.
   */
  editable?: boolean;
  /**
   * Right to left (`true`) or left to right (`false`). Left out, a workspace
   * follows `blockly.rtl` and a codespace the page around it.
   */
  rtl?: boolean;
  /** How blocks are deleted in a codespace. */
  delete?: MorphicCodespaceDeleteOptions;
}

/**
 * Declares which elements are visible for a given mode.
 * CSS (one file per mode) controls how those elements look.
 * A mode's source element (rendered in editing spaces and previews) is the
 * first element in `elements` whose type is "code".
 */
export interface MorphicModeDefinition {
  name: string;
  /** Element names that are visible in this mode (e.g. ["icon", "text"]). */
  elements: string[];
  /**
   * How the mode's code elements are drawn on toolbox tiles, by element name:
   * `"block-based"` (the default) or `"text-based"`, e.g. `{ "python": "text-based" }`.
   */
  render?: Record<string, MorphicTileRender>;
}

export interface MorphicBlockDefinition {
  identifier: string;
  /**
   * Named visual elements of this Morphic Block, keyed by element name.
   *
   * The reserved key `default` is an optional fallback template: it is used for
   * every `code` element the block does not list itself, so a template shared by
   * all languages can be written once. A listed element always wins.
   */
  elements: MorphicBlockElements;
  /**
   * Input slot definitions keyed by placeholder index ("1", "2", …).
   * Applies to the workspace ("block") element template.
   */
  inputSlots?: Record<string, MorphicInputSlotDefinition>;
  /**
   * Inline field definitions keyed by `%FIELDNAME` token name (uppercase, e.g.
   * "OP", "NUM", "TEXT"). Rendered at the token position on the workspace block
   * and read by text/preview views and codegen. Types outside the built-in four
   * (dropdown / text / number / checkbox) are supplied by a behavior's
   * `onViewApplied` instead.
   */
  fields?: Record<string, MorphicFieldDefinition>;
  color?: number | string;
  output?: MorphicConnectionSpec;
  /**
   * One word for how the block connects above and below. Optional: without it
   * the `previousStatement` / `nextStatement` flags decide, and a block with no
   * flags is standalone. See {@link MorphicBlockShape}.
   */
  shape?: MorphicBlockShape;
  previousStatement?: MorphicConnectionSpec;
  nextStatement?: MorphicConnectionSpec;
  /**
   * Let the block go only where the place above it (a slot, or the block it
   * hangs below) has a check matching its own `previousStatement` or `output`
   * check. Without it, a block with a check still fits every place that has
   * none, so a class field could be dropped into ordinary code. Needs a check.
   */
  strict?: boolean;
  inputsInline?: boolean;
  tooltip?: string;
  helpUrl?: string;
  /** Category name this block belongs to. */
  category?: string;
}

/**
 * Token-level highlighting rules for a code element. Keyed by element name
 * (e.g. "python", "javascript", "concept") so a mode's source element already
 * names the language — no separate `language` field is needed on modes.
 *
 * The framework applies these as `Decoration.mark` ranges via a CodeMirror
 * `ViewPlugin`. Highlighting deliberately does NOT install a CodeMirror
 * language (no bracket matching, no auto-indent, no autocomplete) — Code
 * Blocks treats text as a rendered view, not a freeform editing surface.
 */
export interface MorphicHighlightDefinition {
  /** Words to highlight as keywords, matched as whole words in any script (`if`, `اطبع`). */
  keywords?: string[];
  /**
   * String delimiters. A mark that opens and closes (`"\""`, `"'"`), or an
   * `[open, close]` pair for quotes that differ (`["„", "“"]`, `["«", "»"]`).
   * A string spans to its close on the same line.
   */
  strings?: (string | [open: string, close: string])[];
  /** Line-comment marker (e.g. `"#"`, `"//"`). Highlights from the marker to end of line. */
  comment?: string;
  /** Highlight integer/decimal numeric literals. Defaults to true; pass `false` to disable. */
  numbers?: boolean;
  /** Per-token-class color overrides. Each is optional; framework provides sensible defaults. */
  colors?: {
    keyword?: string;
    string?: string;
    number?: string;
    comment?: string;
  };
}

/** Top-level format for a definitions JSON file. */
/**
 * A definitions file as TypeScript sees a JSON import: the same structure as
 * `MorphicBlocksFormat`, but with every exact value relaxed to its general
 * kind (`"code"` becomes any string, a `[value, label]` pair any string list),
 * and maps tolerate the `undefined` entries TypeScript adds when a list mixes
 * objects. TypeScript widens JSON this way, so the constructor accepts it
 * directly and `mount()` validates the values at runtime instead.
 */
export type MorphicBlocksFormatJson = Widen<MorphicBlocksFormat>;

type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer Item)[]
        ? Widen<Item>[]
        : T extends object
          ? string extends keyof T
            ? // A map (index signature). In a list of objects, TypeScript gives
              // JSON keys some entries lack the type `undefined`, so maps allow it.
              { [Key in keyof T]: Widen<T[Key]> | undefined }
            : { [Key in keyof T]: Widen<T[Key]> }
          : T;

export interface MorphicBlocksFormat {
  /** JSON Schema reference for editor tooling. Ignored by the framework. */
  $schema?: string;
  /** Definitions format version. Current: 1. */
  version?: number;
  /**
   * Global element type registry.
   * Maps each element name to either a bare type ("text" | "code" | "image")
   * or a config object (`{ type, size? }`). Declared once here; per-block
   * elements remain plain name→content strings.
   */
  elementTypes?: Record<string, MorphicElementTypeEntry>;
  /** Explicit mode definitions — which elements are visible per mode. */
  modes?: MorphicModeDefinition[];
  /**
   * The views, by name: `{ "blocks": "workspace", "read": { "kind": "codespace", "editable": false } }`.
   * `mount()` sets up each one it gets a container for. The first workspace
   * with a container holds the program. Default: a `workspace` and a
   * `codespace` view.
   */
  views?: Record<string, MorphicViewKind | MorphicViewDeclaration>;
  /** Named per-view mode configurations. Used as the mount default for `presets`. */
  presets?: MorphicPresetDefinition[];
  /** Named lists of blocks for the toolbox, used by presets and `show({ blockSet })`. */
  blockSets?: Record<string, MorphicBlockSet>;
  /**
   * How each code element's language is written, keyed by element name:
   * string quotes, empty slot defaults and highlighting.
   */
  code?: Record<string, MorphicCodeElementConfig>;
  /** Optional category metadata. Blocks reference categories by name. */
  categories?: MorphicToolboxCategory[];
  /** Flat array of block definitions. */
  blocks: MorphicBlockDefinition[];
}

export type MorphicRenderContext = "workspace" | "toolbox";

/** One line a program printed during `runJavaScript`, with its console level. */
export interface MorphicRunOutputLine {
  level: "log" | "warn" | "error";
  /** The printed arguments, converted to text and joined with spaces. */
  text: string;
}

/** What `runJavaScript` returns (and the `morphic-run` event carries). */
export interface MorphicRunResult {
  /** The JavaScript that was generated and run. */
  code: string;
  /** The program's return value. */
  result: unknown;
  /** The error it threw, or `null`. */
  error: Error | null;
  /** Every line it printed, in order, with its level. */
  output: MorphicRunOutputLine[];
}

export interface MorphicBehaviorContext {
  Blockly: typeof Blockly;
  workspace: Blockly.WorkspaceSvg;
  /** The code element the block is drawn from. */
  element: string;
  /** The toolbox mode, for blocks drawn in the toolbox. */
  mode?: MorphicModeName;
  context: MorphicRenderContext;
  definition: MorphicBlockDefinition;
}

export interface MorphicBehaviorProxy {
  blockId: string;
  blockType: string;
  /** The code element the block is drawn from in its view. */
  element: string;
  context: MorphicRenderContext;
  inputs: Record<string, string>;
  /**
   * Plain field values, keyed by field name, exactly as the field holds them:
   * a text field holding `x` gives `x`, a number field `42` gives `42`. Use
   * these for identifiers and operators (`let ${proxy.fields.VAR} = …`).
   */
  fields: Record<string, string>;
  /**
   * The same values as quoted, escaped string literals. Always quoted, even
   * when the value looks like a number: `x` gives `"x"`, `42` gives `"42"`.
   * Use these where the value is emitted as a string (e.g. a text block).
   */
  quoted: Record<string, string>;
  /**
   * The generated code of each filled entry of a repeating slot, keyed by the
   * slot's name: `proxy.lists.PARAMS` is `["a", "b"]`. `proxy.inputs.PARAMS`
   * holds the same entries joined with `, `.
   */
  lists: Record<string, string[]>;
}

export type MorphicCodeBehavior = (proxy: MorphicBehaviorProxy) => string;

export interface MorphicBlockBehavior {
  init?: (block: Blockly.BlockSvg, context: MorphicBehaviorContext) => void;
  onViewApplied?: (
    block: Blockly.BlockSvg,
    context: MorphicBehaviorContext,
  ) => void;
  generate?: MorphicCodeBehavior;
}

export type MorphicBehaviorDefinition =
  | MorphicBlockBehavior
  | MorphicCodeBehavior;
export type MorphicBehaviorMap = Record<string, MorphicBehaviorDefinition>;

export interface MorphicStyleBundle {
  href?: string;
  cssText?: string;
}

export interface MorphicToolboxCategory {
  name: string;
  color?: string;
  /** Explicit block list. If omitted the framework derives it from block definitions whose `category` matches this name. */
  blocks?: string[];
}

export type MorphicToolboxLayout = "flyout" | "category";

/** How the HTML toolbox shows categories and scrolls; part of both toolbox option sets. */
export interface MorphicToolboxDisplayOptions {
  /**
   * `"stacked"` (default): every category under its heading. `"tabs"`: a list
   * of the category names and the tiles of the chosen one, the first at the
   * start; `collapsed` does not apply. The container gets
   * `morphic-toolbox-stacked` or `morphic-toolbox-tabs`; where the list sits
   * is the app's CSS. Without categories, tiles are a flat list either way.
   */
  layout?: "stacked" | "tabs";
  /** A heading with the category's name above its tiles. Default `true`. */
  categoryHeadings?: boolean;
  /**
   * A click on a heading collapses or expands its category. Default `true`.
   * Without headings, categories stay open.
   */
  collapsible?: boolean;
  /**
   * Categories collapsed at the start: `true` for all, or their names.
   * Default: all open. The toolbox keeps the state across redraws.
   */
  collapsed?: boolean | string[];
  /** Called when a category is collapsed or expanded, e.g. to remember it. */
  onCategoryToggle?: (name: string, collapsed: boolean) => void;
  /**
   * Show the container's scrollbar. Default `false`: hidden, and the edges
   * fade where more tiles wait. Either way the container gets the classes
   * `morphic-toolbox`, `morphic-toolbox-more-above` and
   * `morphic-toolbox-more-below` (while tiles are hidden there) for the
   * app's own styles; the defaults have no weight (`:where()`), so any app
   * rule wins. Works when the container is the element that scrolls.
   */
  scrollbar?: boolean;
  /**
   * How each `custom` element is drawn on the tiles, by element name.
   * Pressing a button, link or input inside one does not drag the tile, and
   * Enter or Space there does not add the block.
   */
  custom?: Record<string, MorphicElementRenderer>;
  /**
   * The element whose text names each tile for screen readers (its
   * `aria-label`), e.g. a `spoken` text element no mode lists; a function
   * gets the toolbox mode and returns the element's name. A block without
   * that element is named by what its tile shows, as without this option.
   */
  label?: string | ((mode: string) => string);
}

export interface MorphicToolboxConfig extends MorphicToolboxDisplayOptions {
  kind?: "flyoutToolbox" | "categoryToolbox";
  /** Show only these blocks, in the HTML toolbox and in Blockly's own. */
  blocks?: string[];
  categories?: MorphicToolboxCategory[];
  /** Header of the HTML toolbox; see {@link MorphicToolboxModeLabel}. */
  modeLabel?: MorphicToolboxModeLabel;
  /** Colour code shown as text on tiles like the codespace does. Default `true`. */
  highlight?: boolean;
  /** Tiles can be dragged with a finger or pen. Default `true`. */
  touch?: boolean;
  /** Tiles can be reached with Tab and added with Enter or Space. Default `true`. */
  keyboard?: boolean;
}

/**
 * Header of the HTML toolbox: `true` shows "Mode: <name>" (the default),
 * `false` none, a string that text, and a function the text it returns for
 * the active mode (`(mode) => mode` shows the bare name).
 */
export type MorphicToolboxModeLabel = boolean | string | ((mode: string) => string);

/** Options for the custom HTML toolbox canvas (mountToolbox). */
export interface MorphicToolboxCanvasOptions extends MorphicToolboxDisplayOptions {
  /** Header of the toolbox; see {@link MorphicToolboxModeLabel}. Defaults to "Mode: <name>". */
  modeLabel?: MorphicToolboxModeLabel;
  /**
   * Colour code shown as text on tiles (`render: "text"`) with its element's
   * `code.<element>.highlighting`, as the codespace does. Default `true`.
   */
  highlight?: boolean;
  /**
   * Tiles can be dragged with a finger or pen into the workspace and the
   * codespace. Default `true`. A tile starts moving when dragged sideways (the
   * toolbox still scrolls up and down) or after a long press.
   */
  touch?: boolean;
  /**
   * Tiles can be reached with Tab and read by screen readers as buttons named
   * after what they show (code as the codespace writes it, text, image alt
   * text). Enter or Space adds the block after
   * the selected one when it fits there, else as a new stack, and selects it,
   * so pressing again builds a chain. Default `true`.
   */
  keyboard?: boolean;
  /** Show only a subset of blocks. Defaults to all blocks in definitions. */
  blocks?: string[];
  /**
   * Category grouping for the toolbox canvas.
   * If omitted, falls back to categories from mount config.
   * If neither is provided, blocks render as a flat list.
   */
  categories?: MorphicToolboxCategory[];
}

export interface MorphicJavaScriptConfig {
  statementPrefix?: string | null;
  statementSuffix?: string | null;
  infiniteLoopTrap?: string | null;
  reservedWords?: string;
}

export interface MorphicMountConfig {
  /**
   * The views' containers, by view name. A view without one is not set up,
   * so the same definitions serve a full page and a small embed. At least one
   * view needs a container. Without a workspace, Blockly runs headless
   * (offscreen) so the block model stays available.
   */
  containers?: Record<string, HTMLElement>;
  /** Short for `containers.workspace`. */
  workspaceContainer?: HTMLElement;
  /** Short for `containers.codespace`. */
  codespaceContainer?: HTMLElement;
  /**
   * Container for the custom HTML toolbox. `mount()` sets the toolbox up in it,
   * which implies `canvasToolbox`.
   */
  toolboxContainer?: HTMLElement;
  /**
   * Container for the generated JavaScript view, a developer tool. `mount()`
   * sets it up hidden; `showCodeEditor()` reveals it.
   */
  codeEditorContainer?: HTMLElement;
  /** Toolbar containers, by view name, set up once the views are ready. */
  toolbars?: Record<string, HTMLElement>;
  /** Theme for the text views and the code editor. */
  editorTheme?: MorphicCodeEditorTheme;
  /** Themes of single text views, by view name, in place of `editorTheme`. */
  themes?: Record<string, MorphicCodeEditorTheme>;
  /** The views, in place of the definitions' `views`. */
  views?: Record<string, MorphicViewKind | MorphicViewDeclaration>;
  /**
   * Link block and code selection across views. On by default when `mount()`
   * sets up more than one view; `false` turns it off, an object configures it.
   */
  selectionSync?: boolean | MorphicSelectionSyncOptions;
  /** Mode definitions — drives automatic element visibility CSS. */
  modes?: MorphicModeDefinition[];
  /**
   * Named per-view mode configurations. Validated at mount. When provided,
   * the initial modes are derived from `preset` (or the first preset).
   */
  presets?: MorphicPresetDefinition[];
  /** Name of the preset applied at mount. Defaults to the first preset. */
  preset?: string;
  /**
   * Called after a preset is applied — at mount and on every `applyPreset` —
   * so the host can lay out pane visibility (the preset shows the views its
   * `views` lists).
   */
  onPresetApplied?: (preset: MorphicPresetDefinition) => void;
  /**
   * Receives every framework warning (definition warnings, modes without
   * CSS, missing Blockly media) instead of the browser console, e.g. to show
   * them in the app's own development mode.
   */
  onWarning?: (message: string) => void;
  /**
   * Called when a value typed into a view is not taken (see
   * `MorphicValueRejection`). The program is unchanged and the input stays
   * open with the class `morphic-value-rejected`; what to tell the person
   * is the app's to decide.
   */
  onValueRejected?: (rejected: MorphicRejectedValue) => void;
  /**
   * Where an image the definitions name is loaded from: a template's `<img>`,
   * an image element's path, a dropdown picture. Return its address, or
   * `undefined` to keep the path (next to the page), e.g. to show images an
   * app keeps in memory: `assetUrl: (path) => blobUrls[path]`.
   */
  assetUrl?: (path: string) => string | undefined;
  toolbox?: MorphicToolboxConfig;
  toolboxLayout?: MorphicToolboxLayout;
  /**
   * When true, Blockly is injected without a built-in toolbox.
   * Use this when calling `mountToolbox()` to avoid Blockly toolbox type conflicts.
   */
  canvasToolbox?: boolean;
  ui?: {
    workspaceClassName?: string | string[];
    toolboxClassName?: string | string[];
  };
  /**
   * One stylesheet per mode, given by hand: mode name to CSS text or a link to
   * a CSS file, e.g. `{ py: pyCss, js: "/modes/js.css" }`. CSS always contains
   * a `{` and a link never does, so each value says which it is.
   */
  modeStyles?: Record<MorphicModeName, string>;
  /**
   * A whole folder of mode stylesheets, e.g. the result of
   * `import.meta.glob('./modes/*.css', { eager: true, query: '?url' })`.
   * Each file styles the mode it is named after; values may be links (`?url`)
   * or CSS text (`?raw`).
   * The framework derives mode names from CSS filenames and loads the stylesheets automatically.
   * Takes precedence over `modeStyles` for the same modes.
   */
  modesFolder?: Record<string, unknown>;
  baseStyle?: MorphicStyleBundle;
  /**
   * Options passed through to Blockly's `inject` (zoom, grid, trashcan, and so
   * on). `media` defaults to `"blockly-media/"` next to the page, filled by
   * the bundler plugin (`morphic-blocks/vite` and others) or
   * `npx morphic-blocks copy-media`, so Blockly never loads from another server
   * unless the host sets it.
   */
  blockly?: Blockly.BlocklyOptions;
  javascript?: MorphicJavaScriptConfig;
  /**
   * How each code element's language is written, keyed by element name.
   * Defaults to the definitions' `code` section.
   */
  code?: Record<string, MorphicCodeElementConfig>;
}

/**
 * Resolved workspace template for a block in a given mode.
 * The template comes from the block's "block" element (or first element as fallback).
 * Used internally by block-view and view-resolver.
 */
export interface MorphicResolvedView {
  mode: MorphicModeName;
  template: string;
  /** Element name the template came from. Used to look up per-element config (e.g. `empty` defaults). */
  elementName?: string;
  inputSlots?: Record<string, MorphicInputSlotDefinition>;
}

/** Line range a single block occupies in the generated code (1-based, inclusive). */
export interface MorphicCodeBlockPosition {
  startLine: number;
  endLine: number;
  /**
   * Character-offset range the block's rendered text occupies in the
   * generated code (0-based, half-open: `[startChar, endChar)`). Provides
   * inline precision so value children sharing a line (e.g. `1 + 2`) can
   * still be distinguished. Used by the codespace to resolve value-slot drops.
   */
  startChar?: number;
  endChar?: number;
  /**
   * True when the block's whole rendered text is a single editable cell
   * (atomic single-field block — `math_number`, `text`, `logic_boolean`, etc.).
   * Used by the codespace's hover background so it can prefer the surrounding
   * non-atomic wrapper (e.g. the whole `1 + 2` expression) instead of
   * highlighting just the atomic value the cursor lands on.
   */
  atomic?: boolean;
  /**
   * Body line range of each statement input declared on this block, keyed by
   * the input name. Includes empty bodies — the start/end line points to the
   * indented body line where children would render. Used by the codespace to
   * resolve drops into empty `for`/`if` bodies.
   */
  statementSlots?: Record<string, { startLine: number; endLine: number }>;
}

/** Maps Blockly block IDs to their positions in the generated code. */
export type MorphicCodeMetadata = Map<string, MorphicCodeBlockPosition>;

/**
 * Edit target for a placeholder range, when its content is an atomic
 * single-field block (shadow, placeholder, or user-attached value block with
 * exactly one field and no nested children). Empty-fallback ranges and
 * multi-field blocks have no `edit` and are not inline-editable.
 */
export interface MorphicPlaceholderEditTarget {
  /** Blockly block id whose field produced the rendered text. */
  blockId: string;
  /** Field name on that block. */
  fieldName: string;
  /** Input UI form to use for editing. */
  fieldType: "text" | "number" | "dropdown";
  /** Dropdown options as `[label, value]` pairs (only when `fieldType === "dropdown"`). */
  options?: [string, string][];
  /**
   * Set when the field's block is a whole value (a number, a name), in a
   * slot or loose: its editor takes any value written as text, which then
   * replaces the block.
   */
  value?: boolean;
}

/**
 * Range in the generated code occupied by a value slot. The codespace overlays
 * an always-on underline on every value position; `kind: "default"` adds dim
 * italic styling for shadow targets and empty fallbacks (framework-supplied
 * defaults), while `kind: "set"` marks user-attached or placeholder content.
 */
export interface MorphicPlaceholderRange {
  /** Inclusive 0-based character offset in `code`. */
  start: number;
  /** Exclusive 0-based character offset in `code`. */
  end: number;
  kind: "default" | "set";
  /** Set when the range is a reference whose name nothing declares; text views mark it. */
  missing?: boolean;
  /** Editing target when the slot contains an atomic single-field block. */
  edit?: MorphicPlaceholderEditTarget;
  /**
   * Set when the range is a *truly empty* value slot (rendered as a `[TYPE]`
   * marker, with no block in it). Identifies the parent block and input so the
   * codespace can resolve a drop into the empty slot — there's no child block
   * to walk up from, unlike an occupied or shadow-filled slot.
   */
  emptySlot?: { parentBlockId: string; inputName: string };
}

/** What `loadText()` returns: how many blocks the text became, or the line that fits no block. */
export type MorphicTextLoadResult = { ok: true; blocks: number } | { ok: false; line: number; message: string };

/**
 * Why a typed value was not taken: no block writes the text (`"no-block"`),
 * it names something nothing declares at that place (`"unknown-name"`), or
 * the slot does not take the value (`"wrong-slot"`).
 */
export type MorphicValueRejection = "no-block" | "unknown-name" | "wrong-slot";

/**
 * What `loadValueText()` returns: how many blocks the text became, or why
 * nothing changed. `name` is the unknown name; `message` says the reason in
 * English, for logs or as a text to start from.
 */
export type MorphicValueLoadResult =
  | { ok: true; blocks: number }
  | { ok: false; reason: MorphicValueRejection; name?: string; message: string };

/** A typed value that was not taken, as `onValueRejected` gets it. */
export interface MorphicRejectedValue {
  /** The view it was typed in. */
  view: string;
  /** The text as typed. */
  text: string;
  reason: MorphicValueRejection;
  /** The name nothing declares, for `"unknown-name"`. */
  name?: string;
  /** The reason in English, for logs or as a text to start from. */
  message: string;
}

/** Where the entries of a repeating slot end in generated text; text views put the slot's buttons there. */
export interface MorphicRepeatRange {
  blockId: string;
  /** The slot's name (the entries' inputs are `<name>_0`, `<name>_1`, …). */
  slotName: string;
  /** How many entries the slot has. */
  count: number;
  /** Character offset right after the last entry (or where the first would be). */
  at: number;
}

/** Result of `generateJavaScriptWithMetadata()`. */
export interface MorphicCodeGenerationResult {
  code: string;
  metadata: MorphicCodeMetadata;
  /** Value-slot ranges with default/set classification. Empty if no value slots emitted. */
  placeholders: MorphicPlaceholderRange[];
  /** Where each repeating slot's entries end in the text. Empty if the text has none. */
  repeats?: MorphicRepeatRange[];
  /**
   * Line range (1-based, inclusive) of each group of connected blocks, a stack
   * in the workspace, in text order. Text views mark these lines with classes.
   */
  groups?: { startLine: number; endLine: number }[];
}

/** Theme configuration for the code editor. */
export interface MorphicCodeEditorTheme {
  /** Editor text size (e.g. "14px"). */
  fontSize?: string;
  /** Editor font family (e.g. "monospace"). */
  fontFamily?: string;
  /** Line spacing multiplier (e.g. 1.5). */
  lineHeight?: number;
  /** Editor background colour. */
  background?: string;
  /** Default text colour. */
  foreground?: string;
  /** Line number column background colour. */
  gutterBackground?: string;
  /** Line number text colour. */
  gutterForeground?: string;
  /** Text selection highlight colour. */
  selectionBackground?: string;
  /**
   * Colour of the line that marks where dragged code would go
   * (`morphic-drop-indicator-above` / `-below`). The app's CSS can set
   * another look for these classes, or none.
   */
  dropIndicator?: string;
  /**
   * A CodeMirror theme (an extension, e.g. `oneDark` from
   * `@codemirror/theme-one-dark`) for the editor's colours. The colours above
   * then default to the theme's; any set here still win. Token colours stay
   * with `highlighting`.
   */
  codemirror?: unknown;
}

/** Ways to delete blocks in a codespace, each on unless set to `false`. */
export interface MorphicCodespaceDeleteOptions {
  /** The ✕ beside each line where a block starts. */
  lineButtons?: boolean;
  /** Delete and Backspace: the block of the cursor's line, or of every selected line. */
  keys?: boolean;
  /** The toolbar button that deletes the blocks of the selected lines. */
  toolbarButton?: boolean;
  /** Backspace in the emptied input of a value: the value leaves its slot, as when it is dragged out on blocks. */
  values?: boolean;
}

/** A view added with `engine.addView()`. */
export interface MorphicViewOptions {
  kind: MorphicViewKind;
  /** Element the view renders into. */
  container: HTMLElement;
  /** The code element the view shows, e.g. `"python"`. */
  element: string;
  /** Unique among the engine's views. */
  name?: string;
  /**
   * Whether the program can be changed in the view. Default `true`. An added
   * workspace follows every change of the one that holds the program and
   * sends its own edits there; a codespace that cannot be edited shows the
   * program as text, read only.
   */
  editable?: boolean;
  /** Right to left or left to right; left out, the view follows the program's workspace or the page. */
  rtl?: boolean;
  /** How blocks are deleted in a codespace. */
  delete?: MorphicCodespaceDeleteOptions;
  /** Colours of a text view, like `editorTheme`. */
  theme?: MorphicCodeEditorTheme;
  /** A toolbar for this view, removed with it. Items default to its kind's. */
  toolbar?: {
    container: HTMLElement;
    items?: MorphicToolbarItem[];
    display?: MorphicToolbarDisplay;
  };
}

/** Controls a view added with `engine.addView()`. */
export interface MorphicViewHandle {
  readonly kind: MorphicViewKind;
  /** The given name, or `view-1`, `view-2`, … when none was given. */
  readonly name: string;
  /** Settles once the view is ready; text views load their editor in the background. */
  readonly ready: Promise<void>;
  /** The code element the view shows. */
  getElement(): string;
  /** Show another code element. */
  show(element: string): void;
  /** Colours of a text view, e.g. when the app switches between light and dark. No effect on a workspace. */
  setTheme(theme: MorphicCodeEditorTheme): void;
  /** Removes the view. `mount()` again removes every added view too. */
  dispose(): void;
}

/** Options for `mountCodeEditor()`. */
export interface MorphicCodeEditorOptions {
  /** Visual theme — the framework provides sensible defaults. */
  theme?: MorphicCodeEditorTheme;
  /** Raw CodeMirror extensions for power users. Appended after the built-in ones. */
  extensions?: unknown[];
  /**
   * Called when the user requests to delete the block at a given 1-based line
   * (via Delete/Backspace, or a click on the gutter ✕), or the blocks of the
   * lines `line` to `lastLine` when several lines are selected.
   * When set, the editor installs a keymap and a delete gutter.
   */
  onDelete?: (line: number, lastLine?: number) => void;
  /** Called when the selected lines change (see `getSelectedLines()`). */
  onLineSelection?: () => void;
  /** With `onDelete`: the ✕ beside each line where a block starts. Default `true`. */
  deleteButtons?: boolean;
  /** With `onDelete`: Delete and Backspace delete. Default `true`. */
  deleteKeys?: boolean;
  /**
   * If provided, a "grip" gutter (⋮⋮) appears on the start line of every block
   * id for which this returns `true`. A press on a grip goes to `onBlockGrab`,
   * and the host moves the block.
   */
  canDragBlock?: (blockId: string) => boolean;
  /** A grip was pressed, with the mouse's main button, a finger, or a pen. */
  onBlockGrab?: (blockId: string, press: PointerEvent, grip: HTMLElement) => void;
  /**
   * Token-level syntax highlighting rules. When set, the editor installs a
   * CodeMirror `ViewPlugin` that emits `Decoration.mark` ranges for keywords,
   * strings, numbers, and line comments per these rules. Swappable at runtime
   * via `setHighlightRules`.
   */
  highlightRules?: MorphicHighlightDefinition;
  /**
   * Called when the user commits an inline placeholder edit. The host should
   * write `newValue` to `edit.fieldName` on the Blockly block identified by
   * `edit.blockId`. Re-codegen + re-render then refresh the codespace.
   */
  /** `false` when the value was not taken; the editor then stays open. */
  onPlaceholderApply?: (edit: MorphicPlaceholderEditTarget, newValue: string) => boolean | void;
  /** A value typed into an empty slot; `false` when it was not taken. */
  onValueApply?: (slot: { parentBlockId: string; inputName: string }, text: string) => boolean;
  /**
   * Backspace in the already empty input of a whole value: take the value
   * away. `false` when there was nothing to take away; the input then stays.
   */
  onValueRemove?: (edit: MorphicPlaceholderEditTarget) => boolean | void;
  /**
   * Called when a plus or minus button of a repeating slot is pressed, with
   * the block, the slot's name and +1 or -1. When set, the editor shows the
   * buttons after each repeating slot's last entry, on the line the pointer
   * is over and on selected lines.
   */
  onRepeat?: (blockId: string, slotName: string, delta: number) => void;
  /**
   * Whether value-slot underline markers are shown in this editor. The codespace
   * uses them as a form-field affordance for inline editing; read-only display
   * surfaces (e.g. the preview editor) should disable them. Default: `true`.
   */
  showPlaceholderMarkers?: boolean;
}

/** Options for `enableSelectionSync()`. */
export interface MorphicSelectionSyncOptions {
  /** Enable block → code direction. Defaults to true. */
  blockToCode?: boolean;
  /** Enable code → block direction. Defaults to true. */
  codeToBlock?: boolean;
}

/** How items render their built-in icon + label pair. */
export type MorphicToolbarDisplay = "icon" | "label" | "both";

/**
 * Runtime context passed to every toolbar item callback. Items use this to
 * read pane state and request a re-render.
 */
export interface MorphicToolbarCtx {
  engine: import("./MorphicBlocks").MorphicBlocks;
  /** The kind of view the toolbar acts on. */
  kind: MorphicViewKind;
  /** Whether the view shows the program without changing it. */
  readOnly: boolean;
  /** The name of the view the toolbar acts on; pass it to engine methods such as `zoomPane`. */
  view: string;
  /** Current rendered text for the bound pane. Empty for workspace pane unless
   * the engine has a codespace/preview mounted to derive text from. */
  getText: () => string;
  /** Triggers the bound pane's re-render (codegen + redraw). */
  refresh: () => void;
}

/** Output of an item's render — string is treated as text content. */
export type MorphicToolbarRender = HTMLElement | string;

/**
 * One toolbar entry. Buttons supply `label` and/or `icon` plus `onClick`;
 * custom widgets supply `render`. `visible` is evaluated on every refresh.
 */
export interface MorphicToolbarItem {
  /** Stable id; reflected as `data-toolbar-id` for CSS targeting. */
  id: string;
  /** Lays out left of the spacer or right of it. Defaults to "left". */
  align?: "left" | "right";
  /** Plain-text label used in `label` / `both` display modes. */
  label?: string;
  /** Inline SVG string used in `icon` / `both` display modes. */
  icon?: string;
  /** Native `title` attribute / tooltip. */
  title?: string;
  /** Button click handler. Omit for non-interactive items (badges, labels). */
  onClick?: (ctx: MorphicToolbarCtx) => void;
  /** Optional predicate; item is omitted when this returns false on refresh. */
  visible?: (ctx: MorphicToolbarCtx) => boolean;
  /** Disable predicate; rendered with `disabled` and reduced opacity. */
  disabled?: (ctx: MorphicToolbarCtx) => boolean;
  /** Escape hatch — fully custom DOM. When set, label/icon/onClick are ignored. */
  render?: (ctx: MorphicToolbarCtx) => MorphicToolbarRender;
}

/** Configuration for `engine.mountToolbar(container, config)`. */
export interface MorphicToolbarConfig {
  /** The view this toolbar acts on, by name. */
  view: string;
  /** Items to render. When omitted, the framework uses
   * `toolbarItems.defaultsFor(<kind of view>)`. To render no items, pass `[]`. */
  items?: MorphicToolbarItem[];
  /** Display mode for items that have both icon and label. Defaults to "icon". */
  display?: MorphicToolbarDisplay;
}
