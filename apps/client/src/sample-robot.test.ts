import { describe, expect, it } from 'vitest';
import {
  BUMPER_MASS,
  CELL_SIZE,
  compileBlueprint,
  connectedPlacementIndices,
  loadBlueprint,
  starterCatalog,
  validateBlueprint,
  type PartDefinition,
  type RobotBlueprint,
} from '@frcsandbox/sim';
import { SAMPLE_BLUEPRINT } from './sample-robot';

/**
 * Footprint of a part in meters, honoring a per-placement size override for
 * resizable parts. Mirrors builder-scene's partFootprint.
 */
function partFootprint(
  part: PartDefinition,
  size?: readonly [number, number, number],
): [number, number, number] {
  if (size && part.resizable) return [size[0], size[1], size[2]];
  switch (part.shape.kind) {
    case 'box':
    case 'plate':
    // The belly pan's footprint is its full rectangle; the corner notches are a
    // rendered detail, so grid/connectivity math uses the whole rectangle.
    case 'notched-plate':
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
}

/**
 * The x/y cell box a part occupies under the BUILDER's render convention:
 * centered on its cell (min = cell - floor(cells / 2)). This is the convention
 * the player actually sees in the 3D view, so the belly pan must overlap the
 * modules here for the bridge to look connected. Kept in lockstep with
 * builder-scene's private occupiedCells().
 */
function builderCellBox(
  part: PartDefinition,
  cell: readonly [number, number, number],
  size?: readonly [number, number, number],
): { minX: number; maxX: number; minY: number; maxY: number } {
  const [fx, fy] = partFootprint(part, size);
  const cx = Math.max(1, Math.round(fx / CELL_SIZE));
  const cy = Math.max(1, Math.round(fy / CELL_SIZE));
  const halfX = Math.floor(cx / 2);
  const halfY = Math.floor(cy / 2);
  return {
    minX: cell[0] - halfX,
    maxX: cell[0] - halfX + cx - 1,
    minY: cell[1] - halfY,
    maxY: cell[1] - halfY + cy - 1,
  };
}

/**
 * True if box `outer` fully SPANS box `inner` on both x and y: outer's interval
 * starts at or before inner's and ends at or after it on each axis. This is the
 * rendered-span condition the belly pan must meet (issue #1: the earlier fix
 * only asserted interval OVERLAP in the sim frame, which passed while the pan
 * rendered as a small square that never reached the modules). A covering box in
 * the centered builder render is what makes the pan look like one plate under
 * all four modules.
 */
function boxSpansXY(
  outer: ReturnType<typeof builderCellBox>,
  inner: ReturnType<typeof builderCellBox>,
): boolean {
  return (
    outer.minX <= inner.minX &&
    outer.maxX >= inner.maxX &&
    outer.minY <= inner.minY &&
    outer.maxY >= inner.maxY
  );
}

function placementBox(bp: RobotBlueprint, catalog: Map<string, PartDefinition>, index: number) {
  const p = bp.placements[index]!;
  const part = catalog.get(p.partId)!;
  return builderCellBox(part, p.cell, p.size);
}

/**
 * Guards the starter robot: a bare drivebase of four swerve modules at the
 * corners of a square, bridged by a single belly pan. Every part must stay
 * connected to the drivetrain, or the connectivity flood-fill would drop the
 * belly pan and leave the modules floating.
 */
describe('SAMPLE_BLUEPRINT', () => {
  it('is four swerve modules plus one notched belly pan', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const swerve = bp.placements.filter((p) => p.partId === 'swerve-module');
    const pans = bp.placements.filter((p) => p.partId === 'belly-pan');
    expect(swerve).toHaveLength(4);
    expect(pans).toHaveLength(1);
    expect(bp.placements).toHaveLength(5);
  });

  it('belly pan render spans every module and is centered on their centroid', () => {
    // The user sees the builder's center-on-cell render. Under that convention
    // the pan's rendered mesh must COVER each module (issue #1: the pan rendered
    // as a small centered square that never reached the modules; the prior fix
    // only asserted sim-frame interval overlap, which hid the visual bug).
    // Compute each part's occupied cell box the way the builder draws it and
    // assert the pan box spans every swerve module on both x and y, and that the
    // pan is centered on the four modules' centroid.
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const catalog = starterCatalog();
    const panIndex = bp.placements.findIndex((p) => p.partId === 'belly-pan');
    expect(panIndex).toBeGreaterThanOrEqual(0);
    const panBox = placementBox(bp, catalog, panIndex);

    const moduleIndices = bp.placements
      .map((p, i) => (p.partId === 'swerve-module' ? i : -1))
      .filter((i) => i >= 0);
    expect(moduleIndices).toHaveLength(4);

    const moduleBoxes = moduleIndices.map((i) => placementBox(bp, catalog, i));
    for (const moduleBox of moduleBoxes) {
      // Rendered span: pan min <= module min and pan max >= module max on both
      // axes, so the pan visibly covers the module (not mere overlap).
      expect(boxSpansXY(panBox, moduleBox)).toBe(true);
    }

    // The pan's rendered center must sit on the centroid of the four modules,
    // so the plate reads as centered under the drivebase rather than off to one
    // corner. Centers are in cell units (the builder draws at cell*CELL_SIZE).
    const pan = bp.placements[panIndex]!;
    const moduleCenterX =
      moduleIndices.reduce((s, i) => s + bp.placements[i]!.cell[0], 0) / moduleIndices.length;
    const moduleCenterY =
      moduleIndices.reduce((s, i) => s + bp.placements[i]!.cell[1], 0) / moduleIndices.length;
    expect(pan.cell[0]).toBe(moduleCenterX);
    expect(pan.cell[1]).toBe(moduleCenterY);
  });

  it('belly pan carries four corner cutouts sized to clear a swerve module', () => {
    // The cutouts are catalog DATA (a notched-plate shape with a cornerCut), so
    // they are testable headlessly: the four corners of the notched rectangle
    // are the four notches, one per swerve module. Assert the pan uses the
    // notched shape and that each corner cut is large enough to clear a module
    // (the swerve module footprint, ~0.1 m), so a module passes through it.
    const catalog = starterCatalog();
    const pan = catalog.get('belly-pan')!;
    expect(pan.shape.kind).toBe('notched-plate');
    if (pan.shape.kind !== 'notched-plate') return;
    const [cutX, cutY] = pan.shape.cornerCut;
    expect(cutX).toBeGreaterThan(0);
    expect(cutY).toBeGreaterThan(0);

    const moduleShape = catalog.get('swerve-module')!.shape;
    expect(moduleShape.kind).toBe('box');
    if (moduleShape.kind !== 'box') return;
    const [modX, modY] = moduleShape.size;
    // Each corner notch must be at least as large as a module footprint, so the
    // module can rise through the corner it sits under.
    expect(cutX).toBeGreaterThanOrEqual(modX);
    expect(cutY).toBeGreaterThanOrEqual(modY);
    // A notch may never span half the plate, or opposite corners would meet and
    // the outline would collapse.
    expect(cutX).toBeLessThan(pan.shape.size[0] / 2);
    expect(cutY).toBeLessThan(pan.shape.size[1] / 2);
  });

  it('belly pan sits at a z above the swerve-module wheels', () => {
    // The pan is the chassis floor resting ON TOP of the wheels, so its rendered
    // underside must be above the module wheel top. Compute the wheel top from
    // the same geometry buildPartMesh draws for a drivetrain part: the module
    // mesh is centered at dropZ = moduleHeight/2, its wheel is offset down by
    // 0.3 * moduleHeight with radius 0.35 * moduleHeight. The pan base sits at
    // cell z * CELL_SIZE. (See the GEOMETRY NOTE in sample-robot.ts.)
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const catalog = starterCatalog();

    const module = catalog.get('swerve-module')!;
    expect(module.shape.kind).toBe('box');
    if (module.shape.kind !== 'box') return;
    const moduleHeight = module.shape.size[2];
    const moduleDropZ = moduleHeight / 2; // base at cell z = 0
    const wheelTop = moduleDropZ - moduleHeight * 0.3 + moduleHeight * 0.35;

    const panIndex = bp.placements.findIndex((p) => p.partId === 'belly-pan');
    const pan = bp.placements[panIndex]!;
    const panBaseZ = pan.cell[2] * CELL_SIZE;
    expect(panBaseZ).toBeGreaterThan(wheelTop);
  });

  it('keeps every part connected to the drivetrain', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const connected = connectedPlacementIndices(bp, starterCatalog());
    expect(connected.size).toBe(bp.placements.length);
  });

  it('enables the bumper by default and validates cleanly (no gaps, no collision)', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    expect(bp.bumper?.enabled).toBe(true);
    expect(bp.bumper?.gaps).toEqual([]);
    // With the tiny starter frame and no gaps, the bumper rules raise no error:
    // each edge is one covered segment well over the minimum, and the swerve
    // modules and belly pan sit inside the frame, not in the bumper ring. Checked
    // against the default bumper rules (a pack that omits them) and a tight
    // pack-declared set.
    const catalog = starterCatalog();
    const defaults = validateBlueprint(bp, catalog, { maxExtension: 1 });
    expect(defaults.some((p) => /bumper/.test(p.message) && p.severity === 'error')).toBe(false);
    const declared = validateBlueprint(bp, catalog, {
      maxExtension: 1,
      bumperHeight: 0.127,
      bumperThickness: 0.0635,
      maxTotalGap: 0.2032,
      minContinuousSegment: 0.2032,
    });
    expect(declared.some((p) => /bumper/.test(p.message) && p.severity === 'error')).toBe(false);
  });

  it('adds the bumper mass to the compiled drivebase', () => {
    const withBumper = compileBlueprint(loadBlueprint(SAMPLE_BLUEPRINT));
    const noBumper = compileBlueprint(
      loadBlueprint({ ...SAMPLE_BLUEPRINT, bumper: { enabled: false, gaps: [] } }),
    );
    expect(withBumper.spec.mass).toBeCloseTo(noBumper.spec.mass + BUMPER_MASS, 6);
  });

  it('compiles to a pure drivebase: drivetrain only, no transport or shooter', () => {
    const { spec, roles } = compileBlueprint(loadBlueprint(SAMPLE_BLUEPRINT));
    expect(roles.has('drivetrain')).toBe(true);
    expect(roles.has('shooter')).toBe(false);
    expect(roles.has('transport')).toBe(false);
    expect(roles.has('intake')).toBe(false);
    // No transport means capacity falls to the Math.max(1, ...) floor.
    expect(spec.intake.capacity).toBe(1);
  });
});
