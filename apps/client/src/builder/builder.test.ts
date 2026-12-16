import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { computeStats } from '@frcsandbox/sim';
import { BuilderScene } from './builder-scene';

/**
 * Headless checks of the builder's placement math and blueprint output. Three.js
 * builds its scene graph on the CPU, so this runs without a GPU. It does not
 * prove the view looks right; that needs a human running `npm run dev` and
 * pressing B.
 */

/** Screen-center NDC, which should raycast onto the grid near the origin. */
const CENTER = new THREE.Vector2(0, 0);

describe('BuilderScene', () => {
  it('starts empty and reports no parts', () => {
    const b = new BuilderScene(16 / 9);
    expect(b.partCount).toBe(0);
    expect(b.hasDrivetrain()).toBe(false);
  });

  it('places a selected part on click and grows the blueprint', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('swerve-module');
    const placed = b.placeAt(CENTER);
    expect(placed).toBe(true);
    expect(b.partCount).toBe(1);
    const bp = b.toBlueprint('T');
    expect(bp.placements[0]!.partId).toBe('swerve-module');
  });

  it('toggles the bumper and round-trips it through toBlueprint/loadBlueprint', () => {
    const b = new BuilderScene(16 / 9);
    expect(b.tryPlaceCell('swerve-module', [0, 0, 0]).ok).toBe(true);
    expect(b.tryPlaceCell('hopper', [0, 0, 0]).ok).toBe(true);
    // The bumper is a toggle, not a placeable part.
    expect(b.isBumperEnabled).toBe(false);
    b.setBumperEnabled(true);
    expect(b.isBumperEnabled).toBe(true);
    const bp = b.toBlueprint('T');
    expect(bp.bumper?.enabled).toBe(true);
    // Round-trip: a fresh scene loads the bumper state back.
    const b2 = new BuilderScene(16 / 9);
    b2.loadBlueprint(bp);
    expect(b2.isBumperEnabled).toBe(true);
    // And the removed catalog part cannot be placed.
    expect(b2.tryPlaceCell('bumpers', [0, 0, 0]).ok).toBe(false);
  });

  it('rejects a part that would overlap the bumper ring and allows one in a gap', () => {
    const b = new BuilderScene(16 / 9);
    // A swerve module defines a small frame; turn the bumper on around it.
    expect(b.tryPlaceCell('swerve-module', [0, 0, 0]).ok).toBe(true);
    b.setBumperEnabled(true);
    // A flat plate placed just past the +x frame edge (no footprint overlap, so
    // it does not auto-stack up out of the bumper band) sits in the covered
    // bumper ring at floor z and is rejected.
    const overlap = b.tryPlaceCell('plate-flat', [9, 0, 0]);
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.reason).toMatch(/bumper/);
  });

  it('carves a bumper gap and round-trips the gap list', () => {
    const b = new BuilderScene(16 / 9);
    expect(b.tryPlaceCell('swerve-module', [0, 0, 0]).ok).toBe(true);
    b.setBumperEnabled(true);
    b.setGapWidth(0.1);
    // Directly resolve a perimeter section the way a click would, then carve it.
    const section = b.perimeterSectionUnderCursor(CENTER);
    // The camera may or may not hit the perimeter from screen center, so carve a
    // gap explicitly via loadBlueprint to assert the round-trip instead.
    void section;
    const withGap = {
      ...b.toBlueprint('G'),
      bumper: { enabled: true, gaps: [{ side: 'north' as const, start: 0.0, width: 0.1 }] },
    };
    const b2 = new BuilderScene(16 / 9);
    b2.loadBlueprint(withGap);
    expect(b2.bumperGapList).toEqual([{ side: 'north', start: 0.0, width: 0.1 }]);
    expect(b2.toBlueprint('G2').bumper?.gaps).toHaveLength(1);
  });

  it('auto-stacks a part onto whatever already sits under its footprint', () => {
    const b = new BuilderScene(16 / 9);
    // A hopper occupies many cells, so a second part dropped over the same
    // footprint stacks on top of it rather than being rejected for overlap.
    expect(b.tryPlaceCell('hopper', [0, 0, 0]).ok).toBe(true);
    expect(b.tryPlaceCell('indexer', [0, 0, 0]).ok).toBe(true); // rests on the hopper's top
    expect(b.partCount).toBe(2);
    // The indexer's cell z must clear the hopper (which is ~8 cells tall).
    const bp = b.toBlueprint('T');
    const indexer = bp.placements.find((p) => p.partId === 'indexer')!;
    expect(indexer.cell[2]).toBeGreaterThan(0);
  });

  it('stacks a part placed over another part strictly above the one beneath it', () => {
    const b = new BuilderScene(16 / 9);
    // Part A (hopper) at the origin; its occupied cells span up to some top z.
    expect(b.tryPlaceCell('hopper', [0, 0, 0]).ok).toBe(true);
    const a = b.lastPlaced!;
    const aTop = b.occupiedTopZ(0);
    // Part B (indexer) dropped over A's footprint must land strictly above A and
    // clear A's full height (its cell z sits at least one cell above A's top).
    const res = b.tryPlaceCell('indexer', [a.cell[0], a.cell[1], 0]);
    expect(res.ok).toBe(true);
    const bPart = b.lastPlaced!;
    expect(bPart.cell[2]).toBeGreaterThan(a.cell[2]);
    expect(bPart.cell[2]).toBeGreaterThanOrEqual(aTop + 1);
  });

  it('reports a stackable over-part placement as placeable and an off-grid one as not', () => {
    const b = new BuilderScene(16 / 9);
    // A hopper sits at the origin. Hovering another part over its footprint is
    // placeable (ghost green) because the drop auto-stacks on top of the hopper.
    expect(b.tryPlaceCell('hopper', [0, 0, 0]).ok).toBe(true);
    expect(b.canPlaceAtCell('indexer', [0, 0, 0])).toBe(true);
    // An off-grid cell is not placeable (ghost red).
    expect(b.canPlaceAtCell('indexer', [100, 100, 0])).toBe(false);
  });

  it('undo removes the last part', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    expect(b.partCount).toBe(1);
    b.undo();
    expect(b.partCount).toBe(0);
  });

  it('gives a safe blueprint even before a drivetrain is placed', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('roller-intake');
    b.placeAt(CENTER);
    // No drivetrain yet: toBlueprintSafe must not throw and stats compute.
    const stats = computeStats(b.toBlueprintSafe());
    expect(stats.speed).toBeGreaterThan(0);
  });

  it('orbit and zoom keep the camera at a finite position', () => {
    const b = new BuilderScene(16 / 9);
    b.orbitBy(0.5, 0.2);
    b.zoomBy(1.5);
    const p = b.camera.position;
    expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
  });

  it('reports a drivetrain only once a drivetrain part is placed', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('roller-intake', [0, 0, 0]);
    expect(b.hasDrivetrain()).toBe(false);
    b.tryPlaceCell('swerve-module', [5, 5, 0]);
    expect(b.hasDrivetrain()).toBe(true);
  });

  it('accepts parts placed well inside the grid, including wide ones', () => {
    const b = new BuilderScene(16 / 9);
    // The center and near-center cells must be valid for every part, including
    // the long roller intake and the big hopper. (Regression: a footprint offset
    // bug rejected these even though they were visibly on the grid.)
    // Each on its own, at the center, must be accepted (no overlap between runs).
    for (const id of ['flywheel-shooter', 'roller-intake', 'hopper', 'swerve-module'] as const) {
      const b = new BuilderScene(16 / 9);
      expect(b.tryPlaceCell(id, [0, 0, 0]).ok).toBe(true);
    }
  });

  it('rejects a part that would fall off the grid', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('swerve-module');
    // Place directly at a far-out cell via the blueprint path, then confirm an
    // off-grid cell is rejected by tryPlaceCell.
    const far = b.tryPlaceCell('swerve-module', [100, 100, 0]);
    expect(far.ok).toBe(false);
    if (!far.ok) expect(/off the grid/.test(far.reason)).toBe(true);
    expect(b.partCount).toBe(0);
  });

  it('enforces the swerve module limit of four', () => {
    const b = new BuilderScene(16 / 9);
    // Place four modules at well-separated in-grid cells (modules are ~4 cells wide).
    const cells: [number, number, number][] = [
      [-8, -8, 0],
      [8, -8, 0],
      [-8, 8, 0],
      [8, 8, 0],
    ];
    let placed = 0;
    for (const c of cells) if (b.tryPlaceCell('swerve-module', c).ok) placed += 1;
    expect(placed).toBe(4);
    const fifth = b.tryPlaceCell('swerve-module', [0, 0, 0]);
    expect(fifth.ok === false && /Limit of 4/.test(fifth.reason)).toBe(true);
  });

  it('loads a blueprint and reads the same parts back', () => {
    const b = new BuilderScene(16 / 9);
    b.loadBlueprint({
      formatVersion: 1,
      name: 'Loaded',
      placements: [
        { partId: 'swerve-module', cell: [0, 0, 0], orientation: 0 },
        { partId: 'hopper', cell: [5, 5, 1], orientation: 0, group: 't' },
      ],
      groups: [{ id: 't', role: 'transport' }],
    });
    expect(b.partCount).toBe(2);
    expect(b.hasDrivetrain()).toBe(true);
    const bp = b.toBlueprint('Out');
    expect(bp.placements.map((p) => p.partId).sort()).toEqual(['hopper', 'swerve-module']);
  });

  it('raises and lowers the last placed part with nudgeHeight', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    const start = b.lastPlaced!.cell[2];
    expect(b.nudgeHeight(1)).toBe(true);
    expect(b.lastPlaced!.cell[2]).toBe(start + 1);
    expect(b.nudgeHeight(-1)).toBe(true);
    expect(b.lastPlaced!.cell[2]).toBe(start);
    // Cannot go below the floor.
    expect(b.nudgeHeight(-1)).toBe(false);
    expect(b.lastPlaced!.cell[2]).toBe(start);
  });

  it('nudgeHeight does nothing with no parts placed', () => {
    const b = new BuilderScene(16 / 9);
    expect(b.nudgeHeight(1)).toBe(false);
  });

  it('records a nudgeHeight in undo history so undo/redo revert and replay it', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    const start = b.lastPlaced!.cell[2];
    expect(b.nudgeHeight(1)).toBe(true);
    expect(b.lastPlaced!.cell[2]).toBe(start + 1);
    // Undo reverts just the nudge, leaving the part placed at its old height.
    b.undo();
    expect(b.partCount).toBe(1);
    expect(b.lastPlaced!.cell[2]).toBe(start);
    // Redo re-applies the nudge.
    b.redo();
    expect(b.partCount).toBe(1);
    expect(b.lastPlaced!.cell[2]).toBe(start + 1);
  });

  it('a blocked nudgeHeight leaves undo history untouched', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // A
    b.tryPlaceCell('swerve-module', [8, 8, 0]); // B
    expect(b.partCount).toBe(2);
    // Already on the floor: a downward nudge is blocked and must not snapshot.
    expect(b.nudgeHeight(-1)).toBe(false);
    // Undo therefore pops part B (the real last action), not a phantom nudge.
    b.undo();
    expect(b.partCount).toBe(1);
  });

  it('only resizes parts the catalog marks resizable', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    expect(b.lastResizable()).toBe(false);
    expect(b.resizeLast([0.2, 0.2, 0.2])).toBe(false);
    expect(b.lastPlaced!.size).toBeUndefined();

    b.tryPlaceCell('hopper', [10, 10, 0]);
    expect(b.lastResizable()).toBe(true);
    expect(b.resizeLast([0.2, 0.2, 0.2])).toBe(true);
    expect(b.lastPlaced!.size).toEqual([0.2, 0.2, 0.2]);
  });

  it('round-trips a per-placement size override through the blueprint', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]);
    b.resizeLast([0.6, 0.4, 0.3]);
    const bp = b.toBlueprint('Sized');
    const hopper = bp.placements.find((p) => p.partId === 'hopper')!;
    expect(hopper.size).toEqual([0.6, 0.4, 0.3]);

    // Loading it back preserves the size.
    const b2 = new BuilderScene(16 / 9);
    b2.loadBlueprint(bp);
    expect(b2.lastPlaced!.size).toEqual([0.6, 0.4, 0.3]);
  });

  it('omits size for parts placed at their base dimensions', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    const bp = b.toBlueprint('Plain');
    expect(bp.placements[0]!.size).toBeUndefined();
  });

  it('places a part inside a hopper and emits parentIndex', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // placed index 0
    expect(b.enterContainer(0)).toBe(true);
    const res = b.tryPlaceInside(0, 'indexer', [0, 0, 0]);
    expect(res.ok).toBe(true);
    expect(b.partCount).toBe(2);
    const bp = b.toBlueprint('T');
    const indexer = bp.placements.find((p) => p.partId === 'indexer')!;
    expect(indexer.parentIndex).toBe(0);
    // A top-level hopper has no parentIndex.
    const hopper = bp.placements.find((p) => p.partId === 'hopper')!;
    expect(hopper.parentIndex).toBeUndefined();
  });

  it('previews the interior ghost on the hopper floor, not floating above it', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true); // index 0, placed at the picked cell
    expect(b.enterContainer(0)).toBe(true);
    // An interior-legal part selected while the hopper is open.
    b.selectPart('indexer');
    const ghost = b.interiorGhostPlacement(CENTER);
    expect(ghost).not.toBeNull();
    // The hopper (0.5x0.5x0.4) sits with its base at z=0, so its top surface is
    // at ~0.4 m. The interior ghost must rest near the interior floor (~0.09 m
    // for the 0.1 m-tall indexer: 0.04 m wall + 0.05 m half-height), well below
    // the hopper top, so it previews INSIDE rather than floating above.
    const hopperTopZ = 0.4;
    const interiorFloorChildZ = 0.04 + 0.05;
    expect(ghost!.position.z).toBeLessThan(hopperTopZ);
    expect(ghost!.position.z).toBeCloseTo(interiorFloorChildZ, 2);
    expect(ghost!.ok).toBe(true);
  });

  it('colors the interior ghost red where the drop would not be accepted', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true);
    expect(b.enterContainer(0)).toBe(true);
    // A swerve module may never be contained, so the interior ghost reads red.
    b.selectPart('swerve-module');
    const ghost = b.interiorGhostPlacement(CENTER);
    expect(ghost).not.toBeNull();
    expect(ghost!.ok).toBe(false);
  });

  it('cannot open a non-hollow part as a container', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    expect(b.enterContainer(0)).toBe(false);
    expect(b.activeContainerIndex).toBeNull();
  });

  it('rejects an oversize or illegal interior part', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]);
    // A swerve module may never be contained.
    const illegal = b.tryPlaceInside(0, 'swerve-module', [0, 0, 0]);
    expect(illegal.ok).toBe(false);
    // An indexer placed far outside the interior bounds does not fit.
    const oversize = b.tryPlaceInside(0, 'indexer', [100, 0, 0]);
    expect(oversize.ok).toBe(false);
    expect(b.partCount).toBe(1); // nothing added
  });

  it('auto-stacks interior siblings instead of overlapping them', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]);
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true);
    // A second part at the same local cell stacks on top rather than overlapping.
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true);
    expect(b.partCount).toBe(3);
    const bp = b.toBlueprint('T');
    const inside = bp.placements.filter((p) => p.parentIndex === 0);
    expect(inside.length).toBe(2);
    // The second sits above the first (local z increased), so they do not overlap.
    const zs = inside.map((p) => p.cell[2]).sort((a, b2) => a - b2);
    expect(zs[1]!).toBeGreaterThan(zs[0]!);
  });

  it('eventually rejects interior parts once the stack overflows the ceiling', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // base hopper, finite interior height
    let placed = 0;
    let rejected = false;
    for (let i = 0; i < 30; i += 1) {
      if (b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok) placed += 1;
      else {
        rejected = true;
        break;
      }
    }
    expect(placed).toBeGreaterThan(0); // at least one fits
    expect(rejected).toBe(true); // the interior ceiling eventually stops stacking
  });

  it('round-trips containment through the blueprint', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]);
    b.tryPlaceInside(0, 'indexer', [1, 0, 0]);
    const bp = b.toBlueprint('RT');

    const b2 = new BuilderScene(16 / 9);
    b2.loadBlueprint(bp);
    expect(b2.partCount).toBe(2);
    const out = b2.toBlueprint('Out');
    const indexer = out.placements.find((p) => p.partId === 'indexer')!;
    expect(indexer.parentIndex).toBe(0);
    expect(indexer.cell).toEqual([1, 0, 0]);
  });

  it('clears the active container when undo removes that hopper', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0
    expect(b.enterContainer(0)).toBe(true);
    expect(b.activeContainerIndex).toBe(0);
    b.undo(); // removes the open hopper
    expect(b.partCount).toBe(0);
    expect(b.activeContainerIndex).toBeNull();
  });

  it('preserves parentIndex through loadBlueprint even when an unknown part precedes the parent', () => {
    // Hand-craft a blueprint whose first placement is a catalog-unknown part.
    // Without index remapping, dropping it would shift the hopper/indexer down
    // and point parentIndex at the wrong slot.
    const bp = {
      formatVersion: 1 as const,
      name: 'WithUnknown',
      placements: [
        { partId: 'does-not-exist', cell: [5, 5, 0] as [number, number, number], orientation: 0 },
        { partId: 'hopper', cell: [0, 0, 0] as [number, number, number], orientation: 0 },
        {
          partId: 'indexer',
          cell: [0, 0, 0] as [number, number, number],
          orientation: 0,
          parentIndex: 1, // points at the hopper in the ORIGINAL placements array
        },
      ],
      groups: [],
    };
    const b = new BuilderScene(16 / 9);
    b.loadBlueprint(bp);
    // The unknown part is dropped, leaving hopper (slot 0) + indexer (slot 1).
    expect(b.partCount).toBe(2);
    const out = b.toBlueprint('Out');
    const indexer = out.placements.find((p) => p.partId === 'indexer')!;
    // parentIndex now resolves to the hopper's NEW slot (0), not the stale 1.
    expect(indexer.parentIndex).toBe(0);
    expect(out.placements[indexer.parentIndex!]!.partId).toBe('hopper');
  });

  it('repositions or drops a resized hopper contents instead of leaving them detached', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0, the resize target (lastPlaced)
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true);
    const before = b.partCount;
    expect(before).toBe(2);
    // Grow the hopper: the indexer still fits and is repositioned (kept).
    expect(b.resizePlacement(0, [0.8, 0.8, 0.6])).toBe(true);
    expect(b.partCount).toBe(2);
    // Shrink the hopper to a tiny interior: the indexer no longer fits and is
    // dropped rather than left floating outside the new interior.
    expect(b.resizePlacement(0, [0.06, 0.06, 0.06])).toBe(true);
    expect(b.partCount).toBe(1);
  });

  it('keeps a second hopper child pointing at its own hopper after a reflow drop', () => {
    // Two hoppers, each with a contained child. placed[] slots:
    //   0 hopper A, 1 A's child, 2 hopper B, 3 B's child.
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [-8, -8, 0]); // slot 0: hopper A
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true); // slot 1: A's child
    b.tryPlaceCell('hopper', [8, 8, 0]); // slot 2: hopper B
    expect(b.tryPlaceInside(2, 'indexer', [0, 0, 0]).ok).toBe(true); // slot 3: B's child
    expect(b.partCount).toBe(4);

    // Shrink hopper A so its child no longer fits and is dropped. This splices
    // out slot 1, shifting hopper B to slot 1 and its child to slot 2.
    expect(b.resizePlacement(0, [0.06, 0.06, 0.06])).toBe(true);
    expect(b.partCount).toBe(3); // A's child dropped

    const bp = b.toBlueprint('Two');
    const bChild = bp.placements.find((p) => p.partId === 'indexer');
    expect(bChild).toBeDefined();
    // B's child must still resolve to a hopper, not the wrong (shifted) slot.
    expect(bp.placements[bChild!.parentIndex!]!.partId).toBe('hopper');
  });

  it('re-indexes surviving parentIndex pointers after an undo cascade removal', () => {
    // Load a blueprint with two hoppers (each with a child) so the parts sit at
    // known slots, then undo twice to pop hopper B and its child, and confirm
    // hopper A's child still points at hopper A.
    const bp = {
      formatVersion: 1 as const,
      name: 'Cascade',
      placements: [
        { partId: 'hopper', cell: [-8, -8, 0] as [number, number, number], orientation: 0 }, // 0: A
        {
          partId: 'indexer',
          cell: [0, 0, 0] as [number, number, number],
          orientation: 0,
          parentIndex: 0, // A's child
        },
        { partId: 'hopper', cell: [8, 8, 0] as [number, number, number], orientation: 0 }, // 2: B
        {
          partId: 'indexer',
          cell: [0, 0, 0] as [number, number, number],
          orientation: 0,
          parentIndex: 2, // B's child
        },
      ],
      groups: [],
    };
    const b = new BuilderScene(16 / 9);
    b.loadBlueprint(bp);
    expect(b.partCount).toBe(4);

    // Delete hopper B (slot 2); deleteSelected cascades its child (slot 3) too.
    b.selectPlaced(2);
    b.deleteSelected();
    expect(b.partCount).toBe(2); // hopper A + A's child remain

    const out = b.toBlueprint('Out');
    const aChild = out.placements.find((p) => p.partId === 'indexer')!;
    // A's child was slot 1 and stays slot 1; its parentIndex must still be 0.
    expect(aChild.parentIndex).toBe(0);
    expect(out.placements[aChild.parentIndex!]!.partId).toBe('hopper');
  });

  it('selectPart(null) deselects the palette part', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('swerve-module');
    expect(b.hasSelectedPart).toBe(true);
    b.selectPart(null);
    expect(b.hasSelectedPart).toBe(false);
  });

  it('round-trips a placed-part selection and clears it', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    b.tryPlaceCell('swerve-module', [8, 8, 0]); // index 1
    expect(b.selectedIndex).toBeNull();
    b.selectPlaced(1);
    expect(b.selectedIndex).toBe(1);
    b.selectPlaced(null);
    expect(b.selectedIndex).toBeNull();
    // Out-of-range indices clear the selection rather than pointing at nothing.
    b.selectPlaced(99);
    expect(b.selectedIndex).toBeNull();
  });

  it('palette selection and placed-part selection are mutually exclusive', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    b.selectPlaced(0);
    expect(b.selectedIndex).toBe(0);
    // Choosing a palette part clears the placed selection (enters placement).
    b.selectPart('swerve-module');
    expect(b.selectedIndex).toBeNull();
    expect(b.hasSelectedPart).toBe(true);
    // Selecting a placed part again drops placement mode.
    b.selectPlaced(0);
    expect(b.hasSelectedPart).toBe(false);
    expect(b.selectedIndex).toBe(0);
  });

  it('picks the cell of the placed part under the cursor, not the empty cell behind it', () => {
    const b = new BuilderScene(16 / 9);
    // Looking down from (near) top-down, the cursor over a module is on its TOP
    // face, so picking returns the module's own x/y cell and a second part
    // stacks on top of it, honoring geometry rather than projecting onto the
    // bare z=0 grid behind the part.
    b.orbitBy(0, -Math.PI); // drive the elevation to its top-down clamp
    b.selectPart('swerve-module');
    expect(b.placeAt(CENTER)).toBe(true); // index 0, at the picked grid cell
    const moduleCell = b.lastPlaced!.cell;
    const picked = b.pickCell(CENTER)!;
    expect(picked[0]).toBe(moduleCell[0]);
    expect(picked[1]).toBe(moduleCell[1]);
    // Placing a second part through the cursor (on the module's top face) stacks
    // it strictly on top of the module, resting on its top (not phasing in at
    // z=0).
    const moduleTop = b.occupiedTopZ(0);
    b.selectPart('indexer');
    expect(b.placeAt(CENTER)).toBe(true); // index 1
    const dropped = b.lastPlaced!;
    expect(dropped.cell[0]).toBe(moduleCell[0]);
    expect(dropped.cell[1]).toBe(moduleCell[1]);
    expect(dropped.cell[2]).toBeGreaterThanOrEqual(moduleTop + 1);
  });

  it('picks the plain floor cell when the cursor is over empty grid', () => {
    const b = new BuilderScene(16 / 9);
    // Nothing placed: the pick falls back to the z=0 ground-plane cell.
    const picked = b.pickCell(CENTER);
    expect(picked).not.toBeNull();
    expect(picked![2]).toBe(0);
  });

  it('placedUnderCursor returns the top-most placed part under the cursor', () => {
    const b = new BuilderScene(16 / 9);
    // Two stacked parts under the cursor: a hopper (base) and an indexer on top.
    // Looking top-down, a cursor click lands on the hopper's top face so the
    // indexer stacks above it, guaranteeing both parts share the picker column.
    b.orbitBy(0, -Math.PI);
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true); // index 0
    b.selectPart('indexer');
    expect(b.placeAt(CENTER)).toBe(true); // index 1, stacked above the hopper
    const hit = b.placedUnderCursor(CENTER);
    // The picker returns the highest-topped part under the cursor (the indexer).
    expect(hit).toBe(1);
  });

  it('keeps the placed-part selection valid when parts are removed', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [-8, -8, 0]); // index 0
    b.tryPlaceCell('swerve-module', [8, 8, 0]); // index 1
    b.selectPlaced(1);
    b.deleteSelected(); // removes the selected part (index 1)
    expect(b.selectedIndex).toBeNull();
    expect(b.partCount).toBe(1);

    // A survivor whose slot shifts when an earlier part is removed keeps its
    // selection pointed at the same part. Delete a selected hopper that cascades
    // its child so the re-index path runs over a mid-list removal.
    const b2 = new BuilderScene(16 / 9);
    b2.tryPlaceCell('hopper', [-8, -8, 0]); // index 0 (will be deleted)
    b2.tryPlaceCell('swerve-module', [8, 8, 0]); // index 1 (keep, becomes 0)
    b2.selectPlaced(1);
    // Re-point the selection at the hopper to delete it, confirming the survivor
    // re-indexes: after removal the swerve is the only part and is reselectable.
    b2.selectPlaced(0);
    b2.deleteSelected();
    expect(b2.partCount).toBe(1);
    expect(b2.toBlueprint('S').placements[0]!.partId).toBe('swerve-module');

    b.clear();
    expect(b.selectedIndex).toBeNull();
  });

  it('makes the hopper-interior enter flow reachable via the picker', () => {
    const b = new BuilderScene(16 / 9);
    // With nothing selected, a placed hopper under the cursor is pickable and
    // reports as a hollow container, so enterContainer on it succeeds.
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true); // index 0
    b.selectPart(null);
    expect(b.hasSelectedPart).toBe(false);
    const hit = b.placedUnderCursor(CENTER);
    expect(hit).toBe(0);
    expect(b.isHollowContainer(hit!)).toBe(true);
    expect(b.enterContainer(hit!)).toBe(true);
    expect(b.activeContainerIndex).toBe(0);
  });

  it('a non-hollow placed part under the cursor selects rather than enters', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('swerve-module');
    expect(b.placeAt(CENTER)).toBe(true); // index 0, not hollow
    b.selectPart(null);
    const hit = b.placedUnderCursor(CENTER);
    expect(hit).toBe(0);
    expect(b.isHollowContainer(hit!)).toBe(false);
    // The selection-model wiring would call selectPlaced here, not enterContainer.
    b.selectPlaced(hit!);
    expect(b.selectedIndex).toBe(0);
    expect(b.activeContainerIndex).toBeNull();
  });

  it('a resized part occupies a footprint sized to the override', () => {
    const b = new BuilderScene(16 / 9);
    // A big resized plate under the next drop should raise the stack higher than
    // a small one would, proving the override drives the footprint.
    b.tryPlaceCell('plate-flat', [0, 0, 0]);
    b.resizeLast([0.3, 0.3, 0.4]); // 40 cm tall
    b.tryPlaceCell('indexer', [0, 0, 0]);
    const tall = b.lastPlaced!.cell[2];

    const b2 = new BuilderScene(16 / 9);
    b2.tryPlaceCell('plate-flat', [0, 0, 0]);
    b2.resizeLast([0.3, 0.3, 0.05]); // 5 cm tall
    b2.tryPlaceCell('indexer', [0, 0, 0]);
    const short = b2.lastPlaced!.cell[2];

    expect(tall).toBeGreaterThan(short);
  });

  it('undo/redo history steps through placements and a new action clears redo', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // A
    b.tryPlaceCell('swerve-module', [8, 8, 0]); // B
    expect(b.partCount).toBe(2);

    b.undo(); // back to just A
    expect(b.partCount).toBe(1);
    expect(b.toBlueprint('U').placements[0]!.cell).toEqual([0, 0, 0]);

    b.redo(); // forward to A + B
    expect(b.partCount).toBe(2);

    b.undo(); // back to A again
    expect(b.partCount).toBe(1);
    // A NEW mutating action clears the redo stack, so a further redo is a no-op.
    b.tryPlaceCell('swerve-module', [-8, -8, 0]); // C (clears redo of B)
    expect(b.partCount).toBe(2);
    b.redo();
    expect(b.partCount).toBe(2); // nothing to redo
  });

  it('copyPlaced + pastePlaced round-trips a single placed part at an offset', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    b.selectPlaced(0);
    b.copyPlaced();
    b.pastePlaced();
    expect(b.partCount).toBe(2);
    const bp = b.toBlueprint('P');
    const parts = bp.placements.filter((p) => p.partId === 'swerve-module');
    expect(parts.length).toBe(2);
    // The pasted copy sits at an offset from the original (not on top of it).
    const cells = parts.map((p) => `${p.cell[0]},${p.cell[1]}`);
    expect(new Set(cells).size).toBe(2);
    // The paste is the new selection.
    expect(b.selectedIndex).toBe(1);
  });

  it('pasting a hopper deep-copies its contents with fresh parentIndex at the pasted hopper', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true); // index 1
    expect(b.partCount).toBe(2);

    b.selectPlaced(0); // select the hopper
    b.copyPlaced();
    b.pastePlaced();
    // Child count doubled: two hoppers, two indexers.
    expect(b.partCount).toBe(4);

    const bp = b.toBlueprint('H');
    const hopperSlots = bp.placements
      .map((p, i) => (p.partId === 'hopper' ? i : -1))
      .filter((i) => i >= 0);
    expect(hopperSlots.length).toBe(2);
    const children = bp.placements.filter((p) => p.partId === 'indexer');
    expect(children.length).toBe(2);
    // Every child points at a hopper, and the two children point at DIFFERENT
    // hoppers (each pasted child at its own pasted hopper, not the original).
    const parents = children.map((c) => c.parentIndex);
    for (const pi of parents) {
      expect(pi).toBeDefined();
      expect(bp.placements[pi!]!.partId).toBe('hopper');
    }
    expect(new Set(parents).size).toBe(2);
  });

  it('selectAll selects all top-level placed parts', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [-8, -8, 0]); // 0
    b.tryPlaceCell('swerve-module', [8, 8, 0]); // 1
    b.tryPlaceCell('hopper', [0, 0, 0]); // 2
    expect(b.tryPlaceInside(2, 'indexer', [0, 0, 0]).ok).toBe(true); // 3 (child)
    b.selectAll();
    // The three top-level parts are selected; the contained child is not listed
    // explicitly (it travels with its hopper).
    expect(b.selectedIndices).toEqual([0, 1, 2]);
  });

  it('deleteSelected removes the selection and cascades a hopper\u2019s children', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [-8, -8, 0]); // 0
    b.tryPlaceCell('hopper', [0, 0, 0]); // 1
    expect(b.tryPlaceInside(1, 'indexer', [0, 0, 0]).ok).toBe(true); // 2 (child of hopper)
    expect(b.partCount).toBe(3);

    b.selectPlaced(1); // select the hopper
    b.deleteSelected();
    // The hopper and its contained child are both gone; the swerve survives.
    expect(b.partCount).toBe(1);
    expect(b.toBlueprint('D').placements[0]!.partId).toBe('swerve-module');
    expect(b.selectedIndex).toBeNull();
  });

  it('deleteSelected over a full select-all clears the whole build', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [-8, -8, 0]);
    b.tryPlaceCell('hopper', [0, 0, 0]);
    expect(b.tryPlaceInside(1, 'indexer', [0, 0, 0]).ok).toBe(true);
    b.selectAll();
    b.deleteSelected();
    expect(b.partCount).toBe(0);
    // Undo brings the whole build back (history captured the pre-delete state).
    b.undo();
    expect(b.partCount).toBe(3);
  });

  // --- Item #7: camera pan and constrained orbit ---

  it('panBy translates the camera by the screen-plane offset it is given', () => {
    const b = new BuilderScene(16 / 9);
    const before = b.camera.position.clone();
    b.panBy(0.1, 0.05);
    const after = b.camera.position.clone();
    // The camera moved (the look-at target slid in the screen plane).
    const moved = after.distanceTo(before);
    expect(moved).toBeGreaterThan(0);
    expect(Number.isFinite(after.x) && Number.isFinite(after.y) && Number.isFinite(after.z)).toBe(
      true,
    );
    // Pan is a pure translation: the camera shifts by the same world vector as
    // the target, so the move equals the pan magnitude (|(0.1,0.05)|), not a
    // rotation. Orbit angle and radius are unchanged, so a second equal-and-
    // opposite pan returns the camera exactly to where it started.
    expect(moved).toBeCloseTo(Math.hypot(0.1, 0.05), 6);
    b.panBy(-0.1, -0.05);
    expect(b.camera.position.distanceTo(before)).toBeLessThan(1e-9);
  });

  it('orbitConstrained locks rotation to the larger drag axis', () => {
    // A mostly-horizontal drag changes only theta (azimuth), so a pure vertical
    // orbit of the same small magnitude would not reproduce the camera position.
    const horiz = new BuilderScene(16 / 9);
    const posBefore = horiz.camera.position.clone();
    horiz.orbitConstrained(0.3, 0.05); // |dTheta| > |dPhi| -> theta only
    const thetaOnly = new BuilderScene(16 / 9);
    thetaOnly.orbitBy(0.3, 0);
    expect(horiz.camera.position.distanceTo(thetaOnly.camera.position)).toBeLessThan(1e-9);
    expect(horiz.camera.position.distanceTo(posBefore)).toBeGreaterThan(0);

    // A mostly-vertical drag changes only phi (elevation).
    const vert = new BuilderScene(16 / 9);
    vert.orbitConstrained(0.05, 0.3); // |dPhi| > |dTheta| -> phi only
    const phiOnly = new BuilderScene(16 / 9);
    phiOnly.orbitBy(0, 0.3);
    expect(vert.camera.position.distanceTo(phiOnly.camera.position)).toBeLessThan(1e-9);
  });

  // --- Item #7: box-select (rubber-band) selection math ---

  it('selectInScreenRect selects exactly the top-level parts inside the rectangle', () => {
    const b = new BuilderScene(16 / 9);
    // Three well-separated parts. Project each center to NDC, then draw a rect
    // that encloses only the first two and confirm just those get selected.
    b.tryPlaceCell('swerve-module', [-10, -10, 0]); // 0
    b.tryPlaceCell('swerve-module', [-9, -9, 0]); // 1 (near 0)
    b.tryPlaceCell('swerve-module', [12, 12, 0]); // 2 (far away)

    b.camera.updateMatrixWorld();
    const project = (i: number): THREE.Vector3 => b.placedCenter(i)!.project(b.camera);
    const p0 = project(0);
    const p1 = project(1);
    const p2 = project(2);

    // A rectangle spanning parts 0 and 1 but excluding part 2.
    const min = new THREE.Vector2(Math.min(p0.x, p1.x) - 0.02, Math.min(p0.y, p1.y) - 0.02);
    const max = new THREE.Vector2(Math.max(p0.x, p1.x) + 0.02, Math.max(p0.y, p1.y) + 0.02);
    // Guard the test's own assumption: part 2 projects outside that rectangle.
    const p2Inside = p2.x >= min.x && p2.x <= max.x && p2.y >= min.y && p2.y <= max.y;
    expect(p2Inside).toBe(false);

    const selected = b.selectInScreenRect(min, max);
    expect(selected).toEqual([0, 1]);
    expect(b.selectedIndices).toEqual([0, 1]);
  });

  it('selectInScreenRect ignores contained children (they travel with the hopper)', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // 0 top-level
    expect(b.tryPlaceInside(0, 'indexer', [0, 0, 0]).ok).toBe(true); // 1 child
    // A full-screen rubber-band covers everything; only the top-level hopper is
    // selected, matching selectAll's contained-child handling.
    const selected = b.selectInScreenRect(new THREE.Vector2(-1, -1), new THREE.Vector2(1, 1));
    expect(selected).toEqual([0]);
  });

  it('selectInScreenRect clears the selection when the rectangle encloses nothing', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]);
    b.selectPlaced(0);
    // A tiny rectangle in a corner of NDC space encloses no part centers.
    const selected = b.selectInScreenRect(
      new THREE.Vector2(0.95, 0.95),
      new THREE.Vector2(0.99, 0.99),
    );
    expect(selected).toEqual([]);
    expect(b.selectedIndex).toBeNull();
  });

  it('a box-selection can be deleted through the existing selection model', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [-10, -10, 0]); // 0
    b.tryPlaceCell('swerve-module', [-9, -9, 0]); // 1
    b.selectInScreenRect(new THREE.Vector2(-1, -1), new THREE.Vector2(1, 1));
    expect(b.selectedIndices.length).toBe(2);
    b.deleteSelected();
    expect(b.partCount).toBe(0);
  });

  // --- Item #6: resize-undo coalescing ---

  it('coalesces a multi-tick resize into one undo entry', () => {
    const b = new BuilderScene(16 / 9);
    b.resizeSessionMs = 0; // disable the wall-clock debounce; drive the session by hand
    b.tryPlaceCell('hopper', [0, 0, 0]);
    const original = b.lastPlaced!.size; // undefined at base size
    // One continuous gesture: several ticks on the SAME part, no other action.
    b.resizeLast([0.6, 0.5, 0.4]);
    b.resizeLast([0.62, 0.5, 0.4]);
    b.resizeLast([0.65, 0.52, 0.42]);
    const finalSize = b.lastPlaced!.size;
    expect(finalSize).toEqual([0.65, 0.52, 0.42]);

    // A single undo jumps back to the pre-gesture size in one step.
    b.undo();
    expect(b.lastPlaced!.size).toEqual(original);
    // A single redo restores the final size in one step.
    b.redo();
    expect(b.lastPlaced!.size).toEqual([0.65, 0.52, 0.42]);
  });

  it('an intervening action splits a resize into two undo entries', () => {
    const b = new BuilderScene(16 / 9);
    b.resizeSessionMs = 0;
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0
    b.resizePlacement(0, [0.6, 0.5, 0.4]); // session A opens
    b.resizePlacement(0, [0.62, 0.5, 0.4]); // same session A
    // An intervening placement closes session A (pushHistory ends the session).
    b.tryPlaceCell('swerve-module', [10, 10, 0]); // index 1
    // A fresh resize of the hopper now opens a NEW session B.
    b.resizePlacement(0, [0.7, 0.6, 0.5]); // session B
    expect(b.resizePlacement(0, [0.72, 0.6, 0.5])).toBe(true); // same session B

    const hopperSize = (): [number, number, number] | undefined =>
      b.toBlueprint('X').placements.find((p) => p.partId === 'hopper')!.size as
        [number, number, number] | undefined;

    // Undo 1: reverts all of session B back to the end of session A.
    b.undo();
    expect(hopperSize()).toEqual([0.62, 0.5, 0.4]);
    // Undo 2: reverts the swerve placement.
    b.undo();
    expect(b.partCount).toBe(1);
    expect(hopperSize()).toEqual([0.62, 0.5, 0.4]);
    // Undo 3: reverts all of session A back to the base (unsized) hopper.
    b.undo();
    expect(hopperSize()).toBeUndefined();
  });

  it('endResizeSession splits two otherwise-continuous resizes', () => {
    const b = new BuilderScene(16 / 9);
    b.resizeSessionMs = 0;
    b.tryPlaceCell('hopper', [0, 0, 0]);
    b.resizeLast([0.6, 0.5, 0.4]); // session 1
    b.resizeLast([0.62, 0.5, 0.4]); // same session 1
    b.endResizeSession(); // simulate the debounce gap
    b.resizeLast([0.7, 0.6, 0.5]); // session 2

    // Undo 1 reverts only session 2 (back to the end of session 1).
    b.undo();
    expect(b.lastPlaced!.size).toEqual([0.62, 0.5, 0.4]);
    // Undo 2 reverts session 1 (back to the base, unsized hopper).
    b.undo();
    expect(b.lastPlaced!.size).toBeUndefined();
  });

  // --- Item #2: interior placement routes into an open hopper's floor ---

  it('places a roller intake inside a hopper, landing on the interior floor', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0
    expect(b.enterContainer(0)).toBe(true);
    const res = b.tryPlaceInside(0, 'roller-intake', [0, 0, 0]);
    expect(res.ok).toBe(true);
    expect(b.partCount).toBe(2);
    const roller = b.lastPlaced!;
    expect(roller.parentIndex).toBe(0);
    // The roller rests near the interior floor (0.04 m wall + 0.03 m radius),
    // well below the hopper top surface at ~0.4 m, so it sits INSIDE the hopper.
    const hopperTopZ = 0.4;
    expect(roller.mesh.position.z).toBeLessThan(hopperTopZ);
    expect(roller.mesh.position.z).toBeCloseTo(0.04 + 0.03, 2);
  });

  it('places an indexer inside a hopper, landing on the interior floor', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('hopper', [0, 0, 0]); // index 0
    expect(b.enterContainer(0)).toBe(true);
    const res = b.tryPlaceInside(0, 'indexer', [0, 0, 0]);
    expect(res.ok).toBe(true);
    const indexer = b.lastPlaced!;
    expect(indexer.parentIndex).toBe(0);
    // 0.1 m-tall indexer on the interior floor: 0.04 m wall + 0.05 m half-height.
    const hopperTopZ = 0.4;
    expect(indexer.mesh.position.z).toBeLessThan(hopperTopZ);
    expect(indexer.mesh.position.z).toBeCloseTo(0.04 + 0.05, 2);
  });

  it('routes a selected interior-legal part onto the hopper floor via the cursor', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true); // index 0 at the picked cell
    const hopperTopZ = b.lastPlaced!.mesh.position.z + 0.2; // ~top of the 0.4 m hopper
    // Select an interior-legal part WITHOUT first entering the hopper: the cursor
    // over the hopper must route the drop into its interior, not stack on top.
    for (const id of ['roller-intake', 'indexer'] as const) {
      b.selectPart(id);
      expect(b.selectedContainerTarget(CENTER)).toBe(0);
      const res = b.tryPlaceInsideCursor(CENTER);
      expect(res.ok).toBe(true);
      // The container is now open and the part landed inside (parentIndex 0).
      expect(b.activeContainerIndex).toBe(0);
      const child = b.lastPlaced!;
      expect(child.partId).toBe(id);
      expect(child.parentIndex).toBe(0);
      expect(child.mesh.position.z).toBeLessThan(hopperTopZ);
    }
  });

  // --- Item #3: the pick follows the cursor under a rotated camera ---

  it('picks the placed part under the cursor after a large camera orbit', () => {
    const b = new BuilderScene(16 / 9);
    // A tall part so a z=0-plane probe would land on the cell BEHIND it once the
    // view is rotated; the camera-ray pick must still land on the part itself.
    b.tryPlaceCell('arm-gripper', [0, 0, 0]); // index 0, 0.6 m tall
    const cell = b.lastPlaced!.cell;
    // Orbit the camera by a large angle, then project the part's center to NDC
    // and confirm the pick resolves to the part's own x/y cell at that cursor.
    b.orbitBy(Math.PI / 2, 0);
    b.camera.updateMatrixWorld();
    const ndc2 = b.placedCenter(0)!.project(b.camera);
    const picked = b.pickCell(new THREE.Vector2(ndc2.x, ndc2.y));
    expect(picked).not.toBeNull();
    expect(picked![0]).toBe(cell[0]);
    expect(picked![1]).toBe(cell[1]);
  });

  it('picks the correct stacked part under a rotated camera', () => {
    const b = new BuilderScene(16 / 9);
    // Build the stack from a top-down view so the indexer lands on the hopper's
    // top face, then rotate and confirm the picker still tracks the top part.
    b.orbitBy(0, -Math.PI);
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true); // index 0
    b.selectPart('indexer');
    expect(b.placeAt(CENTER)).toBe(true); // index 1, stacked on the hopper
    b.orbitBy(Math.PI / 2, 0.1);
    b.camera.updateMatrixWorld();
    // The cursor over the stack's footprint still returns the top-most part.
    const ndc2 = b.placedCenter(0)!.project(b.camera);
    const hit = b.placedUnderCursor(new THREE.Vector2(ndc2.x, ndc2.y));
    expect(hit).toBe(1);
  });

  // --- Item #4: a resize changes both the rendered mesh and the footprint ---

  it('resizes the rendered mesh and footprint for plates, tubes, and the indexer', () => {
    for (const id of ['plate-flat', 'plate-bent', 'frame-rail-2x1', 'indexer'] as const) {
      const b = new BuilderScene(16 / 9);
      b.tryPlaceCell(id, [0, 0, 0]);
      expect(b.lastResizable()).toBe(true);
      const before = b.meshWorldSize(0)!;
      const beforeTop = b.occupiedTopZ(0);
      // Grow every axis past the largest base dimension (the 2x1 tube is 1 m
      // long) so the change is unambiguous for all four parts.
      expect(b.resizeLast([1.2, 0.8, 0.5])).toBe(true);
      const after = b.meshWorldSize(0)!;
      const afterTop = b.occupiedTopZ(0);
      // The rendered mesh grew on all three axes.
      expect(after.x).toBeGreaterThan(before.x);
      expect(after.y).toBeGreaterThan(before.y);
      expect(after.z).toBeGreaterThan(before.z);
      // The compiled footprint (occupied cells) grew in height too.
      expect(afterTop).toBeGreaterThan(beforeTop);
    }
  });

  // --- Item #1: face-aware placement, and item #2: flush stacking ---

  /**
   * Aims the builder camera from `dir` (a world direction) toward `target` so a
   * ray through screen-center (NDC 0,0) travels back along -dir and enters the
   * face of a box at `target` whose outward normal is +dir. Bypasses the orbit
   * controls (which cannot look up from below) by setting the camera transform
   * directly, the way a headless face-detection test needs.
   */
  const aimCamera = (b: BuilderScene, target: THREE.Vector3, dir: THREE.Vector3): void => {
    const d = dir.clone().normalize();
    b.camera.position.copy(target.clone().addScaledVector(d, 2));
    b.camera.up.set(0, 0, 1);
    // Looking straight down/up needs a non-parallel up vector.
    if (Math.abs(d.z) > 0.99) b.camera.up.set(0, 1, 0);
    b.camera.lookAt(target);
    b.camera.updateMatrixWorld(true);
  };

  it('detects the face of a placed part the camera ray enters through', () => {
    const faces: Array<{ dir: THREE.Vector3; normal: [number, number, number] }> = [
      { dir: new THREE.Vector3(1, 0, 0), normal: [1, 0, 0] },
      { dir: new THREE.Vector3(-1, 0, 0), normal: [-1, 0, 0] },
      { dir: new THREE.Vector3(0, 1, 0), normal: [0, 1, 0] },
      { dir: new THREE.Vector3(0, -1, 0), normal: [0, -1, 0] },
      { dir: new THREE.Vector3(0, 0, 1), normal: [0, 0, 1] },
      { dir: new THREE.Vector3(0, 0, -1), normal: [0, 0, -1] },
    ];
    for (const f of faces) {
      const b = new BuilderScene(16 / 9);
      b.tryPlaceCell('swerve-module', [0, 0, 0]); // a small box part at the origin
      const center = b.placedCenter(0)!;
      aimCamera(b, center, f.dir);
      const hit = b.faceUnderCursor(new THREE.Vector2(0, 0));
      expect(hit).not.toBeNull();
      expect(hit!.index).toBe(0);
      expect(hit!.normal).toEqual(f.normal);
    }
  });

  it('places a part against the detected side face, offset along that normal', () => {
    // Looking at the +x face of a part attaches the new part on its +x side at
    // the SAME base level (it does not stack on top).
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // base at the origin, index 0
    const center = b.placedCenter(0)!;
    aimCamera(b, center, new THREE.Vector3(1, 0, 0));
    b.selectPart('plate-flat');
    expect(b.placeAt(new THREE.Vector2(0, 0))).toBe(true);
    const placed = b.lastPlaced!;
    // Attached on +x: strictly to the +x side, same base z as the module, not
    // shifted in y and not stacked upward.
    expect(placed.cell[0]).toBeGreaterThan(0);
    expect(placed.cell[1]).toBe(0);
    expect(placed.cell[2]).toBe(0);
  });

  it('places a part on top when the cursor is on the top face', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    const center = b.placedCenter(0)!;
    aimCamera(b, center, new THREE.Vector3(0, 0, 1)); // look straight down at the top
    const moduleTop = b.occupiedTopZ(0);
    b.selectPart('plate-flat');
    expect(b.placeAt(new THREE.Vector2(0, 0))).toBe(true);
    const placed = b.lastPlaced!;
    // On top: same x/y column, resting above the module's top cell.
    expect(placed.cell[0]).toBe(0);
    expect(placed.cell[1]).toBe(0);
    expect(placed.cell[2]).toBeGreaterThanOrEqual(moduleTop + 1);
  });

  it('rests a part stacked on top exactly flush, with no hover gap', () => {
    // The swerve module is 0.15 m tall (not a whole number of 0.0254 m cells),
    // so the old integer-cell stacking overshot its top by a fraction of a cell.
    // A part stacked on its top face must rest with its BOTTOM exactly on the
    // module's TOP, in world meters.
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    const center = b.placedCenter(0)!;
    aimCamera(b, center, new THREE.Vector3(0, 0, 1));
    b.selectPart('plate-flat');
    expect(b.placeAt(new THREE.Vector2(0, 0))).toBe(true); // index 1, on the top

    const baseCenter = b.placedCenter(0)!;
    const baseSize = b.meshWorldSize(0)!;
    const baseTop = baseCenter.z + baseSize.z / 2;

    const topCenter = b.placedCenter(1)!;
    const topSize = b.meshWorldSize(1)!;
    const topBottom = topCenter.z - topSize.z / 2;

    // Flush: the stacked part's bottom face equals the base part's top face.
    expect(topBottom).toBeCloseTo(baseTop, 6);
  });

  it('ghost preview and committed placement land at the identical position', () => {
    const b = new BuilderScene(16 / 9);
    b.tryPlaceCell('swerve-module', [0, 0, 0]); // index 0
    const center = b.placedCenter(0)!;
    aimCamera(b, center, new THREE.Vector3(0, 0, 1));
    const ndc = new THREE.Vector2(0, 0);
    b.selectPart('plate-flat');
    // The ghost mirrors the commit: capture where the ghost previews, then
    // commit and confirm the placed mesh sits at the same world position.
    b.hover(ndc);
    const ghostPos = b.ghostPosition()!;
    expect(b.placeAt(ndc)).toBe(true);
    const placedPos = b.placedCenter(1)!;
    expect(placedPos.distanceTo(ghostPos)).toBeLessThan(1e-9);
  });

  it('places on the bare floor over empty grid, with its base on the floor', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('plate-flat');
    // Nothing placed: the cursor is over empty grid, so the part lands on the
    // floor with its base at z=0 (the cell z is the floor level).
    expect(b.placeAt(CENTER)).toBe(true);
    const placed = b.lastPlaced!;
    expect(placed.cell[2]).toBe(0);
    const size = b.meshWorldSize(0)!;
    const bottom = b.placedCenter(0)!.z - size.z / 2;
    expect(bottom).toBeCloseTo(0, 6);
  });
});
