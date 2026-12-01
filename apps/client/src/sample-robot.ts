/**
 * A stand-in robot blueprint for Milestone 4 stage 1, so the client drives a
 * compiled blueprint instead of a hand-written spec. The 3D builder UI in later
 * stages replaces this with robots the player makes and saves.
 *
 * Typed loosely and parsed through loadBlueprint() in main.ts, which fills
 * schema defaults like `orientation`.
 */
export const SAMPLE_BLUEPRINT = {
  formatVersion: 1,
  name: 'Sample Shooter',
  placements: [
    { partId: 'swerve-module', cell: [0, 0, 0] },
    { partId: 'swerve-module', cell: [27, 0, 0] },
    { partId: 'swerve-module', cell: [0, 27, 0] },
    { partId: 'swerve-module', cell: [27, 27, 0] },
    { partId: 'roller-intake', cell: [0, 5, 0], group: 'intake-1' },
    { partId: 'hopper', cell: [5, 5, 1], group: 'transport-1' },
    { partId: 'flywheel-shooter', cell: [5, 10, 8], group: 'shooter-1' },
  ],
  groups: [
    { id: 'intake-1', role: 'intake', input: 'J' },
    { id: 'transport-1', role: 'transport' },
    { id: 'shooter-1', role: 'shooter', input: 'K' },
  ],
};
