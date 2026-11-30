import { toModeClassToken } from "./template";
import type {
  MorphicHighlightDefinition,
  MorphicModeDefinition,
  MorphicModeName,
  MorphicStyleBundle,
  MorphicToolboxCategory,
} from "./types";

/**
 * One mode's stylesheet, a link or the CSS itself. Hosts pass `modesFolder` or
 * the `modeStyles` map; the engine merges both into a list of these.
 */
export interface MorphicModeStyle {
  mode: MorphicModeName;
  href?: string;
  cssText?: string;
}

/**
 * Injects the framework's stylesheets into the page. Every helper first checks
 * the page itself for an identical stylesheet, so engines that are created
 * again and again (a remounted component, React's double mount in development,
 * several editors on one page) never stack up copies of the same CSS.
 */
export class MorphicStyleManager {

  /**
   * Injects visibility CSS derived from mode definitions.
   * Hides all morphic elements by default, then shows only those listed
   * in each mode's `elements` array. Developer CSS only needs to handle styling.
   */
  public ensureModeVisibilityStyles(
    modes: MorphicModeDefinition[],
    previousModes?: MorphicModeDefinition[],
  ): void {
    const css = modeVisibilityCss(modes);
    if (previousModes) {
      // Replace the rules the old modes added, or they would keep showing
      // elements a mode no longer lists.
      const previousCss = modeVisibilityCss(previousModes);
      for (const existing of Array.from(document.head.querySelectorAll<HTMLStyleElement>("style[data-morphic-source]"))) {
        if (existing.dataset.morphicSource === "mode-visibility" && existing.textContent === previousCss) {
          existing.textContent = css;
          return;
        }
      }
    }
    addStyle("mode-visibility", css);
  }

  public ensureStyles(
    baseStyle: MorphicStyleBundle | undefined,
    modeStyles: MorphicModeStyle[],
  ): void {
    this.ensureStyleBundle(baseStyle, "base");
    for (const style of modeStyles) {
      this.ensureStyleBundle(style, `mode:${style.mode}`);
    }
  }

  /**
   * Inject the framework-shipped toolbar layout CSS once per document. The
   * stylesheet itself lives at `toolbar.css`; we import it as a string via
   * Vite's `?inline` query so consumers don't need to add a CSS import.
   * Everything visual inherits from the parent by default; CSS variables let
   * the host theme without overriding class selectors.
   */
  public async ensureToolbarStyles(): Promise<void> {
    const mod = await import("./toolbar.css?inline");
    addStyle("toolbar", (mod as { default: string }).default);
  }

  /**
   * Blockly outlines the workspace background with a grey line. It is left
   * out by default and styleable through two CSS variables, e.g.
   * `--morphic-workspace-border-color: #ccc`.
   */
  public ensureWorkspaceStyles(): void {
    addStyle(
      "workspace",
      [
        ".morphic-workspace-root .blocklyMainBackground {",
        "  stroke: var(--morphic-workspace-border-color, transparent);",
        "  stroke-width: var(--morphic-workspace-border-width, 1px);",
        "}",
      ].join("\n"),
    );
  }

  public ensureCategoryStyles(categories: MorphicToolboxCategory[]): void {
    for (const category of categories) {
      if (!category.color) {
        continue;
      }
      const token = toModeClassToken(category.name);
      addStyle(
        `category:${token}`,
        `.morphic-category-${token} { --morphic-category-color: ${category.color}; }`,
      );
    }
  }

  public validateModeCoverage(
    modeStyles: MorphicModeStyle[],
    definitionModes: MorphicModeName[],
    warn: (message: string) => void = console.warn,
  ): void {
    const styleModes = new Set(modeStyles.map((style) => style.mode));
    const missingModes = definitionModes.filter(
      (mode) => !styleModes.has(mode),
    );
    if (missingModes.length > 0) {
      warn(
        `[MorphicBlocks] Modes without explicit CSS definition: ${missingModes.join(", ")}.`,
      );
    }
  }

  private ensureStyleBundle(
    style: MorphicStyleBundle | MorphicModeStyle | undefined,
    sourceName: string,
  ): void {
    if (!style) {
      return;
    }

    if (style.href) {
      addLink(sourceName, style.href);
    }
    if (style.cssText) {
      addStyle(sourceName, style.cssText);
    }
  }
}

/**
 * Token colours for code shown as text on toolbox tiles, per code element:
 * the element's own `highlighting.colors`, or the codespace's defaults.
 */
export function ensureTileHighlightStyles(
  elementName: string,
  colors: MorphicHighlightDefinition["colors"] = {},
): void {
  const scope = `.morphic-block .morphic-element-${toModeClassToken(elementName)}`;
  addStyle(
    `tile-highlight:${elementName}`,
    [
      `${scope} .morphic-tok-keyword { color: ${colors.keyword ?? "#cc7832"}; }`,
      `${scope} .morphic-tok-string { color: ${colors.string ?? "#6a8759"}; }`,
      `${scope} .morphic-tok-number { color: ${colors.number ?? "#6897bb"}; }`,
      `${scope} .morphic-tok-comment { color: ${colors.comment ?? "#808080"}; font-style: italic; }`,
    ].join("\n"),
  );
}

/**
 * Tiles leave up and down swipes to the browser, so the toolbox scrolls; a
 * sideways swipe drags the tile. A long press drags too, so the press must not
 * select text or open the phone's menu. Apps with a sideways toolbox set
 * `touch-action: pan-x` on their tiles.
 */
/**
 * How the text of a dragged tile looks over a codespace: as code, in the
 * font the codespace hands over, coloured like the element. `:where()` gives
 * the rules no weight, so any rule of the app wins.
 */
export function ensureDragTextStyles(elementName: string, colors: MorphicHighlightDefinition["colors"] = {}): void {
  addStyle(
    "drag-text",
    ":where(.morphic-drag-text) { white-space: pre; font: var(--morphic-drag-text-font, 1em ui-monospace, monospace); }",
  );
  const scope = `.morphic-drag-text-${toModeClassToken(elementName)}`;
  addStyle(
    `drag-text:${elementName}`,
    [
      `:where(${scope} .morphic-tok-keyword) { color: ${colors.keyword ?? "#cc7832"}; }`,
      `:where(${scope} .morphic-tok-string) { color: ${colors.string ?? "#6a8759"}; }`,
      `:where(${scope} .morphic-tok-number) { color: ${colors.number ?? "#6897bb"}; }`,
      `:where(${scope} .morphic-tok-comment) { color: ${colors.comment ?? "#808080"}; font-style: italic; }`,
    ].join("\n"),
  );
}

/**
 * A typed value that was not taken stays in its input, marked. `:where()`
 * gives the rule no weight, so any rule of the app wins.
 */
export function ensureRejectedValueStyles(): void {
  addStyle("value-rejected", ":where(.morphic-value-rejected) { outline: 2px solid #d32f2f; outline-offset: 1px; }");
}

/**
 * Code that is dragged in a codespace: the line that marks its new place, in
 * the colour of the view's theme, its old place, where its lines close up
 * and a value fades, and the cursors of the grip. `:where()` gives the rules
 * no weight, so any rule of the app wins.
 */
export function ensureCodeDragStyles(): void {
  const line = "var(--morphic-drop-indicator, #5a86bc)";
  addStyle(
    "code-drag",
    [
      `:where(.morphic-drop-indicator-above) { box-shadow: inset 0 2px 0 0 ${line}; }`,
      `:where(.morphic-drop-indicator-below) { box-shadow: inset 0 -2px 0 0 ${line}; }`,
      ":where(.cm-line.morphic-drag-source) { height: 0; overflow: hidden; }",
      ":where(.cm-gutterElement.morphic-drag-source) { overflow: hidden; visibility: hidden; }",
      ":where(.morphic-drag-source-value) { opacity: 0.35; }",
      // The grip a block is moved by, and the view that takes no block from another.
      ":where(.morphic-grip-marker) { cursor: grab; }",
      ":where(.morphic-grip-marker:active) { cursor: grabbing; }",
      ":where(.morphic-drag-refused) { cursor: not-allowed; }",
      // The codespace takes the block, but not at this spot.
      ":where(.morphic-drag-no-place) { cursor: not-allowed; }",
    ].join("\n"),
  );
}

export function ensureTileTouchStyles(): void {
  addStyle(
    "tile-touch",
    ".morphic-block[data-block-type] { touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }",
  );
}

/**
 * The toolbox's scroll hints: no scrollbar, and a fade at each edge where more
 * tiles wait. `:where()` gives them no weight, so any rule of the app wins.
 */
export function ensureToolboxScrollStyles(): void {
  const hidden = ":where(.morphic-toolbox-hide-scrollbar";
  const fade = (gradient: string) => `mask-image: ${gradient}; -webkit-mask-image: ${gradient};`;
  addStyle(
    "toolbox-scroll",
    [
      `${hidden}) { scrollbar-width: none; }`,
      `${hidden})::-webkit-scrollbar { display: none; }`,
      `${hidden}.morphic-toolbox-more-below) { ${fade("linear-gradient(to bottom, #000 calc(100% - 2rem), transparent)")} }`,
      `${hidden}.morphic-toolbox-more-above) { ${fade("linear-gradient(to top, #000 calc(100% - 2rem), transparent)")} }`,
      `${hidden}.morphic-toolbox-more-above.morphic-toolbox-more-below) { ${fade("linear-gradient(transparent, #000 2rem, #000 calc(100% - 2rem), transparent)")} }`,
      // A fade also hides what reaches past the toolbox: the tile that is dragged out of it.
      `:where(.morphic-toolbox-dragging) { ${fade("none")} }`,
      // A tile held over a view that takes none, or over a spot of a codespace that takes none.
      `:where(.morphic-drag-refused) { cursor: not-allowed; }`,
      `:where(.morphic-drag-no-place) { cursor: not-allowed; }`,
    ].join("\n"),
  );
}

/** Hide every element, then show the ones each mode lists. */
function modeVisibilityCss(modes: MorphicModeDefinition[]): string {
  const lines: string[] = ['[class^="morphic-element-"] { display: none; }'];
  for (const mode of modes) {
    const modeToken = toModeClassToken(mode.name);
    for (const element of mode.elements) {
      const elementToken = toModeClassToken(element);
      lines.push(`.morphic-mode-${modeToken} > .morphic-element-${elementToken} { display: block; }`);
    }
  }
  return lines.join("\n");
}

/** Add a `<style>` unless the page already has one with the same source and CSS. */
function addStyle(source: string, css: string): void {
  for (const existing of Array.from(document.head.querySelectorAll<HTMLStyleElement>("style[data-morphic-source]"))) {
    if (existing.dataset.morphicSource === source && existing.textContent === css) return;
  }
  const styleEl = document.createElement("style");
  styleEl.dataset.morphicSource = source;
  styleEl.textContent = css;
  document.head.appendChild(styleEl);
}

/** Add a stylesheet `<link>` unless the page already links the same file. */
function addLink(source: string, href: string): void {
  for (const existing of Array.from(document.head.querySelectorAll<HTMLLinkElement>("link[data-morphic-source]"))) {
    if (existing.getAttribute("href") === href) return;
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.morphicSource = source;
  document.head.appendChild(link);
}
