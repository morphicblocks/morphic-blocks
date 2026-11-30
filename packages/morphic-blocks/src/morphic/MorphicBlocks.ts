import * as Blockly from "blockly";
import { getLifecycleBehavior } from "./behavior-runtime";
import {
  applyBlockCategoryClass,
  applyBlockView,
  applyBlockIdentifierClass,
  applyBlockColorFromCSS,
  applyPresetClass,
  applyRootModeClasses,
  applyViewClasses,
  captureFieldValues,
  keepOmittedFields,
  decorateBlockRoot,
  forgetInputDefaults,
  getManagedBlockMode,
  loadPlaceholderSlots,
  savedPlaceholderSlots,
  isOnCanvas,
  restoreFieldValues,
  type MorphicManagedBlock,
} from "./block-view";
import { MorphicCodeEditor, getActiveGripDragSourceId, setActiveGripDragSourceId, type DropPreviewPlace } from "./code-editor";
import { resolveBlocklyType, toBlocklyType, toCleanId } from "./block-namespace";
import { declaredNamesAt, keepNamesOf, keepReferencesInStep, parseReferenceTarget } from "./dropdown-fields";
import { generateJavaScriptFromWorkspace, generateJavaScriptWithMetadataFromWorkspace } from "./codegen";
import { generateTextFromWorkspace } from "./template-codegen";
import { MorphicSelectionSync } from "./selection-sync";
import { applyBlockShapes, createDefinitionMap, expandDefaultElements } from "./definitions";
import { applyFont, measuredFont, readCssFont, remeasureBlocks, type MorphicBlockFont } from "./block-font";
import { validateDefinitions } from "./validate-definitions";
import { checkPresets, checkViewDeclarations, movedDefinitionErrors, normalizeViews } from "./check-definitions";
import { resolveDefaultConfig, resolveElementType, withCodeSettings } from "./element-types";
import { formatValue } from "./value-format";
import { loadRepeatState, repeatCount, repeatInputName, repeatingSlots, saveRepeatState, setRepeatCount, slotOfInput } from "./repeat-slots";
import { enforceStrictSlots } from "./strict-slots";
import { parseTextToBlocks, parseValueToBlocks } from "./text-to-blocks";
import { MorphicStyleManager, ensureDragTextStyles, type MorphicModeStyle } from "./styles";
import { toModeClassToken } from "./template";
import { openDragLayer, saveProgram, workspaceDropTarget, type TileDropTarget, type TileTextPreview } from "./tile-drop";
import { MorphicToolboxCanvas, highlightedHtml } from "./toolbox-canvas";
import { NUMBER_TEXT, watchTypedValues, type TypedValueTaker } from "./typed-values";
import { buildToolboxDefinition } from "./toolbox";
import { resolveBlockSets } from "./block-sets";
import { withAssetUrls } from "./asset-urls";
import { resolveBlockView, resolveElementView, resolveModeSourceElement } from "./view-resolver";
import { renderToolbar, toolbarItems, type MorphicToolbarHandle } from "./toolbar";
import type {
  MorphicBehaviorContext,
  MorphicBehaviorMap,
  MorphicBlockDefinition,
  MorphicBlocksFormat,
  MorphicBlocksFormatJson,
  MorphicCodeBlockPosition,
  MorphicCodeEditorOptions,
  MorphicCodeEditorTheme,
  MorphicCodespaceDeleteOptions,
  MorphicCodeGenerationResult,
  MorphicCodeElementConfig,
  MorphicElementTypeEntry,
  MorphicHighlightDefinition,
  MorphicInputSlotDefinition,
  MorphicModeDefinition,
  MorphicModeName,
  MorphicMountConfig,
  MorphicTextLoadResult,
  MorphicValueLoadResult,
  MorphicPlaceholderEditTarget,
  MorphicPresetDefinition,
  MorphicBlockSet,
  MorphicRenderContext,
  MorphicRunOutputLine,
  MorphicRunResult,
  MorphicSelectionSyncOptions,
  MorphicToolbarConfig,
  MorphicToolboxCanvasOptions,
  MorphicToolboxCategory,
  MorphicViewHandle,
  MorphicViewDeclaration,
  MorphicViewKind,
  MorphicViewOptions,
} from "./types";

/**
 * Parses a Vite `import.meta.glob` result for a CSS folder into MorphicModeStyle entries.
 * Handles both `{ eager: true, as: 'url' }` (string values) and
 * `{ eager: true, query: '?url' }` ({ default: string } values).
 */
/**
 * A mode's stylesheet given as one string: CSS text or a link to a CSS file.
 * CSS always contains a `{` and a link never does, so the string itself says
 * which it is.
 */
function modeStyleFrom(mode: MorphicModeName, source: string): MorphicModeStyle {
  return source.includes("{") ? { mode, cssText: source } : { mode, href: source };
}

/**
 * Mode stylesheets from a folder import such as Vite's `import.meta.glob`,
 * named after their files (`modes/py.css` styles mode `py`). Each value may be
 * a link (`?url`) or the CSS itself (`?raw`, `?inline`), directly or as a
 * module's default export.
 */
function parseModeStylesFromFolder(
  folder: Record<string, unknown>,
): MorphicModeStyle[] {
  const styles: MorphicModeStyle[] = [];
  for (const [path, value] of Object.entries(folder)) {
    const filename = path.split("/").pop() ?? path;
    const mode = filename.replace(/\.css$/i, "");
    const source =
      typeof value === "string"
        ? value
        : typeof value === "object" && value !== null && "default" in value
          ? String((value as Record<string, unknown>)["default"])
          : undefined;
    if (source) styles.push(modeStyleFrom(mode, source));
  }
  return styles;
}

/** Internal resolved config: workspaceElement, toolboxMode and workspaceHost are guaranteed non-optional. */
type MorphicResolvedMountConfig = Omit<MorphicMountConfig, "modeStyles"> & {
  /** Every mode stylesheet, from `modesFolder` and `modeStyles` combined. */
  modeStyles: MorphicModeStyle[];
  /** The element the program's workspace shows. */
  workspaceElement: string;
  toolboxMode: MorphicModeName;
  /** The views, each in its long form. */
  viewDeclarations: Record<string, MorphicViewDeclaration>;
  /** The views' containers by name, the short forms folded in. */
  viewContainers: Record<string, HTMLElement>;
  /** The workspace view that holds the program; none when Blockly runs headless. */
  programView?: string;
  /** The element Blockly was injected into — either the user's workspaceContainer or an internal headless host. */
  workspaceHost: HTMLElement;
};

/**
 * Blockly keeps one global table of block types for the whole page, while each
 * engine has its own definitions, modes and behaviors. A block's `init`
 * therefore asks which engine owns the workspace it is created in and lets that
 * engine build it, so several editors can share a page. A workspace no engine
 * has claimed falls back to the engine that registered the type most recently.
 */
/** A view added with `addView()`, as the engine keeps it. */
interface AddedView {
  kind: MorphicViewKind;
  /** The given name, or one the engine made up. */
  name: string;
  container: HTMLElement;
  /** The element the view shows. */
  element: string;
  /** A codespace's text editor. */
  editor?: MorphicCodeEditor;
  /** A workspace view's own Blockly workspace. */
  workspace?: Blockly.WorkspaceSvg;
  /** An added workspace that takes edits (`editable: true`). */
  editable?: boolean;
  /** How blocks are deleted in an added codespace. */
  delete?: MorphicCodespaceDeleteOptions;
  /** Removes what the view set up besides its editor or workspace. */
  teardown?: () => void;
  /** The handle's `show`, used when a preset switches the view. */
  show?: (element: string) => void;
}

/**
 * Any view by name: the ones `mount()` sets up are named `workspace`,
 * `codespace` and `preview`; added views carry their own name. Features that
 * act on "a view" (toolbars, zoom, copy) look it up here, so they work for
 * every view alike.
 */
interface ResolvedView {
  name: string;
  kind: MorphicViewKind;
  /** The element the view shows. */
  element: string | undefined;
  /** The text editor of a codespace. */
  editor?: MorphicCodeEditor;
  /** The Blockly workspace of a workspace view. */
  workspace?: Blockly.WorkspaceSvg;
  /** Shows the program but cannot change it. */
  readOnly: boolean;
}

/** Without declared views: a workspace and a codespace, named after their kinds. */
/** Every error at once: a single one as it is, several as a list. */
function throwAll(errors: string[]): void {
  if (errors.length === 1) throw new Error(errors[0]);
  if (errors.length > 1) throw new Error(`[MorphicBlocks] Invalid definitions:\n- ${errors.join("\n- ")}`);
}

/** Where Blockly's media is loaded from unless the host sets `blockly.media`. */
const DEFAULT_BLOCKLY_MEDIA = "blockly-media/";

/** Media folders already checked on this page, so each is checked once. */
const checkedMedia = new Set<string>();

/**
 * Tell the developer when Blockly's media is missing, since icons then vanish
 * and sounds stay silent without any error. Blockly draws its trash can and
 * zoom controls from `sprites.png`, so checking it asks for a file the page
 * loads anyway.
 */
function warnWhenMediaMissing(media: string, warn: (message: string) => void): void {
  if (checkedMedia.has(media) || typeof Image === "undefined") return;
  checkedMedia.add(media);
  const probe = new Image();
  probe.onerror = () => {
    warn(
      `[MorphicBlocks] Blockly's media is missing at "${media}", so icons are not shown and sounds stay silent. ` +
        `Copy it there with the bundler plugin (morphic-blocks/vite and others) or "morphic-blocks copy-media <folder>", or point blockly.media to where it is.`,
    );
  };
  probe.src = `${media}sprites.png`;
}

/** Where a mount's warnings go: the host's `onWarning`, or the console. */
const warnFor = (config: Pick<MorphicMountConfig, "onWarning">): ((message: string) => void) =>
  config.onWarning ?? ((message) => console.warn(message));

const workspaceOwners = new WeakMap<Blockly.Workspace, MorphicBlocks>();
const fallbackOwners = new Map<string, MorphicBlocks>();

/**
 * Blockly marks a block as an insertion marker (the preview drawn while
 * dragging) only after its `init`, which already gave it default shadows.
 * When the dragged block replaces an occupied slot, Blockly moves the old
 * block into the marker's input, and a shadow there breaks the drag. So a
 * marker drops its shadows the moment it becomes one.
 */
/**
 * A block's own part of a text, without the indent it has there: what the
 * text writes for the block, for showing it at another place.
 */
function blockTextOf(text: string, metadata: ReadonlyMap<string, MorphicCodeBlockPosition>, blockId: string): string {
  const range = metadata.get(blockId);
  if (range?.startChar === undefined || range.endChar === undefined) return "";
  const lineStart = text.lastIndexOf("\n", range.startChar - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? "";
  return text
    .slice(range.startChar, range.endChar)
    .split("\n")
    .map((line, index) => (index > 0 && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}

function dropShadowsWhenMarker(block: Blockly.BlockSvg): void {
  const setInsertionMarker = block.setInsertionMarker;
  block.setInsertionMarker = function (this: Blockly.BlockSvg, insertionMarker: boolean) {
    setInsertionMarker.call(this, insertionMarker);
    if (!insertionMarker) return;
    for (const input of this.inputList) {
      input.connection?.setShadowState(null);
    }
  };
}

export class MorphicBlocks extends EventTarget {
  private readonly definitions: Map<string, MorphicBlockDefinition>;
  /** The blocks as loaded; each mount resolves their images (`assetUrl`) from these. */
  private readonly loadedDefinitions: ReadonlyMap<string, MorphicBlockDefinition>;
  private readonly behaviors: MorphicBehaviorMap;
  /** Element types with the mounted `code` settings folded in (see withCodeSettings). */
  private elementTypes: Record<string, MorphicElementTypeEntry>;
  private readonly formatElementTypes: Record<string, MorphicElementTypeEntry>;
  private readonly styles = new MorphicStyleManager();
  private readonly registeredBlockTypes = new Set<string>();
  private readonly toolbars = new Set<MorphicToolbarHandle>();
  /** Blockly events listener installed when the first toolbar mounts. */
  private toolbarsBlocklyListener?: (e: Blockly.Events.Abstract) => void;
  /** Latest internal clipboard contents — set by `copyActiveBlock`, used by `pasteActiveBlock`. */
  private lastCopyData?: ReturnType<Blockly.BlockSvg["toCopyData"]>;

  private mountConfig?: MorphicResolvedMountConfig;
  private workspace?: Blockly.WorkspaceSvg;
  private flyoutWorkspace?: Blockly.WorkspaceSvg;
  private toolboxCanvas?: MorphicToolboxCanvas;
  /** Codespaces a tile dragged by touch or pen can be dropped on. */
  private readonly tileDropTargets = new Set<TileDropTarget>();
  private codeEditor?: MorphicCodeEditor;
  /** Views added with `addView()`, beside the ones `mount()` sets up. */
  private readonly views = new Set<AddedView>();
  /** Ends the move of code that is going on in the codespaces, if one is. */
  private endCodeMove: (() => void) | undefined;
  /** Takes away what each codespace shows for a drop. */
  private readonly codeDropHiders = new Set<() => void>();
  /** Starts the move of a block whose grip was pressed, per codespace. */
  private readonly codeGrabbers = new WeakMap<MorphicCodeEditor, (blockId: string, press: PointerEvent, grip: HTMLElement) => void>();
  /** The mode of each added workspace, read when its blocks are built. */
  private readonly viewWorkspaceElements = new WeakMap<Blockly.Workspace, string>();
  /** Numbers added views that are not given a name. */
  private viewCount = 0;
  private selectionSync?: MorphicSelectionSync;
  private toolboxDefinition?: NonNullable<Blockly.BlocklyOptions["toolbox"]>;
  /** Container the preview editor was mounted into. */
  private blockCategoryIndex = new Map<string, MorphicBlockCategoryMeta>();
  private appliedWorkspaceClasses: string[] = [];
  private appliedToolboxFlyoutClasses: string[] = [];
  private appliedToolboxShellClasses: string[] = [];
  /** Offscreen div created when no user-supplied workspaceContainer is present. */
  private headlessWorkspaceHost?: HTMLElement;
  /** Teardown fn for codespace drag/drop listeners; set when codespace is mounted. */
  /** Redraws the workspace whenever its container changes size. */
  private workspaceResizeObserver?: ResizeObserver;
  /** Preset most recently applied, at mount or via `applyPreset`. */
  private activePreset?: MorphicPresetDefinition;
  /** The workspace's theme and font before any mode's CSS font was applied. */
  private baseTheme?: Blockly.Theme;
  private baseFont?: MorphicBlockFont;
  /** Counts mounts, so async view setup can tell it was superseded. */
  private mountGeneration = 0;
  /** Options of the active selection sync, reused when an editor is replaced. */
  private selectionSyncOptions?: MorphicSelectionSyncOptions;

  /** Format-level fields remembered from the constructor and used as `mount()`
   * defaults, so the developer hands the whole definitions file in once and the
   * runtime `mount()` call only carries DOM / runtime concerns. */
  private readonly formatModes?: MorphicModeDefinition[];
  private readonly formatPresets?: MorphicPresetDefinition[];
  private readonly formatViews?: Record<string, MorphicViewKind | MorphicViewDeclaration>;
  private readonly formatCode?: Record<string, MorphicCodeElementConfig>;
  /** The definitions still use the old top level `highlighting` map. */
  private readonly formatHasHighlighting: boolean;
  private readonly formatCategories?: MorphicToolboxCategory[];
  private readonly formatBlockSets?: Record<string, MorphicBlockSet>;
  /** Every block set's blocks, resolved at mount. */
  private blockSetLists = new Map<string, string[]>();
  /** The block set the toolbox shows; `undefined` shows the toolbox's own blocks. */
  private activeBlockSet?: string;
  /** Whether the toolbox groups its tiles under the categories; presets and show() switch it. */
  private categoriesShown = true;

  /**
   * Build an engine from a whole definitions file plus its behaviors — the two
   * artifacts a developer authors. `blocks` and `elementTypes` configure the
   * engine; `modes` / `presets` / `highlighting` / `categories` are remembered
   * as defaults for `mount()` / `mountToolbox()` (a call may still override them).
   */
  public constructor(
    // A JSON import is accepted as is; mount() validates its values.
    formatInput: MorphicBlocksFormat | MorphicBlocksFormatJson,
    behaviors: MorphicBehaviorMap = {},
  ) {
    super();
    const format = formatInput as MorphicBlocksFormat;
    this.definitions = createDefinitionMap(
      applyBlockShapes(expandDefaultElements(format.blocks, format.elementTypes ?? {})),
    );
    this.loadedDefinitions = new Map(this.definitions);
    this.behaviors = behaviors;
    this.formatElementTypes = format.elementTypes ?? {};
    this.elementTypes = withCodeSettings(this.formatElementTypes, format.code);
    this.formatModes = format.modes;
    this.formatPresets = format.presets;
    this.formatViews = format.views;
    this.formatCode = format.code;
    this.formatHasHighlighting = "highlighting" in format;
    this.formatCategories = format.categories;
    this.formatBlockSets = format.blockSets;
  }

  /**
   * Set the editor up. Everything given a container is mounted: workspace,
   * toolbox, codespace, preview, code editor and toolbars. The workspace is
   * ready as soon as this returns; the returned promise settles once the text
   * editors, which load in the background, are ready too.
   */
  public mount(inputConfig: MorphicMountConfig): Promise<void> {
    this.dispose();
    this.resolveAssetUrls(inputConfig.assetUrl);

    // Fill unset format-level fields from the definitions file handed to the
    // constructor, so a mount call only needs its DOM / runtime options.
    const config: MorphicMountConfig = {
      ...inputConfig,
      // A copy, so changing a mode's elements at runtime leaves the host's own list alone.
      modes: (inputConfig.modes ?? this.formatModes)?.slice(),
      presets: inputConfig.presets ?? this.formatPresets,
      code: inputConfig.code ?? this.formatCode,
      toolbox:
        inputConfig.toolbox || this.formatCategories
          ? {
              ...inputConfig.toolbox,
              categories:
                inputConfig.toolbox?.categories ?? this.formatCategories,
            }
          : undefined,
    };

    // Derive modeStyles from modesFolder (Vite glob) when provided
    const folderStyles = config.modesFolder
      ? parseModeStylesFromFolder(config.modesFolder as Record<string, unknown>)
      : [];
    const mergedModeStyles = [
      ...folderStyles,
      ...Object.entries(config.modeStyles ?? {})
        .filter(([mode]) => !folderStyles.some((f) => f.mode === mode))
        .map(([mode, source]) => modeStyleFrom(mode, source)),
    ];

    // The mounted code settings reach the renderers through the element types.
    this.elementTypes = withCodeSettings(this.formatElementTypes, config.code);

    // Definitions: static cross-field validation (silent-failure guards).
    this.validateDefinitions(config);

    // Presets: validate and resolve the initial one (drives the initial modes).
    this.validatePresets(config);
    const initialPreset = config.presets?.length
      ? (config.presets.find((p) => p.name === config.preset) ?? config.presets[0])
      : undefined;
    if (config.preset && !initialPreset) {
      throw new Error(`MorphicBlocks.mount: unknown preset "${config.preset}".`);
    }
    this.blockSetLists = resolveBlockSets(this.formatBlockSets, (identifier) => this.definitions.has(identifier)).lists;
    this.activeBlockSet = initialPreset?.blockSet;
    this.categoriesShown = initialPreset?.categories !== false;

    // Without a preset, start in the first declared mode; a folder import's
    // file order is alphabetical, so a stylesheet only decides when no modes
    // are declared.
    const declaredModeNames = (config.modes ?? []).map((mode) => mode.name);
    const defaultMode =
      declaredModeNames[0] ?? mergedModeStyles[0]?.mode ?? "default";
    const toolboxMode = initialPreset ? initialPreset.toolbox : defaultMode;
    const viewDeclarations = normalizeViews(config.views ?? this.formatViews);
    const viewContainers = { ...config.containers };
    if (config.workspaceContainer) viewContainers.workspace ??= config.workspaceContainer;
    if (config.codespaceContainer) viewContainers.codespace ??= config.codespaceContainer;
    this.validateViews(viewDeclarations, viewContainers);
    // The first workspace with a container holds the program; without one,
    // the program lives in a hidden workspace.
    const programView = Object.keys(viewDeclarations).find(
      (name) => viewDeclarations[name]!.kind === "workspace" && viewContainers[name],
    );
    const defaultElement = this.defaultElement(config.modes ?? []);
    const elementOf = (name: string | undefined) =>
      (name ? initialPreset?.views[name] : undefined) ?? defaultElement;
    // Blocks keep every declared field whatever they show (`keepOmittedFields`),
    // so a hidden program can stay with one element.
    const workspaceElement = programView ? elementOf(programView) : defaultElement;

    const workspaceHost = (programView && viewContainers[programView]) || this.createHeadlessHost();

    const resolvedConfig: MorphicResolvedMountConfig = {
      ...config,
      modeStyles: mergedModeStyles,
      workspaceElement,
      toolboxMode,
      viewDeclarations,
      viewContainers,
      programView,
      workspaceHost,
      // A toolbox container means the custom HTML toolbox.
      canvasToolbox: config.canvasToolbox ?? !!config.toolboxContainer,
    };

    this.mountConfig = resolvedConfig;

    this.styles.validateModeCoverage(mergedModeStyles, declaredModeNames, warnFor(config));
    if (resolvedConfig.modes?.length) {
      this.styles.ensureModeVisibilityStyles(resolvedConfig.modes);
    }
    this.styles.ensureStyles(resolvedConfig.baseStyle, mergedModeStyles);
    // A mode stylesheet that is still loading may change the block font, and
    // web fonts change text widths once they arrive.
    for (const link of Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[data-morphic-source^="mode:"]'))) {
      if (!link.sheet) link.addEventListener("load", this.onStylesLoaded, { once: true });
    }
    document.fonts?.addEventListener("loadingdone", this.onStylesLoaded);
    this.blockCategoryIndex = this.createCategoryIndex(
      resolvedConfig.toolbox,
      resolvedConfig,
    );
    this.styles.ensureCategoryStyles(resolvedConfig.toolbox?.categories ?? []);
    this.styles.ensureWorkspaceStyles();
    this.registerBlocks();
    this.toolboxDefinition = this.resolveToolboxDefinition(resolvedConfig);
    const toolboxKind = typeof this.toolboxDefinition === "object" && "kind" in this.toolboxDefinition ? this.toolboxDefinition.kind : undefined;
    if (
      !resolvedConfig.canvasToolbox &&
      toolboxKind === "categoryToolbox" &&
      resolvedConfig.presets?.some((preset) => preset.categories === false)
    ) {
      warnFor(resolvedConfig)(
        '[MorphicBlocks] Blockly\'s category toolbox keeps its categories; "categories": false in a preset works with the HTML toolbox (toolboxContainer) or toolboxLayout "flyout".',
      );
    }

    const blocklyOptions = resolvedConfig.blockly ?? {};

    const programEditable = programView ? viewDeclarations[programView]!.editable !== false : true;
    this.workspace = Blockly.inject(resolvedConfig.workspaceHost, {
      ...blocklyOptions,
      ...(programEditable ? {} : { readOnly: true }),
      ...(programView && viewDeclarations[programView]!.rtl !== undefined ? { rtl: viewDeclarations[programView]!.rtl } : {}),
      // Without a folder of its own, Blockly loads its images and sounds from
      // Google's server. The default is the app's own copy next to the page
      // (`npx morphic-blocks copy-media`); a host sets `media` to choose.
      media: blocklyOptions.media ?? DEFAULT_BLOCKLY_MEDIA,
      ...(resolvedConfig.canvasToolbox ? {} : { toolbox: this.toolboxDefinition }),
    });
    enforceStrictSlots(this.workspace);
    if (programView && programEditable) {
      // A number in a slot takes any value typed into it, as the view's element writes it.
      watchTypedValues(this.workspace, (field) =>
        this.typedValueTaker(field, () => {
          const shown = this.mountConfig;
          return shown?.programView ? { name: shown.programView, element: shown.workspaceElement } : undefined;
        }),
      );
    }
    keepReferencesInStep(this.workspace);
    this.workspace.addChangeListener(this.onWorkspaceChange);
    workspaceOwners.set(this.workspace, this);
    this.baseTheme = this.workspace.getTheme();
    this.baseFont = measuredFont(this.workspace);
    if (programView) warnWhenMediaMissing(this.workspace.options.pathToMedia, warnFor(config));

    // The framework owns the workspace, so it keeps Blockly's SVG sized to its
    // container: pane toggles, window resizes and divider drags all change the
    // container size, and the host never has to call Blockly itself. A headless
    // workspace has nothing visible to size.
    if (programView && typeof ResizeObserver !== "undefined") {
      const workspace = this.workspace;
      this.workspaceResizeObserver = new ResizeObserver(() => Blockly.svgResize(workspace));
      this.workspaceResizeObserver.observe(workspaceHost);
    }

    this.applyWorkspaceContainerClass();
    this.syncWorkspaceFont();
    this.refreshToolbox();
    this.bindFlyoutWorkspace();
    this.renderWorkspaceBlocks();
    this.renderFlyoutBlocks();

    if (config.toolboxContainer) {
      this.mountToolbox(config.toolboxContainer);
    }

    // Every other view with a container, in the order the views are declared.
    const ready: Promise<void>[] = [];
    for (const [name, declaration] of Object.entries(viewDeclarations)) {
      const container = viewContainers[name];
      if (!container || name === programView) continue;
      const handle = this.addView({
        kind: declaration.kind,
        name,
        container,
        element: elementOf(name),
        editable: declaration.editable,
        rtl: declaration.rtl,
        delete: declaration.delete,
        theme: config.themes?.[name] ?? config.editorTheme,
      });
      ready.push(handle.ready);
    }

    this.activePreset = initialPreset;
    this.applyPresetClasses();
    if (initialPreset) resolvedConfig.onPresetApplied?.(initialPreset);

    return this.mountViews(config, ready, ++this.mountGeneration);
  }

  /**
   * Set up the text editors and what depends on them (toolbars, selection
   * sync). Runs after the synchronous part of `mount()`; bails out quietly
   * when the engine was disposed or mounted again meanwhile.
   */
  private async mountViews(config: MorphicMountConfig, views: Promise<void>[], generation: number): Promise<void> {
    const pending = [...views];
    if (config.codeEditorContainer) {
      const editorOptions = config.editorTheme ? { theme: config.editorTheme } : undefined;
      pending.push(this.mountCodeEditor(config.codeEditorContainer, editorOptions).then(() => {
        if (generation === this.mountGeneration) this.hideCodeEditor();
      }));
    }
    await Promise.all(pending);
    if (generation !== this.mountGeneration || !this.workspace) return;

    for (const [view, container] of Object.entries(config.toolbars ?? {})) {
      if (container && this.resolveView(view)) this.mountToolbar(container, { view });
    }

    const viewCount =
      Object.keys(this.mountConfig?.viewContainers ?? {}).filter((name) => this.resolveView(name)).length +
      (config.codeEditorContainer ? 1 : 0);
    const wantsSync = config.selectionSync ?? viewCount > 1;
    if (wantsSync && this.hasTextEditor()) {
      this.enableSelectionSync(typeof wantsSync === "object" ? wantsSync : undefined);
    }
  }

  /** Mark every view's container with the preset applied last. */
  private applyPresetClasses(): void {
    const preset = this.activePreset?.name;
    if (this.mountConfig?.programView) applyPresetClass(this.mountConfig.workspaceHost, preset);
    for (const view of this.views) applyPresetClass(view.container, preset);
  }

  /** Whether any text editor is set up, which selection sync needs. */
  private hasTextEditor(): boolean {
    return !!this.codeEditor || [...this.views].some((view) => view.editor);
  }

  /** The first codespace that edits the program, if any. */
  private get codespace(): MorphicCodeEditor | undefined {
    for (const view of this.views) {
      if (view.kind === "codespace" && view.editable !== false) return view.editor;
    }
    return undefined;
  }

  /** Presets declared at mount (empty when none were provided). */
  public getPresets(): MorphicPresetDefinition[] {
    return [...(this.mountConfig?.presets ?? [])];
  }

  /**
   * The preset most recently applied, at mount or via `applyPreset`, so a host
   * can mark the active preset button without tracking it itself. `undefined`
   * when no preset has been applied. Lower level `setModes` calls do not
   * change it.
   */
  public getActivePreset(): MorphicPresetDefinition | undefined {
    return this.activePreset;
  }

  /**
   * Apply a preset by name or index: sets the per-view modes derived from the
   * preset and notifies `onPresetApplied` so the host can update pane
   * visibility. Returns the applied preset.
   */
  public applyPreset(nameOrIndex: string | number): MorphicPresetDefinition {
    if (!this.mountConfig || !this.workspace) {
      throw new Error(
        "MorphicBlocks must be mounted before applyPreset can be used.",
      );
    }
    const presets = this.mountConfig.presets ?? [];
    const preset =
      typeof nameOrIndex === "number"
        ? presets[nameOrIndex]
        : presets.find((p) => p.name === nameOrIndex);
    if (!preset) {
      throw new Error(`applyPreset: unknown preset "${nameOrIndex}".`);
    }
    // A view the preset names but nobody declared or added was warned about at mount.
    const views = Object.fromEntries(
      Object.entries(preset.views).filter(([name]) => this.mountConfig?.viewDeclarations[name] || this.resolveView(name)),
    );
    this.show({ toolbox: preset.toolbox, views, blockSet: preset.blockSet ?? null, categories: preset.categories !== false });
    this.activePreset = preset;
    this.applyPresetClasses();
    this.mountConfig.onPresetApplied?.(preset);
    return preset;
  }

  /** Validate preset definitions against modes, element types, and containers. */
  /**
   * Static validation of the block definitions against the mount config. Warns
   * on degraded / dead config and throws (listing every structural problem at
   * once) on breakage that guarantees wrong output. See `validate-definitions`.
   */
  private validateDefinitions(config: MorphicMountConfig): void {
    const { errors, warnings } = validateDefinitions({
      definitions: this.definitions,
      elementTypes: this.formatElementTypes,
      behaviors: this.behaviors,
      modes: config.modes,
      presets: config.presets,
      code: config.code,
      categories: config.toolbox?.categories,
      views: Object.keys(config.views ?? this.formatViews ?? {}),
      blockSets: this.formatBlockSets,
    });
    // Moved in 0.4.0: named here so an upgrade fails with directions.
    const moved: Record<string, string> = {
      previewContainer:
        'the preview is a codespace that cannot be edited: declare it in "views" ({ "preview": { "kind": "codespace", "editable": false } }) and pass containers: { preview: element }',
      previewTheme: "themes: { <view>: theme } sets a single text view's colours",
      toolbarContainers: "toolbars: { <view>: element }, by view name",
      codespace: 'the codespace options sit on its view in "views": { "codespace": { "kind": "codespace", "delete": { … } } }',
    };
    for (const [key, direction] of Object.entries(moved)) {
      if (key in config) errors.push(`mount option "${key}" moved in 0.4.0: ${direction}.`);
    }
    errors.push(...movedDefinitionErrors(config.presets, this.formatHasHighlighting || "highlighting" in config));
    if (warnings.length > 0) {
      warnFor(config)(
        `[MorphicBlocks] Definition warnings:\n- ${warnings.join("\n- ")}`,
      );
    }
    if (errors.length > 0) {
      throw new Error(
        `[MorphicBlocks] Invalid definitions:\n- ${errors.join("\n- ")}`,
      );
    }
  }

  private validatePresets(config: Pick<MorphicMountConfig, "presets" | "modes" | "views" | "onWarning">): void {
    const { errors, warnings } = checkPresets({
      presets: config.presets,
      modes: config.modes,
      views: normalizeViews(config.views ?? this.formatViews),
      elementTypes: this.elementTypes,
    });
    for (const warning of warnings) warnFor(config)(`[MorphicBlocks] ${warning}`);
    throwAll(errors);
  }


  public dispose(): void {
    for (const [blocklyType, owner] of fallbackOwners) {
      if (owner === this) fallbackOwners.delete(blocklyType);
    }
    this.workspaceResizeObserver?.disconnect();
    this.workspaceResizeObserver = undefined;
    document.fonts?.removeEventListener("loadingdone", this.onStylesLoaded);
    this.activePreset = undefined;
    this.activeBlockSet = undefined;
    this.categoriesShown = true;

    this.selectionSync?.disable();
    this.selectionSync = undefined;

    this.codeEditor?.dispose();
    this.codeEditor = undefined;

    for (const view of this.views) this.disposeView(view);
    this.views.clear();

    this.toolboxCanvas?.dispose();
    this.toolboxCanvas = undefined;

    // Each handle's dispose drops it from the set and, with the last one,
    // removes the toolbar listener from the workspace.
    for (const handle of [...this.toolbars]) handle.dispose();

    if (this.flyoutWorkspace) {
      this.flyoutWorkspace.removeChangeListener(this.onFlyoutChange);
      this.flyoutWorkspace = undefined;
    }

    if (this.workspace) {
      this.workspace.removeChangeListener(this.onWorkspaceChange);
      this.workspace.dispose();
      this.workspace = undefined;
    }

    if (this.headlessWorkspaceHost) {
      this.headlessWorkspaceHost.remove();
      this.headlessWorkspaceHost = undefined;
    }

    this.mountConfig = undefined;
    this.baseTheme = undefined;
    this.baseFont = undefined;
    this.toolboxDefinition = undefined;
    this.blockCategoryIndex.clear();
    this.appliedWorkspaceClasses = [];
    this.appliedToolboxFlyoutClasses = [];
    this.appliedToolboxShellClasses = [];
  }

  public mountToolbox(
    container: HTMLElement,
    options?: MorphicToolboxCanvasOptions,
  ): void {
    if (!this.workspace || !this.mountConfig) {
      throw new Error(
        "MorphicBlocks must be mounted before mountToolbox can be used.",
      );
    }

    this.toolboxCanvas?.dispose();
    // Header label reuses the toolbar stylesheet.
    void this.styles.ensureToolbarStyles();

    // Empty Blockly's built-in flyout so it doesn't compete with the custom canvas.
    // Skip when canvasToolbox is true — Blockly was injected without any toolbox.
    if (!this.mountConfig.canvasToolbox) {
      this.workspace.updateToolbox({ kind: "flyoutToolbox", contents: [] });
    }

    // Inherit the mount config's toolbox settings (categories already carry
    // the format's) when the call doesn't supply its own.
    const toolbox = this.mountConfig.toolbox;
    const canvasOptions: MorphicToolboxCanvasOptions = {
      ...options,
      blocks: options?.blocks ?? this.toolboxBlocks(),
      categories: options?.categories ?? toolbox?.categories,
      modeLabel: options?.modeLabel ?? toolbox?.modeLabel,
      highlight: options?.highlight ?? toolbox?.highlight,
      touch: options?.touch ?? toolbox?.touch,
      keyboard: options?.keyboard ?? toolbox?.keyboard,
      categoryHeadings: options?.categoryHeadings ?? toolbox?.categoryHeadings,
      collapsible: options?.collapsible ?? toolbox?.collapsible,
      collapsed: options?.collapsed ?? toolbox?.collapsed,
      onCategoryToggle: options?.onCategoryToggle ?? toolbox?.onCategoryToggle,
      layout: options?.layout ?? toolbox?.layout,
      scrollbar: options?.scrollbar ?? toolbox?.scrollbar,
      custom: options?.custom ?? toolbox?.custom,
      label: options?.label ?? toolbox?.label,
    };
    for (const [element, entry] of Object.entries(this.elementTypes)) {
      if (resolveElementType(entry) === "custom" && !canvasOptions.custom?.[element]) {
        warnFor(this.mountConfig)(`[MorphicBlocks] The custom element "${element}" has no function in toolbox.custom; tiles show its content as text.`);
      }
    }
    if (canvasOptions.layout === "tabs" && !canvasOptions.categories?.length) {
      warnFor(this.mountConfig)('[MorphicBlocks] The toolbox layout "tabs" needs categories; the tiles show as a flat list.');
    }
    const folded = canvasOptions.collapsed === true || (Array.isArray(canvasOptions.collapsed) && canvasOptions.collapsed.length > 0);
    if (folded && canvasOptions.categoryHeadings === false && canvasOptions.layout !== "tabs") {
      warnFor(this.mountConfig)("[MorphicBlocks] toolbox.collapsed needs category headings to open the categories again; all categories start open.");
    }

    this.toolboxCanvas = new MorphicToolboxCanvas({
      container,
      workspaceContainer: this.mountConfig.workspaceHost,
      workspace: this.workspace,
      definitions: this.definitions,
      blockColors: this.buildBlockColorMap(),
      behaviors: this.behaviors,
      elementTypes: this.elementTypes,
      mode: this.mountConfig.toolboxMode,
      modes: this.mountConfig.modes,
      code: this.mountConfig.code,
      options: canvasOptions,
      grouped: this.categoriesShown,
      onPreviewWorkspace: (workspace) => workspaceOwners.set(workspace, this),
      dropTargets: () => [...this.tileDropTargets],
      onChoose: (blockType) => this.addBlockFromTile(blockType),
    });
  }

  /**
   * The underlying Blockly workspace, for the rare case that needs Blockly
   * directly (e.g. creating blocks from code). Everyday use goes through the
   * engine. `undefined` before `mount`.
   */
  /**
   * Measure blocks and toolbox tiles again. Blockly measures block text only
   * when it draws a block, so call this after the app changes the block font
   * through its own CSS (a font size switch, say). Stylesheets and web fonts
   * that finish loading are handled already.
   */
  public refresh(): void {
    if (!this.workspace || !this.mountConfig) return;
    this.syncWorkspaceFont();
    remeasureBlocks(this.workspace);
    for (const view of this.views) {
      if (!view.workspace) continue;
      this.syncFontOf(view.workspace, view.container);
      remeasureBlocks(view.workspace);
    }
    this.toolboxCanvas?.rerender(this.mountConfig.toolboxMode);
  }

  public getWorkspace(): Blockly.WorkspaceSvg | undefined {
    return this.workspace;
  }

  /**
   * The declared mode names (`modes[].name` from the mount config). Empty until
   * `mount()` runs. Note: this is *modes*, not element names — an element like
   * `icon` or `python` is not a mode unless a mode is named after it.
   */
  public getAvailableModes(): MorphicModeName[] {
    return (this.mountConfig?.modes ?? []).map((mode) => mode.name);
  }

  /** The toolbox tiles' mode, or `undefined` if not mounted. */
  public getToolboxMode(): MorphicModeName | undefined {
    return this.mountConfig?.toolboxMode;
  }

  /** The names of the views that are set up: the declared ones with a container, and added ones. */
  public getViewNames(): string[] {
    return [
      ...(this.mountConfig?.programView ? [this.mountConfig.programView] : []),
      ...[...this.views].map((view) => view.name),
    ];
  }

  /**
   * Change which elements a mode shows while the app runs, e.g. to let the
   * user pick what a toolbox tile shows. Every view using the mode is redrawn;
   * a mode a codespace or preview renders must keep a code element.
   */
  public setModeElements(mode: MorphicModeName, elements: string[]): void {
    if (!this.mountConfig || !this.workspace) {
      throw new Error(
        "MorphicBlocks must be mounted before setModeElements can be used.",
      );
    }
    const modes = this.mountConfig.modes ?? [];
    const index = modes.findIndex((m) => m.name === mode);
    if (index === -1) {
      throw new Error(`setModeElements: unknown mode "${mode}".`);
    }
    const unknown = elements.filter((name) => !(name in this.elementTypes));
    if (unknown.length > 0) {
      throw new Error(`setModeElements: unknown elements ${unknown.map((name) => `"${name}"`).join(", ")}.`);
    }
    const updated: MorphicModeDefinition = { ...modes[index]!, elements: [...elements] };
    const nextModes = modes.map((m, i) => (i === index ? updated : m));
    this.validatePresets({ ...this.mountConfig, modes: nextModes });

    // Replaced in place: the toolbox shares this list.
    const previousModes = modes.slice();
    modes[index] = updated;
    this.styles.ensureModeVisibilityStyles(modes, previousModes);

    if (mode === this.mountConfig.toolboxMode) {
      this.toolboxCanvas?.rerender(this.mountConfig.toolboxMode);
      this.renderFlyoutBlocks();
    }
  }

  /** Mode definition by name, or `undefined`. */
  private modeDef(name: MorphicModeName | undefined): MorphicModeDefinition | undefined {
    if (!name) return undefined;
    return (this.mountConfig?.modes ?? []).find((m) => m.name === name);
  }

  /**
   * The element the first codespace writes, else the one the program's
   * workspace shows, e.g. for printed values in its language.
   */
  private codespaceElement(): string | undefined {
    return [...this.views].find((view) => view.kind === "codespace")?.element ?? this.mountConfig?.workspaceElement;
  }

  /**
   * Mount a toolbar into the developer-provided container, bound to one of the
   * three editor surfaces. When `items` is omitted, the default set for the
   * pane is rendered. Returns a handle for `refresh()` / `dispose()`.
   *
   * The toolbar's stateful items (undo/redo enabled-state, language label)
   * refresh automatically when:
   *   - any Blockly event fires on the workspace (covers undo/redo,
   *     drops, edits — both workspace- and codespace-originated)
   *   - `setModes` is called (covers language label changes)
   */
  public mountToolbar(
    container: HTMLElement,
    config: MorphicToolbarConfig,
  ): MorphicToolbarHandle {
    if (!this.workspace) {
      throw new Error(
        "MorphicBlocks must be mounted before mountToolbar can be used.",
      );
    }
    const viewName = config.view;
    const resolved = this.resolveView(viewName);
    if (!resolved) throw new Error(`mountToolbar: no view named "${viewName}".`);
    void this.styles.ensureToolbarStyles();
    const handle = renderToolbar(container, config, {
      engine: this,
      kind: resolved.kind,
      readOnly: resolved.readOnly,
      view: viewName,
      getText: () => this.toolbarTextFor(viewName),
      refresh: () => this.toolbarRefreshFor(viewName),
    });

    this.toolbars.add(handle);
    this.ensureToolbarBlocklyListener();

    const originalDispose = handle.dispose;
    handle.dispose = (): void => {
      this.toolbars.delete(handle);
      if (this.toolbars.size === 0) this.teardownToolbarBlocklyListener();
      originalDispose();
    };

    return handle;
  }

  private toolbarTextFor(viewName: string): string {
    const view = this.resolveView(viewName);
    if (view?.kind === "codespace") {
      return view.editor?.getValue() ?? this.generateElementText(view.element).code;
    }
    // An added workspace copies the program as its own mode writes it.
    if (view?.kind === "workspace" && view.workspace !== this.workspace) {
      return this.generateElementText(view.element).code;
    }
    // Workspace: derive text from the codespace if mounted, else generate via JS codegen.
    if (this.codespace) return this.codespace.getValue();
    try {
      return this.generateJavaScript();
    } catch {
      return "";
    }
  }

  private toolbarRefreshFor(viewName: string): void {
    // Workspace has no separate refresh — Blockly redraws on its own events.
    this.resolveView(viewName)?.editor?.refresh();
  }

  /**
   * Generate JavaScript from the current workspace and execute it.
   * Pass an optional `console` to capture `console.log` / `.warn` / `.error`
   * calls — useful when routing output to a panel rather than the browser
   * devtools. Dispatches a `morphic-run` CustomEvent with the result so
   * additional listeners can react.
   */
  public runJavaScript(options?: {
    console?: { log: (...a: unknown[]) => void; warn?: (...a: unknown[]) => void; error?: (...a: unknown[]) => void };
    /**
     * Also print the program's lines to the browser console. Default `false`:
     * lines are only collected in `output`. Ignored when `console` is given,
     * since lines always go to a console the host passes in.
     */
    logToConsole?: boolean;
    /**
     * Values the program can use by name, e.g. `{ turtle, canvas }` for the
     * host's own functions. Each name must be a JavaScript identifier;
     * `console` has its own option.
     */
    globals?: Record<string, unknown>;
  }): MorphicRunResult {
    let code = "";
    let result: unknown = undefined;
    let error: Error | null = null;
    // Every printed line is collected with its level, so a host can show the
    // program's output on the page without writing its own console. Lines are
    // forwarded to the host's `console` option when given, or to the browser
    // console only when `logToConsole` is set.
    const output: MorphicRunOutputLine[] = [];
    const target = options?.console ?? (options?.logToConsole ? console : undefined);
    // Lines read like the language the codespace shows; a host console still
    // gets the values themselves.
    const element = this.codespaceElement();
    const format = element ? this.mountConfig?.code?.[element]?.values : undefined;
    const capture = (level: MorphicRunOutputLine["level"]) =>
      (...args: unknown[]): void => {
        output.push({ level, text: args.map((arg) => formatValue(arg, format)).join(" ") });
        if (target) (target[level] ?? target.log).apply(target, args);
      };
    const capturingConsole = { log: capture("log"), warn: capture("warn"), error: capture("error") };
    const globals = Object.entries(options?.globals ?? {});
    try {
      code = this.generateJavaScript();
      for (const [name] of globals) {
        if (name === "console") throw new Error('globals: "console" is set with the console option of runJavaScript()');
        if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) throw new Error(`globals: "${name}" is not a JavaScript name`);
      }
      // Each global becomes a parameter of the program's function.
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      result = new Function("console", ...globals.map(([name]) => name), code)(
        capturingConsole,
        ...globals.map(([, value]) => value),
      );
    } catch (e) {
      error = e instanceof Error ? e : new Error(String(e));
    }
    const detail: MorphicRunResult = { code, result, error, output };
    this.dispatchEvent(new CustomEvent("morphic-run", { detail }));
    return detail;
  }

  /** Whether the framework's internal clipboard has a copyable to paste. */
  public hasClipboardContents(): boolean {
    return !!this.lastCopyData;
  }

  /** The ways to delete blocks in the codespace named `view`, each `true` unless the app turned it off. */
  public getDeleteOptions(view: string): Required<MorphicCodespaceDeleteOptions> {
    const options = [...this.views].find((added) => added.name === view)?.delete;
    return {
      lineButtons: options?.lineButtons !== false,
      keys: options?.keys !== false,
      toolbarButton: options?.toolbarButton !== false,
      values: options?.values !== false,
    };
  }

  /** Whether lines are selected in the codespace named `view`, so `deleteSelectedLines()` has something to delete. */
  public hasSelectedLines(view: string): boolean {
    const resolved = this.resolveView(view);
    return resolved?.kind === "codespace" && !!resolved.editor?.getSelectedLines();
  }

  /**
   * Delete the blocks of the lines selected in the codespace named `view`, as
   * Delete or Backspace does there. Returns true when lines were selected.
   */
  public deleteSelectedLines(view: string): boolean {
    const resolved = this.resolveView(view);
    const lines = resolved?.kind === "codespace" ? resolved.editor?.getSelectedLines() : null;
    if (!resolved?.editor || !lines) return false;
    resolved.editor.clearSelection();
    this.deleteBlockAtCodespaceLine(resolved.editor, lines.first, lines.last);
    return true;
  }

  /**
   * Copy the currently active block to the framework's internal clipboard and
   * its own text, as the view writes it, to the system clipboard. Resolution order:
   * (1) Blockly's selected block, (2) for codespace/preview, the deepest block
   * enclosing the active line. Returns true when something was copied.
   */
  public copyActiveBlock(view: string): boolean {
    const block = this.resolveActiveBlock(view);
    if (!block) return false;
    const data = block.toCopyData();
    if (!data) return false;
    this.lastCopyData = data;
    // The system clipboard gets the block's own text as the view writes it,
    // best effort.
    try {
      const text = this.blockTextIn(view, block);
      if (text) void navigator.clipboard?.writeText(text);
    } catch {
      // ignored
    }
    for (const h of this.toolbars) h.refresh();
    return true;
  }

  /**
   * A block's own text in a view: its part of the text the view shows (a
   * workspace, the text its mode writes), without the indent it has there.
   */
  private blockTextIn(viewName: string, block: Blockly.Block): string {
    const view = this.resolveView(viewName);
    const { code: text, metadata } = view?.editor
      ? { code: view.editor.getValue(), metadata: view.editor.metadata }
      : this.generateElementText(view?.element ?? this.mountConfig?.workspaceElement);
    return blockTextOf(text, metadata, block.id);
  }

  /**
   * Paste the last copied block at the active pane's natural location.
   * Workspace: Blockly's default (workspace centre, slightly offset).
   * Codespace/preview: the block lands at the workspace level too — the text
   * view re-renders to include it. (Cursor-position-aware paste into a
   * specific slot is deferred; the current behaviour matches Ctrl+V in
   * standard Blockly.) Returns true if something was pasted.
   */
  public pasteActiveBlock(_view: string): boolean {
    if (!this.lastCopyData || !this.workspace) return false;
    const pasted = Blockly.clipboard.paste(this.lastCopyData, this.workspace);
    return pasted !== null;
  }

  private resolveActiveBlock(viewName: string): Blockly.BlockSvg | null {
    // 1. Whatever Blockly currently has selected — selection-sync keeps this
    //    in lockstep with codespace/preview cursor clicks.
    const selected = Blockly.common.getSelected();
    if (selected && "id" in selected && this.workspace?.getBlockById((selected as { id: string }).id)) {
      return selected as Blockly.BlockSvg;
    }
    // 2. For a text view, fall back to the block at the cursor line.
    const editor = this.resolveView(viewName)?.editor;
    if (!editor) return null;
    const cursorLine = editor.getCursorLine();
    // Find the deepest (smallest range) block whose lines contain the cursor.
    let best: { id: string; size: number } | null = null;
    for (const [id, pos] of editor.metadata) {
      if (pos.startLine <= cursorLine && pos.endLine >= cursorLine) {
        const size = pos.endLine - pos.startLine;
        if (!best || size < best.size) best = { id, size };
      }
    }
    const block = best ? this.workspace?.getBlockById(best.id) : null;
    return (block as Blockly.BlockSvg | null | undefined) ?? null;
  }

  /** Serialize the workspace to a plain object (Blockly's native format). */
  public serializeWorkspace(): unknown {
    if (!this.workspace) return null;
    // Without the block a held tile shows as: it is no part of the program.
    return saveProgram(this.workspace);
  }

  /** Restore the workspace from a previously serialized state. */
  public loadWorkspace(state: unknown): void {
    if (!this.workspace) return;
    this.workspace.clear();
    Blockly.serialization.workspaces.load(state as object, this.workspace);
  }

  /**
   * Adjust a view's zoom level, by view name. Direction is `"in" | "out" |
   * "fit"`. For the workspace this maps to `workspace.zoomCenter(±1)` /
   * `zoomToFit()`. For a text view it scales the editor's font-size.
   */
  public zoomPane(view: string, direction: "in" | "out" | "fit"): void {
    const resolved = this.resolveView(view);
    const workspace = resolved?.workspace;
    if (workspace) {
      if (direction === "in") workspace.zoomCenter(1);
      else if (direction === "out") workspace.zoomCenter(-1);
      else workspace.zoomToFit();
      return;
    }
    resolved?.editor?.adjustZoom(direction);
  }

  /** Redraw the toolbars of the view named `view`, e.g. when its selected lines change. */
  private refreshToolbars(view: string): void {
    for (const handle of this.toolbars) {
      if (handle.view === view) handle.refresh();
    }
  }

  private ensureToolbarBlocklyListener(): void {
    if (this.toolbarsBlocklyListener || !this.workspace) return;
    const listener = (_e: Blockly.Events.Abstract): void => {
      for (const h of this.toolbars) h.refresh();
    };
    this.toolbarsBlocklyListener = listener;
    this.workspace.addChangeListener(listener);
  }

  private teardownToolbarBlocklyListener(): void {
    if (!this.toolbarsBlocklyListener || !this.workspace) return;
    this.workspace.removeChangeListener(this.toolbarsBlocklyListener);
    this.toolbarsBlocklyListener = undefined;
  }

  /**
   * Switch what the toolbox and the views show, in the shape of a preset:
   * `show({ toolbox: "pseudo", blockSet: "level-2-blocks", categories: false, views: { blocks: "pseudo", code: "python" } })`.
   * Everything left out stays as it is; showing and hiding the views'
   * containers stays the app's job.
   */
  public show(shown: {
    toolbox?: MorphicModeName;
    views?: Record<string, string>;
    /** The block set the toolbox shows; `null` shows all of the toolbox's blocks again. */
    blockSet?: string | null;
    /** Whether the toolbox groups its tiles under the categories; `false` shows one list. */
    categories?: boolean;
  }): void {
    if (!this.mountConfig || !this.workspace) {
      throw new Error("MorphicBlocks must be mounted before show can be used.");
    }
    if (shown.toolbox !== undefined && !this.modeDef(shown.toolbox)) {
      throw new Error(`show: unknown mode "${shown.toolbox}" for the toolbox.`);
    }
    if (shown.blockSet && !this.blockSetLists.has(shown.blockSet)) {
      throw new Error(`show: unknown block set "${shown.blockSet}".`);
    }
    for (const [name, element] of Object.entries(shown.views ?? {})) {
      if (!this.mountConfig.viewDeclarations[name] && !this.resolveView(name)) {
        throw new Error(`show: no view named "${name}".`);
      }
      this.checkViewElement("show", element);
    }

    // Blocks already in the program stay; only the toolbox changes.
    const blocksChange = shown.blockSet !== undefined && shown.blockSet !== this.activeBlockSet;
    if (blocksChange) {
      this.activeBlockSet = shown.blockSet ?? undefined;
      this.toolboxCanvas?.setBlocks(this.toolboxBlocks());
    }
    const categoriesChange = shown.categories !== undefined && shown.categories !== this.categoriesShown;
    if (categoriesChange) {
      this.categoriesShown = shown.categories!;
      this.toolboxCanvas?.setGrouped(this.categoriesShown);
    }
    if (blocksChange || categoriesChange) {
      this.toolboxDefinition = this.resolveToolboxDefinition(this.mountConfig);
    }
    if (shown.toolbox) this.mountConfig.toolboxMode = shown.toolbox;
    if (shown.toolbox || blocksChange || categoriesChange) {
      this.toolboxCanvas?.rerender(this.mountConfig.toolboxMode);
      this.refreshToolbox();
      this.bindFlyoutWorkspace();
      this.renderFlyoutBlocks();
    }
    for (const [name, element] of Object.entries(shown.views ?? {})) {
      // Views without a container are not set up; the next mount takes the preset again.
      if (name === this.mountConfig.programView && element !== this.mountConfig.workspaceElement) {
        this.mountConfig.workspaceElement = element;
        this.applyWorkspaceContainerClass();
        this.syncWorkspaceFont();
        this.renderWorkspaceBlocks();
      }
      const view = [...this.views].find((added) => added.name === name);
      if (view && view.element !== element) view.show?.(element);
    }
    this.refreshTextViews();
    for (const h of this.toolbars) h.refresh();
    // A previous selection can refer to a presentation that's no longer
    // visible, leaving stale highlights in views the user can no longer reach.
    this.selectionSync?.clearAll();
  }

  /** Moved in 0.4.0: `show()` takes its place. */
  public setModes(_modes: unknown): never {
    throw new Error(
      'setModes was replaced by show() in 0.4.0: show({ toolbox: "<mode>", views: { "<view>": "<element>" } }).',
    );
  }

  public generateJavaScript(): string {
    if (!this.workspace || !this.mountConfig) {
      throw new Error(
        "MorphicBlocks must be mounted before generateJavaScript can be used.",
      );
    }
    return generateJavaScriptFromWorkspace(
      this.workspace,
      this.definitions,
      this.behaviors,
      this.mountConfig.javascript,
    );
  }

  /**
   * The program as a code element writes it, the text a codespace showing
   * that element has: `engine.generateText("python")`. Works without a view
   * of that element.
   */
  public generateText(element: string): string {
    if (!this.workspace || !this.mountConfig) {
      throw new Error("MorphicBlocks must be mounted before generateText can be used.");
    }
    this.checkViewElement("generateText", element);
    return this.generateElementText(element).code;
  }

  /**
   * Replace the program with the blocks that write `text` in a code element:
   * `engine.loadText("print(1)", { element: "python" })`. The text must be
   * valid and written with the blocks' templates; when a line fits no block,
   * nothing changes and the result names the line. One undo brings the old
   * program back.
   */
  public loadText(text: string, options: { element: string }): MorphicTextLoadResult {
    if (!this.workspace || !this.mountConfig) {
      throw new Error("MorphicBlocks must be mounted before loadText can be used.");
    }
    this.checkViewElement("loadText", options.element);
    const read = parseTextToBlocks(text, options.element, this.definitions, this.mountConfig.code?.[options.element]);
    if (!read.ok) return read;

    const group = Blockly.Events.getGroup();
    if (!group) Blockly.Events.setGroup(true);
    // The names are the text's own: no reference takes another one.
    keepNamesOf(Blockly.Events.getGroup());
    try {
      Blockly.serialization.workspaces.load(
        { blocks: { languageVersion: 0, blocks: read.stacks } },
        this.workspace,
        { recordUndo: true },
      );
      // The stacks one below the other (Blockly's own clean up would be an undo step of its own).
      let top = 20;
      for (const stack of this.workspace.getTopBlocks(false)) {
        const at = stack.getRelativeToSurfaceXY();
        stack.moveBy(20 - at.x, top - at.y);
        top += stack.getHeightWidth().height + 20;
      }
    } finally {
      if (!group) Blockly.Events.setGroup(false);
    }
    return { ok: true, blocks: read.blocks };
  }

  /**
   * Put the value that `text` writes in a code element into a value slot of
   * a block: `engine.loadValueText("x + 1", { element: "python", block, slot: "TIMES" })`.
   * The text becomes the blocks that write it (a name, a number, an operator
   * with its parts) and takes the place of what the slot held; one undo
   * brings that back. When no block writes the text, a name in it is declared
   * nowhere the slot can see, or the slot does not take the value, nothing
   * changes and the result says which.
   *
   * Without `slot`, `block` is a value itself and the text takes its place:
   * in the slot it sits in, or, when it lies loose, where it lies (no slot
   * decides then what fits, and a name counts where nothing surrounds it).
   */
  public loadValueText(
    text: string,
    options: { element: string; block: Blockly.Block | string; slot?: string },
  ): MorphicValueLoadResult {
    return this.readValueText(text, options, false);
  }

  /** `loadValueText()`, or with `check` only its answer: nothing changes then. */
  private readValueText(
    text: string,
    options: { element: string; block: Blockly.Block | string; slot?: string },
    check: boolean,
  ): MorphicValueLoadResult {
    if (!this.workspace || !this.mountConfig) {
      throw new Error("MorphicBlocks must be mounted before loadValueText can be used.");
    }
    this.checkViewElement("loadValueText", options.element);
    const workspace = this.workspace;
    // A block of a view that copies the program stands for the program's own.
    const named = workspace.getBlockById(typeof options.block === "string" ? options.block : options.block.id);
    // The slot that takes the value. A loose value has none: it is its own place.
    let connection: Blockly.Connection | null;
    if (options.slot === undefined) {
      if (!named?.outputConnection) throw new Error("loadValueText: without a slot, the block must be a value.");
      connection = named.outputConnection.targetConnection;
    } else {
      connection = named?.getInput(options.slot)?.connection ?? null;
      if (!connection || connection.type !== Blockly.ConnectionType.INPUT_VALUE) {
        throw new Error(`loadValueText: the block has no value slot "${options.slot}".`);
      }
    }
    const loose = connection ? undefined : named!;
    const parent = connection?.getSourceBlock();
    const slotName = connection?.getParentInput()?.name;

    const definition = parent && this.definitions.get(toCleanId(parent.type));
    const read = parseValueToBlocks(text, options.element, this.definitions, this.mountConfig.code?.[options.element], {
      slot: definition && slotName ? slotOfInput(definition, slotName) : undefined,
      names: this.declaredNameKeys(),
    });
    if (!read.ok) return read;
    const unknown = this.unknownNameIn(read.block, parent ?? loose!);
    if (unknown !== undefined) {
      return { ok: false, reason: "unknown-name", name: unknown, message: `"${unknown}" is not declared here.` };
    }

    // Built first, off the record: a value the workspace refuses leaves no trace.
    let made: Blockly.Block;
    Blockly.Events.disable();
    try {
      made = Blockly.serialization.blocks.append(read.block, workspace);
      if (!made.outputConnection || (connection && !workspace.connectionChecker.canConnect(connection, made.outputConnection, false))) {
        made.dispose(false);
        return { ok: false, reason: "wrong-slot", message: `This slot does not take ${text.trim()}.` };
      }
      if (check) {
        made.dispose(false);
        return { ok: true, blocks: read.blocks };
      }
      if (loose) {
        // It lies where the value it replaces lay.
        const to = loose.getRelativeToSurfaceXY();
        const from = made.getRelativeToSurfaceXY();
        made.moveBy(to.x - from.x, to.y - from.y);
      }
    } finally {
      Blockly.Events.enable();
    }

    const group = Blockly.Events.getGroup();
    if (!group) Blockly.Events.setGroup(true);
    // The names are the text's own: no reference takes another one.
    keepNamesOf(Blockly.Events.getGroup());
    try {
      Blockly.Events.fire(new (Blockly.Events.get(Blockly.Events.BLOCK_CREATE))(made));
      if (connection) {
        // The value the slot held gives way; a default comes back by itself when the new one leaves.
        const held = connection.targetBlock();
        if (held && !held.isShadow()) held.dispose(false);
        connection.connect(made.outputConnection!);
      } else {
        loose!.dispose(false);
      }
    } finally {
      if (!group) Blockly.Events.setGroup(false);
    }
    return { ok: true, blocks: read.blocks };
  }

  /** Every name the program declares, as the text reader knows names: `<block>.<FIELD>=<name>`. */
  private declaredNameKeys(): Set<string> {
    const keys = new Set<string>();
    if (!this.workspace) return keys;
    const targets = new Set<string>();
    for (const definition of this.definitions.values()) {
      for (const field of Object.values(definition.fields ?? {})) {
        if (field.type === "reference") for (const target of [field.to].flat()) targets.add(target);
      }
    }
    for (const key of targets) {
      const target = parseReferenceTarget(key);
      if (!target) continue;
      for (const block of this.workspace.getBlocksByType(toBlocklyType(target.block), false)) {
        const name = block.getFieldValue(target.field);
        if (typeof name === "string" && name !== "") keys.add(`${key}=${name}`);
      }
    }
    return keys;
  }

  /**
   * The first name in blocks read from text that nothing declares where they
   * are meant to go: `inside` is the block whose slot takes them. Each
   * reference is asked as its menu would be, scope included.
   */
  private unknownNameIn(state: Blockly.serialization.blocks.State, inside: Blockly.Block): string | undefined {
    const definition = this.definitions.get(toCleanId(state.type));
    for (const [name, field] of Object.entries(definition?.fields ?? {})) {
      if (field.type !== "reference") continue;
      const value = String(state.fields?.[name] ?? "");
      if (!declaredNamesAt(inside.workspace, field.to, field.scope, inside).includes(value)) return value;
    }
    for (const input of Object.values(state.inputs ?? {})) {
      const unknown = input.block ? this.unknownNameIn(input.block, inside) : undefined;
      if (unknown !== undefined) return unknown;
    }
    return undefined;
  }

  public generateJavaScriptWithMetadata(): MorphicCodeGenerationResult {
    if (!this.workspace || !this.mountConfig) {
      throw new Error(
        "MorphicBlocks must be mounted before generateJavaScriptWithMetadata can be used.",
      );
    }
    return generateJavaScriptWithMetadataFromWorkspace(
      this.workspace,
      this.definitions,
      this.behaviors,
      this.mountConfig.javascript,
    );
  }

  public async mountCodeEditor(
    container: HTMLElement,
    options?: MorphicCodeEditorOptions,
  ): Promise<void> {
    if (!this.workspace || !this.mountConfig) {
      throw new Error(
        "MorphicBlocks must be mounted before mountCodeEditor can be used.",
      );
    }

    this.codeEditor?.dispose();

    this.codeEditor = new MorphicCodeEditor(
      container,
      this.workspace,
      () => this.generateJavaScriptWithMetadata(),
      options,
      true,
    );

    const editor = this.codeEditor;
    await editor.mount();
    if (this.codeEditor !== editor) return;
    this.refreshSelectionSync();
  }

  private attachCodespaceDropTarget(
    editor: MorphicCodeEditor,
    container: HTMLElement,
    workspace: Blockly.WorkspaceSvg,
    element: () => string,
  ): () => void {
    type CodespaceDrop = NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>>;
    // The drop a tile's text is shown at: the tile let go goes there.
    let shownDrop: CodespaceDrop | null = null;
    // What is shown for it: the text, and whether it stands inside a line.
    let shownAs: { key: string; inLine: boolean } | null = null;
    // What was last asked of `fitFor`, and the answer.
    let asked: { key: string; fit: CodespaceDrop | null } | undefined;

    const hideDrop = () => {
      shownDrop = null;
      shownAs = null;
      asked = undefined;
      editor.hideDropIndicator();
      editor.hideValueSlotHighlight();
      editor.hideDropPreview();
    };

    /**
     * The drop as it would happen for a block of a tile: a block that is not
     * there yet is made for the question, off the record, and goes again.
     */
    const fitFor = (blockType: string, drop: CodespaceDrop): CodespaceDrop | null => {
      const key = `${blockType} ${JSON.stringify(drop.target)}`;
      if (asked?.key === key) return asked.fit && { ...drop, target: asked.fit.target };
      let fit: CodespaceDrop | null = null;
      Blockly.Events.disable();
      try {
        const probe = workspace.newBlock(resolveBlocklyType(blockType, this.definitions)) as Blockly.BlockSvg;
        try {
          fit = this.fitOrLoose(workspace, probe, drop);
        } finally {
          probe.dispose(false);
        }
      } finally {
        Blockly.Events.enable();
      }
      asked = { key, fit };
      return fit;
    };

    /** What is dragged: its text as this view writes it, and the drop as it would happen. */
    type Held = { text: string; fit: (aimed: CodespaceDrop) => CodespaceDrop | null };
    const heldTile = (blockType: string, text: string): Held => ({ text, fit: (aimed) => fitFor(blockType, aimed) });
    /** A block that is moved; `undefined` where this view writes nothing for it. */
    const heldBlock = (blockId: string | undefined): Held | undefined => {
      const block = blockId ? (workspace.getBlockById(blockId) as Blockly.BlockSvg | null) : null;
      const text = block ? blockTextOf(editor.getValue(), editor.metadata, block.id) : "";
      return block && text ? { text, fit: (aimed) => this.fitOrLoose(workspace, block, aimed) } : undefined;
    };

    /**
     * Show where a drop at a point would go: the text of what is held where
     * it would stand, with the line that marks the place, and nothing where
     * it would not go. Without a text, only the line or an outline.
     */
    const showDropAt = (x: number, y: number, held?: Held) => {
      // The text shown moves the code around it, so where the pointer is has
      // to be read with care, or the place changes under a pointer that
      // stays where it is.
      if (shownDrop && shownAs) {
        if (shownAs.inLine) {
          // A text inside a line can be shorter than what it stands for: the
          // pointer would be past the line's end. It is taken away, and the
          // point read in the code as it is without it.
          editor.hideDropPreview();
        } else if (editor.isOnDropPreview(x, y)) {
          // A text on lines of its own pushes the lines after it down, by
          // many lines for a block with a body. The pointer on that text
          // keeps the place; beside it, the code is read as it is seen, so a
          // line is where the person points.
          return;
        }
      }
      const aimed = this.computeCodespaceDrop(editor, x, y);
      const drop = aimed && held ? held.fit(aimed) : aimed;
      if (!drop) {
        const kept = asked;
        hideDrop();
        asked = kept;
        return;
      }
      if (held) {
        const place = this.dropPreviewPlace(editor, drop);
        const key = `${held.text}\n${JSON.stringify(place)}`;
        const inLine = place.kind === "value";
        shownDrop = drop;
        // Shown there already: nothing moves.
        if (shownAs?.key === key && !inLine) return;
        shownAs = { key, inLine };
        editor.hideDropIndicator();
        editor.hideValueSlotHighlight();
        editor.showDropPreview(held.text, place);
        return;
      }
      if (drop.indicator.kind === "line") {
        editor.showDropIndicator(drop.indicator.line, drop.indicator.position);
        editor.hideValueSlotHighlight();
      } else {
        editor.showValueSlotHighlight(drop.indicator.from, drop.indicator.to);
        editor.hideDropIndicator();
      }
    };

    /** Drop a new block from a tile. */
    const dropAt = (x: number, y: number, blockType: string) => {
      // What is dropped goes where its text was shown; the code has to be
      // back in its place before a point of the page is read as a place in it.
      const shown = shownDrop;
      hideDrop();
      const aimed = shown ?? this.computeCodespaceDrop(editor, x, y);
      if (!aimed) return;

      const block = workspace.newBlock(resolveBlocklyType(blockType, this.definitions)) as Blockly.BlockSvg;
      // Placed before it is drawn: drawn first at 0,0, Blockly would push
      // blocks there out of its way.
      this.placeOrphanBelowTops(block);
      block.initSvg();
      block.render();

      // A drop that does not fit changes nothing, like in the workspace; in a
      // top level chain the block lands as its own stack instead.
      const drop = this.fitOrLoose(workspace, block, aimed);
      if (!drop) {
        block.dispose(false);
        return;
      }

      let placed = false;
      Blockly.Events.setGroup(true);
      try {
        if (drop.target.kind === "top") {
          this.placeAtTopIndex(workspace, block, drop.target.index);
          placed = true;
        } else if (drop.target.kind === "statement") {
          if (block.previousConnection) {
            const target = workspace.getBlockById(drop.target.targetBlockId) as Blockly.BlockSvg | null;
            if (target && target !== block) {
              this.connectStatement(block, target, drop.target.position);
              placed = true;
            }
          }
        } else if (drop.target.kind === "into-slot") {
          if (block.previousConnection) {
            const parent = workspace.getBlockById(drop.target.parentBlockId) as Blockly.BlockSvg | null;
            if (parent && parent !== block) {
              this.connectIntoSlot(block, parent, drop.target.inputName);
              placed = true;
            }
          }
        } else if (drop.target.kind === "value-slot") {
          if (block.outputConnection) {
            const parent = workspace.getBlockById(drop.target.parentBlockId) as Blockly.BlockSvg | null;
            // Cycle guard: a grip-drag can't land its source inside its own subtree.
            if (parent && parent !== block && !this.isDescendantOf(parent, block)) {
              placed = this.connectIntoValueSlot(block, parent, drop.target.inputName);
            }
          }
          // A block that could not connect would lie loose at the workspace's
          // origin; it goes, so a refused drop leaves no trace.
          if (!placed) block.dispose(false);
        }
      } finally {
        Blockly.Events.setGroup(false);
      }
      // A block that connected nowhere goes below the last stack, as a row
      // of its own.
      if (!placed && block.workspace && !block.getParent()) {
        this.placeOrphanBelowTops(block);
      }
      Blockly.svgResize(workspace);
    };

    // ── Moving a block ──
    // A block is moved by its grip, with the mouse, a finger, or a pen, or
    // from its text with the right mouse button (a left click on the text
    // edits it, so moving and editing never compete for the same press).
    // Both are one drag of our own: the block's text follows the pointer,
    // its place shows in this codespace, and it goes there when it is let
    // go. The block stays in this codespace, as a block stays in its
    // workspace; another view shows that it takes none.
    let move: {
      sourceId: string;
      /** The pointer that moves the block; unknown for a press of the right mouse button. */
      pointerId?: number;
      startX: number;
      startY: number;
      dragging: boolean;
      grip?: HTMLElement;
      /** The block's text beside the pointer, and the layer it sits in. */
      text?: HTMLElement;
      layer?: HTMLElement;
      /** Where the text's own coordinates start. */
      origin: { x: number; y: number };
      /** The other view the pointer is over. */
      refused?: Element;
    } | null = null;

    const moveThreshold = 3;
    const MOVE_TEXT_OFFSET = 12;
    const REFUSED = "morphic-drag-refused";
    // The codespace takes the block, but not at this spot.
    const NO_PLACE = "morphic-drag-no-place";

    // Right-click is `button === 2`. macOS also issues `button === 0` with
    // `ctrlKey === true` for Ctrl+click — the canonical "secondary click"
    // gesture there — so accept both.
    const isSecondaryClick = (e: MouseEvent) =>
      e.button === 2 || (e.button === 0 && e.ctrlKey);

    /** The block's text as this view writes it, to follow the pointer. */
    const showMoveText = () => {
      if (!move) return;
      const text = blockTextOf(editor.getValue(), editor.metadata, move.sourceId);
      if (!text) return;
      const name = element();
      const holder = document.createElement("div");
      holder.className = `morphic-drag-text morphic-drag-text-${toModeClassToken(name)}`;
      Object.assign(holder.style, { position: "fixed", left: "0", top: "0", margin: "0", pointerEvents: "none", zIndex: "2147483647" });
      const rules = this.highlightRulesFor(name);
      ensureDragTextStyles(name, rules?.colors);
      if (rules) holder.innerHTML = highlightedHtml(text, rules);
      else holder.textContent = text;
      const font = this.tileTextLook(container, name).font;
      if (font) holder.style.setProperty("--morphic-drag-text-font", font);
      // Inside the codespace, so its styles reach the text, and on top of the page.
      move.layer = openDragLayer(container).layer;
      move.layer.appendChild(holder);
      const at = holder.getBoundingClientRect();
      move.origin = { x: at.left, y: at.top };
      move.text = holder;
    };

    const followMove = (x: number, y: number) => {
      if (!move) return;
      if (move.text) {
        move.text.style.transform = `translate(${x - move.origin.x + MOVE_TEXT_OFFSET}px, ${y - move.origin.y + MOVE_TEXT_OFFSET}px)`;
      }
      const hit = document.elementFromPoint(x, y);
      if (hit && container.contains(hit)) {
        move.refused?.classList.remove(REFUSED);
        move.refused = undefined;
        move.grip?.classList.remove(REFUSED);
        showDropAt(x, y, heldBlock(move.sourceId));
        // The text at its place says it all; beside the pointer it would lie
        // over that text. Where the block would not go, it is back, and the
        // grip says that this spot takes none.
        const placed = shownDrop !== null;
        if (move.text) move.text.style.visibility = placed ? "hidden" : "";
        move.grip?.classList.toggle(NO_PLACE, !placed);
        return;
      }
      if (move.text) move.text.style.visibility = "";
      move.grip?.classList.remove(NO_PLACE);
      // Another view takes no block from this one, and says so.
      const other = hit?.closest(".morphic-view") ?? undefined;
      if (other !== move.refused) {
        move.refused?.classList.remove(REFUSED);
        other?.classList.add(REFUSED);
        move.refused = other;
      }
      // The grip holds the pointer, so the cursor is the grip's.
      move.grip?.classList.toggle(REFUSED, !!other);
      if (shownDrop) hideDrop();
    };

    const onMoveMove = (e: PointerEvent) => {
      if (!move || (move.pointerId !== undefined && e.pointerId !== move.pointerId)) return;
      // Nothing presses any more: let go where the page was not told.
      if (e.buttons === 0) {
        endMove(false);
        return;
      }
      if (!move.dragging) {
        const dx = Math.abs(e.clientX - move.startX);
        const dy = Math.abs(e.clientY - move.startY);
        if (dx + dy < moveThreshold) return;
        move.dragging = true;
        // Before the block's text leaves its place.
        showMoveText();
        this.beginCodeMove(move.sourceId);
      }
      followMove(e.clientX, e.clientY);
    };

    const endMove = (drop: boolean, x = 0, y = 0) => {
      const state = move;
      if (!state) return;
      move = null;
      window.removeEventListener("pointermove", onMoveMove, true);
      window.removeEventListener("pointerup", onMoveUp, true);
      window.removeEventListener("pointercancel", onMoveUp, true);
      window.removeEventListener("keydown", onMoveKey, true);
      // The block goes where its text was shown.
      const shown = shownDrop;
      hideDrop();
      state.text?.remove();
      state.layer?.remove();
      state.refused?.classList.remove(REFUSED);
      state.grip?.classList.remove(REFUSED, NO_PLACE);
      if (state.grip && state.pointerId !== undefined && state.grip.hasPointerCapture?.(state.pointerId)) {
        state.grip.releasePointerCapture(state.pointerId);
      }
      setActiveGripDragSourceId(undefined);
      if (!state.dragging) return;
      this.endCodeMove?.();
      if (!drop) return;
      const hit = document.elementFromPoint(x, y);
      const aimed = shown ?? (hit && container.contains(hit) ? this.computeCodespaceDrop(editor, x, y) : null);
      if (!aimed) return;
      const block = workspace.getBlockById(state.sourceId) as Blockly.BlockSvg | null;
      if (!block) return;
      this.applyRightDragMove(workspace, block, aimed);
    };
    const onMoveUp = (e: PointerEvent) => {
      if (!move || (move.pointerId !== undefined && e.pointerId !== move.pointerId)) return;
      endMove(e.type === "pointerup", e.clientX, e.clientY);
    };
    const onMoveKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") endMove(false);
    };

    /** A press that may become a move: on a grip, or with the right button on a block's text. */
    const startMove = (sourceId: string, press: MouseEvent, grip?: HTMLElement) => {
      // One whose end never arrived ends where the next one starts.
      endMove(false);
      const pointerId = grip ? (press as PointerEvent).pointerId : undefined;
      move = { sourceId, pointerId, startX: press.clientX, startY: press.clientY, dragging: false, grip, origin: { x: 0, y: 0 } };
      setActiveGripDragSourceId(sourceId);
      // The grip holds the pointer, so its cursor shows all the way. The move
      // itself listens on the window: a browser can take the pointer away
      // without a word.
      if (grip && pointerId !== undefined) grip.setPointerCapture?.(pointerId);
      window.addEventListener("pointermove", onMoveMove, true);
      window.addEventListener("pointerup", onMoveUp, true);
      window.addEventListener("pointercancel", onMoveUp, true);
      window.addEventListener("keydown", onMoveKey, true);
    };
    this.codeGrabbers.set(editor, startMove);

    const onMouseDown = (e: MouseEvent) => {
      if (!isSecondaryClick(e)) return;
      const charOffset = editor.charAtCoords(e.clientX, e.clientY);
      if (charOffset === null || charOffset === undefined) return;
      const block = this.findInnermostBlockAtChar(editor, charOffset);
      if (!block) return;
      // Stop CodeMirror from processing the mousedown too — otherwise CM
      // starts its own text selection (especially for Ctrl+left-click on
      // macOS, which CM reads as `button=0`) and the user sees lines below
      // the cursor get highlighted during the drag.
      e.preventDefault();
      e.stopPropagation();
      startMove(block.id, e);
    };

    // Suppress the browser context menu inside the codespace — right-click is
    // reserved for block movement here.
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    // Hover hint, two layers:
    //   1. Editable outline — single outline around the innermost editable
    //      placeholder under the cursor (so a single value gets a single
    //      outline, never the stack of every wrapping placeholder).
    //   2. Block background — grey tint over the surrounding non-atomic
    //      block (so hovering on `3` highlights the whole `3 + 5` expression
    //      or the whole `for` loop, not just the digit). Falls back to the
    //      innermost block when no non-atomic ancestor contains the cursor
    //      (e.g. a top-level orphan number).
    // Both are off while a block is moved: its place is shown then.
    const onHoverMove = (e: MouseEvent) => {
      if (move) return;
      const charOffset = editor.charAtCoords(e.clientX, e.clientY);
      if (charOffset === null || charOffset === undefined) {
        editor.setHoverHighlight(null);
        editor.setEditableHoverHighlight(null);
        return;
      }
      const ph = this.findInnermostEditablePlaceholderAtChar(editor, charOffset);
      editor.setEditableHoverHighlight(
        ph ? { from: ph.start, to: ph.end } : null,
      );
      const block = this.findHoverBlockAtChar(editor, charOffset);
      if (!block) {
        editor.setHoverHighlight(null);
        return;
      }
      const pos = editor.metadata.get(block.id);
      if (!pos || pos.startChar === undefined || pos.endChar === undefined) {
        editor.setHoverHighlight(null);
        return;
      }
      editor.setHoverHighlight({ from: pos.startChar, to: pos.endChar });
    };
    const onHoverLeave = () => {
      editor.setHoverHighlight(null);
      editor.setEditableHoverHighlight(null);
    };

    // Tiles dragged from the toolbox.
    const tileTarget: TileDropTarget = {
      element: container,
      preview: () => this.tileTextLook(container, element()),
      over: (x, y, blockType, text) => {
        showDropAt(x, y, text === undefined ? undefined : heldTile(blockType, text));
        // Whether the block's text stands at its place: the tile's own text is then in the way.
        return text === undefined ? undefined : shownDrop !== null;
      },
      leave: hideDrop,
      drop: (blockType, x, y) => dropAt(x, y, blockType),
    };
    this.tileDropTargets.add(tileTarget);
    this.codeDropHiders.add(hideDrop);

    container.addEventListener("mousedown", onMouseDown, true);
    container.addEventListener("contextmenu", onContextMenu);
    container.addEventListener("mousemove", onHoverMove);
    container.addEventListener("mouseleave", onHoverLeave);

    return () => {
      this.tileDropTargets.delete(tileTarget);
      this.codeDropHiders.delete(hideDrop);
      endMove(false);
      this.codeGrabbers.delete(editor);
      container.removeEventListener("mousedown", onMouseDown, true);
      container.removeEventListener("contextmenu", onContextMenu);
      container.removeEventListener("mousemove", onHoverMove);
      container.removeEventListener("mouseleave", onHoverLeave);
    };
  }

  /**
   * Code starts to move in a codespace: in every codespace the block's text
   * leaves its place, as a block that is dragged leaves its place on a
   * workspace; where it would go shows only in the codespace it is moved in.
   */
  private beginCodeMove(blockId: string): void {
    this.endCodeMove?.();
    const block = this.workspace?.getBlockById(blockId);
    if (!block) return;
    // A value in a slot is part of a line; any other block has lines of its own.
    const inLine = !!block.outputConnection && !!block.getParent();
    const editors: MorphicCodeEditor[] = [];
    for (const view of this.views) {
      const at = view.editor?.metadata.get(blockId);
      if (!view.editor || !at) continue;
      if (!inLine) view.editor.setDragSource({ lines: { from: at.startLine, to: at.endLine } });
      else if (at.startChar !== undefined && at.endChar !== undefined) view.editor.setDragSource({ range: { from: at.startChar, to: at.endChar } });
      else continue;
      editors.push(view.editor);
    }
    const end = () => {
      if (this.endCodeMove !== end) return;
      this.endCodeMove = undefined;
      for (const editor of editors) editor.setDragSource(null);
      for (const hide of this.codeDropHiders) hide();
    };
    this.endCodeMove = end;
  }

  /** What a held tile shows over a codespace: the block as the view writes it, in the view's font. */
  private tileTextLook(container: HTMLElement, element: string): TileTextPreview {
    return { element, font: getComputedStyle(container.querySelector(".cm-content") ?? container).font || undefined };
  }

  /**
   * Where the text of a block shows for a drop in a codespace: in the value's
   * place, on the empty line of a body, or on a line of its own, indented
   * like the block it goes beside.
   */
  private dropPreviewPlace(
    editor: MorphicCodeEditor,
    drop: NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>>,
  ): DropPreviewPlace {
    const { indicator, target } = drop;
    if (indicator.kind === "value-slot") return { kind: "value", from: indicator.from, to: indicator.to };
    if (target.kind === "into-slot") {
      const parent = this.workspace?.getBlockById(target.parentBlockId);
      let last = parent?.getInputTargetBlock(target.inputName) ?? null;
      // An empty body is a line of its own that holds the body's indentation.
      if (!last) return { kind: "fill", line: indicator.line };
      while (last.getNextBlock()) last = last.getNextBlock()!;
      return { ...indicator, indentLine: editor.metadata.get(last.id)?.startLine };
    }
    if (target.kind === "statement") {
      return { ...indicator, indentLine: editor.metadata.get(target.targetBlockId)?.startLine };
    }
    return indicator;
  }

  /** Innermost (smallest-range) block in metadata whose char range contains `charOffset`. */
  private findInnermostBlockAtChar(editor: MorphicCodeEditor, charOffset: number): Blockly.BlockSvg | null {
    if (!this.workspace) return null;
    let best: { id: string; size: number } | null = null;
    for (const [id, pos] of editor.metadata) {
      if (pos.startChar === undefined || pos.endChar === undefined) continue;
      if (charOffset < pos.startChar || charOffset >= pos.endChar) continue;
      const size = pos.endChar - pos.startChar;
      if (best === null || size < best.size) best = { id, size };
    }
    return best ? (this.workspace.getBlockById(best.id) as Blockly.BlockSvg) : null;
  }

  /**
   * Hover-background target: the smallest *non-atomic* block whose range
   * contains the cursor. Atomic single-field blocks (numbers, strings,
   * booleans) are skipped so hovering on `3` highlights the surrounding
   * `1 + 2` expression instead of just the digit. Falls back to the smallest
   * block found when only atomic blocks contain the cursor (e.g. a top-level
   * orphan number on its own line).
   */
  private findHoverBlockAtChar(editor: MorphicCodeEditor, charOffset: number): Blockly.BlockSvg | null {
    if (!this.workspace) return null;
    let bestNonAtomic: { id: string; size: number } | null = null;
    let bestAny: { id: string; size: number } | null = null;
    for (const [id, pos] of editor.metadata) {
      if (pos.startChar === undefined || pos.endChar === undefined) continue;
      if (charOffset < pos.startChar || charOffset >= pos.endChar) continue;
      const size = pos.endChar - pos.startChar;
      if (bestAny === null || size < bestAny.size) bestAny = { id, size };
      if (!pos.atomic && (bestNonAtomic === null || size < bestNonAtomic.size)) {
        bestNonAtomic = { id, size };
      }
    }
    const winner = bestNonAtomic ?? bestAny;
    return winner ? (this.workspace.getBlockById(winner.id) as Blockly.BlockSvg) : null;
  }

  /** Innermost placeholder with an editable `edit` target whose range contains `charOffset`. */
  private findInnermostEditablePlaceholderAtChar(editor: MorphicCodeEditor, charOffset: number) {
    let best: { ph: { start: number; end: number; edit?: unknown }; size: number } | null = null;
    for (const ph of editor.getPlaceholders()) {
      if (!ph.edit) continue;
      if (charOffset < ph.start || charOffset >= ph.end) continue;
      const size = ph.end - ph.start;
      if (best === null || size < best.size) best = { ph, size };
    }
    return best ? { start: best.ph.start, end: best.ph.end } : null;
  }

  /**
   * Reusable drop-result applicator for the right-click drag path: same set
   * of target kinds as the HTML5 drop handler, but the source is always an
   * existing workspace block (no toolbox-spawn case).
   */
  private applyRightDragMove(
    workspace: Blockly.WorkspaceSvg,
    block: Blockly.BlockSvg,
    drop: ReturnType<MorphicBlocks["computeCodespaceDrop"]>,
  ): void {
    if (!drop) return;
    drop = this.fitOrLoose(workspace, block, drop);
    if (!drop) return;
    let placed = false;
    Blockly.Events.setGroup(true);
    try {
      // The block moves alone: the blocks after it stay, also when it was
      // the first of its stack and nothing holds it.
      block.unplug(true);
      if (drop.target.kind === "top") {
        this.placeAtTopIndex(workspace, block, drop.target.index);
        placed = true;
      } else if (drop.target.kind === "statement") {
        if (block.previousConnection) {
          const target = workspace.getBlockById(drop.target.targetBlockId) as Blockly.BlockSvg | null;
          if (target && target !== block) {
            this.connectStatement(block, target, drop.target.position);
            placed = true;
          }
        }
      } else if (drop.target.kind === "into-slot") {
        if (block.previousConnection) {
          const parent = workspace.getBlockById(drop.target.parentBlockId) as Blockly.BlockSvg | null;
          if (parent && parent !== block) {
            this.connectIntoSlot(block, parent, drop.target.inputName);
            placed = true;
          }
        }
      } else if (drop.target.kind === "value-slot") {
        if (block.outputConnection) {
          const parent = workspace.getBlockById(drop.target.parentBlockId) as Blockly.BlockSvg | null;
          if (parent && parent !== block && !this.isDescendantOf(parent, block)) {
            placed = this.connectIntoValueSlot(block, parent, drop.target.inputName);
          }
        }
      }
    } finally {
      Blockly.Events.setGroup(false);
    }
    if (!placed && block.workspace && !block.getParent()) {
      this.placeOrphanBelowTops(block);
    }
    Blockly.svgResize(workspace);
  }

  /**
   * Resolve a codespace drop into both a visual indicator and a typed target.
   *
   * `target.kind === "top"` means the drop becomes a top-level block at
   * `target.index`. `target.kind === "statement"` means it should be wired into
   * an existing block's statement chain — `targetBlockId` is the block under
   * the cursor and `position` says whether to land before or after it.
   *
   * Above/below is decided by upper/lower-half of the cursor's line; cursor
   * past the last rendered line always resolves to "after all" at top level.
   */
  private computeCodespaceDrop(
    editor: MorphicCodeEditor,
    clientX: number,
    clientY: number,
  ): {
    indicator:
      | { kind: "line"; line: number; position: "above" | "below" }
      | { kind: "value-slot"; from: number; to: number };
    target:
      | { kind: "top"; index: number }
      | {
          kind: "statement";
          targetBlockId: string;
          position: "before" | "after";
          /** Set in a top level chain: where the block lands as its own stack if it does not fit. */
          topIndex?: number;
        }
      | { kind: "into-slot"; parentBlockId: string; inputName: string }
      | { kind: "value-slot"; parentBlockId: string; inputName: string };
  } | null {
    if (!this.workspace) return null;
    const tops = this.workspace.getTopBlocks(true);
    const meta = editor.metadata;
    const lineCount = editor.getLineCount();

    if (tops.length === 0) {
      return {
        indicator: { kind: "line", line: 1, position: "above" },
        target: { kind: "top", index: 0 },
      };
    }

    if (editor.isBelowLastLine(clientY)) {
      // The last line is the end of the last stack, not of its first block.
      let tail: Blockly.Block = tops[tops.length - 1]!;
      while (tail.getNextBlock()) tail = tail.getNextBlock()!;
      const lastPos = meta.get(tail.id);
      return {
        indicator: { kind: "line", line: lastPos?.endLine ?? lineCount, position: "below" },
        target: { kind: "top", index: tops.length },
      };
    }

    const line = editor.getLineAtCoords(clientX, clientY);
    if (line === null) {
      const firstPos = meta.get(tops[0]!.id);
      return {
        indicator: { kind: "line", line: firstPos?.startLine ?? 1, position: "above" },
        target: { kind: "top", index: 0 },
      };
    }

    // Value-slot detection runs first: an empty slot (covered by a placeholder
    // range) or an occupied slot (the inner value child's char range) is
    // strictly narrower than any statement-slot match, so char-precision wins.
    const charOffset = editor.charAtCoords(clientX, clientY);
    if (charOffset !== null) {
      const valueSlot = this.findValueSlotDropAtChar(editor, charOffset);
      if (valueSlot) {
        return {
          indicator: {
            kind: "value-slot",
            from: valueSlot.highlight.from,
            to: valueSlot.highlight.to,
          },
          target: {
            kind: "value-slot",
            parentBlockId: valueSlot.parentBlockId,
            inputName: valueSlot.inputName,
          },
        };
      }
    }

    // A block that is moved is no place to go: the line it is on then reads
    // as the place after what is left, not as "after itself".
    const dragSourceId = getActiveGripDragSourceId();
    const lowerHalf = editor.isInLowerHalfOfLine(line, clientY);

    /** The blocks in a body, without the one that is moved. */
    const childrenOf = (parent: Blockly.Block, inputName: string): Blockly.BlockSvg[] => {
      const children: Blockly.BlockSvg[] = [];
      for (let cur = parent.getInput(inputName)?.connection?.targetBlock() ?? null; cur; cur = cur.getNextBlock()) {
        if (cur.id !== dragSourceId) children.push(cur as Blockly.BlockSvg);
      }
      return children;
    };

    type Drop = NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>>;
    /** The start or the end of a body. */
    const bodyEdge = (parent: Blockly.Block, inputName: string, range: { startLine: number; endLine: number }, edge: "start" | "end"): Drop => {
      const children = childrenOf(parent, inputName);
      const first = children[0];
      const firstPos = first && meta.get(first.id);
      if (edge === "start" && first && firstPos) {
        return {
          indicator: { kind: "line", line: firstPos.startLine, position: "above" },
          target: { kind: "statement", targetBlockId: first.id, position: "before" },
        };
      }
      const last = children[children.length - 1];
      const lastPos = last && meta.get(last.id);
      return {
        indicator: last
          ? { kind: "line", line: lastPos?.endLine ?? range.endLine, position: "below" }
          : { kind: "line", line: range.startLine, position: "above" },
        target: { kind: "into-slot", parentBlockId: parent.id, inputName },
      };
    };

    /**
     * A line of a block that is none of a body's: the line it starts with,
     * one between two bodies (`} else {`), or the one it ends with. The place
     * is the nearest one: the upper half of the line is the end of the body
     * above it, the lower half the start of the body below it. Without a body
     * on that side, the block itself is the place: before it, or after it.
     * Told by where the bodies are in the text, so it holds for every block
     * with bodies, however many, in every language.
     */
    const onOwnLine = (block: Blockly.Block, pos: MorphicCodeBlockPosition): Drop | "before" | "after" => {
      const bodies = Object.entries(pos.statementSlots ?? {}).filter(([inputName]) => block.getInput(inputName)?.connection);
      const above = bodies.filter(([, range]) => range.endLine < line).sort((a, b) => b[1].endLine - a[1].endLine)[0];
      const below = bodies.filter(([, range]) => range.startLine > line).sort((a, b) => a[1].startLine - b[1].startLine)[0];
      if (!lowerHalf && above) return bodyEdge(block, above[0], above[1], "end");
      if (lowerHalf && below) return bodyEdge(block, below[0], below[1], "start");
      // A block without bodies is entered from above until its last line's lower half.
      if (bodies.length === 0) return lowerHalf && line === pos.endLine ? "after" : "before";
      return lowerHalf ? "after" : "before";
    };

    // Inside a body (the deepest one wins): on one of its blocks, or on a
    // line of the body that holds none.
    const slotMatch = this.findInnermostStatementSlotAtLine(line, meta);
    if (slotMatch) {
      const parent = this.workspace.getBlockById(slotMatch.blockId) as Blockly.BlockSvg | null;
      if (parent) {
        for (const child of childrenOf(parent, slotMatch.inputName)) {
          const cpos = meta.get(child.id);
          if (!cpos) continue;
          if (line < cpos.startLine || line > cpos.endLine) continue;
          const place = onOwnLine(child, cpos);
          if (typeof place === "object") return place;
          return place === "after"
            ? {
                indicator: { kind: "line", line: cpos.endLine, position: "below" },
                target: { kind: "statement", targetBlockId: child.id, position: "after" },
              }
            : {
                indicator: { kind: "line", line: cpos.startLine, position: "above" },
                target: { kind: "statement", targetBlockId: child.id, position: "before" },
              };
        }
        // An empty body, or a line after its last block: the end of the body.
        return bodyEdge(parent, slotMatch.inputName, slotMatch.range, "end");
      }
    }

    // Top level: every block of a top level chain is a place to connect,
    // like a child in a slot; one that does not fit lands as its own stack.
    for (let i = 0; i < tops.length; i++) {
      for (let member: Blockly.Block | null = tops[i]!; member; member = member.getNextBlock()) {
        if (member.id === dragSourceId) continue;
        const pos = meta.get(member.id);
        if (!pos) continue;
        if (line < pos.startLine || line > pos.endLine) continue;

        const place = onOwnLine(member, pos);
        if (typeof place === "object") return place;
        const after = place === "after";
        const isLast = after && !member.getNextBlock();
        return {
          indicator: after
            ? { kind: "line", line: pos.endLine, position: "below" }
            : { kind: "line", line: pos.startLine, position: "above" },
          target: {
            kind: "statement",
            targetBlockId: member.id,
            position: after ? "after" : "before",
            topIndex: isLast ? i + 1 : i,
          },
        };
      }
    }

    const lastPos = meta.get(tops[tops.length - 1]!.id);
    return {
      indicator: { kind: "line", line: lastPos?.endLine ?? lineCount, position: "below" },
      target: { kind: "top", index: tops.length },
    };
  }

  /**
   * Deepest statement-input slot whose body range contains `line`. Used for
   * empty/whitespace bodies where no child block anchors the line.
   */
  private findInnermostStatementSlotAtLine(
    line: number,
    meta: ReadonlyMap<string, MorphicCodeBlockPosition>,
  ): { blockId: string; inputName: string; range: { startLine: number; endLine: number } } | null {
    let best: {
      blockId: string;
      inputName: string;
      range: { startLine: number; endLine: number };
      depth: number;
      size: number;
    } | null = null;
    for (const [id, pos] of meta) {
      if (!pos.statementSlots) continue;
      for (const [inputName, range] of Object.entries(pos.statementSlots)) {
        if (line < range.startLine || line > range.endLine) continue;
        const size = range.endLine - range.startLine;
        const depth = this.computeBlockDepth(id);
        if (
          best === null ||
          size < best.size ||
          (size === best.size && depth > best.depth)
        ) {
          best = { blockId: id, inputName, range, size, depth };
        }
      }
    }
    return best
      ? { blockId: best.blockId, inputName: best.inputName, range: best.range }
      : null;
  }

  /**
   * Append `source` to the chain in `parent`'s statement input named `inputName`.
   * Connects to the slot directly when the slot is empty; otherwise walks to
   * the chain's tail and connects there.
   */
  /**
   * The drop as it will happen: unchanged when its connections fit, turned into
   * its own stack when it was aimed into a top level chain, `null` otherwise.
   */
  private fitOrLoose(
    workspace: Blockly.WorkspaceSvg,
    block: Blockly.BlockSvg,
    drop: NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>>,
  ): NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>> | null {
    if (this.codespaceDropAllowed(workspace, block, drop.target)) return drop;
    if (drop.target.kind === "statement" && drop.target.topIndex !== undefined) {
      return { ...drop, target: { kind: "top", index: drop.target.topIndex } };
    }
    return null;
  }

  /**
   * Whether a codespace drop makes only connections the workspace would make:
   * every connection it plans passes Blockly's connection checker, and no
   * block is left behind outside the chain. Checked before anything changes,
   * so a refused drop leaves the program as it was.
   */
  private codespaceDropAllowed(
    workspace: Blockly.WorkspaceSvg,
    block: Blockly.BlockSvg,
    target: NonNullable<ReturnType<MorphicBlocks["computeCodespaceDrop"]>>["target"],
  ): boolean {
    const fits = (a: Blockly.Connection | null | undefined, b: Blockly.Connection | null | undefined) =>
      !!a && !!b && workspace.connectionChecker.canConnect(a, b, false);
    if (target.kind === "top") return true;
    if (target.kind === "value-slot") {
      const parent = workspace.getBlockById(target.parentBlockId);
      return fits(parent?.getInput(target.inputName)?.connection, block.outputConnection);
    }
    if (target.kind === "into-slot") {
      const parent = workspace.getBlockById(target.parentBlockId);
      const slot = parent?.getInput(target.inputName)?.connection;
      let tail = slot?.targetBlock();
      while (tail?.getNextBlock() && tail.getNextBlock() !== block) tail = tail.getNextBlock();
      return tail && tail !== block ? fits(tail.nextConnection, block.previousConnection) : fits(slot, block.previousConnection);
    }
    const anchor = workspace.getBlockById(target.targetBlockId);
    if (!anchor || anchor === block) return false;
    if (target.position === "before") {
      const upstream = anchor.previousConnection?.targetConnection;
      if (upstream && upstream.getSourceBlock() !== block && !fits(upstream, block.previousConnection)) return false;
      // Without a connection below, the block would push the rest out of the chain.
      return fits(block.nextConnection, anchor.previousConnection);
    }
    const next = anchor.getNextBlock();
    if (!fits(anchor.nextConnection, block.previousConnection)) return false;
    return !next || next === block || fits(block.nextConnection, next.previousConnection);
  }

  private connectIntoSlot(
    source: Blockly.BlockSvg,
    parent: Blockly.BlockSvg,
    inputName: string,
  ): void {
    if (!source.previousConnection) return;
    const input = parent.getInput(inputName);
    const conn = input?.connection;
    if (!conn) return;
    const firstChild = conn.targetBlock() as Blockly.BlockSvg | null;
    if (!firstChild) {
      conn.connect(source.previousConnection);
      return;
    }
    let tail: Blockly.BlockSvg = firstChild;
    let next = tail.getNextBlock() as Blockly.BlockSvg | null;
    while (next) {
      tail = next;
      next = tail.getNextBlock() as Blockly.BlockSvg | null;
    }
    if (tail.nextConnection) {
      tail.nextConnection.connect(source.previousConnection);
    }
  }

  /**
   * Resolve a char-offset in the codespace to the value slot the drop should
   * land in. Two cases, both yielding the parent block + input name:
   *
   *   1. Empty slot — the offset is inside a placeholder range with a
   *      shadow/placeholder block (`edit.blockId`). The shadow's parent
   *      connection identifies the slot.
   *   2. Occupied slot — the offset is inside an inner value block's char
   *      range (innermost wins by smallest range). The block's own parent
   *      connection identifies the slot; on drop, the child is replaced.
   *
   * Excludes the active grip-drag source so dragging a value block onto its
   * own rendered range is a no-op rather than a self-replace.
   */
  private findValueSlotDropAtChar(editor: MorphicCodeEditor, charOffset: number): {
    parentBlockId: string;
    inputName: string;
    highlight: { from: number; to: number };
  } | null {
    if (!this.workspace) return null;
    const dragSourceId = getActiveGripDragSourceId();

    // 1. Empty value slots — placeholder ranges for a slot with no block in it.
    for (const ph of editor.getPlaceholders()) {
      if (charOffset < ph.start || charOffset >= ph.end) continue;
      // 1a. Truly empty slot ([TYPE] marker): the range carries its own
      //     parent + input, since there's no child block to walk up from.
      if (ph.emptySlot) {
        const { parentBlockId, inputName } = ph.emptySlot;
        if (parentBlockId === dragSourceId) continue;
        const parent = this.workspace.getBlockById(parentBlockId) as Blockly.BlockSvg | null;
        if (!parent?.getInput(inputName)?.connection) continue;
        return { parentBlockId, inputName, highlight: { from: ph.start, to: ph.end } };
      }
      // 1b. Shadow-filled slot: resolve via the shadow/placeholder block.
      const blockId = ph.edit?.blockId;
      if (!blockId || blockId === dragSourceId) continue;
      const child = this.workspace.getBlockById(blockId) as Blockly.BlockSvg | null;
      if (!child) continue;
      const parentInfo = this.resolveValueParent(child);
      if (!parentInfo) continue;
      return {
        parentBlockId: parentInfo.parentBlockId,
        inputName: parentInfo.inputName,
        highlight: { from: ph.start, to: ph.end },
      };
    }

    // 2. Occupied value slots — narrowest value-output block containing the
    //    offset. metadata records inclusive `[startChar, endChar)` ranges.
    let best: {
      id: string;
      size: number;
      from: number;
      to: number;
    } | null = null;
    for (const [id, pos] of editor.metadata) {
      if (pos.startChar === undefined || pos.endChar === undefined) continue;
      if (charOffset < pos.startChar || charOffset >= pos.endChar) continue;
      if (id === dragSourceId) continue;
      const block = this.workspace.getBlockById(id) as Blockly.BlockSvg | null;
      if (!block?.outputConnection) continue;
      const size = pos.endChar - pos.startChar;
      if (best === null || size < best.size) {
        best = { id, size, from: pos.startChar, to: pos.endChar };
      }
    }
    if (best) {
      const child = this.workspace.getBlockById(best.id) as Blockly.BlockSvg | null;
      if (child) {
        const parentInfo = this.resolveValueParent(child);
        if (parentInfo) {
          return {
            parentBlockId: parentInfo.parentBlockId,
            inputName: parentInfo.inputName,
            highlight: { from: best.from, to: best.to },
          };
        }
      }
    }

    return null;
  }

  /** Find the value-input that holds `child`, returning its parent + input name. */
  private resolveValueParent(child: Blockly.BlockSvg): {
    parentBlockId: string;
    inputName: string;
  } | null {
    const targetConn = child.outputConnection?.targetConnection;
    if (!targetConn) return null;
    const parent = targetConn.getSourceBlock() as Blockly.BlockSvg | null;
    if (!parent) return null;
    for (const input of parent.inputList) {
      if (input.connection === targetConn) {
        return { parentBlockId: parent.id, inputName: input.name };
      }
    }
    return null;
  }

  /**
   * Add a block chosen on a tile with the keyboard: after the selected block
   * when its connections fit there, else as a new stack below the others.
   * The new block is selected, so choosing again builds a chain.
   */
  private addBlockFromTile(blockType: string): void {
    const workspace = this.workspace;
    if (!workspace) return;
    const selected = Blockly.common.getSelected();
    const anchor = selected instanceof Blockly.BlockSvg && selected.workspace === workspace ? selected : null;

    Blockly.Events.setGroup(true);
    try {
      const block = workspace.newBlock(resolveBlocklyType(blockType, this.definitions)) as Blockly.BlockSvg;
      const after = anchor && !anchor.isShadow()
        ? { kind: "statement" as const, targetBlockId: anchor.id, position: "after" as const }
        : null;
      const fits = after !== null && this.codespaceDropAllowed(workspace, block, after);
      // Placed before it is drawn: drawn first at 0,0, Blockly would push
      // blocks there out of its way.
      if (!fits) this.placeOrphanBelowTops(block);
      block.initSvg();
      block.render();
      if (fits && anchor) this.connectStatement(block, anchor, "after");
      Blockly.common.setSelected(block);
      // Keep the new block in sight, without moving the view when it is.
      const view = workspace.getMetricsManager().getViewMetrics(true);
      const box = block.getBoundingRectangle();
      const inSight =
        box.left >= view.left && box.top >= view.top &&
        box.right <= view.left + view.width && box.bottom <= view.top + view.height;
      if (!inSight) workspace.centerOnBlock(block.id);
    } finally {
      Blockly.Events.setGroup(false);
    }
  }

  /**
   * Place a freshly-orphaned block at a clear workspace coordinate, below the
   * current bottom-most top block. Keeps replaced value children visible in
   * the codespace instead of overlapping the parent's slot position.
   */
  private placeOrphanBelowTops(orphan: Blockly.BlockSvg): void {
    if (!this.workspace) return;
    const tops = this.workspace
      .getTopBlocks(true)
      .filter((b) => b.id !== orphan.id) as Blockly.BlockSvg[];
    if (tops.length === 0) {
      orphan.moveTo(new Blockly.utils.Coordinate(20, 20));
      return;
    }
    let maxBottomY = 0;
    for (const top of tops) {
      const xy = top.getRelativeToSurfaceXY();
      const height = top.getHeightWidth?.()?.height ?? 50;
      maxBottomY = Math.max(maxBottomY, xy.y + height);
    }
    orphan.moveTo(new Blockly.utils.Coordinate(20, maxBottomY + 20));
  }

  /** True when `candidate` is `ancestor` itself or anywhere in its subtree. */
  private isDescendantOf(
    candidate: Blockly.BlockSvg,
    ancestor: Blockly.BlockSvg,
  ): boolean {
    let cur: Blockly.Block | null = candidate;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.getParent();
    }
    return false;
  }

  /**
   * Connect `source`'s output into the value input named `inputName` on
   * `parent`. A real (non-shadow) child currently in the slot goes into the
   * new block's only value input that takes it, as Blockly does on a
   * workspace drop, or else to its own line below the others; a shadow
   * disconnects implicitly when the new block connects. The Blockly
   * connection-check (output-type vs slot `check`) runs inside `connect`; an
   * incompatible drop throws and is rolled back by restoring the prior real
   * child when there was one.
   */
  private connectIntoValueSlot(
    source: Blockly.BlockSvg,
    parent: Blockly.BlockSvg,
    inputName: string,
  ): boolean {
    if (!source.outputConnection) return false;
    const input = parent.getInput(inputName);
    const conn = input?.connection;
    if (!conn) return false;

    const existing = conn.targetBlock() as Blockly.BlockSvg | null;
    const existingWasReal = !!existing && !existing.isShadow();
    if (existingWasReal) existing!.unplug(false);
    // The slot's check applies as in the workspace; `codespaceDropAllowed`
    // has refused a value it does not accept.
    try {
      conn.connect(source.outputConnection);
    } catch {
      if (existingWasReal && existing?.outputConnection) {
        try {
          conn.connect(existing.outputConnection);
        } catch {
          // Give up — let the shadow re-materialise on the next render.
        }
      }
      return false;
    }
    if (existingWasReal && existing!.outputConnection) {
      const home = Blockly.Connection.getConnectionForOrphanedConnection(source, existing!.outputConnection);
      if (home) {
        home.connect(existing!.outputConnection);
      } else {
        // Without a manual move, the unplugged child keeps the (now-stale)
        // coordinate it inherited from its parent's slot, so it can render
        // above the parent's line in the codespace. Push it below the current
        // last top block instead.
        this.placeOrphanBelowTops(existing!);
      }
    }
    return true;
  }

  private computeBlockDepth(blockId: string): number {
    let depth = 0;
    let cur = this.workspace?.getBlockById(blockId)?.getParent() ?? null;
    while (cur) {
      depth++;
      cur = cur.getParent();
    }
    return depth;
  }

  /** Place `block` at top-level `index`, re-spacing all top blocks. */
  private placeAtTopIndex(
    workspace: Blockly.WorkspaceSvg,
    block: Blockly.BlockSvg,
    targetIndex: number,
  ): void {
    const ids = workspace
      .getTopBlocks(true)
      .map((b) => b.id)
      .filter((id) => id !== block.id);
    const clamped = Math.max(0, Math.min(targetIndex, ids.length));
    ids.splice(clamped, 0, block.id);
    this.applyTopBlockOrder(workspace, ids);
  }

  /** Connect `source` into `target`'s statement chain before/after `target`. */
  private connectStatement(
    source: Blockly.BlockSvg,
    target: Blockly.BlockSvg,
    position: "before" | "after",
  ): void {
    if (!source.previousConnection) return;

    if (position === "before") {
      // Capture the connection target was attached to (parent slot, or prev's
      // nextConnection), then explicitly detach so chaining is unambiguous.
      const upstream = target.previousConnection?.targetConnection ?? null;
      target.previousConnection?.disconnect();

      if (upstream) {
        upstream.connect(source.previousConnection);
      } else {
        // Above the first block of a stack: take the stack's place.
        source.moveTo(target.getRelativeToSurfaceXY());
      }
      if (source.nextConnection && target.previousConnection) {
        source.nextConnection.connect(target.previousConnection);
      }
    } else {
      // Capture and detach the next block in chain so we can splice cleanly.
      const next = target.getNextBlock() as Blockly.BlockSvg | null;
      next?.previousConnection?.disconnect();

      if (target.nextConnection) {
        target.nextConnection.connect(source.previousConnection);
      }
      if (next?.previousConnection && source.nextConnection) {
        source.nextConnection.connect(next.previousConnection);
      }
    }
  }

  private applyTopBlockOrder(
    workspace: Blockly.WorkspaceSvg,
    orderedIds: string[],
  ): void {
    // Disable events around the bulk move so intermediate Y values can't
    // trigger codespace renders that read the workspace mid-update. Then
    // refresh the editors explicitly so they pick up the final state.
    const eventsDisabled = Blockly.Events.disable !== undefined;
    if (eventsDisabled) Blockly.Events.disable();
    try {
      // Stacked by their real heights, so a tall block (an `if` with a body)
      // does not cover the next one, even while the workspace is hidden.
      let y = 20;
      for (const id of orderedIds) {
        const block = workspace.getBlockById(id) as Blockly.BlockSvg | null;
        if (!block) continue;
        block.moveTo(new Blockly.utils.Coordinate(20, y));
        y += block.getHeightWidth().height + 20;
      }
    } finally {
      if (eventsDisabled) Blockly.Events.enable();
    }
    Blockly.svgResize(workspace);
    this.refreshTextViews();
  }

  /** Write every text view again, added views included. */
  private refreshTextViews(): void {
    this.codeEditor?.refresh();
    for (const view of this.views) view.editor?.refresh();
  }

  /** The program as `element` writes it, as a codespace shows it. */
  private generateElementText(element: string | undefined): MorphicCodeGenerationResult {
    if (!this.workspace || !this.mountConfig || !element) {
      return { code: "", metadata: new Map(), placeholders: [] };
    }
    return generateTextFromWorkspace(
      this.workspace,
      element,
      this.definitions,
      this.elementTypes,
      this.mountConfig.modes ?? [],
      element,
    );
  }

  /** Highlight rules of `element`. */
  private highlightRulesFor(element: string): MorphicHighlightDefinition | undefined {
    return this.mountConfig?.code?.[element]?.highlighting;
  }

  /**
   * Where nothing says what a view shows: the first code element of the first
   * mode, else the first code element at all.
   */
  private defaultElement(modes: MorphicModeDefinition[]): string {
    const first = modes[0] ? resolveModeSourceElement(modes[0], this.elementTypes) : undefined;
    return (
      first ??
      Object.keys(this.elementTypes).find((name) => resolveElementType(this.elementTypes[name]) === "code") ??
      "default"
    );
  }

  /**
   * Add a view beside the ones `mount()` sets up, e.g. a second preview in
   * another mode. Returns a handle to change its mode or remove it; a new
   * `mount()` removes every added view.
   */
  public addView(options: MorphicViewOptions): MorphicViewHandle {
    if (!this.workspace || !this.mountConfig) {
      throw new Error("MorphicBlocks must be mounted before addView can be used.");
    }
    if ((options.kind as string) === "preview") {
      throw new Error('addView: the preview is a codespace that cannot be edited since 0.4.0: { kind: "codespace", editable: false }.');
    }
    if (options.kind !== "codespace" && options.kind !== "workspace") {
      throw new Error(`addView: unknown view kind "${String(options.kind)}".`);
    }
    if (options.name !== undefined && this.resolveView(options.name)) {
      throw new Error(`addView: a view named "${options.name}" already exists.`);
    }
    if (options.kind === "workspace") return this.addWorkspaceView(options);
    this.checkViewElement("addView", options.element);

    // A codespace edits the program; one that cannot be edited only shows
    // it, so the editing marker would mislead there.
    const editing = options.editable !== false;
    const editor: MorphicCodeEditor = new MorphicCodeEditor(
      options.container,
      this.workspace,
      () => this.generateElementText(view.element),
      {
        theme: options.theme,
        highlightRules: this.highlightRulesFor(options.element),
        ...(editing
          ? {
              onDelete: (line: number, lastLine?: number) => this.deleteBlockAtCodespaceLine(editor, line, lastLine),
              onLineSelection: () => this.refreshToolbars(view.name),
              deleteButtons: options.delete?.lineButtons,
              deleteKeys: options.delete?.keys,
              canDragBlock: (blockId: string) => this.canMoveInCodespace(blockId),
              onBlockGrab: (blockId: string, press: PointerEvent, grip: HTMLElement) =>
                this.codeGrabbers.get(editor)?.(blockId, press, grip),
              onPlaceholderApply: (edit: MorphicPlaceholderEditTarget, value: string) =>
                this.applyPlaceholderEdit(edit, value, view),
              onValueApply: (slot: { parentBlockId: string; inputName: string }, text: string) =>
                this.typeValue(view, { block: slot.parentBlockId, slot: slot.inputName }, text),
              ...(options.delete?.values !== false
                ? { onValueRemove: (edit: MorphicPlaceholderEditTarget) => this.removeValue(edit) }
                : {}),
              onRepeat: (blockId: string, slotName: string, delta: number) => {
                const block = this.workspace?.getBlockById(blockId);
                if (block) this.changeRepeat(block, slotName, delta);
              },
            }
          : { showPlaceholderMarkers: false }),
      },
    );
    const rootClasses = editing ? ["morphic-codespace-root"] : ["morphic-codespace-root", "morphic-read-only"];
    let name = options.name;
    while (name === undefined || this.resolveView(name)) name = `view-${++this.viewCount}`;
    const view: AddedView = {
      kind: options.kind,
      name,
      container: options.container,
      element: options.element,
      editor,
      editable: editing,
      delete: options.delete,
    };
    this.views.add(view);
    // A text view follows the page around it unless it is told otherwise.
    if (options.rtl !== undefined) options.container.dir = options.rtl ? "rtl" : "ltr";
    applyViewClasses(view.container, { name, element: view.element, classNames: rootClasses });
    applyPresetClass(view.container, this.activePreset?.name);
    const toolbar = options.toolbar
      ? this.mountToolbar(options.toolbar.container, {
          view: name,
          items: options.toolbar.items,
          display: options.toolbar.display,
        })
      : undefined;

    const handle: MorphicViewHandle = {
      kind: view.kind,
      name: view.name,
      ready: editor.mount().then(() => {
        if (!this.views.has(view)) return;
        if (editing && this.workspace) {
          view.teardown = this.attachCodespaceDropTarget(editor, view.container, this.workspace, () => view.element);
        } else {
          // A read only view shows a held tile as it writes the block, and takes none.
          const target: TileDropTarget = {
            element: view.container,
            preview: () => this.tileTextLook(view.container, view.element),
            takes: () => false,
            drop: () => {},
          };
          this.tileDropTargets.add(target);
          view.teardown = () => this.tileDropTargets.delete(target);
        }
        this.linkAddedView();
      }),
      getElement: () => view.element,
      show: (element) => {
        if (!this.views.has(view)) return;
        this.checkViewElement("show", element);
        view.element = element;
        applyViewClasses(view.container, { name, element, classNames: rootClasses });
        editor.setHighlightRules(this.highlightRulesFor(element));
        editor.refresh();
        for (const handle of this.toolbars) handle.refresh();
      },
      setTheme: (theme) => editor.setTheme(theme),
      dispose: () => {
        if (!this.views.delete(view)) return;
        toolbar?.dispose();
        view.teardown?.();
        editor.dispose();
        this.refreshSelectionSync();
      },
    };
    view.show = handle.show;
    return handle;
  }

  /**
   * A read only Blockly workspace in its own mode that mirrors the main one:
   * it starts from a copy of the program and replays every change, the way
   * Blockly mirrors workspaces. Selection runs both ways through the main
   * workspace, so the text views follow a click in the mirror too.
   */
  private addWorkspaceView(options: MorphicViewOptions): MorphicViewHandle {
    const main = this.workspace!;
    this.checkViewElement("addView", options.element);
    let name = options.name;
    while (name === undefined || this.resolveView(name)) name = `view-${++this.viewCount}`;

    // Drawn like the main workspace, never loading from elsewhere or playing sounds.
    const host = main.options;
    const editable = options.editable !== false;
    const mirror = Blockly.inject(options.container, {
      readOnly: !editable,
      media: host.pathToMedia,
      sounds: false,
      renderer: host.renderer,
      rendererOverrides: host.rendererOverrides ?? undefined,
      theme: this.baseTheme ?? host.theme,
      rtl: options.rtl ?? host.RTL,
      move: { scrollbars: true, drag: true, wheel: true },
    });
    enforceStrictSlots(mirror);
    if (editable) watchTypedValues(mirror, (field) => this.typedValueTaker(field, () => view));
    workspaceOwners.set(mirror, this);
    this.viewWorkspaceElements.set(mirror, options.element);
    const view: AddedView = {
      kind: "workspace",
      name,
      container: options.container,
      element: options.element,
      workspace: mirror,
      editable,
    };
    this.views.add(view);
    this.styleWorkspaceView(view);
    applyPresetClass(view.container, this.activePreset?.name);

    // A fresh copy of the program, drawn in the view's mode.
    const copyProgram = (): void => {
      // Loading measures the content anew and moves the view; whoever
      // scrolled or zoomed the mirror keeps their place.
      const { scrollX, scrollY, scale } = mirror;
      Blockly.Events.disable();
      try {
        // Without the block a held tile shows as: it is no part of the program.
        Blockly.serialization.workspaces.load(saveProgram(main), mirror);
      } finally {
        Blockly.Events.enable();
      }
      this.renderWorkspaceView(view);
      if (mirror.scale !== scale) mirror.setScale(scale);
      mirror.scroll(scrollX, scrollY);
    };
    copyProgram();

    // Replaying single events cannot follow how the engine redraws blocks
    // (a slot default is removed and made again, and Blockly's events do not
    // say which block it belongs to). So after each batch of changes the
    // mirror takes a fresh copy, once, and shows the main selection again.
    let selectedId: string | null = null;
    let copyPending = false;
    const showSelection = (): void => {
      for (const block of mirror.getAllBlocks(false)) (block as Blockly.BlockSvg).unselect();
      (mirror.getBlockById(selectedId ?? "") as Blockly.BlockSvg | null)?.select();
    };
    const replay = (event: Blockly.Events.Abstract): void => {
      if (event.workspaceId !== main.id) return;
      if (event.type === Blockly.Events.SELECTED) {
        selectedId = (event as Blockly.Events.Selected).newElementId ?? null;
        showSelection();
        return;
      }
      if (event.isUiEvent || copyPending) return;
      copyPending = true;
      const copyWhenIdle = (): void => {
        if (!this.views.has(view)) return;
        // A copy would end a drag or close a field's editor in the middle of an edit.
        if (editable && (mirror.isDragging() || Blockly.WidgetDiv.isVisible() || Blockly.DropDownDiv.isVisible())) {
          setTimeout(copyWhenIdle, 100);
          return;
        }
        copyPending = false;
        copyProgram();
        showSelection();
      };
      setTimeout(copyWhenIdle, 0);
    };
    main.addChangeListener(replay);

    // Editable: every change made in the view goes to the main workspace, which
    // stays the program, and comes back with the next copy. Copies and redraws
    // run with events off, so only the person's own edits arrive here.
    const forward = (event: Blockly.Events.Abstract): void => {
      if (event.isUiEvent || event.workspaceId !== mirror.id) return;
      const group = Blockly.Events.getGroup();
      Blockly.Events.setGroup(event.group || group || true);
      try {
        Blockly.Events.fromJson(event.toJson(), main).run(true);
      } catch {
        // The main workspace no longer has the block; the next copy settles it.
      } finally {
        Blockly.Events.setGroup(group);
      }
    };
    // A read only view shows a held tile as its block too, and takes none.
    const dropTile = this.attachWorkspaceTileDrop(mirror, options.container);
    if (editable) {
      mirror.addChangeListener(forward);
      // Undo and redo follow the program's own history.
      mirror.undo = (redo: boolean) => main.undo(redo);
    }

    // A click in the mirror selects the same block in the main workspace, so
    // every view highlights it; a click on an empty spot clears it. Blockly selects nothing in a read only
    // workspace, so the click is read from the drawing; a slot default stands
    // for the block that holds it, as in Blockly.
    const followClick = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      const drawn = target?.closest?.("[data-id]");
      let block = drawn ? main.getBlockById(drawn.getAttribute("data-id") ?? "") : null;
      while (block?.isShadow()) block = block.getParent();
      if (block) Blockly.common.setSelected(block as Blockly.BlockSvg);
      // The background clears it, as in the other views; scrollbars do not.
      else if (target?.classList.contains("blocklyMainBackground")) Blockly.common.setSelected(null);
    };
    options.container.addEventListener("click", followClick);

    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => Blockly.svgResize(mirror)) : undefined;
    resize?.observe(options.container);

    const toolbar = options.toolbar
      ? this.mountToolbar(options.toolbar.container, {
          view: name,
          items: options.toolbar.items,
          display: options.toolbar.display,
        })
      : undefined;
    view.teardown = () => {
      main.removeChangeListener(replay);
      mirror.removeChangeListener(forward);
      dropTile();
      options.container.removeEventListener("click", followClick);
      resize?.disconnect();
      toolbar?.dispose();
    };

    const handle: MorphicViewHandle = {
      kind: "workspace",
      name,
      ready: Promise.resolve(),
      getElement: () => view.element,
      show: (element) => {
        if (!this.views.has(view)) return;
        this.checkViewElement("show", element);
        view.element = element;
        this.viewWorkspaceElements.set(mirror, element);
        this.styleWorkspaceView(view);
        this.renderWorkspaceView(view);
        for (const handle of this.toolbars) handle.refresh();
      },
      setTheme: () => {},
      dispose: () => {
        if (!this.views.delete(view)) return;
        this.disposeView(view);
      },
    };
    view.show = handle.show;
    return handle;
  }

  /** The element's classes and block font on an added workspace. */
  private styleWorkspaceView(view: AddedView): void {
    if (!view.workspace) return;
    applyViewClasses(view.container, {
      name: view.name,
      element: view.element,
      classNames: ["morphic-workspace-root", "morphic-context-workspace", ...(view.editable === false ? ["morphic-read-only"] : [])],
    });
    this.syncFontOf(view.workspace, view.container);
  }

  /**
   * Draw every block of an added workspace in the view's mode, with events
   * off: an editable view would take the redraw for an edit.
   */
  private renderWorkspaceView(view: AddedView): void {
    Blockly.Events.disable();
    try {
      for (const block of view.workspace?.getAllBlocks(false) ?? []) {
        const definition = this.definitions.get(toCleanId(block.type));
        if (definition) this.applyView(block as Blockly.BlockSvg, definition, view.element, "workspace");
      }
    } finally {
      Blockly.Events.enable();
    }
  }

  /**
   * Tiles dragged to an added workspace show as their block there and, let
   * go over an editable one, add it to the main workspace at the same spot;
   * the view shows it with its next copy. Returns the teardown.
   */
  private attachWorkspaceTileDrop(view: Blockly.WorkspaceSvg, container: HTMLElement): () => void {
    const target = workspaceDropTarget(container, view, () => this.workspace, (blockType) => resolveBlocklyType(blockType, this.definitions));
    this.tileDropTargets.add(target);
    return () => {
      target.leave?.();
      this.tileDropTargets.delete(target);
    };
  }

  /** Remove an added view and everything it set up. */
  private disposeView(view: AddedView): void {
    view.teardown?.();
    view.editor?.dispose();
    view.workspace?.dispose();
  }

  /**
   * Take a ready added view into selection sync: relink an active sync, or
   * start one now that more than one view is shown, as `mount()` would have,
   * unless the host turned it off.
   */
  private linkAddedView(): void {
    if (this.selectionSync) {
      this.refreshSelectionSync();
      return;
    }
    const wanted = this.mountConfig?.selectionSync;
    if (wanted === false || !this.mountConfig?.programView) return;
    this.enableSelectionSync(typeof wanted === "object" ? wanted : undefined);
  }

  /** A view by name, built in or added; `undefined` when there is none. */
  private resolveView(name: string): ResolvedView | undefined {
    if (this.workspace && name === this.mountConfig?.programView) {
      return {
        name,
        kind: "workspace",
        element: this.mountConfig.workspaceElement,
        workspace: this.workspace,
        readOnly: this.mountConfig.viewDeclarations[name]?.editable === false,
      };
    }
    for (const view of this.views) {
      if (view.name === name) {
        return {
          name,
          kind: view.kind,
          element: view.element,
          editor: view.editor,
          workspace: view.workspace,
          readOnly: view.editable === false,
        };
      }
    }
    return undefined;
  }

  /** The element a view shows, by name. */
  public getViewElement(name: string): string | undefined {
    return this.resolveView(name)?.element;
  }

  /** A view shows a code element. */
  private checkViewElement(caller: string, element: string): void {
    if (resolveElementType(this.elementTypes[element]) === "code") return;
    const isMode = !!this.modeDef(element);
    throw new Error(
      `${caller}: "${element}" is no code element.` +
        (isMode ? ` Views show elements since 0.4.0, and "${element}" is a mode.` : ""),
    );
  }

  /**
   * Write `newValue` to `edit.fieldName` on the Blockly block identified by
   * `edit.blockId`. The change event listener will trigger codespace re-sync.
   */
  private applyPlaceholderEdit(edit: MorphicPlaceholderEditTarget, newValue: string, view?: { name: string; element: string }): boolean {
    if (!this.workspace) return true;
    let block = this.workspace.getBlockById(edit.blockId);
    if (!block) return true;

    // A whole value is typed as text. What still fits its field (a number,
    // one of a name's choices) changes the field; anything else is read as a
    // value and takes the block's place.
    if (edit.value && view && edit.fieldType !== "text") {
      const typed = newValue.trim();
      const choice = edit.options?.find(([label]) => label === typed) ?? edit.options?.find(([, value]) => value === typed);
      const fits = edit.fieldType === "number" ? NUMBER_TEXT.test(typed) : choice !== undefined;
      const place = fits ? undefined : this.valuePlaceOf(block);
      if (place) return this.typeValue(view, place, newValue);
      newValue = choice ? choice[1] : typed;
    }

    // If the user is editing a shadow, materialize it as a real (non-shadow)
    // placeholder block of the same type. Two reasons:
    //   1. Persistence — `attachEmptyDefaults` resets shadows on every
    //      `applyView`; only real blocks are left alone.
    //   2. Semantics — the marker transitions from "default" (dim italic)
    //      to "set" (solid), matching the design: an edited value is no
    //      longer the framework's default.
    if (block.isShadow()) {
      const parentConn = block.outputConnection?.targetConnection;
      if (parentConn) {
        const real = this.workspace.newBlock(block.type) as Blockly.BlockSvg;
        // Copy the shadow's current field values onto the real block.
        for (const input of block.inputList) {
          for (const shadowField of input.fieldRow) {
            if (!shadowField.name) continue;
            const target = real.getField(shadowField.name);
            if (target) target.setValue(shadowField.getValue());
          }
        }
        if ((block as Blockly.BlockSvg).rendered) {
          real.initSvg();
          real.render();
        }
        // Connecting the real block disconnects the shadow but preserves the
        // stored shadow state on the connection (so removing the real block
        // would re-materialize the shadow).
        parentConn.connect(real.outputConnection!);
        block = real;
      }
    }

    const field = block.getField(edit.fieldName);
    if (!field) return true;
    field.setValue(newValue);

    // Force re-render so the workspace SVG reflects the change even if the
    // workspace is currently hidden — without this, the visual can stay
    // stale until the next layout pass.
    const svg = block as Blockly.BlockSvg;
    if (svg.rendered && typeof svg.render === "function") svg.render();
    const parent = block.getParent();
    if (parent) {
      const parentSvg = parent as Blockly.BlockSvg;
      if (parentSvg.rendered && typeof parentSvg.render === "function") parentSvg.render();
    }
    return true;
  }

  /**
   * Where a value typed over a value block goes: the slot the block sits in,
   * or, for a block that lies loose, the block's own place.
   */
  private valuePlaceOf(block: Blockly.Block): { block: string; slot?: string } | undefined {
    const slot = block.outputConnection?.targetConnection;
    const input = slot?.getParentInput();
    if (slot && input) return { block: slot.getSourceBlock().id, slot: input.name };
    return block.outputConnection ? { block: block.id } : undefined;
  }

  /**
   * Take the value an input in a codespace stands for away, as dragging it
   * out of its slot does on blocks: the slot is empty again, or shows its own
   * default. `false` when there is nothing to take away (a slot's default is
   * no value of the program).
   */
  private removeValue(edit: MorphicPlaceholderEditTarget): boolean {
    const block = this.workspace?.getBlockById(edit.blockId);
    if (!block?.outputConnection || block.isShadow() || !block.isDeletable()) return false;
    const group = Blockly.Events.getGroup();
    if (!group) Blockly.Events.setGroup(true);
    try {
      block.dispose(false);
    } finally {
      if (!group) Blockly.Events.setGroup(false);
    }
    return true;
  }

  /**
   * Read a value typed in a view into its place (a slot, or where a loose
   * value lies), as the view's element writes it. With `others`, text the
   * view's element does not know is tried in the other code elements, in
   * their order: blocks may show words (`Variable x`) where a person types
   * the code they know (`x`). A value that is not taken changes nothing and
   * goes to the app's `onValueRejected`; `false` then.
   */
  private typeValue(
    view: { name: string; element: string },
    place: { block: string; slot?: string },
    text: string,
    check = false,
    others = false,
  ): boolean {
    // The block may have gone while the input was open: nothing to do then.
    const block = this.workspace?.getBlockById(place.block);
    if (!block || (place.slot === undefined ? !block.outputConnection : !block.getInput(place.slot))) return true;
    let result = this.readValueText(text, { element: view.element, ...place }, check);
    // A value the view's element knows but the slot does not take is settled.
    if (!result.ok && result.reason !== "wrong-slot" && others) {
      for (const element of Object.keys(this.elementTypes)) {
        if (element === view.element || resolveElementType(this.elementTypes[element]) !== "code") continue;
        const other = this.readValueText(text, { element, ...place }, check);
        if (other.ok) {
          result = other;
          break;
        }
        // Why an element that knows the text does not take it says more than that none writes it.
        if (result.reason === "no-block" && other.reason !== "no-block") result = other;
      }
    }
    if (result.ok) return true;
    this.mountConfig?.onValueRejected?.({
      view: view.name,
      text,
      reason: result.reason,
      ...(result.name !== undefined ? { name: result.name } : {}),
      message: result.message,
    });
    return false;
  }

  /**
   * What a workspace view does with text typed into a field: for the one
   * field of a block that is a whole value (in a slot or loose), read it as a
   * value for that place, as the view's element writes it, or else as another
   * code element does. Nothing for any other field.
   */
  private typedValueTaker(field: Blockly.Field, view: () => { name: string; element: string } | undefined): TypedValueTaker | undefined {
    const block = field.getSourceBlock();
    const shown = view();
    if (!block || !shown) return undefined;
    const fields = block.inputList.flatMap((entry) => entry.fieldRow).filter((entry) => entry.name);
    if (fields.length !== 1 || block.inputList.some((entry) => entry.connection)) return undefined;
    // The view may be a copy of the program: the program's blocks have the same ids.
    const place = this.valuePlaceOf(block);
    return place && ((text, check) => this.typeValue(shown, place, text, check, true));
  }

  /**
   * Whether a codespace grip may move the block: statement blocks
   * (previousConnection) and value blocks (outputConnection), so the
   * codespace mirrors Blockly's full set of moveable blocks.
   */
  private canMoveInCodespace(blockId: string): boolean {
    const block = this.workspace?.getBlockById(blockId);
    return !!(block?.previousConnection || block?.outputConnection);
  }

  /**
   * Delete the block a line belongs to, or of each line from `line` to
   * `lastLine`: a block inside another one deleted goes with it, and all of
   * it is one undo step.
   */
  private deleteBlockAtCodespaceLine(editor: MorphicCodeEditor, line: number, lastLine = line): void {
    const blocks = new Set<Blockly.Block>();
    for (let current = line; current <= lastLine; current++) {
      const block = this.blockOwningLine(editor, current);
      if (block) blocks.add(block);
    }
    // Inside, not below: the block after another in a stack is not part of it.
    const insideAnother = (block: Blockly.Block) => {
      for (let parent = block.getSurroundParent(); parent; parent = parent.getSurroundParent()) {
        if (blocks.has(parent)) return true;
      }
      return false;
    };
    const outer = [...blocks].filter((block) => !insideAnother(block));
    if (outer.length === 0) return;
    Blockly.Events.setGroup(true);
    try {
      for (const block of outer) block.dispose(true);
    } finally {
      Blockly.Events.setGroup(false);
    }
  }

  /**
   * The block a line belongs to, as the workspace would delete it: the
   * statement that starts on the line (the innermost, for nested one-line
   * templates), else the innermost statement around it (a closing `}`), and a
   * value only where it stands as its own group. Defaults (shadows) are never
   * picked; deleting one changes nothing.
   */
  private blockOwningLine(editor: MorphicCodeEditor, line: number): Blockly.Block | null {
    const meta = editor.metadata;
    if (!this.workspace || !meta || meta.size === 0) return null;
    const depthOf = (block: Blockly.Block) => {
      let depth = 0;
      for (let parent = block.getParent(); parent; parent = parent.getParent()) depth++;
      return depth;
    };
    const owners: { block: Blockly.Block; startLine: number; size: number; depth: number }[] = [];
    for (const [id, { startLine, endLine }] of meta) {
      if (line < startLine || line > endLine) continue;
      const block = this.workspace.getBlockById(id);
      if (!block || block.isShadow()) continue;
      const statement = !!block.previousConnection || !!block.nextConnection;
      if (!statement && block.getParent()) continue;
      owners.push({ block, startLine, size: endLine - startLine, depth: depthOf(block) });
    }
    const innermost = (list: typeof owners) =>
      list.sort((a, b) => a.size - b.size || b.depth - a.depth)[0]?.block ?? null;
    return innermost(owners.filter((owner) => owner.startLine === line)) ?? innermost(owners);
  }

  public showCodeEditor(): void {
    this.codeEditor?.show();
  }

  public hideCodeEditor(): void {
    this.codeEditor?.hide();
  }

  public isCodeEditorVisible(): boolean {
    return this.codeEditor?.isVisible() ?? false;
  }

  public setCodeEditorTheme(theme: MorphicCodeEditorTheme): void {
    this.codeEditor?.setTheme(theme);
  }

  /** Colours of a text view, by name, e.g. on a light and dark switch. */
  public setViewTheme(view: string, theme: MorphicCodeEditorTheme): void {
    this.resolveView(view)?.editor?.setTheme(theme);
  }

  /**
   * Enable bidirectional selection sync between the Blockly workspace and every
   * currently-mounted editor (code editor, codespace, preview). Requires at
   * least one of those editors to be mounted first.
   */
  public enableSelectionSync(options?: MorphicSelectionSyncOptions): void {
    if (!this.workspace) {
      throw new Error(
        "MorphicBlocks must be mounted before enableSelectionSync can be used.",
      );
    }

    const editors = [
      this.codeEditor,
      ...[...this.views].map((view) => view.editor),
    ].filter((e): e is MorphicCodeEditor => e !== undefined);

    if (editors.length === 0) {
      throw new Error("enableSelectionSync needs a text view or the code editor to be set up first.");
    }

    this.selectionSync?.disable();
    this.selectionSyncOptions = options;
    this.selectionSync = new MorphicSelectionSync(
      this.workspace,
      editors,
      options,
    );
    this.selectionSync.enable();
  }

  /**
   * Rebuild an active selection sync after an editor was (re)mounted, so it
   * links the current editors rather than a disposed one.
   */
  private refreshSelectionSync(): void {
    if (!this.selectionSync) return;
    if (this.hasTextEditor()) this.enableSelectionSync(this.selectionSyncOptions);
    else this.disableSelectionSync();
  }

  /** Disable selection sync and clear any active highlights. */
  public disableSelectionSync(): void {
    this.selectionSync?.disable();
    this.selectionSync = undefined;
    this.selectionSyncOptions = undefined;
  }

  private readonly onWorkspaceChange = (
    event: Blockly.Events.Abstract,
  ): void => {
    if (!this.workspace || !this.mountConfig) {
      return;
    }
    if (
      event.workspaceId !== this.workspace.id ||
      event.type !== Blockly.Events.BLOCK_CREATE
    ) {
      return;
    }

    const blockCreateEvent = event as Blockly.Events.BlockCreate;
    for (const id of blockCreateEvent.ids ?? []) {
      const block = this.workspace.getBlockById(id) as Blockly.BlockSvg | null;
      if (!block) {
        continue;
      }

      const definition = this.definitions.get(toCleanId(block.type));
      if (!definition) {
        continue;
      }

      // A block built in this mode at its creation only needs its drawing
      // styled. Building it again would remake its slot defaults, which
      // Blockly draws at 0,0 before connecting them, bumping blocks there.
      const mode = this.mountConfig.workspaceElement;
      const managed = block as MorphicManagedBlock;
      if (managed.__morphicMode === mode && managed.__morphicContext === "workspace" && block.getSvgRoot()) {
        decorateBlockRoot(block, mode, "workspace");
        this.styleBlock(block, definition);
        continue;
      }
      this.applyView(block, definition, mode, "workspace");
      if (!block.getSvgRoot()) {
        this.deferApplyView(id, mode, "workspace");
      }
    }
  };

  private readonly onFlyoutChange = (event: Blockly.Events.Abstract): void => {
    if (!this.flyoutWorkspace || !this.mountConfig) {
      return;
    }
    if (
      event.workspaceId !== this.flyoutWorkspace.id ||
      event.type !== Blockly.Events.BLOCK_CREATE
    ) {
      return;
    }

    const blockCreateEvent = event as Blockly.Events.BlockCreate;
    for (const id of blockCreateEvent.ids ?? []) {
      const block = this.flyoutWorkspace.getBlockById(
        id,
      ) as Blockly.BlockSvg | null;
      if (!block) {
        continue;
      }

      const definition = this.definitions.get(toCleanId(block.type));
      if (!definition) {
        continue;
      }

      this.applyView(
        block,
        definition,
        this.mountConfig.toolboxMode,
        "toolbox",
      );
      if (!block.getSvgRoot()) {
        this.deferApplyView(id, this.mountConfig.toolboxMode, "toolbox");
      }
    }
  };

  private registerBlocks(): void {
    for (const definition of this.definitions.values()) {
      // Register under the namespaced Blockly type so a developer's clean
      // identifier can never collide with a Blockly built-in (e.g. naming a
      // block `logic_boolean` no longer clobbers the stock block that shadows
      // and connection checks rely on). Definitions and behaviors stay keyed
      // by the clean identifier; see block-namespace.ts.
      const blocklyType = toBlocklyType(definition.identifier);
      fallbackOwners.set(blocklyType, this);
      if (this.registeredBlockTypes.has(blocklyType)) {
        continue;
      }

      // The entry is the same for every engine: it only finds the engine that
      // owns the workspace and hands the block to it.
      const identifier = definition.identifier;
      Blockly.Blocks[blocklyType] = {
        init(this: Blockly.BlockSvg) {
          const owner = workspaceOwners.get(this.workspace) ?? fallbackOwners.get(blocklyType);
          owner?.initManagedBlock(this, identifier);
        },
        // How many entries each repeating slot has; `null` for a block without one.
        saveExtraState(this: Blockly.BlockSvg) {
          const owner = workspaceOwners.get(this.workspace) ?? fallbackOwners.get(blocklyType);
          const definition = owner?.definitions.get(identifier);
          const repeat = definition ? saveRepeatState(this, definition) : null;
          // The slots whose placeholder default the block has dealt with, so
          // a copy made from this state gets none again.
          const defaults = savedPlaceholderSlots(this);
          return repeat || defaults ? { ...repeat, ...(defaults ? { defaults } : {}) } : null;
        },
        loadExtraState(this: Blockly.BlockSvg, state: unknown) {
          const owner = workspaceOwners.get(this.workspace) ?? fallbackOwners.get(blocklyType);
          const definition = owner?.definitions.get(identifier);
          if (owner && definition) owner.loadBlockState(this, definition, state);
        },
        // The same state for programs kept as XML.
        mutationToDom(this: Blockly.BlockSvg & { saveExtraState(): unknown }) {
          const state = this.saveExtraState();
          if (!state) return null;
          const mutation = Blockly.utils.xml.createElement("mutation");
          mutation.setAttribute("state", JSON.stringify(state));
          return mutation;
        },
        domToMutation(this: Blockly.BlockSvg & { loadExtraState(state: unknown): void }, mutation: Element) {
          const state = mutation.getAttribute("state");
          if (state) this.loadExtraState(JSON.parse(state));
        },
      };

      this.registeredBlockTypes.add(blocklyType);
    }
  }

  /** Build a newly created block with this engine's definition, mode and behavior. */
  private initManagedBlock(block: Blockly.BlockSvg, identifier: string): void {
    const definition = this.definitions.get(identifier);
    if (!definition) {
      return;
    }
    const context: MorphicRenderContext = block.workspace.isFlyout ? "toolbox" : "workspace";
    const mode = this.viewWorkspaceElements.get(block.workspace) ?? this.resolveMode(context);
    // What is loaded into the block before this turn ends comes from a saved block.
    const managed = block as MorphicManagedBlock;
    managed.__morphicFresh = true;
    queueMicrotask(() => {
      managed.__morphicFresh = false;
    });
    this.applyView(block, definition, mode, context);
    dropShadowsWhenMarker(block);

    const lifecycleBehavior = getLifecycleBehavior(this.behaviors[definition.identifier]);
    const element =
      context === "workspace"
        ? resolveElementView(definition, mode, this.elementTypes).elementName
        : resolveBlockView(definition, mode, this.elementTypes, this.mountConfig?.modes ?? []).elementName;
    lifecycleBehavior?.init?.(block, this.createBehaviorContext(block, definition, element ?? mode, context, mode));
  }

  /** Take the state saved with a block: the placeholder slots it had dealt with, and how many entries its repeating slots have. */
  private loadBlockState(block: Blockly.BlockSvg, definition: MorphicBlockDefinition, state: unknown): void {
    const slots = repeatingSlots(definition);
    Blockly.Events.disable();
    try {
      loadPlaceholderSlots(block, (state as { defaults?: unknown } | null)?.defaults);
    } finally {
      Blockly.Events.enable();
    }
    (block as MorphicManagedBlock).__morphicFresh = false;
    const before = new Map([...slots].map(([name, slot]) => [name, repeatCount(block, name, slot)]));
    if (!loadRepeatState(block, definition, state)) return;
    // Entries that go take their default with them: it was made for the
    // entry (when the block was built, or by the plus an undo takes back).
    Blockly.Events.disable();
    try {
      for (const [name, slot] of slots) {
        for (let index = repeatCount(block, name, slot); index < (before.get(name) ?? 0); index++) {
          const held = block.getInput(repeatInputName(name, index))?.connection?.targetBlock();
          if (held && this.isSlotDefault(block, slot, held)) held.dispose(false);
        }
      }
    } finally {
      Blockly.Events.enable();
    }
    this.rebuildBlock(block);
  }

  /** Whether the block in a slot is the slot's placeholder default (a real block the framework put there). */
  private isSlotDefault(block: Blockly.Block, slot: MorphicInputSlotDefinition, held: Blockly.Block): boolean {
    const config = resolveDefaultConfig(slot, this.elementTypes[getManagedBlockMode(block) ?? ""]);
    return !held.isShadow() && !!config?.placeholder && held.type === resolveBlocklyType(config.placeholder, this.definitions);
  }

  /** Build a block again as its view shows it now, e.g. after a repeating slot got or lost an entry. */
  private rebuildBlock(block: Blockly.BlockSvg): void {
    const definition = this.definitions.get(toCleanId(block.type));
    if (!definition) return;
    const context: MorphicRenderContext = block.workspace.isFlyout ? "toolbox" : "workspace";
    const mode = this.viewWorkspaceElements.get(block.workspace) ?? this.resolveMode(context);
    Blockly.Events.disable();
    try {
      this.applyView(block, definition, mode, context);
    } finally {
      Blockly.Events.enable();
    }
  }

  /**
   * Give a repeating slot one entry more or less (`delta` +1 or -1). The last
   * entry goes; a block in it is set free first, so nothing is deleted. One
   * undo takes the change back, and other views follow like any other edit.
   */
  changeRepeat(block: Blockly.Block, slotName: string, delta: number): void {
    const definition = this.definitions.get(toCleanId(block.type));
    const slot = definition ? repeatingSlots(definition).get(slotName) : undefined;
    if (!definition || !slot) return;
    const count = repeatCount(block, slotName, slot);
    const next = Math.max(0, count + delta);
    if (next === count) return;

    const group = Blockly.Events.getGroup();
    if (!group) Blockly.Events.setGroup(true);
    try {
      const before = JSON.stringify(saveRepeatState(block, definition));
      for (let index = next; index < count; index++) {
        const held = block.getInput(repeatInputName(slotName, index))?.connection?.targetBlock();
        if (!held || held.isShadow()) continue;
        // The slot's own default goes with the entry; a block someone put there is kept.
        const isDefault = this.isSlotDefault(block, slot, held);
        held.unplug();
        if (isDefault) held.dispose(false);
      }
      // A new entry starts like the entry of a new block.
      for (let index = count; index < next; index++) forgetInputDefaults(block, repeatInputName(slotName, index));
      setRepeatCount(block, slotName, next);
      this.rebuildBlock(block as Blockly.BlockSvg);
      const BlockChange = Blockly.Events.get(Blockly.Events.BLOCK_CHANGE);
      Blockly.Events.fire(new BlockChange(block, "mutation", null, before, JSON.stringify(saveRepeatState(block, definition))));
    } finally {
      if (!group) Blockly.Events.setGroup(false);
    }
  }

  private validateViews(
    views: Record<string, MorphicViewDeclaration>,
    containers: Record<string, HTMLElement>,
  ): void {
    throwAll(checkViewDeclarations(views));
    for (const name of Object.keys(containers)) {
      if (!views[name]) {
        throw new Error(`mount: a container for "${name}", but no view of that name. Declared views: ${Object.keys(views).join(", ")}.`);
      }
    }
    if (!Object.keys(views).some((name) => containers[name])) {
      throw new Error("MorphicBlocks.mount needs a container for at least one view.");
    }
  }

  private createHeadlessHost(): HTMLElement {
    const host = document.createElement("div");
    host.style.cssText =
      "position:absolute;left:-9999px;top:-9999px;width:800px;height:600px;overflow:hidden;";
    document.body.appendChild(host);
    this.headlessWorkspaceHost = host;
    return host;
  }

  private resolveMode(context: MorphicRenderContext): MorphicModeName {
    if (!this.mountConfig) {
      return "default";
    }
    return context === "toolbox"
      ? this.mountConfig.toolboxMode
      : this.mountConfig.workspaceElement;
  }

  private applyView(
    block: Blockly.BlockSvg,
    definition: MorphicBlockDefinition,
    mode: MorphicModeName,
    context: MorphicRenderContext,
  ): void {
    // A disposed block can linger in a stale `getAllBlocks()` snapshot: when a
    // parent re-renders, `removeInputs` disposes its empty-default shadow and
    // `attachEmptyDefaults` creates a fresh one, but the snapshot the caller is
    // iterating still holds the dead shadow. Rendering it would run
    // `FieldDropdown.init()` on a dead block, where `getConstants()` is null and
    // Blockly throws. Skip it — the live replacement is rendered on creation.
    if (block.isDeadOrDying()) {
      return;
    }
    const category = this.blockCategoryIndex.get(definition.identifier);

    // Apply category color before applyBlockView so the internal render() uses it.
    // Only used when the definition has no explicit color of its own.
    if (definition.color === undefined && category?.color !== undefined) {
      block.setColour(category.color);
    }

    // Preserve user-added field values (dropdowns, text inputs, etc.) across re-renders
    const fieldMemory = ((block as MorphicManagedBlock).__morphicFieldMemory ??= new Map<string, unknown>());
    for (const [name, value] of captureFieldValues(block)) fieldMemory.set(name, value);

    // Workspace blocks show an element, toolbox blocks a mode.
    const view =
      context === "workspace"
        ? resolveElementView(definition, mode, this.elementTypes)
        : resolveBlockView(definition, mode, this.elementTypes, this.mountConfig?.modes ?? []);
    // Empty-default shadows should only attach on the engine's main editing
    // workspace — not on the toolbox-canvas preview workspace (used for SVG
    // snapshots) and not on the Blockly flyout. Pass elementTypes only when
    // the block is actually on the main workspace.
    const isMainWorkspace = block.workspace === this.workspace;
    applyBlockView({
      block,
      definition,
      view,
      mode,
      context,
      elementTypes: isMainWorkspace ? this.elementTypes : undefined,
      codeSettings: this.elementTypes,
      resolveBlocklyType: (ref) => resolveBlocklyType(ref, this.definitions),
      // Buttons only where the block can be edited: not on tiles, not in read only views.
      onRepeat:
        context === "workspace" && !block.workspace.options.readOnly
          ? (slotName, delta) => this.changeRepeat(block, slotName, delta)
          : undefined,
    });
    this.styleBlock(block, definition);

    const lifecycleBehavior = getLifecycleBehavior(
      this.behaviors[definition.identifier],
    );
    lifecycleBehavior?.onViewApplied?.(
      block,
      this.createBehaviorContext(block, definition, view.elementName ?? mode, context, mode),
    );

    // After onViewApplied, so a field a behavior attached is not made twice.
    if (context === "workspace") keepOmittedFields(block, definition, view.elementName);

    // Restore field values after onViewApplied has recreated the fields
    restoreFieldValues(block, fieldMemory);
  }

  /**
   * The classes and colours a block's drawing takes from its definition and
   * the mode's CSS. Needs the block's SVG, so a block built before it had one
   * is styled again once it does.
   */
  private styleBlock(block: Blockly.BlockSvg, definition: MorphicBlockDefinition): void {
    const category = this.blockCategoryIndex.get(definition.identifier);
    applyBlockCategoryClass(block, category?.token);

    // Stamp the stable per-block identifier class so mode CSS can target it
    applyBlockIdentifierClass(block, definition.identifier);

    // Apply mode-scoped CSS color via --morphic-block-color (Tier 2). This runs
    // after all classes are applied so the computed style reflects the cascade.
    applyBlockColorFromCSS(block);

    // Re-apply per-block color so it wins over CSS (Tier 3 — highest priority).
    // The principle is "more specific wins": an explicit `definition.color` is
    // a per-block assertion that should not be silently overruled when the
    // active mode changes the CSS theme.
    if (definition.color !== undefined) {
      block.setColour(definition.color);
      if (isOnCanvas(block)) block.render();
    }
  }

  private applyWorkspaceContainerClass(): void {
    if (!this.mountConfig) {
      return;
    }

    const container = this.mountConfig.workspaceHost;
    const programView = this.mountConfig.programView;
    applyViewClasses(container, {
      name: programView,
      element: this.mountConfig.workspaceElement,
      classNames: [
        "morphic-workspace-root",
        "morphic-context-workspace",
        ...(programView && this.mountConfig.viewDeclarations[programView]?.editable === false ? ["morphic-read-only"] : []),
      ],
    });
    const workspaceClasses = this.resolveClassNames(
      this.mountConfig.ui?.workspaceClassName,
    );
    this.replaceUserClasses(
      container,
      this.appliedWorkspaceClasses,
      workspaceClasses,
    );
    this.appliedWorkspaceClasses = workspaceClasses;
  }

  /**
   * Measure block text with the font the workspace mode's CSS draws it in.
   * The probe sits in the workspace container with Blockly's renderer and
   * base theme classes, so it gets Blockly's own font unless the mode's CSS
   * overrides it, exactly like real block text.
   */
  private syncWorkspaceFont(): void {
    if (this.workspace && this.mountConfig?.workspaceHost) this.syncFontOf(this.workspace, this.mountConfig.workspaceHost);
  }

  /** Measure a workspace's blocks with the font its host's mode CSS sets. */
  private syncFontOf(workspace: Blockly.WorkspaceSvg, host: HTMLElement): void {
    if (!this.baseTheme || !this.baseFont) return;
    const font = readCssFont(
      host,
      [[workspace.getRenderer().getClassName(), this.baseTheme.getClassName()]],
      this.baseFont,
    );
    if (applyFont(workspace, this.baseTheme, this.baseFont, font)) remeasureBlocks(workspace);
  }

  private readonly onStylesLoaded = (): void => this.refresh();

  private applyFlyoutClass(): void {
    if (!this.workspace || !this.mountConfig) {
      return;
    }

    const toolboxClasses = this.resolveClassNames(
      this.mountConfig.ui?.toolboxClassName,
    );

    const toolboxAny = this.workspace.getToolbox() as unknown as {
      getDiv?: () => Element | null;
    } | null;
    const toolboxDiv = toolboxAny?.getDiv?.() ?? null;
    if (toolboxDiv) {
      applyRootModeClasses(
        toolboxDiv,
        this.mountConfig.toolboxMode,
        "toolbox",
        "morphic-toolbox-shell",
      );
      this.replaceUserClasses(
        toolboxDiv,
        this.appliedToolboxShellClasses,
        toolboxClasses,
      );
      this.appliedToolboxShellClasses = toolboxClasses;
    }

    const flyoutWorkspace = this.workspace.getFlyout()?.getWorkspace();
    const flyoutSvg = flyoutWorkspace?.getParentSvg();
    if (!flyoutSvg) {
      return;
    }

    applyRootModeClasses(
      flyoutSvg,
      this.mountConfig.toolboxMode,
      "toolbox",
      "morphic-toolbox-root",
    );
    this.replaceUserClasses(
      flyoutSvg,
      this.appliedToolboxFlyoutClasses,
      toolboxClasses,
    );
    this.appliedToolboxFlyoutClasses = toolboxClasses;
  }

  private renderWorkspaceBlocks(): void {
    if (!this.workspace || !this.mountConfig) {
      return;
    }

    for (const block of this.workspace.getAllBlocks(false)) {
      const svgBlock = block as Blockly.BlockSvg;
      const definition = this.definitions.get(toCleanId(svgBlock.type));
      if (!definition) {
        continue;
      }
      this.applyView(svgBlock, definition, this.mountConfig.workspaceElement, "workspace");
    }
  }

  private renderFlyoutBlocks(): void {
    if (!this.flyoutWorkspace || !this.mountConfig) {
      return;
    }

    for (const block of this.flyoutWorkspace.getAllBlocks(false)) {
      const svgBlock = block as Blockly.BlockSvg;
      const definition = this.definitions.get(toCleanId(svgBlock.type));
      if (!definition) {
        continue;
      }
      this.applyView(
        svgBlock,
        definition,
        this.mountConfig.toolboxMode,
        "toolbox",
      );
    }

    this.applyFlyoutClass();
  }

  private refreshToolbox(): void {
    if (!this.workspace || !this.toolboxDefinition || this.mountConfig?.canvasToolbox) {
      return;
    }
    // Blockly gives a read only workspace no toolbox, so there is none to update.
    if (this.workspace.options.readOnly) {
      return;
    }
    this.workspace.updateToolbox(this.toolboxDefinition);
  }

  private bindFlyoutWorkspace(): void {
    if (this.flyoutWorkspace) {
      this.flyoutWorkspace.removeChangeListener(this.onFlyoutChange);
      this.flyoutWorkspace = undefined;
    }

    if (!this.workspace) {
      return;
    }

    const flyoutWorkspace = this.workspace.getFlyout()?.getWorkspace();
    if (!flyoutWorkspace) {
      return;
    }

    this.flyoutWorkspace = flyoutWorkspace;
    workspaceOwners.set(flyoutWorkspace, this);
    this.flyoutWorkspace.addChangeListener(this.onFlyoutChange);
    this.applyFlyoutClass();
  }

  /** Each block with its image paths passed through the mount's `assetUrl`; as loaded without one. */
  private resolveAssetUrls(assetUrl: MorphicMountConfig["assetUrl"]): void {
    for (const [identifier, block] of this.loadedDefinitions) {
      this.definitions.set(identifier, assetUrl ? withAssetUrls(block, this.formatElementTypes, assetUrl) : block);
    }
  }

  /** The blocks the toolbox shows: the active block set's, else the mount's `toolbox.blocks` (all when unset). */
  private toolboxBlocks(): string[] | undefined {
    return this.activeBlockSet ? this.blockSetLists.get(this.activeBlockSet) : this.mountConfig?.toolbox?.blocks;
  }

  private resolveToolboxDefinition(
    config: Omit<MorphicMountConfig, "modeStyles">,
  ): NonNullable<Blockly.BlocklyOptions["toolbox"]> {
    const setBlocks = this.activeBlockSet ? this.blockSetLists.get(this.activeBlockSet) : undefined;
    if (config.toolbox || setBlocks) {
      const toolbox = { ...config.toolbox, ...(setBlocks ? { blocks: setBlocks } : {}) };
      const layoutKind = this.resolveToolboxKind(config.toolboxLayout);
      const toolboxConfig = layoutKind ? { ...toolbox, kind: layoutKind } : toolbox;
      // Blockly's category toolbox cannot become a flyout once injected, so
      // only the flyout drops its category labels.
      const kind = toolboxConfig.kind ?? (toolboxConfig.categories?.length ? "categoryToolbox" : "flyoutToolbox");
      if (!this.categoriesShown && kind === "flyoutToolbox") {
        return buildToolboxDefinition({ ...toolboxConfig, categories: undefined }, this.definitions);
      }
      return buildToolboxDefinition(toolboxConfig, this.definitions);
    }

    const blocklyOptions = config.blockly;
    if (blocklyOptions?.toolbox) {
      return blocklyOptions.toolbox;
    }

    const fallbackKind = this.resolveToolboxKind(config.toolboxLayout);
    return buildToolboxDefinition(
      {
        ...(fallbackKind !== undefined ? { kind: fallbackKind } : {}),
        blocks: [...this.definitions.keys()],
      },
      this.definitions,
    );
  }

  private createBehaviorContext(
    block: Blockly.BlockSvg,
    definition: MorphicBlockDefinition,
    element: string,
    context: MorphicRenderContext,
    shown: string,
  ): MorphicBehaviorContext {
    return {
      Blockly,
      workspace: block.workspace as Blockly.WorkspaceSvg,
      element,
      ...(context === "toolbox" ? { mode: shown } : {}),
      context,
      definition,
    };
  }

  private resolveClassNames(input?: string | string[]): string[] {
    if (!input) {
      return [];
    }
    const source = Array.isArray(input) ? input.join(" ") : input;
    return source
      .split(/\s+/)
      .map((name) => name.trim())
      .filter(
        (name, index, all) => Boolean(name) && all.indexOf(name) === index,
      );
  }

  private replaceUserClasses(
    root: Element,
    previous: string[],
    next: string[],
  ): void {
    for (const className of previous) {
      root.classList.remove(className);
    }
    for (const className of next) {
      root.classList.add(className);
    }
  }

  private buildBlockColorMap(): Map<string, string> {
    const colorMap = new Map<string, string>();
    for (const [id, def] of this.definitions) {
      const color = def.color ?? this.blockCategoryIndex.get(id)?.color;
      if (color !== undefined) {
        colorMap.set(id, String(color));
      }
    }
    return colorMap;
  }

  private resolveToolboxKind(
    layout?: MorphicMountConfig["toolboxLayout"],
  ): MorphicBlocklyKind | undefined {
    if (!layout) {
      return undefined;
    }
    return layout === "category" ? "categoryToolbox" : "flyoutToolbox";
  }

  private createCategoryIndex(
    toolbox?: MorphicMountConfig["toolbox"],
    config?: Omit<MorphicMountConfig, "modeStyles">,
  ): Map<string, MorphicBlockCategoryMeta> {
    const index = new Map<string, MorphicBlockCategoryMeta>();

    const categories = toolbox?.categories ?? [];

    // Build a lookup map from category name → meta for quick access
    const categoryMetaByName = new Map<string, MorphicBlockCategoryMeta>();
    for (const category of categories) {
      const token = toModeClassToken(category.name);
      categoryMetaByName.set(category.name.toLowerCase(), {
        token,
        color: category.color,
      });

      // Index blocks from explicit `category.blocks` list if provided
      if (category.blocks) {
        for (const type of category.blocks) {
          if (!index.has(type)) {
            index.set(type, { token, color: category.color });
          }
        }
      }
    }

    // Also index any block definition that uses the `category` string field
    const definitions = config
      ? this.definitions
      : new Map<string, MorphicBlockDefinition>();
    for (const def of definitions.values()) {
      if (!def.category || index.has(def.identifier)) {
        continue;
      }
      const meta = categoryMetaByName.get(def.category.toLowerCase());
      if (meta) {
        index.set(def.identifier, meta);
      }
    }

    return index;
  }

  private deferApplyView(
    blockId: string,
    mode: MorphicModeName,
    context: MorphicRenderContext,
  ): void {
    const workspace =
      context === "toolbox" ? this.flyoutWorkspace : this.workspace;
    if (!workspace) {
      return;
    }

    requestAnimationFrame(() => {
      const block = workspace.getBlockById(blockId) as Blockly.BlockSvg | null;
      if (!block) {
        return;
      }

      const definition = this.definitions.get(toCleanId(block.type));
      if (!definition) {
        return;
      }

      this.applyView(block, definition, mode, context);
    });
  }
}

type MorphicBlocklyKind = "flyoutToolbox" | "categoryToolbox";

interface MorphicBlockCategoryMeta {
  token: string;
  color?: string;
}
