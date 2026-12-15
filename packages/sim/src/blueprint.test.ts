import { beforeAll, describe, expect, it } from 'vitest';
import { CatalogError, loadCatalog, starterCatalog, STARTER_CATALOG } from './catalog';
import {
  BlueprintError,
  CELL_SIZE,
  compileBlueprint,
  loadBlueprint,
  validateBlueprint,
} from './blueprint';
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

  it('ignores parts not connected to the drivetrain', () => {
    const connected = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Connected',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'roller-intake', cell: [0, 2, 0] }, // adjacent to the module
        ],
        groups: [],
      }),
    );
    const floating = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Floating',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'roller-intake', cell: [30, 30, 0] }, // far away, disconnected
        ],
        groups: [],
      }),
    );
    expect(connected.roles.has('intake')).toBe(true);
    expect(floating.roles.has('intake')).toBe(false); // floating intake ignored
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

  it('reports problems: no drivetrain, too many modules, floating parts', () => {
    const cat = starterCatalog();
    const noDrive = loadBlueprint({
      formatVersion: 1,
      name: 'x',
      placements: [{ partId: 'roller-intake', cell: [0, 0, 0] }],
      groups: [],
    });
    expect(validateBlueprint(noDrive, cat).some((p) => /drivetrain/.test(p.message))).toBe(true);

    const fiveModules = loadBlueprint({
      formatVersion: 1,
      name: 'x',
      placements: [0, 3, 6, 9, 12].map((x) => ({ partId: 'swerve-module', cell: [x, 0, 0] })),
      groups: [],
    });
    expect(validateBlueprint(fiveModules, cat).some((p) => /Too many/.test(p.message))).toBe(true);

    const floating = loadBlueprint({
      formatVersion: 1,
      name: 'x',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'roller-intake', cell: [30, 30, 0] },
      ],
      groups: [],
    });
    expect(validateBlueprint(floating, cat).some((p) => p.severity === 'warning')).toBe(true);
  });

  it('scales a resized hopper mass and capacity by its volume', () => {
    const base = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Base',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0] },
        ],
        groups: [],
      }),
    );
    // Double each dimension: 8x the volume, so ~8x the mass and capacity.
    const big = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Big',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0], size: [1.0, 1.0, 0.8] },
        ],
        groups: [],
      }),
    );
    expect(big.spec.mass).toBeGreaterThan(base.spec.mass);
    expect(big.spec.intake.capacity).toBeGreaterThan(base.spec.intake.capacity);
    // Base hopper capacity is 20; 8x volume rounds to ~160.
    expect(big.spec.intake.capacity).toBeCloseTo(160, -1);
  });

  it('ignores a size override on a non-resizable part', () => {
    const plain = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Plain',
        placements: [{ partId: 'swerve-module', cell: [0, 0, 0] }],
        groups: [],
      }),
    );
    // The swerve module is not resizable, so a size override must not change mass.
    const sized = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Sized',
        placements: [{ partId: 'swerve-module', cell: [0, 0, 0], size: [1, 1, 1] }],
        groups: [],
      }),
    );
    expect(sized.spec.mass).toBeCloseTo(plain.spec.mass, 6);
  });

  it('round-trips a placement size override through loadBlueprint', () => {
    const bp = loadBlueprint({
      formatVersion: 1,
      name: 'RoundTrip',
      placements: [{ partId: 'hopper', cell: [0, 0, 0], size: [0.6, 0.4, 0.3] }],
      groups: [],
    });
    expect(bp.placements[0]!.size).toEqual([0.6, 0.4, 0.3]);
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
