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
  const boxes = blueprint.placements.map((p, i) => {
    const part = parts[i];
    return part ? cellBox(part, p.cell, p.size) : null;
  });
  const seeds = blueprint.placements
    .map((_, i) => i)
    .filter((i) => parts[i]?.role === 'drivetrain');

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
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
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

    switch (part.role) {
      case 'drivetrain':
        maxSpeed = Math.max(maxSpeed, part.props.maxModuleSpeed ?? 4);
        break;
      case 'intake':
        intakeReach = Math.max(intakeReach, part.props.reach ?? 0.25);
        intakeWidth = Math.max(intakeWidth, part.props.width ?? 0.5);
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
