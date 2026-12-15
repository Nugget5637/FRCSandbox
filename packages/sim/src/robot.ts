import { z } from 'zod';
import type { GamePack } from './pack';

/**
 * Robot specification used until the bot creator (Milestone 4) compiles
 * blueprints. It describes capabilities and costs, not internal parts.
 * All values are SI units; angles are radians.
 */
const positive = z.number().positive();
const nonNegativeNumber = z.number().nonnegative();

export const RobotSpecSchema = z.object({
  frame: z.object({ length: positive, width: positive, height: positive }),
  /**
   * Perimeter of the robot including its bumpers, in meters: the frame
   * perimeter grown by the bumper thickness on every side. Equal to the frame
   * perimeter when the robot has no bumpers. The extension-limit rule measures a
   * mechanism's reach PAST this perimeter. Optional so hand-written specs that
   * predate bumpers still load; checkRobotRules falls back to the frame
   * perimeter when it is absent.
   */
  bumperPerimeter: positive.optional(),
  /**
   * Farthest a mechanism extends horizontally past the frame, in meters (an
   * extendable hopper's telescope, a placer reaching out at an angle). Checked
   * against the pack's extension limit measured past the bumper perimeter.
   * Optional and defaults to 0 (no extension) for specs that omit it.
   */
  maxExtension: nonNegativeNumber.optional(),
  mass: positive,
  maxSpeed: positive,
  maxAcceleration: positive,
  maxTurnRate: positive,
  /**
   * How quickly the turn rate ramps up and down (rad/s^2). Like
   * maxAcceleration but for rotation, so turning eases in and out instead of
   * snapping. Omit for a sensible default (DEFAULT_ANGULAR_ACCELERATION).
   */
  maxAngularAcceleration: positive.optional(),
  intake: z.object({
    /** How far in front of the frame the intake captures pieces. */
    reach: positive,
    /** Width of the capture area, centered on the robot. */
    width: positive,
    capacity: z.number().int().positive(),
    /**
     * Pieces acquired per second by the intake. A rate of 0 means the robot has
     * no working intake part, so it cannot acquire pieces from the field (it may
     * still carry preloaded pieces). Defaults to 0.
     */
    rate: z.number().nonnegative().default(0),
  }),
  release: z.object({
    height: positive,
    speed: z.number().nonnegative(),
    /** Launch angle above horizontal. */
    pitch: z.number(),
  }),
  /**
   * Optional pick-and-place elevator. When present, the robot can carry an
   * attached piece straight up to a setpoint between baseHeight and reachHeight
   * over travelTime seconds, then release it at the reached height. This is a
   * Level-1 TIMED vertical move in the simulation (no physical carriage body).
   * The next round's control-binding layer drives the elevator through the
   * optional RobotInput.elevator field (hold-to-raise or toggle-to-setpoint);
   * these are the actuation parameters it reads. Built conditionally and never
   * assigned undefined (exactOptionalPropertyTypes).
   */
  elevator: z
    .object({
      /** Carriage rest height above the frame floor, in meters. */
      baseHeight: nonNegativeNumber,
      /** Top of travel above the frame floor, in meters. */
      reachHeight: positive,
      /** Seconds to traverse base->reach (the carriage speed). */
      travelTime: positive,
    })
    .optional(),
});

export type RobotSpec = z.output<typeof RobotSpecSchema>;

/** One tick of control input for a robot. Drive is field-relative. */
export interface RobotInput {
  /** Desired direction and speed, each axis in [-1, 1]. Clamped to the unit circle. */
  drive: { x: number; y: number };
  /** Turn rate command in [-1, 1]. Positive turns counterclockwise. */
  rotate: number;
  /** While true, captures pieces that reach the intake area. */
  intake: boolean;
  /** A release happens once each time this changes from false to true. */
  release: boolean;
  /**
   * Optional elevator command, read only when the spec has an elevator. It is a
   * target height (meters above the frame floor) the carriage moves toward over
   * the elevator's travelTime. Omit (or leave it off IDLE_INPUT) to hold the
   * carriage where it is. The next round's binding layer maps hold/toggle onto
   * this: a hold-to-raise key can ramp the target up each tick, a toggle key can
   * snap it to a saved setpoint. Kept optional so IDLE_INPUT stays valid for
   * robots without an elevator (exactOptionalPropertyTypes: never undefined).
   */
  elevator?: { target: number };
}

export const IDLE_INPUT: RobotInput = Object.freeze({
  drive: Object.freeze({ x: 0, y: 0 }),
  rotate: 0,
  intake: false,
  release: false,
});

export interface RuleViolation {
  rule: 'maxFramePerimeter' | 'maxHeight' | 'maxMass' | 'maxExtension';
  limit: number;
  actual: number;
}

/** Checks a robot against a pack's robot rules. Returns an empty list if legal. */
export function checkRobotRules(spec: RobotSpec, rules: GamePack['robotRules']): RuleViolation[] {
  const violations: RuleViolation[] = [];
  const perimeter = 2 * (spec.frame.length + spec.frame.width);
  if (perimeter > rules.maxFramePerimeter) {
    violations.push({
      rule: 'maxFramePerimeter',
      limit: rules.maxFramePerimeter,
      actual: perimeter,
    });
  }
  if (spec.frame.height > rules.maxHeight) {
    violations.push({ rule: 'maxHeight', limit: rules.maxHeight, actual: spec.frame.height });
  }
  if (spec.mass > rules.maxMass) {
    violations.push({ rule: 'maxMass', limit: rules.maxMass, actual: spec.mass });
  }
  // Extension limit: rules.maxExtension is the farthest a mechanism may reach
  // PAST the ROBOT (bumper) perimeter. A pack always declares it (the schema
  // requires it); it is compared against the spec's measured extension, which
  // defaults to 0 when the spec omits it (no extendable mechanism).
  const extension = spec.maxExtension ?? 0;
  if (extension > rules.maxExtension) {
    violations.push({ rule: 'maxExtension', limit: rules.maxExtension, actual: extension });
  }
  return violations;
}
