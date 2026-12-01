import { beforeAll, describe, expect, it } from 'vitest';
import { CatalogError, loadCatalog, starterCatalog, STARTER_CATALOG } from './catalog';
import { BlueprintError, CELL_SIZE, compileBlueprint, loadBlueprint } from './blueprint';
import { checkRobotRules, type RobotSpec } from './robot';
import { createSimulation, initPhysics, type RobotEntry } from './simulation';
import { testArena } from './testing/fixtures';

beforeAll(async () => {
  await initPhysics();
});

/** A minimal legal robot: a swerve module plus the parts a game needs. */
function sampleBlueprint() {
  return {
    formatVersion: 1 as const,
    name: 'Sample',
    placements: [
      { partId: 'swerve-module', cell: [0, 0, 0] },
      { partId: 'swerve-module', cell: [20, 0, 0] },
      { partId: 'swerve-module', cell: [0, 20, 0] },
      { partId: 'swerve-module', cell: [20, 20, 0] },
      { partId: 'roller-intake', cell: [0, 0, 0] },
      { partId: 'hopper', cell: [5, 5, 1] },
      { partId: 'flywheel-shooter', cell: [5, 5, 10] },
    ],
    groups: [],
  };
}

describe('parts catalog', () => {
  it('loads the starter catalog with unique ids', () => {
    const catalog = starterCatalog();
    expect(catalog.size).toBe(STARTER_CATALOG.length);
    expect(catalog.has('swerve-module')).toBe(true);
    expect(catalog.get('hopper')!.hollow).toBe(true);
  });

  it('rejects duplicate part ids', () => {
    const dup = [STARTER_CATALOG[0], STARTER_CATALOG[0]];
    expect(() => loadCatalog(dup)).toThrow(CatalogError);
  });

  it('rejects a malformed part', () => {
    expect(() => loadCatalog([{ id: 'Bad Id', name: '', role: 'nope' }])).toThrow(CatalogError);
  });

  it('defaults a flat plate to no bend', () => {
    const plate = starterCatalog().get('plate-flat')!;
    expect(plate.shape.kind).toBe('plate');
    if (plate.shape.kind === 'plate') expect(plate.shape.bendAngle).toBe(0);
  });
});

describe('compileBlueprint', () => {
  it('compiles a blueprint into a usable RobotSpec', () => {
    const { spec, totalCurrent, roles } = compileBlueprint(loadBlueprint(sampleBlueprint()));
    expect(roles.has('drivetrain')).toBe(true);
    expect(roles.has('shooter')).toBe(true);
    expect(spec.mass).toBeGreaterThan(0);
    expect(spec.maxSpeed).toBeGreaterThan(0);
    expect(spec.intake.capacity).toBeGreaterThanOrEqual(20); // the hopper
    expect(spec.release.speed).toBeCloseTo(6.4, 1); // from the flywheel shooter
    expect(totalCurrent).toBeGreaterThan(0);
  });

  it('derives the frame from the parts bounding box', () => {
    const { spec } = compileBlueprint(loadBlueprint(sampleBlueprint()));
    // Modules span 20 cells in x and y.
    expect(spec.frame.length).toBeGreaterThan(20 * CELL_SIZE * 0.9);
    expect(spec.frame.width).toBeGreaterThan(20 * CELL_SIZE * 0.9);
  });

  it('requires a drivetrain', () => {
    const noDrive = {
      formatVersion: 1 as const,
      name: 'No drive',
      placements: [{ partId: 'roller-intake', cell: [0, 0, 0] }],
      groups: [],
    };
    expect(() => compileBlueprint(loadBlueprint(noDrive))).toThrow(/needs at least one drivetrain/);
  });

  it('rejects an unknown part', () => {
    const bad = {
      formatVersion: 1 as const,
      name: 'Bad',
      placements: [{ partId: 'does-not-exist', cell: [0, 0, 0] }],
      groups: [],
    };
    expect(() => compileBlueprint(loadBlueprint(bad))).toThrow(BlueprintError);
  });

  it('produces a spec a simulation accepts and can drive', async () => {
    const { spec } = compileBlueprint(loadBlueprint(sampleBlueprint()));
    // Shrink the frame so it fits the small test arena's rules.
    const fitted: RobotSpec = {
      ...spec,
      frame: { length: 0.7, width: 0.7, height: 0.5 },
      mass: 40,
    };
    const pack = testArena();
    expect(checkRobotRules(fitted, pack.robotRules)).toEqual([]);
    const robot: RobotEntry = {
      id: 'b1',
      alliance: 'blue',
      spec: fitted,
      start: { x: 1, y: 2.5, yaw: 0 },
    };
    const sim = await createSimulation({ pack, robots: [robot] });
    sim.step({ b1: { drive: { x: 1, y: 0 }, rotate: 0, intake: false, release: false } });
    expect(sim.snapshot().robots[0]!.velocity.x).toBeGreaterThan(0);
    sim.dispose();
  });
});
