import * as Blockly from "blockly";

/**
 * Tiles dropped on a workspace. The HTML toolbox drags its tiles itself, so
 * Blockly's own drag, which connects a block let go near a connection, never
 * runs. What it would do at the end of a drag is done here: the block takes
 * the nearest connection in reach that the workspace allows.
 */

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
