import { compileBlueprint, type CompileOptions, type RobotBlueprint } from './blueprint';
import { starterCatalog, type PartDefinition } from './catalog';

/**
 * Robot stats shown on the builder's bars (Milestone 4). Derived from the
 * blueprint's parts and role groups, matching the reference UI: speed,
 * acceleration, push, fire rate, intake rate, capacity, shoot-on-move.
 *
 * These are gameplay numbers, not engineering truth; magnitudes are tunable.
 */

export interface RobotStats {
  /** Top drive speed, m/s. */
  speed: number;
  /** Drive acceleration, m/s^2. */
  acceleration: number;
  /** Pushing force budget, newtons. */
  push: number;
  /** Pieces launched per second by the best shooter, or 0. */
  fireRate: number;
  /** Pieces acquired per second by the intake, or 0. */
  intakeRate: number;
  /**
   * Pieces per second the best transport part (indexer) feeds through. For a
   * parametric indexer this is the DERIVED rate from its spinner size, the
   * game-piece size, and the feeding hopper (see indexerFeedRate), not the
   * static prop.
   */
  feedRate: number;
  /** Pieces the robot can hold. */
  capacity: number;
  /** 0..1: how well it can score while moving (shooter + stable base). */
  shootOnMove: number;
  /** Total mass, kg, and peak current, A: used for limits and the bars. */
  mass: number;
  current: number;
  /** Which roles the robot has, for the module chips. */
  roles: string[];
}

/** Rough full-scale values so the UI can draw each bar as a fraction. */
export const STAT_MAX: Record<keyof Omit<RobotStats, 'roles'>, number> = {
  speed: 5.5,
  acceleration: 30,
  push: 700,
  fireRate: 10,
  intakeRate: 8,
  feedRate: 8,
  capacity: 30,
  shootOnMove: 1,
  mass: 56,
  current: 400,
};

export function computeStats(
  blueprint: RobotBlueprint,
  catalog: Map<string, PartDefinition> = starterCatalog(),
  options: CompileOptions = {},
): RobotStats {
  const { spec, totalCurrent, roles, feedRate } = compileBlueprint(blueprint, catalog, options);

  // Walk the parts once more for role-specific rates.
  let fireRate = 0;
  let intakeRate = 0;
  let driveModules = 0;
  let shooterStable = 0;
  for (const placement of blueprint.placements) {
    const part = catalog.get(placement.partId);
    if (!part) continue;
    if (part.role === 'drivetrain') driveModules += 1;
    if (part.role === 'shooter') {
      fireRate = Math.max(fireRate, part.props.fireRate ?? 4);
      shooterStable = 1;
    }
    if (part.role === 'intake') intakeRate = Math.max(intakeRate, part.props.intakeRate ?? 3);
  }

  // More drive modules push harder; a heavier robot pushes harder too.
  const push = driveModules * 120 + spec.mass * 2;
  // Shoot-on-move improves with a shooter present and a lower center of mass
  // (approximated by a shorter robot). Range 0..1.
  const shootOnMove = shooterStable ? Math.max(0, Math.min(1, 1 - spec.frame.height / 1.2)) : 0;

  return {
    speed: spec.maxSpeed,
    acceleration: spec.maxAcceleration,
    push,
    fireRate,
    intakeRate,
    feedRate,
    capacity: spec.intake.capacity,
    shootOnMove,
    mass: spec.mass,
    current: totalCurrent,
    roles: [...roles],
  };
}
