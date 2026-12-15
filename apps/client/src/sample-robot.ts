/**
 * A stand-in robot blueprint for Milestone 4 stage 1, so the client drives a
 * compiled blueprint instead of a hand-written spec. The 3D builder UI in later
 * stages replaces this with robots the player makes and saves.
 *
 * Typed loosely and parsed through loadBlueprint() in main.ts, which fills
 * schema defaults like `orientation`.
 *
 * This starter is a bare DRIVEBASE: four swerve modules at the corners of a
 * square frame, bridged by a single "belly pan" (a flat plate resized to span
 * the square). The pan's footprint overlaps all four modules, so the
 * drivetrain-connectivity flood-fill keeps every part. Nothing else is placed:
 * no hopper, intake, or shooter. It is legal to drive (it has a drivetrain) and
 * nothing more, giving the player a clean base to build on.
 */
export const SAMPLE_BLUEPRINT = {
  formatVersion: 1,
  name: 'Drivebase',
  placements: [
    // Four swerve modules at the corners of a ~22-cell (0.56 m) square. In the
    // connectivity convention each module's box anchors at its cell and extends
    // +x/+y, so the corner cells sit inside the belly pan's span below.
    { partId: 'swerve-module', cell: [0, 0, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [18, 0, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [0, 18, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [18, 18, 0], group: 'drivetrain-1' },
    // One belly pan spanning the full square (~0.55 m = 22 cells per side), so
    // its footprint overlaps all four modules and holds the base together. It
    // is plain structure with no group.
    { partId: 'plate-flat', cell: [0, 0, 0], size: [0.55, 0.55, 0.02] },
  ],
  groups: [{ id: 'drivetrain-1', role: 'drivetrain' }],
};
