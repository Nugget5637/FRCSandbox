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

  it('auto-stacks a part onto whatever already sits under its footprint', () => {
    const b = new BuilderScene(16 / 9);
    // A hopper occupies many cells, so a second part at the same spot stacks on
    // top of it rather than being rejected for overlap.
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true);
    b.selectPart('indexer');
    expect(b.placeAt(CENTER)).toBe(true); // rests on the hopper's top
    expect(b.partCount).toBe(2);
    // The indexer's cell z must clear the hopper (which is ~8 cells tall).
    const bp = b.toBlueprint('T');
    const indexer = bp.placements.find((p) => p.partId === 'indexer')!;
    expect(indexer.cell[2]).toBeGreaterThan(0);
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
});
