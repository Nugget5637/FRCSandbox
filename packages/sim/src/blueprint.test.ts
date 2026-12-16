import { beforeAll, describe, expect, it } from 'vitest';
import { CatalogError, loadCatalog, starterCatalog, STARTER_CATALOG } from './catalog';
import {
  BlueprintError,
  BUMPER_MASS,
  CELL_SIZE,
  DEFAULT_BUMPER_RULES,
  DEFAULT_MAX_EXTENSION,
  canContain,
  compileBlueprint,
  connectedPlacementIndices,
  coveredIntervals,
  frameRect,
  hopperExtendedReach,
  hopperInterior,
  indexerFeedRate,
  isIllegalInteriorChild,
  loadBlueprint,
  optimalSpinnerRadius,
  partOverlapsBumperRing,
  pieceDiameter,
  placementWorldBox,
  resolveBumperRules,
  smallestPieceDiameter,
  validateBlueprint,
  validateBumperGaps,
  type GapSegment,
  type RobotBlueprint,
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

  it('no longer ships a placeable bumpers part', () => {
    // Bumpers are now a per-robot TOGGLE (RobotBlueprint.bumper), not a catalog
    // part, so the catalog must not expose one.
    const catalog = starterCatalog();
    expect(catalog.get('bumpers')).toBeUndefined();
  });

  it('ships an extendable hopper', () => {
    const hopper = starterCatalog().get('hopper')!;
    expect(hopper.props.maxExtend).toBeGreaterThan(0);
    expect(hopper.props.extend).toBeGreaterThanOrEqual(0);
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

  it('sets intake.rate to 0 without an intake part and > 0 with a roller-intake', () => {
    const noIntake = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'No intake',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'swerve-module', cell: [20, 0, 0] },
        ],
        groups: [],
      }),
    );
    expect(noIntake.roles.has('intake')).toBe(false);
    expect(noIntake.spec.intake.rate).toBe(0);

    const withIntake = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'With intake',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'roller-intake', cell: [0, 2, 0] }, // adjacent to the module
        ],
        groups: [],
      }),
    );
    expect(withIntake.roles.has('intake')).toBe(true);
    expect(withIntake.spec.intake.rate).toBeGreaterThan(0);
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

  it('scales the compiled footprint and mass of a resized part by its size override', () => {
    // plate-flat, plate-bent, frame-rail-2x1, and the (newly resizable) indexer
    // must each grow the robot's frame and its mass when given a size override.
    for (const partId of ['plate-flat', 'plate-bent', 'frame-rail-2x1', 'indexer'] as const) {
      // A swerve module anchors the drivetrain; the resized part sits on it so it
      // is connected (and therefore counted toward the frame and mass).
      const compileWith = (size?: [number, number, number]) =>
        compileBlueprint(
          loadBlueprint({
            formatVersion: 1,
            name: partId,
            placements: [
              { partId: 'swerve-module', cell: [0, 0, 0] },
              size ? { partId, cell: [0, 0, 0], size } : { partId, cell: [0, 0, 0] },
            ],
            groups: [],
          }),
        );

      const base = compileWith();
      const big = compileWith([0.9, 0.9, 0.9]);
      // The override enlarges the frame bounding box on at least one axis and
      // raises the robot mass (volume-scaled) above the base placement.
      const baseVolume = base.spec.frame.length * base.spec.frame.width * base.spec.frame.height;
      const bigVolume = big.spec.frame.length * big.spec.frame.width * big.spec.frame.height;
      expect(bigVolume).toBeGreaterThan(baseVolume);
      expect(big.spec.mass).toBeGreaterThan(base.spec.mass);
    }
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

  it('populates spec.elevator from an elevator part, and omits it otherwise', () => {
    const elevator = starterCatalog().get('elevator')!;
    const withElevator = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Elevator bot',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'elevator', cell: [0, 2, 0] }, // adjacent to the module
        ],
        groups: [],
      }),
    );
    expect(withElevator.roles.has('placer')).toBe(true);
    expect(withElevator.spec.elevator).toEqual({
      baseHeight: elevator.props.baseHeight,
      reachHeight: elevator.props.reachHeight,
      travelTime: elevator.props.travelTime,
    });

    // No elevator part: the optional block is absent, not undefined-assigned.
    const noElevator = compileBlueprint(loadBlueprint(sampleBlueprint()));
    expect(noElevator.spec.elevator).toBeUndefined();
    expect('elevator' in noElevator.spec).toBe(false);
  });
});

describe('hopper containment', () => {
  const cat = starterCatalog();
  const hopper = cat.get('hopper')!;
  const indexer = cat.get('indexer')!;
  const swerve = cat.get('swerve-module')!;
  const shooter = cat.get('flywheel-shooter')!;

  it('accepts a contained indexer that fits the hopper interior', () => {
    // The base hopper (0.5x0.5x0.4) has a sizeable interior; an indexer fits.
    const interior = hopperInterior(hopper);
    expect(interior.max[0]).toBeGreaterThanOrEqual(0);
    expect(canContain(hopper, undefined, indexer, [0, 0, 0])).toBe(true);
  });

  it('accepts a roller intake inside a DEFAULT hopper', () => {
    // A roller intake (cylinder radius 0.03, length 0.5) visibly fits a default
    // 0.5 m hopper by resting diagonally across the interior floor. The fit math
    // compares real meters, so the long-but-thin cylinder is no longer rejected
    // by axis-aligned cell rounding. Dropped at a sensible interior floor cell.
    const roller = cat.get('roller-intake')!;
    expect(canContain(hopper, undefined, roller, [0, 0, 0])).toBe(true);
  });

  it('still rejects a genuinely oversize part from a default hopper', () => {
    // A plate resized larger than the interior on both horizontal axes cannot
    // rest diagonally either, so it is still rejected (meters fit fails).
    const plate = cat.get('plate-flat')!;
    expect(canContain(hopper, undefined, plate, [0, 0, 0], [0.6, 0.6, 0.1])).toBe(false);
    // A part taller than the interior height is rejected regardless of footprint.
    expect(canContain(hopper, undefined, plate, [0, 0, 0], [0.1, 0.1, 0.6])).toBe(false);
    // A wide-AND-moderately-long plate (0.58 x 0.40) keeps its larger extent under
    // the interior diagonal (hypot(0.42,0.42) ~ 0.594) and its smaller extent under
    // the interior side, so the diagonal bound alone would wrongly admit it. Its
    // footprint area (0.232 m^2) exceeds the interior floor area (0.42^2 ~ 0.176
    // m^2), so no rotated placement can clear all four corners and it is rejected.
    expect(canContain(hopper, undefined, plate, [0, 0, 0], [0.58, 0.4, 0.1])).toBe(false);
    // An origin cell dropped far outside the interior floor is still rejected.
    expect(canContain(hopper, undefined, indexer, [100, 0, 0])).toBe(false);
  });

  it('rejects an oversize child and illegal interior parts', () => {
    // Way outside the interior bounds.
    expect(canContain(hopper, undefined, indexer, [100, 0, 0])).toBe(false);
    // Drivetrain, shooter, and another hopper may never be contained.
    expect(canContain(hopper, undefined, swerve, [0, 0, 0])).toBe(false);
    expect(canContain(hopper, undefined, shooter, [0, 0, 0])).toBe(false);
    expect(canContain(hopper, undefined, hopper, [0, 0, 0])).toBe(false);
    // A non-hollow parent can never contain anything.
    expect(canContain(indexer, undefined, indexer, [0, 0, 0])).toBe(false);
  });

  it('counts a contained part connected via its parent, not floating or overlapping', () => {
    const bp = loadBlueprint({
      formatVersion: 1,
      name: 'Contained',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] }, // adjacent to the module -> connected
        { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 }, // inside the hopper
      ],
      groups: [],
    });
    const connected = connectedPlacementIndices(bp, cat);
    expect(connected.has(1)).toBe(true); // hopper connected to the module
    expect(connected.has(2)).toBe(true); // indexer connected via its hopper
    // The contained indexer must not be flagged as floating.
    const problems = validateBlueprint(bp, cat);
    expect(problems.some((p) => /not attached/.test(p.message))).toBe(false);
    expect(problems.some((p) => p.severity === 'error')).toBe(false);
  });

  it('reports an error for an oversize or illegal contained part', () => {
    const tooBig = loadBlueprint({
      formatVersion: 1,
      name: 'TooBig',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] },
        { partId: 'indexer', cell: [50, 0, 0], parentIndex: 1 },
      ],
      groups: [],
    });
    expect(validateBlueprint(tooBig, cat).some((p) => /does not fit/.test(p.message))).toBe(true);

    const illegal = loadBlueprint({
      formatVersion: 1,
      name: 'Illegal',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] },
        { partId: 'flywheel-shooter', cell: [0, 0, 0], parentIndex: 1 },
      ],
      groups: [],
    });
    // An illegal-by-role child reports a policy violation, not a sizing one.
    const illegalProblems = validateBlueprint(illegal, cat);
    expect(illegalProblems.some((p) => /not allowed inside/.test(p.message))).toBe(true);
    expect(illegalProblems.some((p) => /does not fit/.test(p.message))).toBe(false);

    const notHollow = loadBlueprint({
      formatVersion: 1,
      name: 'NotHollow',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'indexer', cell: [0, 2, 0], parentIndex: 0 }, // parent is a swerve
      ],
      groups: [],
    });
    expect(validateBlueprint(notHollow, cat).some((p) => /hollow/.test(p.message))).toBe(true);
  });

  it('classifies illegal interior roles distinctly from a sizing failure', () => {
    expect(isIllegalInteriorChild(shooter)).toBe(true);
    expect(isIllegalInteriorChild(swerve)).toBe(true);
    expect(isIllegalInteriorChild(hopper)).toBe(true); // another hollow part
    expect(isIllegalInteriorChild(indexer)).toBe(false);
  });

  it('flags two interior siblings that overlap', () => {
    const bp = loadBlueprint({
      formatVersion: 1,
      name: 'Overlap',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] },
        { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 },
        { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 }, // same spot -> overlap
      ],
      groups: [],
    });
    expect(validateBlueprint(bp, cat).some((p) => /overlaps/.test(p.message))).toBe(true);
  });

  it('includes a contained part role, mass, and capacity exactly once', () => {
    const withIndexer = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'WithIndexer',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0] },
          { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 },
        ],
        groups: [],
      }),
    );
    const noIndexer = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'NoIndexer',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0] },
        ],
        groups: [],
      }),
    );
    // Capacity gains exactly the indexer's 3, counted once (hopper 20 + indexer 3).
    expect(withIndexer.spec.intake.capacity - noIndexer.spec.intake.capacity).toBe(3);
    // Mass gains exactly the indexer's mass, once.
    expect(withIndexer.spec.mass - noIndexer.spec.mass).toBeCloseTo(indexer.mass, 6);
    // Current draw gains exactly the indexer's draw, once.
    expect(withIndexer.totalCurrent - noIndexer.totalCurrent).toBeCloseTo(indexer.currentDraw, 6);
    // The contained part does not expand the frame beyond the hopper.
    expect(withIndexer.spec.frame.length).toBeCloseTo(noIndexer.spec.frame.length, 6);
    expect(withIndexer.spec.frame.width).toBeCloseTo(noIndexer.spec.frame.width, 6);
  });

  it('combines a resized hopper capacity with a contained indexer sensibly', () => {
    const { spec } = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'BigWithIndexer',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0], size: [1.0, 1.0, 0.8] }, // ~8x volume
          { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 },
        ],
        groups: [],
      }),
    );
    // ~160 from the hopper + 3 from the indexer, each once.
    expect(spec.intake.capacity).toBeCloseTo(163, -1);
  });

  it('round-trips containment through loadBlueprint preserving parentIndex and local cell', () => {
    const bp = loadBlueprint({
      formatVersion: 1,
      name: 'RoundTrip',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] },
        { partId: 'indexer', cell: [1, 2, 3], parentIndex: 1 },
      ],
      groups: [],
    });
    expect(bp.placements[2]!.parentIndex).toBe(1);
    expect(bp.placements[2]!.cell).toEqual([1, 2, 3]);
    // A plain blueprint has no parentIndex field (optional, omitted).
    expect(bp.placements[0]!.parentIndex).toBeUndefined();
  });
});

describe('indexer feed-rate derivation', () => {
  // A hopper large enough that its penalty stays inactive, isolating the
  // piece-size-driven optimum from the hopper cap.
  const BIG_HOPPER = 2.0;

  it('peaks at the optimal spinner size and is lower below and above it', () => {
    const pieceSize = 0.12;
    const rStar = optimalSpinnerRadius(pieceSize);
    const atPeak = indexerFeedRate({ spinnerSize: rStar, pieceSize, hopperSize: BIG_HOPPER });
    const below = indexerFeedRate({ spinnerSize: rStar * 0.5, pieceSize, hopperSize: BIG_HOPPER });
    const above = indexerFeedRate({ spinnerSize: rStar * 2, pieceSize, hopperSize: BIG_HOPPER });
    expect(atPeak).toBeGreaterThan(0);
    expect(atPeak).toBeGreaterThan(below);
    expect(atPeak).toBeGreaterThan(above);
  });

  it('has a unique interior argmax when scanned across a range', () => {
    const pieceSize = 0.12;
    const rStar = optimalSpinnerRadius(pieceSize);
    let bestR = 0;
    let bestRate = -Infinity;
    const samples: number[] = [];
    // Scan from well below to well above the optimum.
    for (let i = 1; i <= 200; i++) {
      const r = (i / 200) * (rStar * 4);
      const rate = indexerFeedRate({ spinnerSize: r, pieceSize, hopperSize: BIG_HOPPER });
      samples.push(rate);
      if (rate > bestRate) {
        bestRate = rate;
        bestR = r;
      }
    }
    // The argmax sits in the interior (not at either scanned end) and near r*.
    expect(bestR).toBeGreaterThan(0);
    expect(bestR).toBeCloseTo(rStar, 1);
    // The curve rises then falls once: exactly one sign change in its slope.
    let signChanges = 0;
    for (let i = 2; i < samples.length; i++) {
      const prev = samples[i - 1]! - samples[i - 2]!;
      const next = samples[i]! - samples[i - 1]!;
      if (prev > 0 && next < 0) signChanges++;
    }
    expect(signChanges).toBe(1);
  });

  it('penalizes a far-too-small and a far-too-large spinner below the optimum', () => {
    const pieceSize = 0.15;
    const rStar = optimalSpinnerRadius(pieceSize);
    const atPeak = indexerFeedRate({ spinnerSize: rStar, pieceSize, hopperSize: BIG_HOPPER });
    const tooSmall = indexerFeedRate({
      spinnerSize: rStar * 0.1,
      pieceSize,
      hopperSize: BIG_HOPPER,
    });
    const tooLarge = indexerFeedRate({ spinnerSize: rStar * 8, pieceSize, hopperSize: BIG_HOPPER });
    expect(tooSmall).toBeLessThan(atPeak);
    expect(tooLarge).toBeLessThan(atPeak);
    expect(tooSmall).toBeGreaterThan(0); // smooth and positive, never exactly 0 for r>0
  });

  it('scales the optimum spinner size with the piece size', () => {
    const small = 0.08;
    const large = 0.24;
    // optimalSpinnerRadius is linear in the piece diameter.
    expect(optimalSpinnerRadius(large)).toBeGreaterThan(optimalSpinnerRadius(small));

    // The empirical argmax also tracks the piece size: the best spinner for the
    // larger piece is larger than the best spinner for the smaller piece.
    const argmaxFor = (pieceSize: number): number => {
      let bestR = 0;
      let bestRate = -Infinity;
      for (let i = 1; i <= 400; i++) {
        const r = (i / 400) * 1.0;
        const rate = indexerFeedRate({ spinnerSize: r, pieceSize, hopperSize: BIG_HOPPER });
        if (rate > bestRate) {
          bestRate = rate;
          bestR = r;
        }
      }
      return bestR;
    };
    expect(argmaxFor(large)).toBeGreaterThan(argmaxFor(small));
  });

  it('penalizes a spinner larger than the hopper interior can hold', () => {
    const pieceSize = 0.12;
    const spinnerSize = optimalSpinnerRadius(pieceSize);
    // The same spinner feeds less when the hopper is too small to hold it.
    const roomy = indexerFeedRate({ spinnerSize, pieceSize, hopperSize: 2.0 });
    const cramped = indexerFeedRate({ spinnerSize, pieceSize, hopperSize: spinnerSize * 0.5 });
    expect(cramped).toBeLessThan(roomy);
  });

  it('derives a piece diameter from each piece shape and picks the smallest', () => {
    expect(pieceDiameter({ kind: 'sphere', radius: 0.05 })).toBeCloseTo(0.1, 6);
    expect(pieceDiameter({ kind: 'cylinder', radius: 0.06, length: 0.3 })).toBeCloseTo(0.12, 6);
    expect(pieceDiameter({ kind: 'box', size: [0.3, 0.1, 0.2] })).toBeCloseTo(0.1, 6);
    expect(
      smallestPieceDiameter([
        { shape: { kind: 'sphere', radius: 0.1 } },
        { shape: { kind: 'cylinder', radius: 0.03, length: 0.3 } },
      ]),
    ).toBeCloseTo(0.06, 6);
    expect(smallestPieceDiameter([])).toBeUndefined();
  });

  it('compileBlueprint uses the derived indexer feed rate, varying with spinner size', () => {
    const catalog = starterCatalog();
    const indexerDef = catalog.get('indexer')!;
    const defaultSpinner = indexerDef.props.spinnerRadius!;
    expect(defaultSpinner).toBeGreaterThan(0); // the indexer is parametric

    const compileWithSpinner = (spinnerRadius: number, pieceSize: number) => {
      // A catalog whose indexer carries the given spinner radius.
      const parts = STARTER_CATALOG.map((p) =>
        p.id === 'indexer' ? { ...p, props: { ...p.props, spinnerRadius } } : p,
      );
      return compileBlueprint(
        loadBlueprint({
          formatVersion: 1,
          name: 'Indexer',
          placements: [
            { partId: 'swerve-module', cell: [0, 0, 0] },
            { partId: 'indexer', cell: [0, 2, 0] }, // adjacent -> connected
          ],
          groups: [],
        }),
        loadCatalog(parts),
        { pieceSize },
      );
    };

    const pieceSize = 0.12;
    const rStar = optimalSpinnerRadius(pieceSize);
    const tuned = compileWithSpinner(rStar, pieceSize);
    const detuned = compileWithSpinner(rStar * 3, pieceSize);
    // The compiled feed rate reflects the spinner size, not a static prop.
    expect(tuned.feedRate).toBeGreaterThan(0);
    expect(tuned.feedRate).toBeGreaterThan(detuned.feedRate);
    // It equals the pure function for the standalone indexer (hopper = its own box).
    const expected = indexerFeedRate({
      spinnerSize: rStar,
      pieceSize,
      hopperSize: Math.min(0.3, 0.1), // indexer box [0.3, 0.1, 0.1]
    });
    expect(tuned.feedRate).toBeCloseTo(expected, 6);
  });

  it('uses the feeding hopper interior for a contained indexer', () => {
    const pieceSize = 0.12;
    const compiled = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'ContainedIndexer',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0] },
          { partId: 'indexer', cell: [0, 0, 0], parentIndex: 1 },
        ],
        groups: [],
      }),
      starterCatalog(),
      { pieceSize },
    );
    expect(compiled.feedRate).toBeGreaterThan(0);
  });
});

describe('extendable hopper', () => {
  const cat = starterCatalog();

  it('derives an extended reach from the hopper extend prop', () => {
    const hopper = cat.get('hopper')!;
    // The starter hopper ships extended (extend == maxExtend == 0.2 m).
    expect(hopperExtendedReach(hopper)).toBeCloseTo(0.2, 6);
    // A larger commanded extend is capped at maxExtend; a stowed hopper reaches 0.
    expect(hopperExtendedReach({ ...hopper, props: { extend: 0.5, maxExtend: 0.2 } })).toBeCloseTo(
      0.2,
      6,
    );
    expect(hopperExtendedReach({ ...hopper, props: { extend: 0.1, maxExtend: 0.3 } })).toBeCloseTo(
      0.1,
      6,
    );
    expect(hopperExtendedReach({ ...hopper, props: {} })).toBe(0);
  });

  it('measures the extended reach into the compiled extension', () => {
    const compiled = compileBlueprint(
      loadBlueprint({
        formatVersion: 1,
        name: 'Extender',
        placements: [
          { partId: 'swerve-module', cell: [0, 0, 0] },
          { partId: 'hopper', cell: [0, 2, 0] }, // adjacent to the module -> connected
        ],
        groups: [],
      }),
    );
    expect(compiled.extension).toBeCloseTo(0.2, 6);
    expect(compiled.spec.maxExtension).toBeCloseTo(0.2, 6);
  });
});

describe('bumper toggle and the bumper perimeter', () => {
  const cat = starterCatalog();

  /** A one-module robot with the bumper toggle on or off. */
  function compileWithBumpers(enabled: boolean) {
    const bp: RobotBlueprint = {
      formatVersion: 1,
      name: 'Bumpered',
      placements: [{ partId: 'swerve-module', cell: [0, 0, 0], orientation: 0 }],
      groups: [],
      ...(enabled ? { bumper: { enabled: true, gaps: [] } } : {}),
    };
    return compileBlueprint(bp, cat);
  }

  it('derives the bumper perimeter from the chassis footprint plus bumper thickness', () => {
    const bare = compileWithBumpers(false);
    const bumpered = compileWithBumpers(true);
    // With the bumper off the two perimeters are equal and thickness is 0.
    expect(bare.bumperThickness).toBe(0);
    expect(bare.bumperPerimeter).toBeCloseTo(bare.framePerimeter, 6);
    // The frame does not change (the toggle does not expand the bounds), but the
    // bumper perimeter grows by 8 * thickness around the same frame.
    const t = DEFAULT_BUMPER_RULES.bumperThickness;
    expect(bumpered.framePerimeter).toBeCloseTo(bare.framePerimeter, 6);
    expect(bumpered.bumperThickness).toBeCloseTo(t, 6);
    expect(bumpered.bumperPerimeter).toBeCloseTo(bumpered.framePerimeter + 8 * t, 6);
  });

  it('adds the bumper mass to the compiled mass only when enabled', () => {
    const bare = compileWithBumpers(false);
    const bumpered = compileWithBumpers(true);
    expect(bumpered.spec.mass).toBeCloseTo(bare.spec.mass + BUMPER_MASS, 6);
  });

  it('honors a pack-declared bumper thickness in the compiled perimeter', () => {
    const bp: RobotBlueprint = {
      formatVersion: 1,
      name: 'Bumpered',
      placements: [{ partId: 'swerve-module', cell: [0, 0, 0], orientation: 0 }],
      groups: [],
      bumper: { enabled: true, gaps: [] },
    };
    const compiled = compileBlueprint(bp, cat, { bumperThickness: 0.05 });
    expect(compiled.bumperThickness).toBeCloseTo(0.05, 6);
    expect(compiled.bumperPerimeter).toBeCloseTo(compiled.framePerimeter + 8 * 0.05, 6);
  });
});

describe('bumper gap rules and collision', () => {
  const cat = starterCatalog();
  const rules = { ...DEFAULT_BUMPER_RULES };

  /** A 1 m square frame, so each edge is 1 m long (easy gap arithmetic). */
  const frame = { minX: 0, maxX: 1, minY: 0, maxY: 1 };

  it('coveredIntervals returns the complement of merged gaps', () => {
    const covered = coveredIntervals(1, [{ start: 0.4, width: 0.2 }]);
    expect(covered).toHaveLength(2);
    expect(covered[0]!.start).toBeCloseTo(0, 6);
    expect(covered[0]!.end).toBeCloseTo(0.4, 6);
    expect(covered[1]!.start).toBeCloseTo(0.6, 6);
    expect(covered[1]!.end).toBeCloseTo(1, 6);
  });

  it('accepts a legal gap set within the rules', () => {
    const gaps: GapSegment[] = [{ side: 'north', start: 0.4, width: 0.15 }];
    const problems = validateBumperGaps(frame, gaps, rules);
    expect(problems).toHaveLength(0);
  });

  it('rejects a gap set over the total-gap cap', () => {
    // maxTotalGap default is 0.2 m; three 0.1 m gaps total 0.3 m.
    const gaps: GapSegment[] = [
      { side: 'north', start: 0.1, width: 0.1 },
      { side: 'east', start: 0.1, width: 0.1 },
      { side: 'south', start: 0.1, width: 0.1 },
    ];
    const problems = validateBumperGaps(frame, gaps, rules);
    expect(problems.some((p) => /total/.test(p.message) && p.severity === 'error')).toBe(true);
  });

  it('rejects a remaining covered stub shorter than the minimum segment', () => {
    // Two gaps leave a 0.05 m covered stub between them (under the 0.1524 m min).
    const gaps: GapSegment[] = [
      { side: 'north', start: 0.1, width: 0.05 },
      { side: 'north', start: 0.2, width: 0.05 },
    ];
    const problems = validateBumperGaps(frame, gaps, rules);
    expect(problems.some((p) => /segment/.test(p.message) && p.severity === 'error')).toBe(true);
  });

  it('resolveBumperRules falls back to defaults when a pack omits fields', () => {
    const resolved = resolveBumperRules({ maxExtension: 0.3 });
    expect(resolved).toEqual(DEFAULT_BUMPER_RULES);
    const partial = resolveBumperRules({ maxExtension: 0.3, maxTotalGap: 0.5 });
    expect(partial.maxTotalGap).toBe(0.5);
    expect(partial.bumperHeight).toBe(DEFAULT_BUMPER_RULES.bumperHeight);
  });

  it('flags a part overlapping the covered bumper ring and allows one in a gap', () => {
    // An intake box poking out past the +y (north) edge of the frame, at the
    // bumper band height. Without a gap it collides; with a north gap over the
    // same stretch it is a legal through-bumper intake.
    const box = {
      min: [0.4, 1.0, 0] as [number, number, number],
      max: [0.6, 1.0 + rules.bumperThickness, rules.bumperHeight] as [number, number, number],
    };
    expect(partOverlapsBumperRing(box, frame, [], rules)).toBe(true);
    const gap: GapSegment[] = [{ side: 'north', start: 0.35, width: 0.3 }];
    expect(partOverlapsBumperRing(box, frame, gap, rules)).toBe(false);
  });

  it('frameRect and placementWorldBox agree on a single part footprint', () => {
    const bp = loadBlueprint({
      formatVersion: 1,
      name: 'One',
      placements: [{ partId: 'swerve-module', cell: [0, 0, 0] }],
      groups: [],
    });
    const rect = frameRect(bp, cat)!;
    const box = placementWorldBox(bp.placements[0]!, cat)!;
    expect(rect.minX).toBeCloseTo(box.min[0], 6);
    expect(rect.maxX).toBeCloseTo(box.max[0], 6);
  });

  it('round-trips bumper state through loadBlueprint', () => {
    const bp: RobotBlueprint = {
      formatVersion: 1,
      name: 'RT',
      placements: [{ partId: 'swerve-module', cell: [0, 0, 0], orientation: 0 }],
      groups: [],
      bumper: { enabled: true, gaps: [{ side: 'west', start: 0.1, width: 0.12 }] },
    };
    const reloaded = loadBlueprint(bp);
    expect(reloaded.bumper?.enabled).toBe(true);
    expect(reloaded.bumper?.gaps).toEqual([{ side: 'west', start: 0.1, width: 0.12 }]);
  });
});

describe('extension-limit validation', () => {
  const cat = starterCatalog();

  /** A legal drivebase plus the starter hopper, which telescopes 0.2 m out. */
  function robotWithHopper() {
    return loadBlueprint({
      formatVersion: 1,
      name: 'Reacher',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'hopper', cell: [0, 2, 0] },
      ],
      groups: [],
    });
  }

  it('passes a within-limit extension and flags an over-limit one', () => {
    const bp = robotWithHopper(); // the starter hopper reaches 0.2 m
    // Within the limit (0.2 m <= 0.3 m): no extension error.
    const ok = validateBlueprint(bp, cat, { maxExtension: 0.3 });
    expect(ok.some((p) => /extends/.test(p.message))).toBe(false);
    // Over a tight limit (0.2 m > 0.1 m): an error is surfaced.
    const over = validateBlueprint(bp, cat, { maxExtension: 0.1 });
    const flagged = over.find((p) => /extends/.test(p.message));
    expect(flagged?.severity).toBe('error');
  });

  it('applies the default limit when no pack rules are supplied', () => {
    // The starter arm points straight up (placeAngle 0), so its horizontal reach
    // is 0 and it stays under the positive default cap with no rules argument.
    const legal = loadBlueprint({
      formatVersion: 1,
      name: 'Upright',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0] },
        { partId: 'arm-gripper', cell: [0, 2, 0] },
      ],
      groups: [],
    });
    expect(DEFAULT_MAX_EXTENSION).toBeGreaterThan(0);
    const problems = validateBlueprint(legal, cat);
    expect(problems.some((p) => /extends/.test(p.message))).toBe(false);

    // A placer angled fully out (placeAngle pi/2) reaches reachHeight meters
    // horizontally, well past the default 0.3 m cap for a 1.2 m arm, and is
    // flagged with no rules argument (the default limit applies).
    const reachCat = starterCatalog();
    const arm = reachCat.get('arm-gripper')!;
    reachCat.set('arm-gripper', { ...arm, props: { ...arm.props, placeAngle: Math.PI / 2 } });
    const problemsOut = validateBlueprint(legal, reachCat);
    expect(problemsOut.some((p) => p.severity === 'error' && /extends/.test(p.message))).toBe(true);
  });
});
