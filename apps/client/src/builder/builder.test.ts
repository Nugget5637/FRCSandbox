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

  it('refuses to place a part overlapping another', () => {
    const b = new BuilderScene(16 / 9);
    // A hopper occupies many cells, so a second part at the same spot overlaps it.
    b.selectPart('hopper');
    expect(b.placeAt(CENTER)).toBe(true);
    b.selectPart('indexer');
    expect(b.placeAt(CENTER)).toBe(false); // overlaps the hopper's footprint
    expect(b.partCount).toBe(1);
  });

  it('undo removes the last part', () => {
    const b = new BuilderScene(16 / 9);
    b.selectPart('frame-rail-2x1');
    b.placeAt(CENTER);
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
    b.selectPart('roller-intake');
    b.placeAt(CENTER);
    expect(b.hasDrivetrain()).toBe(false);
    b.selectPart('swerve-module');
    b.placeAt(new THREE.Vector2(0.2, 0.2));
    expect(b.hasDrivetrain()).toBe(true);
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
});
