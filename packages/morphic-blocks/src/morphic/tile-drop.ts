import * as Blockly from "blockly";

/**
 * Tiles dragged to a workspace. The HTML toolbox drags its tiles itself, so
 * Blockly's own drag, which shows where a block would go and connects it
 * when it is let go near a connection, never runs. What it would do is done
 * here: over a workspace the tile becomes the block, the connection in reach
 * is outlined, and the block let go takes that connection.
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
  /** The tile is over the target at this point. */
  over?(x: number, y: number, blockType: string): void;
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
 * Add a block to a workspace at a place (in workspace coordinates) and
 * connect it where a connection is in reach; without one it stays loose at
 * the place. Adding and connecting are one undo step.
 */
export function addBlockAt(workspace: Blockly.WorkspaceSvg, type: string, at: Blockly.utils.Coordinate): Blockly.BlockSvg {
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
    const snap = nearestConnection(block);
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
 * What a dragged tile shows over a workspace: its block, drawn as the view
 * draws blocks, under the pointer, and the connection the block would take
 * outlined. The block is no part of the program: it is made with events off,
 * so it is no undo step and no view copies it, and it goes when the tile
 * leaves or is let go.
 */
export class TileBlockPreview {
  private block: Blockly.BlockSvg | undefined;
  private type = "";
  private outlined: Blockly.RenderedConnection | undefined;

  /**
   * @param view The workspace the block is shown in.
   * @param program The workspace that holds the program, when `view` is a copy of it.
   */
  constructor(
    private readonly view: Blockly.WorkspaceSvg,
    private readonly program: () => Blockly.WorkspaceSvg | null | undefined = () => view,
  ) {}

  /** Show the block of a Blockly type at a place, in workspace coordinates. */
  show(type: string, at: Blockly.utils.Coordinate): void {
    Blockly.Events.disable();
    try {
      // A view that took a fresh copy of the program has dropped the block.
      if (this.block?.isDisposed() || this.type !== type) this.hide();
      if (!this.block) {
        const block = this.make(type, at);
        // It bumps nothing and nothing bumps it: it is only looked at.
        block.bumpNeighbours = () => {};
        block.render();
        block.setConnectionTracking(false);
        block.getSvgRoot().classList.add("morphic-drag-preview");
        block.getSvgRoot().style.pointerEvents = "none";
        this.view.getLayerManager()?.moveToDragLayer(block);
        this.block = block;
        this.type = type;
      } else {
        this.block.moveDuringDrag(at);
      }
      this.outline(nearestConnection(this.block)?.neighbour);
    } finally {
      Blockly.Events.enable();
    }
  }

  /** Take the block and the outline away. */
  hide(): void {
    this.outline(undefined);
    const block = this.block;
    this.block = undefined;
    if (!block || block.isDisposed()) return;
    Blockly.Events.disable();
    try {
      block.dispose(false);
    } finally {
      Blockly.Events.enable();
    }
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

  private outline(connection: Blockly.RenderedConnection | undefined): void {
    if (connection === this.outlined) return;
    if (this.outlined && !this.outlined.getSourceBlock().isDisposed()) this.outlined.unhighlight();
    this.outlined = connection;
    connection?.highlight();
  }
}

/**
 * A workspace as a place for tiles. Over `view` the tile shows as its block;
 * let go, the block is added to the program (the view itself, or the
 * workspace a copy of the program forwards to) at the same place. A read
 * only view takes nothing.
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
    preview: () => (open() ? "block" : undefined),
    over: (x, y, blockType) => {
      if (open()) preview.show(blocklyType(blockType), workspacePoint(view, x, y));
    },
    leave: () => preview.hide(),
    drop: (blockType, x, y) => {
      preview.hide();
      const into = program();
      if (into && open()) addBlockAt(into, blocklyType(blockType), workspacePoint(view, x, y));
    },
  };
}
