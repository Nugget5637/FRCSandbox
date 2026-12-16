import { z } from 'zod';
import { starterCatalog, type PartDefinition, type PartRole } from './catalog';
import type { PieceShape } from './pack';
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

/**
 * One of the four frame-perimeter edges, named by the robot's local build axes:
 * north/south are the +y/-y edges, east/west the +x/-x edges. A gap lives on a
 * single edge.
 */
export const BumperEdgeSchema = z.enum(['north', 'south', 'east', 'west']);
export type BumperEdge = z.output<typeof BumperEdgeSchema>;

/**
 * A carved gap in the bumper on one frame edge. `start` (m) is the offset from
 * that edge's starting corner (walking the perimeter clockwise from the frame
 * origin), and `width` (m) is the uncovered length. The grid-based editor picks
 * a width, then clicks a perimeter section to set start; both snap to CELL_SIZE.
 */
const GapSegmentSchema = z.object({
  side: BumperEdgeSchema,
  start: z.number().nonnegative(),
  width: z.number().positive(),
});
export type GapSegment = z.output<typeof GapSegmentSchema>;

/**
 * Per-robot bumper state. The bumper is a TOGGLE (not a placeable part): when
 * `enabled`, a bumper wraps the full frame perimeter at the pack's bumper height
 * and thickness, minus the carved `gaps`. A gap lets a through-bumper intake or
 * a climb reach past the frame. Emitted only when present; never undefined, to
 * satisfy exactOptionalPropertyTypes.
 */
const BumperStateSchema = z.object({
  enabled: z.boolean(),
  gaps: z.array(GapSegmentSchema).default([]),
});
export type BumperState = z.output<typeof BumperStateSchema>;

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
  /**
   * Optional bumper toggle and carved gaps. Omit it entirely for a robot with
   * no bumper; when present and enabled, the compiler adds the bumper mass and
   * perimeter and the validator checks the gaps and part-vs-bumper collisions.
   */
  bumper: BumperStateSchema.optional(),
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
 * Active pack rules the builder passes to validateBlueprint so it can check a
 * creation against the game's limits. Only the fields the validator reads are
 * listed; a GamePack's robotRules satisfies this shape. Optional so the existing
 * two-argument callers and tests keep working; when omitted, the extension-limit
 * check falls back to DEFAULT_MAX_EXTENSION.
 */
export interface ValidationRules {
  /** Max distance (m) a mechanism may extend past the ROBOT (bumper) perimeter. */
  maxExtension: number;
  /**
   * Bumper rules (height, thickness, max total gap, min continuous segment).
   * Optional; each field falls back to DEFAULT_BUMPER_RULES when omitted, so a
   * pack that declares no bumper rules still validates a bumpered robot.
   */
  bumperHeight?: number;
  bumperThickness?: number;
  maxTotalGap?: number;
  minContinuousSegment?: number;
}

/** Resolves a ValidationRules' bumper fields against DEFAULT_BUMPER_RULES. */
export function resolveBumperRules(rules?: ValidationRules): BumperRules {
  return {
    bumperHeight: rules?.bumperHeight ?? DEFAULT_BUMPER_RULES.bumperHeight,
    bumperThickness: rules?.bumperThickness ?? DEFAULT_BUMPER_RULES.bumperThickness,
    maxTotalGap: rules?.maxTotalGap ?? DEFAULT_BUMPER_RULES.maxTotalGap,
    minContinuousSegment: rules?.minContinuousSegment ?? DEFAULT_BUMPER_RULES.minContinuousSegment,
  };
}

/**
 * Checks a blueprint for problems to show the player, without throwing. Errors
 * block driving; warnings are advisory. Covers: no drivetrain, per-part count
 * limits (e.g. at most four swerve modules), parts not connected to the robot
 * body, and (when `rules` is supplied, or against DEFAULT_MAX_EXTENSION when it
 * is not) a mechanism extending farther past the bumper perimeter than the pack
 * allows.
 */
export function validateBlueprint(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition>,
  rules?: ValidationRules,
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

    // Extension-limit check: how far the robot's extendable mechanisms reach past
    // the bumper perimeter, against the pack's limit (or the default when no pack
    // rules are supplied). Compiling needs a drivetrain, so this runs only once
    // one is present; a stray compile error (an unknown part) is left to the
    // other checks and does not crash the panel.
    const limit = rules?.maxExtension ?? DEFAULT_MAX_EXTENSION;
    try {
      const { extension } = compileBlueprint(blueprint, catalog);
      if (extension > limit) {
        problems.push({
          severity: 'error',
          message: `A mechanism extends ${extension.toFixed(2)} m past the robot, over the ${limit.toFixed(2)} m limit.`,
        });
      }
    } catch {
      // Ignore: a compile failure here is reported by the checks above.
    }
  }

  // Bumper checks: gap-rule validation and part-vs-bumper collision. Only when
  // the bumper is enabled and a frame rectangle exists. Uses the pack's bumper
  // rules, falling back to DEFAULT_BUMPER_RULES per field.
  if (blueprint.bumper?.enabled) {
    const bumperRules = resolveBumperRules(rules);
    const frame = frameRect(blueprint, catalog);
    if (frame) {
      const gaps = blueprint.bumper.gaps;
      problems.push(...validateBumperGaps(frame, gaps, bumperRules));
      // A placed part may not share space with the bumper ring, except through a
      // carved gap (a through-bumper intake). Report the first offender by name.
      blueprint.placements.forEach((placement) => {
        const box = placementWorldBox(placement, catalog);
        if (!box) return;
        if (partOverlapsBumperRing(box, frame, gaps, bumperRules)) {
          const part = catalog.get(placement.partId);
          problems.push({
            severity: 'error',
            message: `${part?.name ?? placement.partId} overlaps the bumper. Carve a gap or move it inside the frame.`,
          });
        }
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
 * Default game-piece diameter (m) used by the indexer feed-rate formula when no
 * pack or piece size is available. Sits between the common small pieces (a
 * ~0.11 m coral, a ~0.15 m fuel ball) so a standalone indexer still has a
 * sensible optimum to tune against.
 */
export const DEFAULT_PIECE_DIAMETER = 0.12;

/**
 * Characteristic singulation diameter (m) of a game piece: the cross-section the
 * indexer's spinner must grip and separate one at a time. A sphere uses its full
 * diameter, a cylinder the diameter of its round cross-section (what rolls
 * against the spinner), and a box its smallest side (the orientation it most
 * readily feeds in).
 */
export function pieceDiameter(shape: PieceShape): number {
  switch (shape.kind) {
    case 'sphere':
      return shape.radius * 2;
    case 'cylinder':
      return shape.radius * 2;
    case 'box':
      return Math.min(shape.size[0], shape.size[1], shape.size[2]);
  }
}

/**
 * Smallest singulation diameter (m) across a pack's piece types, or undefined
 * when there are none. The indexer tunes to the smallest piece it must feed,
 * because that is the hardest to grip reliably.
 */
export function smallestPieceDiameter(
  pieceTypes: ReadonlyArray<{ shape: PieceShape }>,
): number | undefined {
  let smallest: number | undefined;
  for (const piece of pieceTypes) {
    const d = pieceDiameter(piece.shape);
    if (smallest === undefined || d < smallest) smallest = d;
  }
  return smallest;
}

/**
 * How far an extendable hopper's extended edge reaches PAST its base footprint,
 * in meters. The hopper telescopes a horizontal extension out by its commanded
 * `extend` amount (clamped to `maxExtend`); the reach is that commanded amount.
 * A non-extendable or stowed hopper reaches 0. Pure and testable: it reads only
 * the part's extend props, so a test can assert that a given extend yields a
 * matching reach. Resizing the hopper does not change the reach, because the
 * extension is measured from the (resized) base edge outward by `extend`.
 */
export function hopperExtendedReach(part: PartDefinition): number {
  const extend = part.props.extend;
  if (extend === undefined) return 0;
  const maxExtend = part.props.maxExtend ?? extend;
  return Math.max(0, Math.min(extend, maxExtend));
}

/**
 * Default extension limit (m) past the bumper perimeter, applied when a pack's
 * robotRules does not declare one. Roughly 1 ft, matching the tighter of the
 * shipped seasons (REBUILT's 12 in), so a pack that omits the rule still gets a
 * sane cap instead of unlimited extension.
 */
export const DEFAULT_MAX_EXTENSION = 0.3048;

/**
 * Mass (kg) a full bumper set adds to the robot when the bumper is enabled.
 * Keeps round 4's value (~6 kg for wood backing, pool noodle, and fabric around
 * the frame perimeter). The bumper is a toggle now, not a placeable part, so the
 * mass comes from this constant rather than a part definition.
 */
export const BUMPER_MASS = 6.0;

/**
 * Pack-declarable bumper rules. A pack may set any subset in its robotRules;
 * the validator fills the rest from DEFAULT_BUMPER_RULES so a pack that omits
 * bumper rules still validates. All lengths in meters.
 */
export interface BumperRules {
  /** Height of the bumper zone band (m). FRC bumpers cover a ~5 in tall band. */
  bumperHeight: number;
  /** Bumper backing depth added to each frame side (m). FRC backing ~2.5 in. */
  bumperThickness: number;
  /** Maximum total uncovered perimeter length across all gaps (m). */
  maxTotalGap: number;
  /** Minimum length of any continuous COVERED bumper segment (m). */
  minContinuousSegment: number;
}

/**
 * Default bumper rules applied when a pack omits them. Encodes FRC's real
 * bumper geometry: a ~5 in (0.127 m) tall zone with ~2.5 in (0.0635 m) backing.
 * FRC forbids bumper gaps except narrow, documented ones; we model that as a
 * generous-but-finite total uncovered length (0.2 m) and a minimum continuous
 * covered run (historically ~6-8 in; we use 0.1524 m = 6 in) so a robot cannot
 * leave the bumper in disconnected stubs.
 */
export const DEFAULT_BUMPER_RULES: BumperRules = {
  bumperHeight: 0.127,
  bumperThickness: 0.0635,
  maxTotalGap: 0.2,
  minContinuousSegment: 0.1524,
};

/** Inputs to the indexer feed-rate derivation; all sizes in meters. */
export interface IndexerFeedInput {
  /** Radius of the center spinning element (m). */
  spinnerSize: number;
  /** Singulation diameter of the game piece being fed (m). */
  pieceSize: number;
  /** Characteristic interior size of the feeding hopper (m): its smallest horizontal side. */
  hopperSize: number;
}

/**
 * Tuning constants for the feed-rate model (see indexerFeedRate). GRIP_K and
 * CYCLE_K set where the too-small and too-large penalties bite relative to the
 * piece diameter; their geometric mean fixes the optimum spinner radius at
 * r* = sqrt(GRIP_K * CYCLE_K) * d = 1.2 * d. BASE_RATE scales the whole curve to
 * a believable pieces-per-second magnitude (peak ~4.9/s at the optimum).
 */
const GRIP_K = 1.0;
const CYCLE_K = 1.44;
const BASE_RATE = 14;
/** How hard a spinner larger than the hopper interior is penalized (exponent). */
const HOPPER_PENALTY_EXP = 4;

/**
 * Derived indexer output feed rate (pieces/sec) as a CLOSED-FORM function of the
 * center spinner radius, the game-piece size, and the feeding hopper size. No
 * rigid-body sim: the indexer is DATA and the throughput is a smooth curve with
 * a single interior optimum.
 *
 * Reasoning (the physics the formula encodes):
 *   output rate ~ (spinner surface speed) / (piece pitch) * singulation efficiency
 * With a bounded rim speed, a bigger spinner spins slower (fewer cycles/sec),
 * while a spinner too small cannot present a full piece-diameter of grip arc to
 * reliably singulate one piece. Two competing factors give one peak:
 *   - grip(r)   = r^2 / (r^2 + (GRIP_K*d)^2)   rises from 0, so a spinner too
 *                 small to grip/separate one piece is penalized.
 *   - cycles(r) = 1 / (1 + (r / (CYCLE_K*d))^2) falls toward 0, so a spinner too
 *                 large (fewer revolutions/sec at a bounded rim speed) is penalized.
 * feed(r) = BASE_RATE * grip(r) * cycles(r) is smooth, positive, rises then
 * falls, and has a UNIQUE interior maximum. Maximizing grip*cycles over r gives
 *   r* = sqrt(GRIP_K * CYCLE_K) * d
 * so the optimum spinner size scales LINEARLY with the piece diameter d (bigger
 * pieces want a bigger spinner). Finally a hopper factor
 *   hopper(r) = 1 / (1 + (r / hopperSize)^HOPPER_PENALTY_EXP)
 * penalizes a spinner larger than the hopper interior can hold (it wastes feed
 * volume); it stays ~1 while the spinner fits the hopper, so it does not move the
 * optimum for a sanely sized hopper.
 */
export function indexerFeedRate({ spinnerSize, pieceSize, hopperSize }: IndexerFeedInput): number {
  const r = Math.max(0, spinnerSize);
  const d = Math.max(1e-6, pieceSize);
  const a = GRIP_K * d;
  const b = CYCLE_K * d;
  const grip = (r * r) / (r * r + a * a);
  const cycles = 1 / (1 + (r / b) * (r / b));
  const h = Math.max(1e-6, hopperSize);
  const hopper = 1 / (1 + Math.pow(r / h, HOPPER_PENALTY_EXP));
  return BASE_RATE * grip * cycles * hopper;
}

/**
 * The optimal spinner radius (m) for a given piece diameter, ignoring the hopper
 * cap: r* = sqrt(GRIP_K * CYCLE_K) * d. Exposed for tuning and tests.
 */
export function optimalSpinnerRadius(pieceSize: number): number {
  return Math.sqrt(GRIP_K * CYCLE_K) * Math.max(0, pieceSize);
}

/** An axis-aligned rectangle in world meters (the frame footprint on x/y). */
export interface FrameRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * The frame footprint rectangle (world meters, x/y) of a blueprint: the
 * bounding box of every world-grid (non-contained) part's footprint, centered
 * on each part's cell in continuous meters the way the builder renders it
 * (center = cell * CELL_SIZE, extents = footprint / 2, so min = center - fx/2).
 * This is the rectangle the bumper wraps. Returns null when no world-grid part
 * is present. Pure and GPU-free so the bumper geometry is unit-testable.
 */
export function frameRect(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition> = starterCatalog(),
): FrameRect | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let found = false;
  blueprint.placements.forEach((placement) => {
    if (placement.parentIndex !== undefined) return;
    const part = catalog.get(placement.partId);
    if (!part) return;
    const [fx, fy] = partFootprint(part, placement.size);
    const cx = placement.cell[0] * CELL_SIZE;
    const cy = placement.cell[1] * CELL_SIZE;
    minX = Math.min(minX, cx - fx / 2);
    maxX = Math.max(maxX, cx + fx / 2);
    minY = Math.min(minY, cy - fy / 2);
    maxY = Math.max(maxY, cy + fy / 2);
    found = true;
  });
  return found ? { minX, maxX, minY, maxY } : null;
}

/**
 * An axis-aligned box of the bumper backing on ONE frame edge, in world meters.
 * The bumper wraps the frame outward by `thickness` on every side and spans the
 * bumper band [zBottom, zBottom + height]. The returned box is the full edge
 * strip (gaps are subtracted separately by the overlap test). `edge` picks which
 * side; corners are included on the north/south strips so the ring is closed.
 */
export function bumperEdgeBox(
  frame: FrameRect,
  edge: BumperEdge,
  thickness: number,
  zBottom: number,
  height: number,
): Bounds {
  const t = thickness;
  const z0 = zBottom;
  const z1 = zBottom + height;
  switch (edge) {
    case 'east': // +x strip (excluding the corners, which the y-strips own)
      return { min: [frame.maxX, frame.minY, z0], max: [frame.maxX + t, frame.maxY, z1] };
    case 'west': // -x strip
      return { min: [frame.minX - t, frame.minY, z0], max: [frame.minX, frame.maxY, z1] };
    case 'north': // +y strip, spanning the full width including corners
      return {
        min: [frame.minX - t, frame.maxY, z0],
        max: [frame.maxX + t, frame.maxY + t, z1],
      };
    case 'south': // -y strip, spanning the full width including corners
      return {
        min: [frame.minX - t, frame.minY - t, z0],
        max: [frame.maxX + t, frame.minY, z1],
      };
  }
}

/** The length (m) of a frame edge: x-edges run along y, y-edges along x. */
export function edgeLength(frame: FrameRect, edge: BumperEdge): number {
  if (edge === 'north' || edge === 'south') return frame.maxX - frame.minX;
  return frame.maxY - frame.minY;
}

/** A covered or uncovered 1-D interval along a single edge (meters). */
export interface Interval {
  start: number;
  end: number;
}

/**
 * The COVERED intervals along a single edge: the full edge [0, length] minus the
 * gaps on that edge, merged and clamped. Pure 1-D interval math, so gap
 * validation is unit-testable without any geometry.
 */
export function coveredIntervals(
  length: number,
  gaps: ReadonlyArray<{ start: number; width: number }>,
): Interval[] {
  // Build, clamp, and merge the uncovered gaps first.
  const uncovered = gaps
    .map((g) => ({ start: Math.max(0, g.start), end: Math.min(length, g.start + g.width) }))
    .filter((g) => g.end > g.start)
    .sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const g of uncovered) {
    const last = merged[merged.length - 1];
    if (last && g.start <= last.end) last.end = Math.max(last.end, g.end);
    else merged.push({ ...g });
  }
  // The covered intervals are the complement of the merged gaps within [0, len].
  const covered: Interval[] = [];
  let cursor = 0;
  for (const g of merged) {
    if (g.start > cursor) covered.push({ start: cursor, end: g.start });
    cursor = Math.max(cursor, g.end);
  }
  if (cursor < length) covered.push({ start: cursor, end: length });
  return covered;
}

/**
 * Checks a bumper gap set against the rules. Returns problems (never throws):
 * - total uncovered length across all four edges over `maxTotalGap` -> error
 * - any continuous COVERED segment shorter than `minContinuousSegment` -> error
 * The frame's four edges are treated independently (a gap at a corner counts on
 * its own edge); a fully covered edge contributes one covered segment of the
 * edge length. Pure so it is unit-testable without a GPU.
 */
export function validateBumperGaps(
  frame: FrameRect,
  gaps: ReadonlyArray<GapSegment>,
  rules: BumperRules,
): BlueprintProblem[] {
  const problems: BlueprintProblem[] = [];
  const edges: BumperEdge[] = ['north', 'east', 'south', 'west'];
  const eps = 1e-6;
  let totalGap = 0;
  for (const edge of edges) {
    const length = edgeLength(frame, edge);
    const edgeGaps = gaps.filter((g) => g.side === edge);
    for (const g of edgeGaps) {
      const start = Math.max(0, g.start);
      const end = Math.min(length, g.start + g.width);
      if (end > start) totalGap += end - start;
    }
    for (const seg of coveredIntervals(length, edgeGaps)) {
      const len = seg.end - seg.start;
      // A covered run that spans the whole edge is fine; only an INTERIOR stub
      // between two gaps (or a gap and a corner) that is too short is a problem.
      if (len + eps < rules.minContinuousSegment && len < length - eps) {
        problems.push({
          severity: 'error',
          message: `A bumper segment is only ${len.toFixed(2)} m, under the ${rules.minContinuousSegment.toFixed(2)} m minimum continuous length.`,
        });
      }
    }
  }
  if (totalGap > rules.maxTotalGap + eps) {
    problems.push({
      severity: 'error',
      message: `Bumper gaps total ${totalGap.toFixed(2)} m, over the ${rules.maxTotalGap.toFixed(2)} m limit.`,
    });
  }
  return problems;
}

/** True if two world-meter boxes overlap on all three axes (strict, eps-guarded). */
function boxesOverlapMeters(a: Bounds, b: Bounds): boolean {
  const eps = 1e-6;
  return (
    a.min[0] < b.max[0] - eps &&
    a.max[0] > b.min[0] + eps &&
    a.min[1] < b.max[1] - eps &&
    a.max[1] > b.min[1] + eps &&
    a.min[2] < b.max[2] - eps &&
    a.max[2] > b.min[2] + eps
  );
}

/**
 * The world-meter box of a world-grid placement, centered on its cell in x/y
 * (the builder render convention) and resting its base at the cell's z level.
 * Returns null for a contained part or an unknown part.
 */
export function placementWorldBox(
  placement: Placement,
  catalog: Map<string, PartDefinition>,
): Bounds | null {
  if (placement.parentIndex !== undefined) return null;
  const part = catalog.get(placement.partId);
  if (!part) return null;
  const [fx, fy, fz] = partFootprint(part, placement.size);
  const cx = placement.cell[0] * CELL_SIZE;
  const cy = placement.cell[1] * CELL_SIZE;
  const baseZ = placement.cell[2] * CELL_SIZE;
  return {
    min: [cx - fx / 2, cy - fy / 2, baseZ],
    max: [cx + fx / 2, cy + fy / 2, baseZ + fz],
  };
}

/**
 * Whether a world-meter part box intersects the bumper RING (the four edge
 * strips) at the bumper band height, EXCEPT where a gap is carved. A part that
 * pokes through a carved gap (a through-bumper intake) is allowed; a part that
 * overlaps a covered part of the ring is a collision. Pure so collision is
 * unit-testable without a GPU.
 */
export function partOverlapsBumperRing(
  box: Bounds,
  frame: FrameRect,
  gaps: ReadonlyArray<GapSegment>,
  rules: BumperRules,
  zBottom = 0,
): boolean {
  const t = rules.bumperThickness;
  const h = rules.bumperHeight;
  const edges: BumperEdge[] = ['north', 'east', 'south', 'west'];
  for (const edge of edges) {
    const strip = bumperEdgeBox(frame, edge, t, zBottom, h);
    if (!boxesOverlapMeters(box, strip)) continue;
    // The box hits this edge strip. It is only a real collision if it also
    // overlaps a COVERED stretch of that edge (not just a carved gap). Project
    // the box onto the edge's length axis and test against the covered
    // intervals; a hit on any covered interval is a collision.
    const length = edgeLength(frame, edge);
    const edgeGaps = gaps.filter((g) => g.side === edge);
    const covered = coveredIntervals(length, edgeGaps);
    // Edge local axis: north/south run along +x from frame.minX; east/west run
    // along +y from frame.minY.
    const alongX = edge === 'north' || edge === 'south';
    const boxStart = alongX ? box.min[0] - frame.minX : box.min[1] - frame.minY;
    const boxEnd = alongX ? box.max[0] - frame.minX : box.max[1] - frame.minY;
    const eps = 1e-6;
    for (const seg of covered) {
      if (boxStart < seg.end - eps && boxEnd > seg.start + eps) return true;
    }
  }
  return false;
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
/** Optional context for compilation. `pieceSize` is the game-piece singulation
 * diameter (m) the indexer tunes its derived feed rate against; omit it to use
 * DEFAULT_PIECE_DIAMETER. */
export interface CompileOptions {
  pieceSize?: number;
  /**
   * Bumper backing thickness (m) added per side when the blueprint's bumper is
   * enabled. Defaults to DEFAULT_BUMPER_RULES.bumperThickness. Pass the active
   * pack's rule so the compiled bumper perimeter matches the season.
   */
  bumperThickness?: number;
}

export function compileBlueprint(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition> = starterCatalog(),
  options: CompileOptions = {},
): {
  spec: RobotSpec;
  totalCurrent: number;
  roles: Set<PartRole>;
  feedRate: number;
  /** Frame bounding-box perimeter, 2*(length+width), in meters. */
  framePerimeter: number;
  /** Frame perimeter grown by bumper thickness on every side, in meters. */
  bumperPerimeter: number;
  /** Bumper thickness added per side (0 when no bumpers part), in meters. */
  bumperThickness: number;
  /** Farthest a mechanism extends horizontally past the frame, in meters. */
  extension: number;
} {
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
  let feedRate = 0;
  let shooter: PartDefinition | undefined;
  // The best (tallest-reaching) elevator placer, used to derive spec.elevator.
  let elevator: PartDefinition | undefined;
  // Half the bumper thickness added to the frame per side (0 when no bumpers
  // part is on the robot); the farthest a hopper's extension telescopes out.
  // The bumper is a TOGGLE now (blueprint.bumper), so its thickness comes from
  // the pack rule (or the default) when enabled, not from a placed part.
  let bumperThickness = 0;
  let maxHopperReach = 0;

  const pieceSize = options.pieceSize ?? DEFAULT_PIECE_DIAMETER;
  if (blueprint.bumper?.enabled) {
    bumperThickness = options.bumperThickness ?? DEFAULT_BUMPER_RULES.bumperThickness;
  }

  // Only parts connected to the drivetrain count; floating parts are ignored.
  const connected = connectedPlacementIndices(blueprint, catalog);

  blueprint.placements.forEach((placement, index) => {
    const part = catalog.get(placement.partId);
    if (!part) throw new BlueprintError(`unknown part "${placement.partId}"`);
    if (!connected.has(index)) return;
    roles.add(part.role);
    mass += placementMass(part, placement.size);
    totalCurrent += part.currentDraw;

    // An extendable hopper telescopes an extension out past its base footprint;
    // keep the farthest reach for the extension-limit check.
    if (part.hollow) {
      maxHopperReach = Math.max(maxHopperReach, hopperExtendedReach(part));
    }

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
      case 'transport': {
        capacity += Math.round((part.props.capacity ?? 0) * sizeScale);
        // A transport part's feed contribution. An indexer with a spinner
        // parameter derives its rate from the spinner size, the game-piece size,
        // and the feeding hopper interior (see indexerFeedRate). Any other
        // transport part keeps its static props.feedRate.
        const spinnerSize = part.props.spinnerRadius;
        if (spinnerSize !== undefined) {
          // Hopper size: the interior of the hopper this indexer sits in, when
          // contained; otherwise the indexer's own smaller horizontal side.
          let hopperSize = Math.min(fx, fy);
          if (placement.parentIndex !== undefined) {
            const parentPlacement = blueprint.placements[placement.parentIndex];
            const parentPart = parentPlacement ? catalog.get(parentPlacement.partId) : undefined;
            if (parentPart?.hollow) {
              const interior = hopperInteriorMeters(parentPart, parentPlacement!.size);
              hopperSize = Math.min(interior[0], interior[1]);
            }
          }
          feedRate = Math.max(feedRate, indexerFeedRate({ spinnerSize, pieceSize, hopperSize }));
        } else if (part.props.feedRate !== undefined) {
          feedRate = Math.max(feedRate, part.props.feedRate);
        }
        break;
      }
      case 'shooter':
        if (!shooter || (part.props.launchSpeed ?? 0) > (shooter.props.launchSpeed ?? 0)) {
          shooter = part;
        }
        break;
      case 'placer': {
        // A placer that carries a piece up a travel time is an elevator: it
        // declares a travelTime prop. Keep the one that reaches highest. Other
        // placers (e.g. the arm gripper) have no travelTime and feed only the
        // release derivation below, so they are skipped here.
        if (part.props.travelTime !== undefined) {
          if (!elevator || (part.props.reachHeight ?? 0) > (elevator.props.reachHeight ?? 0)) {
            elevator = part;
          }
        }
        // A placer reaching out at an angle extends HORIZONTALLY past the frame
        // by reachHeight * sin(placeAngle): placeAngle 0 points straight up (no
        // horizontal extension), pi/2 reaches straight out. This feeds the
        // extension-limit check alongside the hopper telescope.
        const reachHeight = part.props.reachHeight ?? 0;
        const placeAngle = part.props.placeAngle ?? 0;
        maxHopperReach = Math.max(maxHopperReach, Math.abs(reachHeight * Math.sin(placeAngle)));
        break;
      }
    }
  });

  if (!roles.has('drivetrain')) {
    throw new BlueprintError('a robot needs at least one drivetrain part');
  }

  // A toggled-on bumper adds its fixed mass (BUMPER_MASS) to the robot. It is no
  // longer a placed part, so the mass comes from the toggle here.
  if (blueprint.bumper?.enabled) mass += BUMPER_MASS;

  const length = Math.max(0.3, bounds.max[0] - bounds.min[0]);
  const width = Math.max(0.3, bounds.max[1] - bounds.min[1]);
  const height = Math.max(0.1, bounds.max[2] - bounds.min[2]);

  // FRAME PERIMETER is the compiled bounding box perimeter, 2*(length+width).
  // BUMPER PERIMETER is the frame perimeter grown by the bumper thickness on
  // every side: bumpers wrap the frame, so each of length and width gains two
  // thicknesses, adding 2*(2*thickness) = 8*thickness to the perimeter. With no
  // bumpers part the two perimeters are equal. Exposed so the extension-limit
  // rule measures a mechanism's reach PAST the bumper perimeter.
  const framePerimeter = 2 * (length + width);
  const bumperPerimeter = 2 * (length + 2 * bumperThickness + (width + 2 * bumperThickness));

  const spec: RobotSpec = {
    frame: { length, width, height },
    bumperPerimeter,
    maxExtension: maxHopperReach,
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

  // Populate the optional elevator block only when an elevator placer is present.
  // exactOptionalPropertyTypes forbids assigning undefined, so build it
  // conditionally instead of setting spec.elevator = undefined.
  if (elevator) {
    const baseHeight = Math.max(0, elevator.props.baseHeight ?? 0.1);
    const reachHeight = Math.max(baseHeight + 0.01, elevator.props.reachHeight ?? 1.2);
    const travelTime = Math.max(0.01, elevator.props.travelTime ?? 1);
    spec.elevator = { baseHeight, reachHeight, travelTime };
  }

  return {
    spec,
    totalCurrent,
    roles,
    feedRate,
    framePerimeter,
    bumperPerimeter,
    bumperThickness,
    extension: maxHopperReach,
  };
}
