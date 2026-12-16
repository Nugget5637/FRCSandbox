/**
 * A stand-in robot blueprint for Milestone 4 stage 1, so the client drives a
 * compiled blueprint instead of a hand-written spec. The 3D builder UI in later
 * stages replaces this with robots the player makes and saves.
 *
 * Typed loosely and parsed through loadBlueprint() in main.ts, which fills
 * schema defaults like `orientation`.
 *
 * This starter is a bare DRIVEBASE: four swerve modules at the corners of a
 * square frame, bridged by a single "belly pan" (the chassis floor). The pan is
 * a RECTANGLE reaching corner-to-corner of the four modules, with a notch cut
 * out of each of its four corners so a module passes up through it, and it rests
 * ABOVE the module wheels. Its rendered mesh covers all four modules, so the
 * base reads as one connected plate sitting on the wheels, and the
 * drivetrain-connectivity flood-fill keeps every part. Nothing else is placed:
 * no hopper, intake, or shooter. It is legal to drive (it has a drivetrain) and
 * nothing more, giving the player a clean base to build on.
 *
 * GEOMETRY NOTE (issue #1): the two footprint conventions disagree. The builder
 * RENDERS a part as a mesh of its footprint centered on its cell (occupiedCells
 * centers it: min = cell - floor(cells / 2)), so what the player sees is a
 * centered plate. The sim's connectivity flood-fill instead ANCHORS a part's
 * box at its cell and extends +x/+y (cellBox: min = cell, max = cell + cells -
 * 1), and counts boxes that touch or sit one cell apart as connected. The
 * notched pan's FOOTPRINT is still its full rectangle (the corner cutouts are a
 * rendered detail only), so both conventions see the pan as one solid plate.
 *
 * SHAPE: the modules sit symmetrically at +/-4 cells about the pan cell [0,0].
 * Each module renders as a 0.1 m = 4-cell box, centered, spanning [2,5] (at +4)
 * or [-6,-3] (at -4). The pan is a notched-plate 0.33 m = 13 cells per side,
 * centered on [0,0], so its rendered mesh spans [-6,6] on both axes and covers
 * every module corner-to-corner. The 0.1 m corner cutouts land exactly over the
 * four module corners, so each module shows through a notch.
 *
 * ABOVE THE WHEELS: a module renders with its wheel hanging below the body; the
 * wheel top sits near z = 0.083 m. The pan is placed at cell z = 4, so its
 * rendered underside is at 4 * CELL_SIZE = 0.1016 m, above the wheel top. The
 * module body (0.15 m tall) still rises past the pan and shows through the
 * notches, so the pan reads as the chassis floor resting on the wheels.
 *
 * CONNECTIVITY: in the sim frame each module box is z [0,5] (0.15 m = 6 cells);
 * the pan box is z [4,4] (0.02 m = 1 cell). The adjacency test expands by one
 * cell on each axis, so the pan (one cell above where the modules end) still
 * touches every module on z, and its x/y rectangle overlaps all four, so
 * connectivity keeps all five parts. The pan is plain structure, so the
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
    // Belly pan centered on the module centroid [0,0], 0.33 m per side so its
    // centered render reaches corner-to-corner of the four modules, with 0.1 m
    // corner notches over each module and placed at cell z = 4 so it rests above
    // the wheels. Plain structure, no group.
    {
      partId: 'belly-pan',
      cell: [0, 0, 4],
      size: [0.33, 0.33, 0.02],
    },
  ],
  groups: [{ id: 'drivetrain-1', role: 'drivetrain' }],
  // Bumpers wrap the drivebase by default (item #3). The bumper is a per-robot
  // TOGGLE, not a placeable part. With no gaps the full ~0.33 m per-edge
  // perimeter is covered, so it validates cleanly against both packs' bumper
  // rules (each edge is one covered segment well over the 8 in minimum, and the
  // total gap is 0). The belly pan sits inside the frame and the swerve modules
  // sit at the frame corners, so nothing overlaps the bumper ring.
  bumper: { enabled: true, gaps: [] },
};
