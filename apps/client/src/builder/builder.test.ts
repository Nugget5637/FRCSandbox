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
});
