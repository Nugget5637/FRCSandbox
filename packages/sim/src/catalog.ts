import { z } from 'zod';

/**
 * Parts catalog (Milestone 4, stage 1).
 *
 * Parts are DATA, not code, so the catalog is open-ended: add a part by adding
 * an entry, with no engine change. A robot blueprint references parts by id.
 *
 * This stage defines the catalog format, the starter entries, and the module
 * roles. The 3D builder UI and richer per-part behavior come in later stages.
 * All values are SI units (m, kg); angles are radians.
 */

const positive = z.number().positive();
const nonNegative = z.number().nonnegative();
const size3 = z.tuple([positive, positive, positive]);

/**
 * What a tagged group of parts does on the field. Structure parts have no role;
 * functional modules declare one. These map to engine interactions.
 */
export const PartRoleSchema = z.enum([
  'structure', // plates, tubes, gussets: shape and mass only
  'drivetrain', // produces motion
  'intake', // acquires pieces from the field
  'transport', // moves pieces through the robot (indexer, conveyor, hopper)
  'shooter', // launches pieces
  'placer', // sets pieces at a position/angle (end effector, gripper)
  'climber', // engages a climbable field element
]);
export type PartRole = z.output<typeof PartRoleSchema>;

const size2 = z.tuple([positive, positive]);

/** Visual/collision shape of a part. Mirrors the pack piece/obstacle shapes. */
const PartShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('box'), size: size3 }),
  z.object({ kind: z.literal('cylinder'), radius: positive, length: positive }),
  // A flat or single-bend plate: a panel of `size`, optionally bent about its
  // long axis by `bendAngle` (rad) at `bendRadius` (m). Covers curved Lexan.
  z.object({
    kind: z.literal('plate'),
    size: size3,
    bendAngle: z.number().default(0),
    bendRadius: nonNegative.default(0),
  }),
  // A rectangular plate of `size` [x, y, z] with a rectangular notch cut out of
  // each of the four corners, `cornerCut` [x, y] in meters per corner. This is
  // the belly pan: a chassis floor that spans corner-to-corner of the four
  // swerve modules with the modules passing up through the corner cutouts. The
  // FOOTPRINT (for grid/connectivity) is still the full `size` rectangle, so the
  // pan bridges all four modules; only the rendered mesh carries the holes. The
  // cutouts are DATA here so they are testable without a GPU.
  z.object({
    kind: z.literal('notched-plate'),
    size: size3,
    cornerCut: size2,
  }),
]);
export type PartShape = z.output<typeof PartShapeSchema>;

export const PartDefinitionSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids use lowercase letters, digits, and dashes'),
  name: z.string().min(1),
  role: PartRoleSchema,
  shape: PartShapeSchema,
  mass: positive,
  /** Average current the part draws when active, in amps. Drives power budget. */
  currentDraw: nonNegative.default(0),
  /**
   * Role-specific tuning, validated loosely here and interpreted by the module
   * that implements the role in a later stage. Kept open so new part kinds do
   * not require a schema change.
   */
  props: z.record(z.string(), z.number()).default({}),
  /** True if the part is hollow and can hold other modules inside (hopper). */
  hollow: z.boolean().default(false),
  /** Maximum number of this part allowed on one robot. Omit for no limit. */
  maxCount: z.number().int().positive().optional(),
  /**
   * If true, the player may resize this part per placement (custom parts like
   * hoppers, plates, and tubes). Official-ish parts (swerve, wheels, shooters)
   * stay fixed. Resize bounds are a fraction of the base size.
   */
  resizable: z.boolean().default(false),
});
export type PartDefinition = z.output<typeof PartDefinitionSchema>;

export class CatalogError extends Error {
  override readonly name = 'CatalogError';
}

/** Validates a list of part definitions and indexes them by id. */
export function loadCatalog(parts: unknown): Map<string, PartDefinition> {
  const result = z.array(PartDefinitionSchema).safeParse(parts);
  if (!result.success) {
    throw new CatalogError(`Invalid parts catalog:\n${z.prettifyError(result.error)}`);
  }
  const byId = new Map<string, PartDefinition>();
  for (const part of result.data) {
    if (byId.has(part.id)) throw new CatalogError(`duplicate part id "${part.id}"`);
    byId.set(part.id, part);
  }
  return byId;
}

/**
 * Starter catalog covering common archetypes across recent seasons. Deliberately
 * small and representative, not exhaustive; the format is open so more parts are
 * added over time. Dimensions are approximate and tunable.
 */
export const STARTER_CATALOG: PartDefinition[] = [
  // --- Structure ---
  {
    id: 'frame-rail-2x1',
    name: '2x1 tube (1 m)',
    role: 'structure',
    shape: { kind: 'box', size: [1, 0.0508, 0.0254] },
    mass: 0.6,
    currentDraw: 0,
    props: {},
    hollow: false,
    resizable: true,
  },
  {
    id: 'plate-flat',
    name: 'Flat plate',
    role: 'structure',
    shape: { kind: 'plate', size: [0.3, 0.3, 0.005], bendAngle: 0, bendRadius: 0 },
    mass: 0.4,
    currentDraw: 0,
    props: {},
    hollow: false,
    resizable: true,
  },
  {
    id: 'belly-pan',
    name: 'Belly pan',
    role: 'structure',
    // The chassis floor: a rectangle reaching corner-to-corner of the four
    // swerve modules, with a corner notch at each corner so a module passes up
    // through it. The base size spans a ~0.3 m drivebase; cornerCut ~0.1 m
    // clears one swerve module (a 0.1 m box). Resizable so the pan scales to
    // whatever module spacing the player builds.
    shape: { kind: 'notched-plate', size: [0.33, 0.33, 0.02], cornerCut: [0.1, 0.1] },
    mass: 0.6,
    currentDraw: 0,
    props: {},
    hollow: false,
    resizable: true,
  },
  {
    id: 'plate-bent',
    name: 'Bent Lexan guide',
    role: 'structure',
    shape: { kind: 'plate', size: [0.3, 0.3, 0.004], bendAngle: Math.PI / 2, bendRadius: 0.1 },
    mass: 0.3,
    currentDraw: 0,
    props: {},
    hollow: false,
    resizable: true,
  },
  // --- COTS drivetrain ---
  {
    id: 'swerve-module',
    name: 'Swerve module',
    role: 'drivetrain',
    shape: { kind: 'box', size: [0.1, 0.1, 0.15] },
    mass: 1.2,
    currentDraw: 40,
    // drive gear ratio and wheel radius; interpreted by the drivetrain stage
    props: { gearRatio: 6.75, wheelRadius: 0.05, maxModuleSpeed: 4.5 },
    hollow: false,
    maxCount: 4, // a drivetrain has at most four swerve modules
    resizable: false,
  },
  // --- Functional modules ---
  {
    id: 'roller-intake',
    name: 'Roller intake',
    role: 'intake',
    shape: { kind: 'cylinder', radius: 0.03, length: 0.5 },
    mass: 1.0,
    currentDraw: 30,
    // reach and width of the capture zone; capacity contribution
    props: { reach: 0.25, width: 0.5, intakeRate: 4 },
    hollow: false,
    resizable: false,
  },
  {
    id: 'hopper',
    name: 'Hollow hopper',
    role: 'transport',
    shape: { kind: 'box', size: [0.5, 0.5, 0.4] },
    mass: 1.5,
    currentDraw: 0,
    // capacity in pieces; feed modifiers interpreted by the transport stage.
    //
    // EXTEND is the actuation parameter: an extendable hopper telescopes a
    // horizontal extension OUT past its base footprint, so it can reach pieces
    // or a scoring area beyond the frame (like a deploying intake lip or a
    // sliding tray). `maxExtend` (m) is how far it can telescope; `extend` (m)
    // is the CURRENT commanded amount (0 = stowed, maxExtend = fully out). The
    // base footprint is the hopper's own size; the extended edge reaches
    // `extend` meters past that base edge (see hopperExtendedReach in
    // blueprint.ts). The next round's control-binding layer DRIVES `extend`
    // (hold-to-extend ramps it 0 -> maxExtend, release stows it back to 0); we
    // only store the parameters here and keep the hopper hollow, resizable, and
    // a container. Interior containment still works when the hopper is resized
    // or extended, because contents reflow through the builder's
    // reflowContainedChildren path. Defaults ship fully extended (extend ==
    // maxExtend) so a placed hopper's reach is measurable and the
    // extension-limit rule has something to check without a binding layer.
    props: {
      capacity: 20,
      feedRate: 3,
      agitation: 0,
      shapedFloor: 0,
      extend: 0.2,
      maxExtend: 0.2,
    },
    hollow: true,
    resizable: true,
  },
  // --- Bumpers ---
  {
    id: 'bumpers',
    name: 'Bumpers',
    role: 'structure',
    // Bumpers are AUTO-DERIVED around the frame perimeter, not free-placed. In
    // FRC a robot's bumpers wrap the full frame perimeter at a fixed height, so
    // their position is a function of the chassis footprint rather than a
    // separate thing the player positions. Modeling them as a single placeable
    // part keeps the catalog simple: placing ONE bumpers part on the robot means
    // "this robot is bumpered", and the engine derives the BUMPER PERIMETER from
    // the compiled frame (frame perimeter plus bumper thickness on every side)
    // instead of from where the part sits. `thickness` (m) is the bumper depth
    // added to each side; the shape box is only a palette icon. The part adds
    // mass like any other. See compileBlueprint for the bumper-perimeter math.
    shape: { kind: 'box', size: [0.1, 0.1, 0.12] },
    mass: 6.0,
    currentDraw: 0,
    props: { thickness: 0.0635 },
    hollow: false,
    maxCount: 1,
    resizable: false,
  },
  {
    id: 'indexer',
    name: 'Indexer',
    role: 'transport',
    shape: { kind: 'box', size: [0.3, 0.1, 0.1] },
    mass: 0.8,
    currentDraw: 20,
    // `spinnerRadius` (m) is the tuned size of the center spinning element. The
    // outer box scales with the resizable size override, but the spinner is its
    // own parameter: the indexer's output feed rate is DERIVED from it against
    // the game-piece size and the feeding hopper (see indexerFeedRate in
    // blueprint.ts). `feedRate` stays as the static fallback used when no spinner
    // parameter or piece size is available. capacity/agitation/shapedFloor keep
    // their meaning for the transport stage.
    props: { capacity: 3, feedRate: 5, agitation: 1, shapedFloor: 1, spinnerRadius: 0.06 },
    hollow: false,
    resizable: true,
  },
  {
    id: 'flywheel-shooter',
    name: 'Flywheel shooter',
    role: 'shooter',
    shape: { kind: 'box', size: [0.3, 0.4, 0.2] },
    mass: 2.0,
    currentDraw: 60,
    // launch speed and pitch; the client may tune these per robot
    props: { launchSpeed: 6.4, launchPitch: Math.PI / 3, height: 0.5, fireRate: 8 },
    hollow: false,
    resizable: false,
  },
  {
    id: 'arm-gripper',
    name: 'Arm with gripper',
    role: 'placer',
    shape: { kind: 'box', size: [0.1, 0.1, 0.6] },
    mass: 2.5,
    currentDraw: 40,
    // reach height and placement angle
    props: { reachHeight: 1.2, placeAngle: 0 },
    hollow: false,
    resizable: false,
  },
  {
    id: 'elevator',
    name: 'Elevator',
    // An elevator carries an attached game piece straight up to a set height and
    // releases it there, so it is a pick-and-place end effector like the arm
    // gripper: both SET a piece at a position. Reusing the existing 'placer'
    // role keeps the compile path and release derivation shared, instead of
    // adding a one-off role for a single part. The actuation props below are the
    // parameters a future control-binding layer will drive (hold-to-raise or
    // toggle-to-setpoint): baseHeight is the carriage rest height, reachHeight is
    // the top of travel, travelTime is the seconds to traverse base->reach (its
    // speed), and placeAngle is the piece release orientation. No physical
    // carriage is simulated: the move is a Level-1 timed vertical carry in
    // simulation.ts, not a rigid body.
    role: 'placer',
    shape: { kind: 'box', size: [0.15, 0.15, 1.0] },
    mass: 4.0,
    currentDraw: 45,
    props: { baseHeight: 0.1, reachHeight: 1.6, travelTime: 1.5, placeAngle: 0 },
    hollow: false,
    resizable: true,
  },
  {
    id: 'climber-hook',
    name: 'Climber hook',
    role: 'climber',
    shape: { kind: 'box', size: [0.1, 0.1, 0.5] },
    mass: 2.0,
    currentDraw: 50,
    // how high the hook can reach to grab a rung/cage
    props: { reachHeight: 1.6 },
    hollow: false,
    resizable: false,
  },
];

export function starterCatalog(): Map<string, PartDefinition> {
  return loadCatalog(STARTER_CATALOG);
}
