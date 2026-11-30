import * as Blockly from "blockly";

/**
 * Tiles dragged to a workspace. The HTML toolbox drags its tiles itself, so
 * Blockly's own drag, which shows where a block would go and connects it
 * when it is let go near a connection, never runs. What it would do is done
 * here: over a workspace the tile becomes the block, its place is shown as
 * Blockly shows it, and the block let go goes there.
 */

/** A code element a target shows as text, and the font it writes it in. */
export interface TileTextPreview {
  element: string;
  font?: string;
}

/** Where a dragged tile can land. */
export interface TileDropTarget {
  element: HTMLElement;
  /**
   * What the tile turns into over the target, which is what the target
   * shows: `"block"` when the target draws the block itself, or the code
   * element the block is written in as text. Without it the tile stays as
   * it is.
   */
  preview?: () => "block" | TileTextPreview | undefined;
  /**
   * Whether the target takes the tile. One that does not (a read only view)
   * still shows what the tile would be there, and the toolbox marks the drag
   * as refused (`morphic-drag-refused`). Without it the target takes the tile.
   */
  takes?: () => boolean;
  /**
   * The tile is over the target at this point. `text` is the block as the
   * target's code element writes it, for a target that shows text. Such a
   * target says whether it shows the text at the block's place: `true`, and
   * the text beside the pointer is not shown as well; `false`, and the target
   * takes the block, but not at this spot (`morphic-drag-no-place`).
   */
  over?(x: number, y: number, blockType: string, text?: string): boolean | void;
  /** The tile left the target or the drag ended. */
  leave?(): void;
  drop(blockType: string, x: number, y: number): void;
}

/** A connection of a block and the one on the workspace it would take. */
export interface SnapCandidate {
  local: Blockly.RenderedConnection;
  neighbour: Blockly.RenderedConnection;
}

/**
 * The connection in reach of a block lying loose on the workspace: the
 * nearest one within Blockly's snap radius that the workspace's connection
 * checker lets it take (so checks and strict slots decide, as in a drag).
 * The block must be drawn; its connections have no place before.
 */
export function nearestConnection(block: Blockly.BlockSvg): SnapCandidate | null {
  const checker = block.workspace.connectionChecker;
  const own = new Set<Blockly.Block>(block.getDescendants(false));
  let radius = Blockly.config.snapRadius;
  let found: SnapCandidate | null = null;
  for (const local of block.getConnections_(false)) {
    for (const neighbour of local.neighbours(radius)) {
      // A block in this one's own slots is no place to go.
      if (own.has(neighbour.getSourceBlock())) continue;
      if (!checker.canConnect(local, neighbour, true, radius)) continue;
      const distance = local.distanceFrom(neighbour);
      if (distance > radius || (found && distance === radius)) continue;
      found = { local, neighbour };
      radius = distance;
    }
  }
  return found;
}

/**
 * A connection a block would take, told by its place in its block: the
 * connections of a block come in the same order in every copy of the program,
 * so a place found in one view holds in another.
 */
export interface SnapPlace {
  /** The block on the workspace. */
  blockId: string;
  /** Which of that block's connections. */
  index: number;
  /** Which of the new block's connections goes there. */
  local: number;
}

/** The connections a place names, when the workspace still allows them. */
function connectionsAt(block: Blockly.BlockSvg, place: SnapPlace): SnapCandidate | null {
  const local = block.getConnections_(true)[place.local];
  const neighbour = (block.workspace.getBlockById(place.blockId) as Blockly.BlockSvg | null)?.getConnections_(true)[place.index];
  if (!local || !neighbour || !block.workspace.connectionChecker.canConnect(local, neighbour, false)) return null;
  return { local, neighbour };
}

/**
 * Add a block to a workspace at a place (in workspace coordinates) and
 * connect it: to `shown`, the connection a preview showed as its place, else
 * to the nearest one in reach; without one it stays loose at the place.
 * Adding and connecting are one undo step.
 */
export function addBlockAt(
  workspace: Blockly.WorkspaceSvg,
  type: string,
  at: Blockly.utils.Coordinate,
  shown?: SnapPlace,
): Blockly.BlockSvg {
  const group = Blockly.Events.getGroup();
  if (!group) Blockly.Events.setGroup(true);
  try {
    // A block still waiting to be drawn would, drawn together with the new
    // one, bump it out of its reach.
    Blockly.renderManagement.triggerQueuedRenders(workspace);
    const block = workspace.newBlock(type) as Blockly.BlockSvg;
    // Placed before it is drawn: drawn first at 0,0, Blockly would bump
    // blocks there out of its way.
    block.moveTo(at);
    // Drawing a block bumps it away from the connections in reach. It shall
    // take one of them instead, so the bump waits until that is decided.
    block.bumpNeighbours = () => {};
    try {
      block.initSvg();
      block.render();
    } finally {
      Reflect.deleteProperty(block, "bumpNeighbours");
    }
    const snap = (shown && connectionsAt(block, shown)) ?? nearestConnection(block);
    if (snap) snap.local.connect(snap.neighbour);
    else block.bumpNeighbours();
    return block;
  } finally {
    if (!group) Blockly.Events.setGroup(false);
  }
}

/** A point of the page in the coordinates of a workspace. */
export function workspacePoint(workspace: Blockly.WorkspaceSvg, clientX: number, clientY: number): Blockly.utils.Coordinate {
  const rect = workspace.getInjectionDiv().getBoundingClientRect();
  return new Blockly.utils.Coordinate(
    (clientX - rect.left - workspace.scrollX) / workspace.scale,
    (clientY - rect.top - workspace.scrollY) / workspace.scale,
  );
}

/**
 * A layer for what follows the pointer in a drag. It stays inside `parent`,
 * so the styles that reach the parent's content reach it too, but the browser
 * draws it on top of the page (as a popover), where nothing around the parent
 * cuts it off. `onTop` is false in a browser without that: the layer then
 * stays where the parent's edge ends it.
 */
export function openDragLayer(parent: HTMLElement): { layer: HTMLElement; onTop: boolean } {
  const layer = document.createElement("div");
  layer.className = "morphic-drag-layer";
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0 auto auto 0",
    width: "0",
    height: "0",
    margin: "0",
    border: "0",
    padding: "0",
    overflow: "visible",
    background: "transparent",
    color: "inherit",
    pointerEvents: "none",
  });
  parent.appendChild(layer);
  try {
    layer.setAttribute("popover", "manual");
    layer.showPopover();
    return { layer, onTop: true };
  } catch {
    layer.removeAttribute("popover");
    return { layer, onTop: false };
  }
}

/** The blocks that only show a held tile, with the blocks in their slots. */
const previewBlocks = new WeakSet<Blockly.Block>();

/**
 * The state of a workspace without the blocks that only show a held tile:
 * what a copy of the program is made from.
 */
export function saveProgram(workspace: Blockly.Workspace): { [key: string]: unknown } {
  const state = Blockly.serialization.workspaces.save(workspace) as { blocks?: { blocks?: { id?: string }[] } };
  const tops = state.blocks?.blocks;
  if (tops) {
    state.blocks!.blocks = tops.filter(({ id }) => {
      const block = id === undefined ? null : workspace.getBlockById(id);
      return !block || !previewBlocks.has(block);
    });
  }
  return state;
}

/**
 * What a dragged tile shows over a workspace: its block, drawn as the view
 * draws blocks, under the pointer, and where it would go, shown as Blockly
 * shows it in its own drags: a gray copy at the place while the blocks after
 * it make room, or, where the block would take a value's place, that value
 * faded. Nothing of it is part of the program: it is made with events off and
 * Blockly never moves it, so it is no undo step, no copy or save of the
 * program has it (`saveProgram`), and it goes when the tile leaves or is let
 * go.
 */
export class TileBlockPreview {
  private block: Blockly.BlockSvg | undefined;
  private type = "";
  private previewer: Blockly.InsertionMarkerPreviewer | undefined;
  private shown: SnapCandidate | undefined;
  private replaced: Blockly.BlockSvg | undefined;
  // What shows the block on top of the page, where the view's edge does not cut it.
  private raised: { holder: HTMLElement; canvas: SVGGElement; watch: MutationObserver } | undefined;

  /**
   * @param view The workspace the block is shown in.
   * @param program The workspace that holds the program, when `view` is a copy of it.
   */
  constructor(
    private readonly view: Blockly.WorkspaceSvg,
    private readonly program: () => Blockly.WorkspaceSvg | null | undefined = () => view,
  ) {}

  /**
   * Show the block of a Blockly type at a place, in workspace coordinates,
   * and where it would go; `placed: false` shows the block alone, for a view
   * that takes none.
   */
  show(type: string, at: Blockly.utils.Coordinate, placed = true): void {
    Blockly.Events.disable();
    try {
      // A view that took a fresh copy of the program has dropped the block.
      if (this.block?.isDisposed() || this.type !== type) this.hide();
      if (!this.block) {
        const block = this.make(type, at);
        // It bumps nothing: it is only looked at.
        block.bumpNeighbours = () => {};
        block.render();
        // And nothing bumps it. Blockly pushes blocks away from a connection
        // that comes near, and that push is a change in the program: an undo
        // step, and a reason for the other views to copy the program with
        // this block in it. So no connection of it is found, also not the
        // ones of a slot's default, which Blockly starts to track a moment
        // after it made the block.
        block.setConnectionTracking(false);
        for (const part of block.getDescendants(false)) {
          previewBlocks.add(part);
          part.setConnectionTracking = () => {};
        }
        block.getSvgRoot().classList.add("morphic-drag-preview");
        block.getSvgRoot().style.pointerEvents = "none";
        this.view.getLayerManager()?.moveToDragLayer(block);
        this.raise(block);
        this.block = block;
        this.type = type;
        this.previewer = new Blockly.InsertionMarkerPreviewer(block);
      } else {
        this.block.moveDuringDrag(at);
      }
      this.alignLayer();
      this.showPlace(placed ? this.placeFor(this.block) : undefined);
    } finally {
      Blockly.Events.enable();
    }
  }

  /** The connection shown as the block's place, for the block that is added in its stead. */
  place(): SnapPlace | undefined {
    const snap = this.shown;
    if (!snap || !this.block || this.block.isDisposed()) return undefined;
    const target = snap.neighbour.getSourceBlock();
    if (target.isDisposed()) return undefined;
    const local = this.block.getConnections_(true).indexOf(snap.local);
    const index = target.getConnections_(true).indexOf(snap.neighbour);
    return local < 0 || index < 0 ? undefined : { blockId: target.id, index, local };
  }

  /** Take the block and what shows its place away. */
  hide(): void {
    const { block, previewer } = this;
    this.block = undefined;
    this.previewer = undefined;
    this.shown = undefined;
    this.replaced = undefined;
    Blockly.Events.disable();
    try {
      try {
        previewer?.dispose();
      } catch {
        // A view that took a fresh copy of the program has dropped the blocks
        // the place was shown on, and with them what there was to take away.
      }
      if (block && !block.isDisposed()) block.dispose(false);
    } finally {
      Blockly.Events.enable();
    }
    this.raised?.watch.disconnect();
    this.raised?.holder.remove();
    this.raised = undefined;
  }

  /**
   * The block, not drawn yet. In a copy of the program it is made as the
   * program makes it: the program gives a block its slot defaults, so the
   * block is made there, off the record, and its state loaded into the view,
   * which is how the view gets every block it shows.
   */
  private make(type: string, at: Blockly.utils.Coordinate): Blockly.BlockSvg {
    const program = this.program();
    if (program && program !== this.view) {
      const made = program.newBlock(type);
      let state: Blockly.serialization.blocks.State | null;
      try {
        state = Blockly.serialization.blocks.save(made, { addCoordinates: false, saveIds: false });
      } finally {
        made.dispose(false);
      }
      if (state) {
        // Blockly draws a block it loads at once, where it pushes what lies
        // near out of its way. Nothing is pushed in a drag, and this is one.
        this.view.isDragging = () => true;
        try {
          const block = Blockly.serialization.blocks.append(state, this.view) as Blockly.BlockSvg;
          block.moveTo(at);
          return block;
        } finally {
          Reflect.deleteProperty(this.view, "isDragging");
        }
      }
    }
    const block = this.view.newBlock(type) as Blockly.BlockSvg;
    block.moveTo(at);
    block.initSvg();
    return block;
  }

  /**
   * Show the block on top of the page. Inside the workspace its edge cuts a
   * block held near it, and the next view covers the rest. Blockly needs the
   * block where it is, so what is shown on top is a copy of its drawing, in a
   * layer inside the workspace (the view's styles reach it), and the block
   * itself is hidden. Without a place on top of the page the block stays as
   * it is, cut like a block Blockly drags.
   */
  private raise(block: Blockly.BlockSvg): void {
    const { layer: holder, onTop } = openDragLayer(this.view.getInjectionDiv() as HTMLElement);
    if (!onTop) {
      holder.remove();
      return;
    }
    const svg = Blockly.utils.dom.createSvgElement(Blockly.utils.Svg.SVG, {}, holder);
    Object.assign(svg.style, { position: "absolute", left: "0", top: "0", width: "1px", height: "1px", overflow: "visible" });
    const canvas = Blockly.utils.dom.createSvgElement(Blockly.utils.Svg.G, {}, svg);
    const root = block.getSvgRoot();
    const copy = () => {
      const drawn = root.cloneNode(true) as SVGElement;
      drawn.style.visibility = "";
      // Only the block answers to its id.
      drawn.removeAttribute("data-id");
      drawn.querySelectorAll("[data-id]").forEach((part) => part.removeAttribute("data-id"));
      canvas.replaceChildren(drawn);
    };
    root.style.visibility = "hidden";
    copy();
    // The copy follows the block: a move only moves it, and what Blockly
    // draws again (a field, a slot's default that settles) is copied again.
    const watch = new MutationObserver((changes) => {
      if (changes.some((change) => change.target !== root || change.attributeName !== "transform")) copy();
      else canvas.firstElementChild?.setAttribute("transform", root.getAttribute("transform") ?? "");
    });
    watch.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    this.raised = { holder, canvas, watch };
  }

  /** Keep the layer where the workspace is, and as far scrolled and zoomed. */
  private alignLayer(): void {
    const raised = this.raised;
    if (!raised) return;
    const rect = this.view.getInjectionDiv().getBoundingClientRect();
    raised.holder.style.left = `${rect.left}px`;
    raised.holder.style.top = `${rect.top}px`;
    raised.canvas.setAttribute("transform", `translate(${this.view.scrollX},${this.view.scrollY}) scale(${this.view.scale})`);
  }

  /**
   * The place to show: the nearest connection, but the one shown stays until
   * another is clearly nearer, as in a Blockly drag. Showing a place moves
   * the blocks around it, and without this the place would flicker between two.
   */
  private placeFor(block: Blockly.BlockSvg): SnapCandidate | undefined {
    const next = nearestConnection(block) ?? undefined;
    const now = this.shown;
    if (!next || !now || now.neighbour.getSourceBlock().isDisposed()) return next;
    if (now.local === next.local && now.neighbour === next.neighbour) return now;
    const stays = now.local.distanceFrom(now.neighbour);
    if (stays > Blockly.config.snapRadius) return next;
    return next.local.distanceFrom(next.neighbour) > stays - Blockly.config.currentConnectionPreference ? now : next;
  }

  private showPlace(snap: SnapCandidate | undefined): void {
    const previewer = this.previewer;
    if (!previewer) return;
    const held = snap?.neighbour.targetBlock() ?? undefined;
    const before = this.shown;
    this.shown = snap;
    if (!snap) {
      this.replaced = undefined;
      previewer.hidePreview();
      return;
    }
    const { local, neighbour } = snap;
    // As Blockly decides in its own drags: a block that goes into a place
    // another block holds, and cannot keep that block behind itself, takes
    // its place; anywhere else it is put in between.
    const goesIn = local.type === Blockly.ConnectionType.OUTPUT_VALUE || local.type === Blockly.ConnectionType.PREVIOUS_STATEMENT;
    const behind = held && (local.type === Blockly.ConnectionType.OUTPUT_VALUE ? held.outputConnection : held.previousConnection);
    const replaces =
      goesIn && held && !held.isInsertionMarker() && !(behind && Blockly.Connection.getConnectionForOrphanedConnection(local.getSourceBlock(), behind));
    if (replaces) {
      if (this.replaced === held && before?.neighbour === neighbour) return;
      this.replaced = held;
      previewer.previewReplacement(local, neighbour, held);
    } else {
      this.replaced = undefined;
      previewer.previewConnection(local, neighbour);
    }
  }
}

/**
 * A workspace as a place for tiles. Over `view` the tile shows as its block;
 * let go, the block is added to the program (the view itself, or the
 * workspace a copy of the program forwards to) at the same place. A read
 * only view shows the block and takes nothing.
 */
export function workspaceDropTarget(
  element: HTMLElement,
  view: Blockly.WorkspaceSvg,
  program: () => Blockly.WorkspaceSvg | null | undefined,
  blocklyType: (blockType: string) => string,
): TileDropTarget {
  const preview = new TileBlockPreview(view, program);
  const open = () => !view.options.readOnly;
  return {
    element,
    preview: () => "block",
    takes: open,
    // A read only view shows the block too, but no place for it.
    over: (x, y, blockType) => preview.show(blocklyType(blockType), workspacePoint(view, x, y), open()),
    leave: () => preview.hide(),
    drop: (blockType, x, y) => {
      // The block goes where the preview showed its place.
      const shown = preview.place();
      preview.hide();
      const into = program();
      if (into && open()) addBlockAt(into, blocklyType(blockType), workspacePoint(view, x, y), shown);
    },
  };
}
