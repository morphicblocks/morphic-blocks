import * as Blockly from "blockly";
import { getLifecycleBehavior } from "./behavior-runtime";
import { resolveBlocklyType } from "./block-namespace";
import { openDragLayer, workspaceDropTarget, type TileDropTarget, type TileTextPreview } from "./tile-drop";
import { applyBlockView } from "./block-view";
import { generateTextFromWorkspace } from "./template-codegen";
import { ensureDragTextStyles, ensureTileHighlightStyles, ensureTileTouchStyles, ensureToolboxScrollStyles } from "./styles";
import { tokenMatcher } from "./syntax-highlight";
import { applyFont, measuredFont, readCssFont, type MorphicBlockFont } from "./block-font";
import { resolveElementType, resolveImageSize } from "./element-types";
import {
  normalizeImageValue,
  parseTemplate,
  renderTemplateAsHtml,
  toModeClassToken,
} from "./template";
import type {
  MorphicBehaviorMap,
  MorphicBlockDefinition,
  MorphicElementTypeEntry,
  MorphicModeDefinition,
  MorphicCodeElementConfig,
  MorphicHighlightDefinition,
  MorphicModeName,
  MorphicResolvedView,
  MorphicToolboxCanvasOptions,
  MorphicToolboxCategory,
} from "./types";

/** Numbers the category tile groups, so their ids stay unique on the page. */
let categoryCount = 0;

/** Sideways movement in pixels before a press on a tile becomes a drag. */
const TOUCH_DRAG_DISTANCE = 8;
/** Movement in pixels, any way, before a press with the mouse becomes a drag. */
const MOUSE_DRAG_DISTANCE = 4;
/** How far from the pointer, in pixels, a tile's text is shown over a codespace. */
const DRAG_TEXT_OFFSET = 12;
/** A press held this long, in milliseconds, starts a drag in any direction. */
const LONG_PRESS_MS = 350;
/**
 * How far past a view's edge, in pixels, the view still counts as the one
 * under the pointer once the pointer was over it.
 */
const VIEW_EDGE = 12;
/** On the dragged tile and on the view under it, while that view takes no tile. */
const DRAG_REFUSED_CLASS = "morphic-drag-refused";
/** On the dragged tile while the view under it takes the tile, but not at this spot. */
const DRAG_NO_PLACE_CLASS = "morphic-drag-no-place";

/** Text as HTML with its tokens wrapped in the classes the codespace uses. */
export function highlightedHtml(text: string, rules: MorphicHighlightDefinition): string {
  const matchTokens = tokenMatcher(rules);
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split("\n")
    .map((line) => {
      let html = "";
      let at = 0;
      for (const token of matchTokens(line)) {
        html += escape(line.slice(at, token.from));
        html += `<span class="morphic-tok-${token.kind}">${escape(line.slice(token.from, token.to))}</span>`;
        at = token.to;
      }
      return html + escape(line.slice(at));
    })
    .join("\n");
}

export class MorphicToolboxCanvas {
  private readonly container: HTMLElement;
  private readonly workspaceContainer: HTMLElement;
  private readonly workspace: Blockly.WorkspaceSvg;
  private readonly definitions: Map<string, MorphicBlockDefinition>;
  private readonly blockColors: Map<string, string>;
  private readonly behaviors: MorphicBehaviorMap;
  private readonly elementTypes: Record<string, MorphicElementTypeEntry>;
  private options: MorphicToolboxCanvasOptions;
  private readonly modes: MorphicModeDefinition[];
  private currentMode: MorphicModeName;
  private readonly code: Record<string, MorphicCodeElementConfig>;

  private previewWorkspace?: Blockly.WorkspaceSvg;
  private readonly onPreviewWorkspace?: (workspace: Blockly.WorkspaceSvg) => void;
  private previewContainer?: HTMLDivElement;
  /** The preview workspace's own theme and font, before any tile font. */
  private previewBase?: { theme: Blockly.Theme; font: MorphicBlockFont };

  /** Targets besides the workspace, such as codespaces, for touch drags. */
  private readonly dropTargets: () => TileDropTarget[];
  private readonly workspaceTarget: TileDropTarget;
  /** Ends the drag of a tile that is going on, without a drop. */
  private endDrag: (() => void) | undefined;
  /** Names of the collapsed categories; kept across redraws. */
  private readonly collapsedCategories = new Set<string>();
  /** Each drawn category's parts, to collapse or expand without a redraw. */
  private categoryParts: { name: string; group: HTMLElement; heading?: HTMLElement; tiles: HTMLElement; tab?: HTMLElement }[] = [];
  /** The category shown with the `"tabs"` layout; the first one until chosen. */
  private activeCategory?: string;
  /** Tiles under their categories, or one list; presets switch it. */
  private grouped: boolean;
  private readonly onScroll = () => this.showScrollHints();
  private readonly resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.showScrollHints()) : undefined;
  /** Adds a tile's block when the tile is chosen with the keyboard. */
  private readonly onChoose?: (blockType: string) => void;

  constructor(params: {
    container: HTMLElement;
    workspaceContainer: HTMLElement;
    workspace: Blockly.WorkspaceSvg;
    definitions: Map<string, MorphicBlockDefinition>;
    blockColors: Map<string, string>;
    behaviors: MorphicBehaviorMap;
    elementTypes?: Record<string, MorphicElementTypeEntry>;
    mode: MorphicModeName;
    modes?: MorphicModeDefinition[];
    /** Code element settings; their highlighting colours code shown as text. */
    code?: Record<string, MorphicCodeElementConfig>;
    options?: MorphicToolboxCanvasOptions;
    /** Whether tiles are grouped under the categories. Default `true`. */
    grouped?: boolean;
    /** Called once with the hidden workspace used to draw block previews. */
    onPreviewWorkspace?: (workspace: Blockly.WorkspaceSvg) => void;
    dropTargets?: () => TileDropTarget[];
    onChoose?: (blockType: string) => void;
  }) {
    this.container = params.container;
    this.workspaceContainer = params.workspaceContainer;
    this.workspace = params.workspace;
    this.onPreviewWorkspace = params.onPreviewWorkspace;
    this.definitions = params.definitions;
    this.blockColors = params.blockColors;
    this.behaviors = params.behaviors;
    this.elementTypes = params.elementTypes ?? {};
    this.code = params.code ?? {};
    this.currentMode = params.mode;
    this.modes = params.modes ?? [];
    this.options = params.options ?? {};
    this.grouped = params.grouped ?? true;
    this.dropTargets = params.dropTargets ?? (() => []);
    this.workspaceTarget = workspaceDropTarget(
      this.workspaceContainer,
      this.workspace,
      () => this.workspace,
      (blockType) => resolveBlocklyType(blockType, this.definitions),
    );
    const collapsed = this.options.collapsed;
    const names = collapsed === true ? (this.options.categories ?? []).map((c) => c.name) : collapsed || [];
    for (const name of names) this.collapsedCategories.add(name);
    this.onChoose = params.onChoose;

    this.container.classList.add("morphic-toolbox");
    if (this.options.scrollbar !== true) {
      ensureToolboxScrollStyles();
      this.container.classList.add("morphic-toolbox-hide-scrollbar");
    }
    this.container.addEventListener("scroll", this.onScroll, { passive: true });
    this.resizeObserver?.observe(this.container);

    this.render();
  }

  /** Group the tiles under the categories (`true`) or show one list, from the next render on. */
  setGrouped(grouped: boolean): void {
    this.grouped = grouped;
  }

  /** Show only these blocks (all when `undefined`) from the next render on. */
  setBlocks(blocks: string[] | undefined): void {
    this.options = { ...this.options, blocks };
  }

  rerender(mode: MorphicModeName): void {
    this.currentMode = mode;
    this.render();
  }

  dispose(): void {
    this.endDrag?.();
    this.workspaceTarget.leave?.();
    this.container.removeEventListener("scroll", this.onScroll);
    this.resizeObserver?.disconnect();
    this.container.classList.remove(
      "morphic-toolbox",
      "morphic-toolbox-hide-scrollbar",
      "morphic-toolbox-more-above",
      "morphic-toolbox-more-below",
      "morphic-toolbox-stacked",
      "morphic-toolbox-tabs",
    );
    this.container.innerHTML = "";
    if (this.previewWorkspace) {
      this.previewWorkspace.dispose();
      this.previewWorkspace = undefined;
      this.previewBase = undefined;
    }
    if (this.previewContainer?.parentNode) {
      this.previewContainer.parentNode.removeChild(this.previewContainer);
      this.previewContainer = undefined;
    }
  }

  /**
   * Draw the tiles and publish the width of the widest block or code shown
   * as text as `--morphic-toolbox-block-width` on the container. The layout
   * stays the app's: one that wants every tile to fit gives the container
   * `min-width: calc(var(--morphic-toolbox-block-width) + <padding>)` and
   * lets its column grow to it (`minmax(250px, min-content)`). Only blocks and
   * code count, neither of which wraps, so long descriptions do not widen it.
   */
  private render(): void {
    this.widestBlock = 0;
    this.renderTiles();
    // Code shown as text is measured once it is on the page; one the mode
    // hides has no width. A toolbox hidden while drawing measures none.
    for (const code of Array.from(this.container.querySelectorAll<HTMLElement>("[data-morphic-text-code]"))) {
      this.widestBlock = Math.max(this.widestBlock, code.scrollWidth);
    }
    this.container.style.setProperty("--morphic-toolbox-block-width", `${Math.ceil(this.widestBlock)}px`);
    // Collapsed only now, so the width counts every category and opening one
    // never widens the toolbox.
    this.showCategories();
  }

  /** Widest block or code text on a tile in the current render, in pixels. */
  private widestBlock = 0;

  private renderTiles(): void {
    this.container.innerHTML = "";

    const modeLabel = this.options.modeLabel ?? true;
    const labelText =
      typeof modeLabel === "function"
        ? modeLabel(this.currentMode)
        : typeof modeLabel === "string"
          ? modeLabel
          : modeLabel
            ? `Mode: ${this.currentMode}`
            : "";
    if (labelText) {
      const header = document.createElement("div");
      header.className = "morphic-toolbox-header";
      const label = document.createElement("span");
      label.className = "morphic-toolbar-label";
      label.textContent = labelText;
      header.appendChild(label);
      this.container.appendChild(header);
    }

    const blockIds = this.resolveBlockIds();
    const categories = this.grouped ? (this.options.categories ?? []) : [];
    this.categoryParts = [];
    const tabs = this.options.layout === "tabs";
    this.container.classList.toggle("morphic-toolbox-tabs", tabs);
    this.container.classList.toggle("morphic-toolbox-stacked", !tabs);
    // Tabs: one list of the category names, filled below, above the tiles.
    const tabList = tabs && categories.length > 0 ? document.createElement("div") : undefined;
    if (tabList) {
      tabList.className = "morphic-category-tabs";
      tabList.setAttribute("role", "tablist");
      this.container.appendChild(tabList);
    }

    if (categories.length === 0) {
      for (const id of blockIds) {
        const def = this.definitions.get(id);
        if (def) this.container.appendChild(this.createTile(def));
      }
      return;
    }

    const categorized = new Set<string>();

    for (const category of categories) {
      const ids = this.resolveCategoryBlockIds(category, blockIds);
      if (ids.length === 0) continue;

      const group = document.createElement("div");
      group.setAttribute("data-category", toModeClassToken(category.name));
      if (category.color) {
        group.style.setProperty("--morphic-category-color", category.color);
      }
      const tiles = document.createElement("div");
      tiles.className = "morphic-category-tiles";
      tiles.id = `morphic-category-${++categoryCount}`;
      let heading: HTMLElement | undefined;
      let tab: HTMLElement | undefined;
      if (tabList) {
        tab = document.createElement("button");
        tab.className = "morphic-category-tab";
        (tab as HTMLButtonElement).type = "button";
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", tiles.id);
        tab.textContent = category.name;
        if (category.color) tab.style.setProperty("--morphic-category-color", category.color);
        tab.addEventListener("click", () => {
          this.activeCategory = category.name;
          this.showCategories();
        });
        tabList.appendChild(tab);
        tiles.setAttribute("role", "tabpanel");
      } else if (this.options.categoryHeadings !== false) {
        // A button when it collapses the category, so the keyboard reaches it.
        const collapsible = this.options.collapsible !== false;
        heading = document.createElement(collapsible ? "button" : "div");
        heading.className = "morphic-category-heading";
        heading.textContent = category.name;
        if (collapsible) {
          (heading as HTMLButtonElement).type = "button";
          heading.setAttribute("aria-controls", tiles.id);
          heading.addEventListener("click", () => this.toggleCategory(category.name));
        } else {
          heading.setAttribute("role", "heading");
          heading.setAttribute("aria-level", "3");
        }
        group.appendChild(heading);
      }
      this.categoryParts.push({ name: category.name, group, heading, tiles, tab });

      for (const id of ids) {
        const def = this.definitions.get(id);
        if (def) {
          tiles.appendChild(this.createTile(def));
          categorized.add(id);
        }
      }

      group.appendChild(tiles);
      this.container.appendChild(group);
    }

    // Append any blocks not covered by a category
    for (const id of blockIds) {
      if (!categorized.has(id)) {
        const def = this.definitions.get(id);
        if (def) this.container.appendChild(this.createTile(def));
      }
    }
  }

  /** Collapse or expand a category, without drawing the tiles again. */
  private toggleCategory(name: string): void {
    const collapsed = !this.collapsedCategories.delete(name);
    if (collapsed) this.collapsedCategories.add(name);
    this.showCategories();
    this.options.onCategoryToggle?.(name, collapsed);
  }

  /** Mark the container while tiles wait above or below its visible part. */
  private showScrollHints(): void {
    const { scrollTop, clientHeight, scrollHeight } = this.container;
    this.container.classList.toggle("morphic-toolbox-more-above", scrollTop > 1);
    this.container.classList.toggle("morphic-toolbox-more-below", scrollTop + clientHeight < scrollHeight - 1);
  }

  /**
   * Hide the tiles of collapsed categories and tell their headings; with
   * tabs, show only the chosen category.
   */
  private showCategories(): void {
    this.showCategoryState();
    this.showScrollHints();
  }

  private showCategoryState(): void {
    if (this.options.layout === "tabs") {
      const active = this.categoryParts.find((part) => part.name === this.activeCategory) ?? this.categoryParts[0];
      for (const part of this.categoryParts) {
        part.group.hidden = part !== active;
        part.tab?.setAttribute("aria-selected", String(part === active));
      }
      return;
    }
    // Without headings nothing could open a collapsed category again.
    const collapsible = this.options.collapsible !== false && this.options.categoryHeadings !== false;
    for (const { name, group, heading, tiles } of this.categoryParts) {
      const collapsed = collapsible && this.collapsedCategories.has(name);
      tiles.hidden = collapsed;
      group.toggleAttribute("data-collapsed", collapsed);
      if (heading?.tagName === "BUTTON") heading.setAttribute("aria-expanded", String(!collapsed));
    }
  }

  private createTile(definition: MorphicBlockDefinition): HTMLElement {
    const modeToken = toModeClassToken(this.currentMode);
    const idToken = toModeClassToken(definition.identifier);
    const color = this.blockColors.get(definition.identifier);

    const tile = document.createElement("div");
    tile.setAttribute("data-block-type", definition.identifier);
    tile.className = `morphic-block morphic-mode-${modeToken} morphic-block-${idToken}`;
    if (color) {
      tile.style.setProperty("--morphic-block-color", color);
    }

    const activeMode = this.modes.find((m) => m.name === this.currentMode);
    const modeOrder = activeMode?.elements ?? [];
    const allEntries = Object.entries(definition.elements);
    const sortedEntries = [
      ...modeOrder.map((name) => allEntries.find(([key]) => key === name)).filter((e): e is [string, string] => e !== undefined),
      ...allEntries.filter(([key]) => !modeOrder.includes(key)),
    ];

    for (const [elementName, content] of sortedEntries) {
      const el = document.createElement("div");
      el.className = `morphic-element-${toModeClassToken(elementName)}`;

      const elementEntry = this.elementTypes[elementName];
      const elementType = resolveElementType(elementEntry);
      const isCodeElement = elementType === "code";
      const isImageElement = elementType === "image";
      // The mode says how each code element is drawn; blocks unless it says text.
      const modeRender = this.modes.find((mode) => mode.name === this.currentMode)?.render;
      const asBlock = isCodeElement && modeRender?.[elementName] !== "text-based";

      // For type "image", auto-wrap file paths into <img> tags using the
      // per-element `size` config (or 16×16 default).
      const resolvedContent = isImageElement
        ? normalizeImageValue(content, resolveImageSize(elementEntry))
        : content;

      if (elementType === "custom") {
        el.dataset.morphicCustom = "";
        const renderer = this.options.custom?.[elementName];
        const drawn = renderer?.(content, { block: definition.identifier, element: elementName, mode: this.currentMode }) ?? content;
        if (typeof drawn === "string") el.textContent = drawn;
        else el.appendChild(drawn);
      } else if (asBlock) {
        this.syncPreviewFont(elementName);
        const svg = this.createBlockPreviewSvg(definition, this.currentMode, elementName);
        if (svg) {
          el.appendChild(svg);
        } else {
          el.innerHTML = renderTemplateAsHtml(parseTemplate(resolvedContent));
        }
      } else if (isCodeElement) {
        el.dataset.morphicTextCode = "";
        const text = this.createCodeText(definition, this.currentMode, elementName);
        const rules = this.options.highlight === false ? undefined : this.code[elementName]?.highlighting;
        if (text !== null && rules) {
          // Coloured like the codespace colours this element.
          ensureTileHighlightStyles(elementName, rules.colors);
          el.innerHTML = highlightedHtml(text, rules);
        } else if (text !== null) {
          el.textContent = text;
        } else {
          el.innerHTML = renderTemplateAsHtml(parseTemplate(resolvedContent));
        }
      } else {
        el.innerHTML = renderTemplateAsHtml(parseTemplate(resolvedContent));
      }

      tile.appendChild(el);
    }

    // The browser's own drag of a picture or of text in the tile would end this one.
    tile.addEventListener("dragstart", (e: DragEvent) => e.preventDefault());
    if (this.options.touch !== false) ensureTileTouchStyles();
    this.attachDrag(tile, definition.identifier);
    if (this.options.keyboard !== false) {
      tile.tabIndex = 0;
      tile.setAttribute("role", "button");
      tile.setAttribute("aria-label", this.tileName(definition, modeOrder));
      tile.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.target !== tile) return;
        e.preventDefault();
        this.onChoose?.(definition.identifier);
      });
    }

    return tile;
  }

  /**
   * What a screen reader calls the tile: what the tile shows, in the mode's
   * order. Code is read as the codespace would write it, text as it is, and
   * images by their alt text. The identifier when the mode shows nothing.
   */
  private tileName(definition: MorphicBlockDefinition, modeOrder: string[]): string {
    const { label } = this.options;
    const labelElement = typeof label === "function" ? label(this.currentMode) : label;
    const labelContent = labelElement === undefined ? undefined : definition.elements[labelElement];
    if (labelContent !== undefined) {
      const holder = document.createElement("div");
      holder.innerHTML = labelContent;
      const text = holder.textContent?.trim();
      if (text) return text;
    }
    const parts: string[] = [];
    for (const name of modeOrder) {
      const content = definition.elements[name];
      if (content === undefined) continue;
      const type = resolveElementType(this.elementTypes[name]);
      // A custom element's controls are named on their own.
      if (type === "custom") continue;
      if (type === "code") {
        const code = this.createCodeText(definition, this.currentMode, name);
        if (code?.trim()) parts.push(code.trim());
        continue;
      }
      const holder = document.createElement("div");
      holder.innerHTML = type === "image" ? normalizeImageValue(content, resolveImageSize(this.elementTypes[name])) : content;
      const text = type === "image"
        ? Array.from(holder.querySelectorAll("img"), (img) => img.alt).join(" ").trim()
        : holder.textContent?.trim();
      if (text) parts.push(text);
    }
    return parts.join(", ") || definition.identifier;
  }

  /** The target under a point: a codespace or an added workspace, else the workspace. */
  private dropTargetAt(x: number, y: number): TileDropTarget | undefined {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return undefined;
    return [...this.dropTargets(), this.workspaceTarget].find((target) => target.element.contains(hit));
  }

  /**
   * The target for a dragged tile at a point, and the point in it. A view
   * that was just left stays the target a little past its edge: views lie
   * side by side with a divider between them, and there the tile would show
   * as a tile again for a moment, or flicker when it is held on the line.
   * Over the toolbox, or over another view, the old one is left at once.
   */
  private heldTargetAt(x: number, y: number, held: TileDropTarget | undefined): { target: TileDropTarget | undefined; x: number; y: number } {
    const target = this.dropTargetAt(x, y);
    if (target || !held) return { target, x, y };
    const hit = document.elementFromPoint(x, y);
    if (hit && this.container.contains(hit)) return { target, x, y };
    const box = held.element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return { target, x, y };
    if (x < box.left - VIEW_EDGE || x >= box.right + VIEW_EDGE || y < box.top - VIEW_EDGE || y >= box.bottom + VIEW_EDGE) return { target, x, y };
    return {
      target: held,
      x: Math.min(Math.max(x, box.left), box.right - 1),
      y: Math.min(Math.max(y, box.top), box.bottom - 1),
    };
  }

  /**
   * Drag a tile: a copy of the tile follows the pointer and the block is made
   * where it is let go. The mouse drags once it moves; a finger or pen once it
   * moves sideways or is held, since up and down scrolls the toolbox.
   */
  private attachDrag(tile: HTMLElement, blockType: string): void {
    tile.addEventListener("pointerdown", (down: PointerEvent) => {
      const mouse = down.pointerType === "mouse";
      if (!down.isPrimary || (mouse ? down.button !== 0 : this.options.touch === false)) return;
      // A press on a control inside a custom element is for the control, not a drag.
      if (isCustomControl(down.target)) return;
      // A drag whose end never arrived ends where the next one starts.
      this.endDrag?.();

      const rect = tile.getBoundingClientRect();
      let ghost: HTMLElement | undefined;
      let target: TileDropTarget | undefined;
      // The block as text, shown over a codespace in place of the tile's copy.
      let written: { element: string; holder: HTMLElement } | undefined;
      let last = { x: down.clientX, y: down.clientY };

      // Where the copy's own coordinates start and how they scale: a toolbox
      // inside a zoomed or transformed element moves them.
      let origin = { x: 0, y: 0 };
      let scale = 1;
      let size = 1;
      let frame = 0;

      // What follows the pointer sits in a layer of its own, shown on top of
      // the page: a toolbox that scrolls, fades its edge, or lies under
      // another pane would otherwise cut it off.
      let layer: HTMLElement | undefined;

      const start = () => {
        if (ghost) return;
        layer = this.createDragLayer();
        ghost = tile.cloneNode(true) as HTMLElement;
        ghost.classList.add("morphic-drag-ghost");
        ghost.removeAttribute("tabindex");
        Object.assign(ghost.style, {
          position: "fixed",
          left: "0",
          top: "0",
          margin: "0",
          pointerEvents: "none",
          zIndex: "2147483647",
          // A transition on the app's tiles would trail every move.
          transition: "none",
          animation: "none",
          transformOrigin: "0 0",
        });
        layer.appendChild(ghost);
        const at0 = ghost.getBoundingClientRect();
        ghost.style.left = "100px";
        scale = (ghost.getBoundingClientRect().left - at0.left) / 100 || 1;
        origin = { x: at0.left, y: at0.top };
        Object.assign(ghost.style, {
          left: `${(rect.left - origin.x) / scale}px`,
          top: `${(rect.top - origin.y) / scale}px`,
          width: `${rect.width / scale}px`,
        });
        // On top of the page nothing around the toolbox sizes the copy any
        // more: a toolbox that is zoomed or scaled shows its tiles in another
        // size than the copy, which is made up here.
        const shown = (of: HTMLElement, width: number) => (of.offsetWidth > 0 && width > 0 ? width / of.offsetWidth : 1);
        size = shown(tile, rect.width) / shown(ghost, ghost.getBoundingClientRect().width);
        if (Math.abs(size - 1) < 0.01) size = 1;
        else ghost.style.width = `${rect.width / scale / size}px`;
        follow();
      };
      const longPress = mouse ? 0 : window.setTimeout(start, LONG_PRESS_MS);

      /** Show the block as a code element writes it, beside the pointer; nothing takes it away. */
      const write = (look: TileTextPreview | undefined) => {
        if (written && written.element !== look?.element) {
          written.holder.remove();
          written = undefined;
        }
        if (!look) return;
        if (!written) {
          const holder = this.createDragText(blockType, look.element);
          if (!holder) return;
          (layer ?? this.container).appendChild(holder);
          written = { element: look.element, holder };
        }
        if (look.font) written.holder.style.setProperty("--morphic-drag-text-font", look.font);
        written.holder.style.transform = `translate(${(last.x - origin.x) / scale + DRAG_TEXT_OFFSET}px, ${(last.y - origin.y) / scale + DRAG_TEXT_OFFSET}px)`;
      };

      // At most once per frame: finding the target makes the browser lay out.
      const follow = () => {
        if (!ghost || frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (!ghost) return;
          const moved = `translate(${(last.x - down.clientX) / scale}px, ${(last.y - down.clientY) / scale}px)`;
          ghost.style.transform = size === 1 ? moved : `${moved} scale(${size})`;
          const at = this.heldTargetAt(last.x, last.y, target);
          const next = at.target;
          if (next !== target) {
            target?.element.classList.remove(DRAG_REFUSED_CLASS);
            target?.leave?.();
          }
          target = next;
          // A view that takes no tile says so: on the tile, which the pointer
          // belongs to for the drag, and on the view under it.
          const refused = target?.takes?.() === false;
          tile.classList.toggle(DRAG_REFUSED_CLASS, refused);
          target?.element.classList.toggle(DRAG_REFUSED_CLASS, refused);
          // The tile turns into what the view under it shows: over a workspace
          // the view draws the block itself, over a codespace the block is written.
          const look = target?.preview?.();
          write(typeof look === "object" ? look : undefined);
          ghost.style.visibility = look === "block" || written ? "hidden" : "";
          const placed = target?.over?.(at.x, at.y, blockType, written?.holder.textContent ?? undefined);
          // The text at its place says it all; beside the pointer it would
          // lie over that text. Where the block would not go, it stays.
          if (written) written.holder.style.visibility = placed === true ? "hidden" : "";
          tile.classList.toggle(DRAG_NO_PLACE_CLASS, placed === false);
        });
      };

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        // Nothing presses any more: the pointer was let go where the page
        // was not told (outside the window, or while the browser held it).
        if (e.buttons === 0) {
          finish(false);
          return;
        }
        last = { x: e.clientX, y: e.clientY };
        const dx = Math.abs(e.clientX - down.clientX);
        const dy = Math.abs(e.clientY - down.clientY);
        // Up and down with a finger belongs to the browser, which scrolls the toolbox.
        if (!ghost && (mouse ? Math.max(dx, dy) < MOUSE_DRAG_DISTANCE : dx < TOUCH_DRAG_DISTANCE || dy > dx)) return;
        window.clearTimeout(longPress);
        start();
        follow();
      };
      // Once dragging, the page must not scroll under the finger.
      const onTouchMove = (e: TouchEvent) => {
        if (ghost) e.preventDefault();
      };
      const prevent = (e: Event) => e.preventDefault();
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") finish(false);
      };

      let over = false;
      const finish = (drop: boolean, x = last.x, y = last.y) => {
        if (over) return;
        over = true;
        if (this.endDrag === cancel) this.endDrag = undefined;
        window.clearTimeout(longPress);
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", end, true);
        window.removeEventListener("pointercancel", end, true);
        tile.removeEventListener("touchmove", onTouchMove);
        tile.removeEventListener("contextmenu", prevent);
        document.removeEventListener("selectstart", prevent);
        window.removeEventListener("keydown", onKey, true);
        if (tile.hasPointerCapture?.(down.pointerId)) tile.releasePointerCapture(down.pointerId);
        cancelAnimationFrame(frame);
        // The target the tile is let go over still shows where the block goes,
        // and puts it there; it is left after that.
        const at = drop && ghost ? this.heldTargetAt(x, y, target) : undefined;
        const under = at?.target;
        const into = under?.takes?.() === false ? undefined : under;
        const dragged = ghost !== undefined;
        // What follows the pointer goes whatever a view does when it is left.
        try {
          if (target !== into) target?.leave?.();
        } finally {
          tile.classList.remove(DRAG_REFUSED_CLASS, DRAG_NO_PLACE_CLASS);
          target?.element.classList.remove(DRAG_REFUSED_CLASS);
          write(undefined);
          ghost?.remove();
          ghost = undefined;
          layer?.remove();
          layer = undefined;
          this.container.classList.remove("morphic-toolbox-dragging");
        }
        if (!dragged) return;
        // The click that ends a drag with the mouse is no press on the tile.
        if (mouse) {
          const swallow = (e: Event) => e.stopPropagation();
          tile.addEventListener("click", swallow, { capture: true, once: true });
          window.setTimeout(() => tile.removeEventListener("click", swallow, true), 0);
        }
        try {
          into?.drop(blockType, at!.x, at!.y);
        } finally {
          into?.leave?.();
        }
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId === down.pointerId) finish(e.type === "pointerup", e.clientX, e.clientY);
      };
      const cancel = () => finish(false);
      this.endDrag = cancel;

      // The tile holds the pointer for the drag, so the views under it take no
      // part. The drag itself listens on the window: a browser can take the
      // pointer from the tile without a word, and what follows the pointer
      // would then stay on the page with nothing left to end it.
      tile.setPointerCapture?.(down.pointerId);
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", end, true);
      window.addEventListener("pointercancel", end, true);
      tile.addEventListener("touchmove", onTouchMove, { passive: false });
      tile.addEventListener("contextmenu", prevent);
      // Moving the mouse with the button down would select the page's text.
      document.addEventListener("selectstart", prevent);
      window.addEventListener("keydown", onKey, true);
    });
  }

  /**
   * The layer a dragged tile is shown in. It stays inside the toolbox, so the
   * toolbox's and the mode's styles reach the copy, but the browser draws it
   * on top of the page (as a popover), where nothing around the toolbox cuts
   * it off. A browser without that keeps it in the toolbox, which then drops
   * the fade at its edges for as long as the drag lasts.
   */
  private createDragLayer(): HTMLElement {
    const { layer, onTop } = openDragLayer(this.container);
    if (!onTop) this.container.classList.add("morphic-toolbox-dragging");
    return layer;
  }

  /** The block as a code element writes it, as what follows the pointer over a codespace. */
  private createDragText(blockType: string, elementName: string): HTMLElement | null {
    const definition = this.definitions.get(blockType);
    // What is dragged shows as it will read in the codespace after the drop.
    const text = definition ? this.createCodeText(definition, this.currentMode, elementName, true)?.trimEnd() : undefined;
    if (!text) return null;
    const holder = document.createElement("div");
    holder.className = `morphic-drag-text morphic-drag-text-${toModeClassToken(elementName)}`;
    Object.assign(holder.style, { position: "fixed", left: "0", top: "0", margin: "0", pointerEvents: "none", zIndex: "2147483647" });
    const rules = this.options.highlight === false ? undefined : this.code[elementName]?.highlighting;
    ensureDragTextStyles(elementName, rules?.colors);
    if (rules) holder.innerHTML = highlightedHtml(text, rules);
    else holder.textContent = text;
    return holder;
  }

  private ensurePreviewWorkspace(): Blockly.WorkspaceSvg {
    if (this.previewWorkspace) return this.previewWorkspace;
    this.previewContainer = document.createElement("div");
    this.previewContainer.style.cssText =
      "position:absolute;left:-9999px;top:-9999px;width:800px;height:600px;overflow:hidden;";
    document.body.appendChild(this.previewContainer);
    // Options hold the host's own settings; the live theme may be one the
    // engine derived for a mode's font, which each tile sets again anyway.
    const host = this.workspace.options;
    this.previewWorkspace = Blockly.inject(this.previewContainer, {
      scrollbars: false,
      // Load media from wherever the host's workspace does, never from
      // Blockly's default server. Nothing plays here, so no sounds at all.
      media: host.pathToMedia,
      sounds: false,
      // Draw tiles the way the host's workspace draws its blocks.
      renderer: host.renderer,
      rendererOverrides: host.rendererOverrides ?? undefined,
      theme: host.theme,
      rtl: host.RTL,
    });
    this.onPreviewWorkspace?.(this.previewWorkspace);
    return this.previewWorkspace;
  }

  /**
   * The tile shows a copy of the rendered block outside Blockly, so its text
   * takes the font the tile's CSS gives that element. Measure with that font.
   */
  private syncPreviewFont(elementName: string): void {
    const ws = this.ensurePreviewWorkspace();
    this.previewBase ??= { theme: ws.getTheme(), font: measuredFont(ws) };
    const font = readCssFont(
      this.container,
      [
        ["morphic-block", `morphic-mode-${toModeClassToken(this.currentMode)}`],
        [`morphic-element-${toModeClassToken(elementName)}`],
        [ws.getRenderer().getClassName(), ws.getTheme().getClassName()],
      ],
      this.previewBase.font,
    );
    applyFont(ws, this.previewBase.theme, this.previewBase.font, font);
  }

  /**
   * A block for one code element of a tile, built like a workspace block,
   * slot defaults included, in the hidden tile workspace. Not drawn yet.
   */
  private createPreviewBlock(
    definition: MorphicBlockDefinition,
    mode: MorphicModeName,
    elementName: string,
  ): Blockly.BlockSvg {
    const ws = this.ensurePreviewWorkspace();
    const block = ws.newBlock(
      resolveBlocklyType(definition.identifier, this.definitions),
    ) as Blockly.BlockSvg;

    const color = this.blockColors.get(definition.identifier);
    if (color) block.setColour(color);

    // Each code element on the tile is drawn from its own template.
    const view: MorphicResolvedView = {
      mode,
      template: definition.elements[elementName] ?? "",
      elementName,
      inputSlots: definition.inputSlots,
    };
    applyBlockView({
      block,
      definition,
      view,
      mode: "block",
      context: "toolbox",
      // Slot defaults too, so the tile shows the block as it will be dropped.
      elementTypes: this.elementTypes,
      resolveBlocklyType: (ref) => resolveBlocklyType(ref, this.definitions),
    });

    // Invoke onViewApplied to add fields (dropdowns, number inputs, etc.)
    const lifecycle = getLifecycleBehavior(
      this.behaviors[definition.identifier],
    );
    lifecycle?.onViewApplied?.(block, {
      Blockly,
      workspace: ws,
      element: elementName,
      mode,
      context: "toolbox",
      definition,
    });
    return block;
  }

  /**
   * A code element shown as text reads exactly like the codespace would
   * write the block: field values, slot defaults and all.
   */
  private createCodeText(
    definition: MorphicBlockDefinition,
    mode: MorphicModeName,
    elementName: string,
    /** As a codespace writes the block: with what the language puts into a body without blocks. */
    asCode = false,
  ): string | null {
    try {
      const block = this.createPreviewBlock(definition, mode, elementName);
      const { code } = generateTextFromWorkspace(
        block.workspace,
        mode,
        this.definitions,
        this.elementTypes,
        this.modes,
        elementName,
        // A tile shows the block, not runnable code, so an empty body stays empty.
        { emptyStatements: asCode },
      );
      block.dispose(false);
      return code;
    } catch {
      return null;
    }
  }

  private createBlockPreviewSvg(
    definition: MorphicBlockDefinition,
    mode: MorphicModeName,
    elementName: string,
  ): SVGSVGElement | null {
    try {
      const ws = this.ensurePreviewWorkspace();
      const block = this.createPreviewBlock(definition, mode, elementName);

      // Slot defaults were attached before the block had an SVG, so they
      // need theirs too.
      for (const part of block.getDescendants(false) as Blockly.BlockSvg[]) {
        part.initSvg();
        part.queueRender();
      }
      block.render();

      const svgRoot = block.getSvgRoot();
      if (!svgRoot) {
        block.dispose(false);
        return null;
      }

      const bbox = svgRoot.getBBox();
      const clone = svgRoot.cloneNode(true) as SVGGElement;

      const pad = 4;
      const svg = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
      );
      const width = Math.ceil(bbox.width + pad * 2);
      this.widestBlock = Math.max(this.widestBlock, width);
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(Math.ceil(bbox.height + pad * 2)));
      svg.setAttribute(
        "viewBox",
        `${bbox.x - pad} ${bbox.y - pad} ${bbox.width + pad * 2} ${bbox.height + pad * 2}`,
      );
      // Blockly scopes its block CSS (text colour, editable field boxes, the
      // block font) to its renderer and theme classes, which sit on the
      // workspace's injection div. The copy leaves that div, so it carries them.
      svg.setAttribute("class", `${ws.getRenderer().getClassName()} ${ws.getTheme().getClassName()}`);
      // Blockly lays out right to left blocks itself and draws their text left
      // to right (its container is always dir="ltr"). A tile in a right to
      // left page would otherwise flip the text and overlap the slots.
      svg.style.direction = "ltr";
      svg.appendChild(clone);

      block.dispose(false);
      return svg;
    } catch {
      return null;
    }
  }

  private resolveBlockIds(): string[] {
    return this.options.blocks ?? [...this.definitions.keys()];
  }

  private resolveCategoryBlockIds(
    category: MorphicToolboxCategory,
    allIds: string[],
  ): string[] {
    if (category.blocks && category.blocks.length > 0) {
      return category.blocks.filter((id) => allIds.includes(id));
    }
    return allIds.filter(
      (id) =>
        this.definitions.get(id)?.category?.toLowerCase() ===
        category.name.toLowerCase(),
    );
  }
}

/** A button, link, input or editable spot inside a custom element. */
function isCustomControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest("button, a[href], input, select, textarea, [contenteditable]");
  return control !== null && control.closest("[data-morphic-custom]") !== null;
}
