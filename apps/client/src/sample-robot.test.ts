import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE,
  compileBlueprint,
  connectedPlacementIndices,
  loadBlueprint,
  starterCatalog,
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

function boxesOverlapXY(
  a: ReturnType<typeof builderCellBox>,
  b: ReturnType<typeof builderCellBox>,
): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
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
  it('is four swerve modules plus one structure belly pan', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const swerve = bp.placements.filter((p) => p.partId === 'swerve-module');
    const plates = bp.placements.filter((p) => p.partId === 'plate-flat');
    expect(swerve).toHaveLength(4);
    expect(plates).toHaveLength(1);
    expect(bp.placements).toHaveLength(5);
  });

  it('belly pan footprint overlaps all four modules in the builder render', () => {
    // The user sees the builder's center-on-cell render. Under that convention
    // the pan must actually span the four modules (issue #1: the pan rendered
    // as a small centered square that never reached the modules). Compute each
    // part's occupied cell box the way the builder draws it and assert the pan
    // overlaps every swerve module on both x and y.
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const catalog = starterCatalog();
    const panIndex = bp.placements.findIndex((p) => p.partId === 'plate-flat');
    expect(panIndex).toBeGreaterThanOrEqual(0);
    const panBox = placementBox(bp, catalog, panIndex);

    const moduleIndices = bp.placements
      .map((p, i) => (p.partId === 'swerve-module' ? i : -1))
      .filter((i) => i >= 0);
    expect(moduleIndices).toHaveLength(4);

    for (const i of moduleIndices) {
      const moduleBox = placementBox(bp, catalog, i);
      expect(boxesOverlapXY(panBox, moduleBox)).toBe(true);
    }
  });

  it('keeps every part connected to the drivetrain', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const connected = connectedPlacementIndices(bp, starterCatalog());
    expect(connected.size).toBe(bp.placements.length);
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
