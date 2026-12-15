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
    // Four swerve modules at the corners of a 12-cell square, straddling the
    // belly pan below. These cells are chosen so the pan overlaps every module
    // under BOTH footprint conventions at once: the builder renders a part
    // centered on its cell (the 22-cell pan at [0,0] spans cells -11..10), while
    // the sim's connectivity flood-fill anchors a part at its cell and extends
    // +x/+y (the pan spans cells 0..21). With the modules at these corners each
    // module box overlaps the pan box by at least 3 cells on each axis in the
    // builder render, and stays face-adjacent to the pan in the sim, so the pan
    // visually bridges the four modules and connectivity keeps all five parts.
    { partId: 'swerve-module', cell: [-2, -2, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [10, -2, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [-2, 10, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [10, 10, 0], group: 'drivetrain-1' },
    // One belly pan spanning the full square (~0.55 m = 22 cells per side), so
    // its footprint overlaps all four modules and holds the base together. It
    // is plain structure with no group.
    { partId: 'plate-flat', cell: [0, 0, 0], size: [0.55, 0.55, 0.02] },
  ],
  groups: [{ id: 'drivetrain-1', role: 'drivetrain' }],
};
