import { describe, expect, it } from 'vitest';
import {
  compileBlueprint,
  connectedPlacementIndices,
  loadBlueprint,
  starterCatalog,
} from '@frcsandbox/sim';
import { SAMPLE_BLUEPRINT } from './sample-robot';

/**
 * Guards the stand-in robot: all its parts must stay connected to the
 * drivetrain, or the connectivity flood-fill would drop the hopper and the
 * compiled capacity would fall below the 8-fuel preload, crashing startup.
 */
describe('SAMPLE_BLUEPRINT', () => {
  it('keeps every part connected to the drivetrain', () => {
    const bp = loadBlueprint(SAMPLE_BLUEPRINT);
    const connected = connectedPlacementIndices(bp, starterCatalog());
    expect(connected.size).toBe(bp.placements.length);
  });

  it('compiles with capacity for the 8-fuel preload', () => {
    const { spec, roles } = compileBlueprint(loadBlueprint(SAMPLE_BLUEPRINT));
    expect(roles.has('drivetrain')).toBe(true);
    expect(roles.has('shooter')).toBe(true);
    expect(spec.intake.capacity).toBeGreaterThanOrEqual(8);
  });
});
