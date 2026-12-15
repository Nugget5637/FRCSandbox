import { z } from 'zod';
import { starterCatalog, type PartDefinition, type PartRole } from './catalog';
import type { RobotSpec } from './robot';

/**
 * Robot blueprint (Milestone 4, stage 1).
 *
 * A blueprint is what the bot creator produces: parts placed on a grid, grouped,
 * and tagged by role. It compiles into a RobotSpec so the existing engine runs
 * it unchanged. Later stages replace the single-spec compile with real per-part
 * behavior (swerve modules, controllable rollers, per-module indexing).
 *
 * Grid cells are integers; CELL_SIZE converts to meters. Orientation is one of
 * the 24 right-angle rotations (0-23), interpreted in a later stage; stage 1
 * only needs axis-aligned footprints for mass and size.
 */

export const CELL_SIZE = 0.0254; // 1 inch per cell

/**
 * Fraction of a hollow part's smaller horizontal dimension used as wall
 * thickness. Mirrors the builder-scene hollow-hopper mesh (4 walls + floor at
 * ~min(x,y)*0.08), so the interior volume the engine computes matches what the
 * player sees. Shared so the two stay in lockstep.
 */
export const HOPPER_WALL_FRACTION = 0.08;

const PlacementSchema = z.object({
  partId: z.string(),
  /** Integer grid cell of the part's origin. */
  cell: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
  /** One of the 24 right-angle orientations. */
  orientation: z.number().int().min(0).max(23).default(0),
  /** Id of the role group this part belongs to, if tagged. */
  group: z.string().optional(),
  /**
   * Per-placement size override in meters, for resizable parts (hoppers,
   * plates, tubes). Omit to use the catalog's base size. Ignored for parts the
   * catalog does not mark resizable.
   */
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).optional(),
  /**
   * If set, this placement lives INSIDE the hollow part at placements[parentIndex]
   * (a hopper). Its `cell` is then interpreted in the HOPPER's LOCAL interior
   * frame: origin at the hopper interior floor corner (inside the walls), in the
   * same integer-cell units (CELL_SIZE), not the world build grid.
   *
   * Placements stay FLAT (no nested contents[]) so existing flat iteration over
   * counts/roles/maxCount/groups keeps working and the builder's flat
   * PlacedPartView[] still maps 1:1. Emit only when present (never undefined) to
   * satisfy exactOptionalPropertyTypes.
   */
  parentIndex: z.number().int().nonnegative().optional(),
});
export type Placement = z.output<typeof PlacementSchema>;

/** A tagged group of placed parts that the game simulates as one role. */
const GroupSchema = z.object({
  id: z.string(),
  role: z.enum(['drivetrain', 'intake', 'transport', 'shooter', 'placer', 'climber']),
  /** Which input (key/button id) controls this group, if any. */
  input: z.string().optional(),
});
export type RobotGroup = z.output<typeof GroupSchema>;

export const RobotBlueprintSchema = z.object({
  formatVersion: z.literal(1),
  name: z.string().min(1),
  placements: z.array(PlacementSchema).min(1),
  groups: z.array(GroupSchema).default([]),
});
export type RobotBlueprint = z.output<typeof RobotBlueprintSchema>;

export class BlueprintError extends Error {
  override readonly name = 'BlueprintError';
}

export function loadBlueprint(data: unknown): RobotBlueprint {
  const result = RobotBlueprintSchema.safeParse(data);
  if (!result.success) {
    throw new BlueprintError(`Invalid robot blueprint:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export interface BlueprintProblem {
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Checks a blueprint for problems to show the player, without throwing. Errors
 * block driving; warnings are advisory. Covers: no drivetrain, per-part count
 * limits (e.g. at most four swerve modules), and parts not connected to the
 * robot body.
 */
export function validateBlueprint(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition>,
): BlueprintProblem[] {
  const problems: BlueprintProblem[] = [];

  let hasDrivetrain = false;
  const counts = new Map<string, number>();
  for (const placement of blueprint.placements) {
    const part = catalog.get(placement.partId);
    if (!part) continue;
    if (part.role === 'drivetrain') hasDrivetrain = true;
    counts.set(part.id, (counts.get(part.id) ?? 0) + 1);
  }

  if (!hasDrivetrain) {
    problems.push({ severity: 'error', message: 'Add a drivetrain part so the robot can move.' });
  }

  // Containment errors: a parentIndex must point to a hollow part that physically
  // fits the child in its interior, with no two siblings overlapping.
  blueprint.placements.forEach((placement, index) => {
    if (placement.parentIndex === undefined) return;
    const child = catalog.get(placement.partId);
    if (!child) return;
    const parentPlacement = blueprint.placements[placement.parentIndex];
    const parent = parentPlacement ? catalog.get(parentPlacement.partId) : undefined;
    if (!parentPlacement || !parent) {
      problems.push({
        severity: 'error',
        message: `${child.name} points at a missing container.`,
      });
      return;
    }
    if (!parent.hollow) {
      problems.push({
        severity: 'error',
        message: `${child.name} can only go inside a hollow part like a hopper.`,
      });
      return;
    }
    // Separate the policy rule (illegal role/kind) from the sizing rule so the
    // message is accurate: a shooter/drivetrain/nested hopper is "not allowed
    // inside", not "does not fit".
    if (isIllegalInteriorChild(child)) {
      problems.push({
        severity: 'error',
        message: `${child.name} is not allowed inside ${parent.name}.`,
      });
      return;
    }
    if (!canContain(parent, parentPlacement.size, child, placement.cell, placement.size)) {
      problems.push({
        severity: 'error',
        message: `${child.name} does not fit inside ${parent.name}.`,
      });
      return;
    }
    // Interior sibling overlap: other children of the same parent.
    const box = childInteriorBox(child, placement.cell, placement.size);
    const overlaps = blueprint.placements.some((other, j) => {
      if (j === index || other.parentIndex !== placement.parentIndex) return false;
      const otherPart = catalog.get(other.partId);
      if (!otherPart) return false;
      return boxesOverlap(box, childInteriorBox(otherPart, other.cell, other.size));
    });
    if (overlaps) {
      problems.push({
        severity: 'error',
        message: `${child.name} overlaps another part inside ${parent.name}.`,
      });
    }
  });

  for (const [partId, count] of counts) {
    const part = catalog.get(partId);
    if (part?.maxCount && count > part.maxCount) {
      problems.push({
        severity: 'error',
        message: `Too many ${part.name}: ${count} placed, limit ${part.maxCount}.`,
      });
    }
  }

  if (hasDrivetrain) {
    const connected = connectedPlacementIndices(blueprint, catalog);
    const floating = blueprint.placements.length - connected.size;
    if (floating > 0) {
      problems.push({
        severity: 'warning',
        message: `${floating} part${floating > 1 ? 's are' : ' is'} not attached to the robot and won't count.`,
      });
    }
  }

  return problems;
}

interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** Cell-space bounding box of a placement, inclusive. */
function cellBox(
  part: PartDefinition,
  cell: readonly [number, number, number],
  size?: readonly [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } {
  const [fx, fy, fz] = partFootprint(part, size);
  const cx = Math.max(1, Math.round(fx / CELL_SIZE));
  const cy = Math.max(1, Math.round(fy / CELL_SIZE));
  const cz = Math.max(1, Math.round(fz / CELL_SIZE));
  return {
    min: [cell[0], cell[1], cell[2]],
    max: [cell[0] + cx - 1, cell[1] + cy - 1, cell[2] + cz - 1],
  };
}

/** True if two inclusive cell boxes touch or overlap (adjacent counts as connected). */
function boxesAdjacent(
  a: { min: number[]; max: number[] },
  b: { min: number[]; max: number[] },
): boolean {
  // Expand a by one cell, then test intersection: touching faces count as connected.
  return (
    a.min[0]! - 1 <= b.max[0]! &&
    a.max[0]! + 1 >= b.min[0]! &&
    a.min[1]! - 1 <= b.max[1]! &&
    a.max[1]! + 1 >= b.min[1]! &&
    a.min[2]! - 1 <= b.max[2]! &&
    a.max[2]! + 1 >= b.min[2]!
  );
}

/**
 * Returns the indices of placements connected (directly or through a chain of
 * touching parts) to any drivetrain part, by flood fill. Parts floating away
 * from the robot body are excluded, so they don't count toward stats.
 */
export function connectedPlacementIndices(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition>,
): Set<number> {
  const parts = blueprint.placements.map((p) => catalog.get(p.partId));
  // Face-adjacency boxes only for world-grid (non-contained) parts. A contained
  // part's cell is in its hopper's LOCAL frame, so running adjacency against the
  // world grid would wrongly flag it floating or overlapping its own hopper.
  const boxes = blueprint.placements.map((p, i) => {
    const part = parts[i];
    if (!part || p.parentIndex !== undefined) return null;
    return cellBox(part, p.cell, p.size);
  });
  const seeds = blueprint.placements
    .map((_, i) => i)
    .filter(
      (i) => parts[i]?.role === 'drivetrain' && blueprint.placements[i]!.parentIndex === undefined,
    );

  const connected = new Set<number>(seeds);
  const stack = [...seeds];
  while (stack.length) {
    const i = stack.pop()!;
    const bi = boxes[i];
    if (!bi) continue;
    blueprint.placements.forEach((_, j) => {
      if (connected.has(j) || !boxes[j]) return;
      if (boxesAdjacent(bi, boxes[j]!)) {
        connected.add(j);
        stack.push(j);
      }
    });
  }

  // A contained part is connected iff its parent is connected. Iterate to a
  // fixed point to cover chains (nesting hoppers is disallowed, but this stays
  // correct regardless of placement order).
  let changed = true;
  while (changed) {
    changed = false;
    blueprint.placements.forEach((p, i) => {
      if (connected.has(i) || p.parentIndex === undefined) return;
      if (connected.has(p.parentIndex)) {
        connected.add(i);
        changed = true;
      }
    });
  }
  return connected;
}

function partFootprint(
  part: PartDefinition,
  sizeOverride?: readonly [number, number, number],
): [number, number, number] {
  // A size override (resizable parts) replaces the base footprint.
  if (sizeOverride && part.resizable) return [...sizeOverride];
  switch (part.shape.kind) {
    case 'box':
    case 'plate':
    // A notched plate's footprint is its full rectangle: the corner cutouts are
    // a rendered detail, so the pan still bridges all four modules.
    case 'notched-plate':
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
}

/** Footprint of a part in integer cells (at least 1 per axis). */
function footprintCells(
  part: PartDefinition,
  size?: readonly [number, number, number],
): [number, number, number] {
  const [fx, fy, fz] = partFootprint(part, size);
  return [
    Math.max(1, Math.round(fx / CELL_SIZE)),
    Math.max(1, Math.round(fy / CELL_SIZE)),
    Math.max(1, Math.round(fz / CELL_SIZE)),
  ];
}

/**
 * Interior clearance of a hollow part (hopper), in METERS. The interior is the
 * parent footprint minus wall thickness on each horizontal side and the floor
 * below, taken straight from the real dimensions (the same `min(x,y)*fraction`
 * walls the builder-scene mesh draws). Working in meters avoids the double
 * rounding (footprint -> cells, then cells - wall-cells) that shaved whole cells
 * off the interior and rejected parts that visibly fit.
 */
export function hopperInteriorMeters(
  part: PartDefinition,
  size?: readonly [number, number, number],
): [number, number, number] {
  const [fx, fy, fz] = partFootprint(part, size);
  const wall = Math.min(fx, fy) * HOPPER_WALL_FRACTION;
  return [Math.max(0, fx - 2 * wall), Math.max(0, fy - 2 * wall), Math.max(0, fz - wall)];
}

/**
 * Interior volume of a hollow part (hopper), in LOCAL cells. The interior is
 * the parent footprint minus wall thickness on each horizontal side and the
 * floor below, matching the builder-scene mesh. `min` is the floor corner where
 * a contained part's local cell [0,0,0] sits; `max` is inclusive. Used to bound
 * where a contained part's ORIGIN cell may sit; the physical fits-check in
 * canContain works in meters (see hopperInteriorMeters) so a thin part that
 * rests diagonally across the floor is not rejected by axis-aligned rounding.
 */
export function hopperInterior(
  part: PartDefinition,
  size?: readonly [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } {
  const [ix, iy, iz] = hopperInteriorMeters(part, size).map((m) =>
    Math.max(0, Math.floor(m / CELL_SIZE)),
  ) as [number, number, number];
  return { min: [0, 0, 0], max: [ix - 1, iy - 1, iz - 1] };
}

/** Local cell box (inclusive) of a contained child at its local cell. */
function childInteriorBox(
  child: PartDefinition,
  localCell: readonly [number, number, number],
  size?: readonly [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } {
  const [cx, cy, cz] = footprintCells(child, size);
  return {
    min: [localCell[0], localCell[1], localCell[2]],
    max: [localCell[0] + cx - 1, localCell[1] + cy - 1, localCell[2] + cz - 1],
  };
}

/** True if two inclusive cell boxes intersect on all three axes. */
function boxesOverlap(
  a: { min: readonly number[]; max: readonly number[] },
  b: { min: readonly number[]; max: readonly number[] },
): boolean {
  return (
    a.min[0]! <= b.max[0]! &&
    a.max[0]! >= b.min[0]! &&
    a.min[1]! <= b.max[1]! &&
    a.max[1]! >= b.min[1]! &&
    a.min[2]! <= b.max[2]! &&
    a.max[2]! >= b.min[2]!
  );
}

/**
 * A role or kind of part that may NOT be placed inside a hopper, regardless of
 * whether it would physically fit: a drivetrain, a shooter, or another hollow
 * part (no nesting hoppers). Exported so validation can report a role/policy
 * violation distinctly from a sizing failure.
 */
export function isIllegalInteriorChild(child: PartDefinition): boolean {
  return child.role === 'drivetrain' || child.role === 'shooter' || child.hollow;
}

/**
 * Whether a child of real footprint `childFootprint` (meters) physically fits
 * the interior clearance `interior` (meters). The two horizontal extents are
 * compared conservatively but allow a long, thin part to rest DIAGONALLY on the
 * floor: the smaller horizontal extent must fit the smaller interior side, and
 * the larger may run up to the interior's horizontal diagonal (so a 0.5 m roller
 * fits a 0.42 m-square interior the way it visibly does). The vertical extent
 * must fit the interior height. A genuinely oversize part (too wide on both axes,
 * or too tall) still fails.
 *
 * APPROXIMATION: the diagonal bound alone is NOT an exact rotated-rectangle
 * corner-clearance test. Bounding only the larger extent by the interior
 * diagonal would also admit a wide-AND-moderately-long part (e.g. 0.58 x 0.40 in
 * a 0.42-square interior) whose larger extent is under the diagonal but which has
 * no real tilted placement that clears all four corners. We guard that gap with a
 * cheap, exactly-correct necessary condition: a rectangle can never fit inside
 * another (at any rotation) if its horizontal AREA exceeds the interior's. The
 * area check only ever rejects parts that provably cannot fit, so it keeps the
 * roller and every other legitimately-fitting part accepted while rejecting the
 * wide-and-long parts the diagonal bound would otherwise let slip through. The
 * exact rectangle-in-rectangle test (Wikipedia's closed form) is not worth its
 * complexity and numeric edge cases for the parts this builder ships.
 */
function footprintFitsInterior(
  childFootprint: readonly [number, number, number],
  interior: readonly [number, number, number],
): boolean {
  const eps = 1e-6;
  if (childFootprint[2] > interior[2] + eps) return false;
  const [cBig, cSmall] = [childFootprint[0], childFootprint[1]].sort((a, b) => b - a) as [
    number,
    number,
  ];
  const [iBig, iSmall] = [interior[0], interior[1]].sort((a, b) => b - a) as [number, number];
  const diagonal = Math.hypot(interior[0], interior[1]);
  if (cSmall > iSmall + eps) return false;
  if (cBig > Math.max(iBig, diagonal) + eps) return false;
  // A fit at any rotation is impossible once the child's horizontal area exceeds
  // the interior's: rejects a wide-and-long part the diagonal bound alone admits.
  if (cBig * cSmall > iBig * iSmall + eps) return false;
  return true;
}

/**
 * Whether `child` (at `childCell`, in the parent's local interior frame) may be
 * contained by `parent`. Rules: the parent must be hollow; the child must not be
 * a drivetrain, shooter, or another hollow part; the child's ORIGIN cell must sit
 * inside the interior floor; and the child's real footprint must physically fit
 * the interior clearance (see footprintFitsInterior). Fit is checked in meters so
 * a thin part resting diagonally is not rejected by axis-aligned cell rounding.
 */
export function canContain(
  parentPart: PartDefinition,
  parentSize: readonly [number, number, number] | undefined,
  childPart: PartDefinition,
  childCell: readonly [number, number, number],
  childSize?: readonly [number, number, number],
): boolean {
  if (!parentPart.hollow) return false;
  if (isIllegalInteriorChild(childPart)) return false;
  const interior = hopperInterior(parentPart, parentSize);
  if (interior.max[0] < 0 || interior.max[1] < 0 || interior.max[2] < 0) return false;
  // The origin cell must land on the interior floor (keeps a part dropped far
  // outside the hopper, e.g. local cell [100,0,0], from being accepted).
  if (
    childCell[0] < interior.min[0] ||
    childCell[1] < interior.min[1] ||
    childCell[2] < interior.min[2] ||
    childCell[0] > interior.max[0] ||
    childCell[1] > interior.max[1] ||
    childCell[2] > interior.max[2]
  ) {
    return false;
  }
  // Physical fit in meters, allowing a long thin part to rest diagonally.
  return footprintFitsInterior(
    partFootprint(childPart, childSize),
    hopperInteriorMeters(parentPart, parentSize),
  );
}

/** Mass of a placement, scaled by its size override relative to the base size. */
function placementMass(part: PartDefinition, size?: readonly [number, number, number]): number {
  if (!size || !part.resizable) return part.mass;
  const base = partFootprint(part);
  const baseVol = base[0] * base[1] * base[2];
  const vol = size[0] * size[1] * size[2];
  return baseVol > 0 ? part.mass * (vol / baseVol) : part.mass;
}

/**
 * Compiles a blueprint into a RobotSpec the current engine understands.
 *
 * Stage 1 derivation (intentionally simple, refined in later stages):
 * - frame = bounding box of all placed parts
 * - mass = sum of part masses
 * - drivetrain parts set max speed; absent drivetrain is an error
 * - the best intake sets the capture zone; transport capacity sums
 * - the best shooter sets the release; absent shooter yields a gentle drop
 */
export function compileBlueprint(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition> = starterCatalog(),
): { spec: RobotSpec; totalCurrent: number; roles: Set<PartRole> } {
  const bounds: Bounds = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
  let mass = 0;
  let totalCurrent = 0;
  const roles = new Set<PartRole>();

  let maxSpeed = 0;
  let intakeReach = 0;
  let intakeWidth = 0;
  let intakeRate = 0;
  let capacity = 0;
  let shooter: PartDefinition | undefined;

  // Only parts connected to the drivetrain count; floating parts are ignored.
  const connected = connectedPlacementIndices(blueprint, catalog);

  blueprint.placements.forEach((placement, index) => {
    const part = catalog.get(placement.partId);
    if (!part) throw new BlueprintError(`unknown part "${placement.partId}"`);
    if (!connected.has(index)) return;
    roles.add(part.role);
    mass += placementMass(part, placement.size);
    totalCurrent += part.currentDraw;

    const base = partFootprint(part);
    const [fx, fy, fz] = partFootprint(part, placement.size);
    // A resized hopper's capacity scales with its volume relative to the base.
    const baseVol = base[0] * base[1] * base[2] || 1;
    const sizeScale = placement.size && part.resizable ? (fx * fy * fz) / baseVol : 1;
    // Contained parts live inside their hopper, so they do not expand the robot's
    // outer bounding box; the hopper itself already contributes those bounds.
    if (placement.parentIndex === undefined) {
      const [cx, cy, cz] = placement.cell;
      const originX = cx * CELL_SIZE;
      const originY = cy * CELL_SIZE;
      const originZ = cz * CELL_SIZE;
      bounds.min = [
        Math.min(bounds.min[0], originX),
        Math.min(bounds.min[1], originY),
        Math.min(bounds.min[2], originZ),
      ];
      bounds.max = [
        Math.max(bounds.max[0], originX + fx),
        Math.max(bounds.max[1], originY + fy),
        Math.max(bounds.max[2], originZ + fz),
      ];
    }

    switch (part.role) {
      case 'drivetrain':
        maxSpeed = Math.max(maxSpeed, part.props.maxModuleSpeed ?? 4);
        break;
      case 'intake':
        intakeReach = Math.max(intakeReach, part.props.reach ?? 0.25);
        intakeWidth = Math.max(intakeWidth, part.props.width ?? 0.5);
        intakeRate = Math.max(intakeRate, part.props.intakeRate ?? 3);
        break;
      case 'transport':
        capacity += Math.round((part.props.capacity ?? 0) * sizeScale);
        break;
      case 'shooter':
        if (!shooter || (part.props.launchSpeed ?? 0) > (shooter.props.launchSpeed ?? 0)) {
          shooter = part;
        }
        break;
    }
  });

  if (!roles.has('drivetrain')) {
    throw new BlueprintError('a robot needs at least one drivetrain part');
  }

  const length = Math.max(0.3, bounds.max[0] - bounds.min[0]);
  const width = Math.max(0.3, bounds.max[1] - bounds.min[1]);
  const height = Math.max(0.1, bounds.max[2] - bounds.min[2]);

  const spec: RobotSpec = {
    frame: { length, width, height },
    mass,
    maxSpeed: maxSpeed || 4,
    maxAcceleration: 22,
    maxTurnRate: 2 * Math.PI,
    maxAngularAcceleration: 6 * Math.PI,
    intake: {
      reach: intakeReach || 0.25,
      width: intakeWidth || 0.5,
      capacity: Math.max(1, capacity || 1),
      // 0 when no intake part is present, so the sim cannot acquire field pieces.
      rate: intakeRate,
    },
    release: shooter
      ? {
          height: shooter.props.height ?? 0.5,
          speed: shooter.props.launchSpeed ?? 6,
          pitch: shooter.props.launchPitch ?? Math.PI / 3,
        }
      : { height: 0.3, speed: 1, pitch: 0 },
  };

  return { spec, totalCurrent, roles };
}
