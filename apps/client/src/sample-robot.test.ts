import { describe, expect, it } from 'vitest';
import {
  compileBlueprint,
  connectedPlacementIndices,
  loadBlueprint,
  starterCatalog,
} from '@frcsandbox/sim';
import { SAMPLE_BLUEPRINT } from './sample-robot';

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
