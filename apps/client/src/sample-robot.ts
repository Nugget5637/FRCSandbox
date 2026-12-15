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
 * the square). The pan's rendered mesh covers all four modules, so the base
 * reads as one connected plate, and the drivetrain-connectivity flood-fill
 * keeps every part. Nothing else is placed: no hopper, intake, or shooter. It
 * is legal to drive (it has a drivetrain) and nothing more, giving the player a
 * clean base to build on.
 *
 * GEOMETRY NOTE (issue #1): the two footprint conventions disagree. The builder
 * RENDERS a part as a mesh of its footprint centered on its cell (occupiedCells
 * centers it: min = cell - floor(cells / 2)), so what the player sees is a
 * centered box. The sim's connectivity flood-fill instead ANCHORS a part's box
 * at its cell and extends +x/+y (cellBox: min = cell, max = cell + cells - 1),
 * and only counts touching/adjacent boxes as connected. A plate centered on
 * [0,0] only extends +x/+y a few cells in the sim frame, so modules on the -x/-y
 * side must stay within ~4 cells of the pan cell for the sim boxes to touch.
 *
 * So the modules sit symmetrically at +/-4 cells about the pan cell [0,0]: the
 * pan's RENDERED mesh (0.35 m = 14 cells, centered, spans [-7, 6] in cells /
 * [-0.175, 0.175] m) covers every module's rendered box (0.1 m = 4 cells,
 * centered at +/-4 => [2,5] or [-6,-3] / [-0.1516, 0.1516] m) on both x and y
 * with margin, and the pan is centered on the four-module centroid. In the sim
 * frame the pan box is [0, 13] and each module box ([4,7] or [-4,-1]) touches
 * it, so connectivity keeps all five parts. The pan is plain structure, so the
 * compiled robot is a pure, legal drivebase.
 */
export const SAMPLE_BLUEPRINT = {
  formatVersion: 1,
  name: 'Drivebase',
  placements: [
    { partId: 'swerve-module', cell: [-4, -4, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [4, -4, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [-4, 4, 0], group: 'drivetrain-1' },
    { partId: 'swerve-module', cell: [4, 4, 0], group: 'drivetrain-1' },
    // Belly pan centered on the module centroid [0,0], 0.35 m per side so its
    // centered render covers all four modules. Plain structure, no group.
    { partId: 'plate-flat', cell: [0, 0, 0], size: [0.35, 0.35, 0.02] },
  ],
  groups: [{ id: 'drivetrain-1', role: 'drivetrain' }],
};
