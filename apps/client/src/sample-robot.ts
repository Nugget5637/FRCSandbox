/**
 * A stand-in robot blueprint for Milestone 4 stage 1, so the client drives a
 * compiled blueprint instead of a hand-written spec. The 3D builder UI in later
 * stages replaces this with robots the player makes and saves.
 *
 * Typed loosely and parsed through loadBlueprint() in main.ts, which fills
 * schema defaults like `orientation`.
 *
 * Parts are placed so they all touch (directly or through frame rails), so the
 * drivetrain-connectivity flood-fill keeps every part. A floating part would be
 * dropped from the compiled robot.
 */
export const SAMPLE_BLUEPRINT = {
  formatVersion: 1,
  name: 'Sample Shooter',
  placements: [
    // A compact chassis: four modules near the corners of a ~27 cm frame, with
    // frame rails bridging them so the whole base is one connected body.
    { partId: 'swerve-module', cell: [0, 0, 0] },
    { partId: 'swerve-module', cell: [6, 0, 0] },
    { partId: 'swerve-module', cell: [0, 6, 0] },
    { partId: 'swerve-module', cell: [6, 6, 0] },
    // Short cross-braces that stay within the chassis footprint (the long 1 m
    // rail would otherwise stick out past the modules).
    { partId: 'frame-rail-2x1', cell: [3, 3, 0] },
    // Mechanisms sit on the chassis, each touching it.
    { partId: 'roller-intake', cell: [0, 2, 0], group: 'intake-1' },
    { partId: 'hopper', cell: [1, 1, 0], group: 'transport-1' },
    { partId: 'flywheel-shooter', cell: [2, 2, 1], group: 'shooter-1' },
  ],
  groups: [
    { id: 'intake-1', role: 'intake', input: 'J' },
    { id: 'transport-1', role: 'transport' },
    { id: 'shooter-1', role: 'shooter', input: 'K' },
  ],
};
