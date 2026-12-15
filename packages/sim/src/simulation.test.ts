import { beforeAll, describe, expect, it } from 'vitest';
import { SIM_HZ } from './constants';
import {
  createSimulation,
  DEFAULT_ANGULAR_ACCELERATION,
  initPhysics,
  Simulation,
} from './simulation';
import { SeededRandom } from './rng';
import { loadGamePack } from './pack';
import {
  driveToward,
  input,
  rawTestArena,
  TEST_ROBOT_SPEC,
  testArena,
  testRobot,
} from './testing/fixtures';

/** Smallest signed angle equivalent to d, for comparing yaw changes. */
function wrapDelta(d: number): number {
  return Math.atan2(Math.sin(d), Math.cos(d));
}

beforeAll(async () => {
  await initPhysics();
});

/**
 * Scripted robot: drive to the ball with the intake on, drive to a release
 * point in front of the goal, release once, then wait for the score.
 * Returns the simulation after scoring (or after the step budget runs out).
 */
function runScoringScript(sim: Simulation, startDelayTicks = 0): Simulation {
  for (let i = 0; i < startDelayTicks; i++) sim.step();

  let phase: 'collect' | 'approach' | 'release' | 'wait' = 'collect';
  for (let i = 0; i < 20 * SIM_HZ && !sim.finished; i++) {
    const snap = sim.snapshot();
    const robot = snap.robots[0]!;
    if (phase === 'collect') {
      // Stop with the ball inside the intake area (front edge 0.4 m ahead of center).
      const { drive } = driveToward(snap, robot.id, 2.4, 2.5);
      sim.step({
        [robot.id]: input({ drive: { x: Math.max(drive.x, 0.4), y: drive.y }, intake: true }),
      });
      if (sim.snapshot().robots[0]!.storedPieces.length === 1) phase = 'approach';
    } else if (phase === 'approach') {
      const { drive, distance } = driveToward(snap, robot.id, 4.9, 2.5);
      const speed = Math.hypot(robot.velocity.x, robot.velocity.y);
      sim.step({ [robot.id]: input({ drive }) });
      if (distance < 0.05 && speed < 0.1) phase = 'release';
    } else if (phase === 'release') {
      sim.step({ [robot.id]: input({ release: true }) });
      phase = 'wait';
    } else {
      sim.step();
      if (sim.snapshot().score.blue > 0) break;
    }
  }
  return sim;
}

describe('Simulation', () => {
  it('starts in the first period with pieces on the field', async () => {
    const sim = await createSimulation({ pack: testArena(), robots: [testRobot()] });
    const snap = sim.snapshot();
    expect(snap.period).toBe('auto');
    expect(snap.score).toEqual({ red: 0, blue: 0 });
    expect(snap.pieces).toEqual([
      expect.objectContaining({ id: 0, type: 'ball', state: 'field', heldBy: null }),
    ]);
    expect(snap.robots[0]!.pose.z).toBeCloseTo(0.25, 2);
    sim.dispose();
  });

  it('keeps an idle ball resting on the floor under 3D gravity', async () => {
    const sim = await createSimulation({ pack: testArena(), robots: [] });
    for (let i = 0; i < SIM_HZ; i++) sim.step();
    const ball = sim.snapshot().pieces[0]!;
    expect(ball.position!.z).toBeCloseTo(0.075, 2);
    expect(ball.position!.x).toBeCloseTo(3, 2);
    sim.dispose();
  });

  it('respects the acceleration limit', async () => {
    const sim = await createSimulation({ pack: testArena(), robots: [testRobot()] });
    sim.step({ 'blue-1': input({ drive: { x: 1, y: 0 } }) });
    const speed = sim.snapshot().robots[0]!.velocity.x;
    expect(speed).toBeGreaterThan(0);
    // Rapier stores velocities as 32-bit floats, so allow a tiny rounding margin.
    expect(speed).toBeLessThanOrEqual(TEST_ROBOT_SPEC.maxAcceleration / SIM_HZ + 1e-5);
    sim.dispose();
  });

  it('ramps the turn rate up and down instead of snapping', async () => {
    const spec = { ...TEST_ROBOT_SPEC, maxTurnRate: 6, maxAngularAcceleration: 12 };
    const sim = await createSimulation({ pack: testArena(), robots: [testRobot({ spec })] });

    // One step of full turn command: angular velocity should rise by about the
    // angular-acceleration step, not jump straight to maxTurnRate.
    sim.step({ 'blue-1': input({ rotate: 1 }) });
    const afterOne = sim.snapshot().robots[0]!;
    const perStep = spec.maxAngularAcceleration / SIM_HZ;
    // The snapshot exposes yaw, not angular velocity, so check the yaw change
    // over the first step is tiny (ramping), far below a full-rate step.
    expect(Math.abs(afterOne.pose.yaw)).toBeLessThan((perStep / SIM_HZ) * 2 + 1e-6);
    expect(Math.abs(afterOne.pose.yaw)).toBeLessThan(spec.maxTurnRate / SIM_HZ);

    // Held long enough, it reaches the full turn rate: yaw advances by about
    // maxTurnRate per second once ramped up.
    for (let i = 0; i < SIM_HZ; i++) sim.step({ 'blue-1': input({ rotate: 1 }) });
    const y1 = sim.snapshot().robots[0]!.pose.yaw;
    for (let i = 0; i < 10; i++) sim.step({ 'blue-1': input({ rotate: 1 }) });
    const y2 = sim.snapshot().robots[0]!.pose.yaw;
    const ratePerStep = wrapDelta(y2 - y1) / 10;
    expect(ratePerStep).toBeCloseTo(spec.maxTurnRate / SIM_HZ, 2);
    sim.dispose();
  });

  it('defaults angular acceleration when a spec omits it', () => {
    expect(DEFAULT_ANGULAR_ACCELERATION).toBeGreaterThan(0);
  });

  it('scores autonomous points for a scripted robot', async () => {
    const sim = runScoringScript(
      await createSimulation({ pack: testArena(), robots: [testRobot()] }),
    );
    const snap = sim.snapshot();
    expect(snap.score).toEqual({ red: 0, blue: 4 });
    expect(snap.pieces[0]!.state).toBe('scored');
    expect(snap.time).toBeLessThan(15);
    expect(sim.getEvents().map((e) => e.type)).toEqual([
      'periodStarted',
      'pieceAcquired',
      'pieceReleased',
      'pieceScored',
    ]);
    sim.dispose();
  });

  it('acquires a field piece only when the intake rate is nonzero', async () => {
    // Drives the robot onto the ball with intake held for a few seconds, then
    // reports whether anything was picked up.
    async function collect(spec: typeof TEST_ROBOT_SPEC) {
      const sim = await createSimulation({ pack: testArena(), robots: [testRobot({ spec })] });
      for (let i = 0; i < 3 * SIM_HZ; i++) {
        const snap = sim.snapshot();
        const robot = snap.robots[0]!;
        const { drive } = driveToward(snap, robot.id, 2.4, 2.5);
        sim.step({
          [robot.id]: input({ drive: { x: Math.max(drive.x, 0.4), y: drive.y }, intake: true }),
        });
        if (sim.snapshot().robots[0]!.storedPieces.length > 0) break;
      }
      const stored = sim.snapshot().robots[0]!.storedPieces.length;
      const acquired = sim.getEvents().some((e) => e.type === 'pieceAcquired');
      sim.dispose();
      return { stored, acquired };
    }

    const withIntake = await collect({ ...TEST_ROBOT_SPEC, intake: { ...TEST_ROBOT_SPEC.intake } });
    expect(withIntake.stored).toBe(1);
    expect(withIntake.acquired).toBe(true);

    const noIntake = await collect({
      ...TEST_ROBOT_SPEC,
      intake: { ...TEST_ROBOT_SPEC.intake, rate: 0 },
    });
    expect(noIntake.stored).toBe(0);
    expect(noIntake.acquired).toBe(false);
  });

  it('scores teleop points after autonomous ends', async () => {
    const pack = testArena();
    const sim = runScoringScript(
      await createSimulation({ pack, robots: [testRobot()] }),
      15 * SIM_HZ,
    );
    expect(sim.snapshot().period).toBe('teleop');
    expect(sim.snapshot().score).toEqual({ red: 0, blue: 2 });
    sim.dispose();
  });

  it('replays identically from the same seed and inputs', async () => {
    const runs = await Promise.all(
      [1, 2].map(async () => {
        const sim = runScoringScript(
          await createSimulation({ pack: testArena(), robots: [testRobot()], seed: 42 }),
        );
        for (let i = 0; i < SIM_HZ; i++) sim.step();
        const result = JSON.stringify({
          snap: sim.snapshot(),
          events: sim.getEvents(),
          r: sim.random.next(),
        });
        sim.dispose();
        return result;
      }),
    );
    expect(runs[0]).toBe(runs[1]);
  });

  it('ends the match after the last period', async () => {
    const sim = await createSimulation({ pack: testArena(), robots: [] });
    for (let i = 0; i < 150 * SIM_HZ + 10; i++) sim.step();
    expect(sim.finished).toBe(true);
    expect(sim.snapshot().period).toBeNull();
    expect(sim.getEvents().at(-1)).toEqual({ tick: 150 * SIM_HZ, type: 'matchEnded' });
    sim.dispose();
  });

  it('rejects robots that break the pack rules', async () => {
    const oversized = testRobot({
      spec: { ...TEST_ROBOT_SPEC, frame: { length: 1.5, width: 1, height: 0.5 } },
    });
    await expect(createSimulation({ pack: testArena(), robots: [oversized] })).rejects.toThrow(
      /breaks robot rules: maxFramePerimeter/,
    );
  });

  it('rejects duplicate robot ids', async () => {
    await expect(
      createSimulation({ pack: testArena(), robots: [testRobot(), testRobot()] }),
    ).rejects.toThrow(/duplicate robot id/);
  });

  it('leaves elevatorHeight null for a robot without an elevator', async () => {
    const sim = await createSimulation({ pack: testArena(), robots: [testRobot()] });
    expect(sim.snapshot().robots[0]!.elevatorHeight).toBeNull();
    sim.step();
    expect(sim.snapshot().robots[0]!.elevatorHeight).toBeNull();
    sim.dispose();
  });

  it('runs a timed elevator move that reaches the setpoint after travelTime, not before', async () => {
    const baseHeight = 0.1;
    const reachHeight = 1.0;
    const travelTime = 1; // seconds base->reach
    const spec = {
      ...TEST_ROBOT_SPEC,
      intake: { ...TEST_ROBOT_SPEC.intake },
      elevator: { baseHeight, reachHeight, travelTime },
    };
    const sim = await createSimulation({ pack: testArena(), robots: [testRobot({ spec })] });

    // Rests at the base height before any command.
    expect(sim.snapshot().robots[0]!.elevatorHeight).toBeCloseTo(baseHeight, 5);

    const raise = input({ elevator: { target: reachHeight } });
    const ticks = travelTime * SIM_HZ;

    // Halfway through the travel it is roughly halfway up and NOT at the top.
    for (let i = 0; i < Math.floor(ticks / 2); i++) sim.step({ 'blue-1': raise });
    const midway = sim.snapshot().robots[0]!.elevatorHeight!;
    expect(midway).toBeGreaterThan(baseHeight + 0.05);
    expect(midway).toBeLessThan(reachHeight - 0.05);

    // One tick before the full travel time it has still not arrived.
    for (let i = Math.floor(ticks / 2); i < ticks - 1; i++) sim.step({ 'blue-1': raise });
    expect(sim.snapshot().robots[0]!.elevatorHeight!).toBeLessThan(reachHeight - 1e-6);

    // After exactly travelTime seconds it has reached the setpoint.
    sim.step({ 'blue-1': raise });
    expect(sim.snapshot().robots[0]!.elevatorHeight!).toBeCloseTo(reachHeight, 5);

    // Holding at the setpoint keeps it there (no overshoot).
    for (let i = 0; i < SIM_HZ; i++) sim.step({ 'blue-1': raise });
    expect(sim.snapshot().robots[0]!.elevatorHeight!).toBeCloseTo(reachHeight, 5);

    sim.dispose();
  });

  it('releases a carried piece at the reached elevator height', async () => {
    const baseHeight = 0.1;
    const reachHeight = 1.0;
    const travelTime = 1;
    const spec = {
      ...TEST_ROBOT_SPEC,
      intake: { ...TEST_ROBOT_SPEC.intake },
      elevator: { baseHeight, reachHeight, travelTime },
    };
    // Preload a piece so the robot carries one up without having to intake first.
    // The base test arena has no preload rule, so enable one for this pack.
    const raw = rawTestArena();
    raw.preload = { type: 'ball', maxPerRobot: 1 };
    const pack = loadGamePack(raw);
    const sim = await createSimulation({
      pack,
      robots: [testRobot({ spec, preload: 1 })],
    });

    const snap0 = sim.snapshot();
    expect(snap0.robots[0]!.storedPieces.length).toBe(1);
    const pieceId = snap0.robots[0]!.storedPieces[0]!;
    expect(snap0.pieces[pieceId]!.state).toBe('stored');

    const floor = snap0.robots[0]!.pose.z - spec.frame.height / 2;

    // Raise the carriage all the way to the top.
    const raise = input({ elevator: { target: reachHeight } });
    for (let i = 0; i < travelTime * SIM_HZ; i++) sim.step({ 'blue-1': raise });
    const reached = sim.snapshot().robots[0]!.elevatorHeight!;
    expect(reached).toBeCloseTo(reachHeight, 5);

    // Release: the stored piece becomes a field piece at the reached height.
    sim.step({ 'blue-1': input({ elevator: { target: reachHeight }, release: true }) });
    const afterRelease = sim.snapshot();
    expect(afterRelease.robots[0]!.storedPieces.length).toBe(0);
    const piece = afterRelease.pieces[pieceId]!;
    expect(piece.state).toBe('field');
    // The piece leaves from the carriage height above the frame floor. Check it
    // the tick it is created, before gravity pulls it down appreciably.
    expect(piece.position!.z).toBeCloseTo(floor + reached, 2);

    expect(sim.getEvents().some((e) => e.type === 'pieceReleased')).toBe(true);
    sim.dispose();
  });
});

describe('SeededRandom', () => {
  it('produces the same sequence for the same seed', () => {
    const a = new SeededRandom(7);
    const b = new SeededRandom(7);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(
      Array.from({ length: 5 }, () => b.next()),
    );
  });

  it('stays in range', () => {
    const rng = new SeededRandom(1);
    for (let i = 0; i < 1000; i++) {
      const n = rng.int(2, 5);
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(5);
    }
  });
});
