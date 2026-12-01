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

interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

function partFootprint(part: PartDefinition): [number, number, number] {
  switch (part.shape.kind) {
    case 'box':
    case 'plate':
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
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

  for (const placement of blueprint.placements) {
    const part = catalog.get(placement.partId);
    if (!part) throw new BlueprintError(`unknown part "${placement.partId}"`);
    roles.add(part.role);
    mass += part.mass;
    totalCurrent += part.currentDraw;

    const [fx, fy, fz] = partFootprint(part);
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
        capacity += part.props.capacity ?? 0;
        break;
      case 'shooter':
        if (!shooter || (part.props.launchSpeed ?? 0) > (shooter.props.launchSpeed ?? 0)) {
          shooter = part;
        }
        break;
    }
  }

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
