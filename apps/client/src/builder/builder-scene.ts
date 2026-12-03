import * as THREE from 'three';
import {
  CELL_SIZE,
  starterCatalog,
  type PartDefinition,
  type RobotBlueprint,
} from '@frcsandbox/sim';

/**
 * The 3D side of the bot creator (Milestone 4, builder stage).
 *
 * Shows a build grid and the robot being assembled, in the REBUILD Simulator
 * style: a dark scene, a blocky robot on an alliance-colored base, an orbit
 * camera, and a translucent ghost of the part about to be placed. Placement is
 * by raycasting the cursor against a ground plane (and existing parts), snapped
 * to the integer grid. Picking parts, roles, and stats is handled by the DOM UI
 * in builder-ui.ts; this file owns only the 3D view and placement math.
 */

const GRID_CELLS = 40; // build area is 40x40 cells (~1 m square)
const ALLIANCE_BLUE = 0x2563eb;
const PART_COLOR = 0x8b93a7;
const GHOST_OK = 0x34d399;
const GHOST_BAD = 0xef4444;

export interface PlacedPartView {
  partId: string;
  cell: [number, number, number];
  orientation: number;
  group?: string;
  mesh: THREE.Mesh;
}

function partFootprint(part: PartDefinition): [number, number, number] {
  switch (part.shape.kind) {
    case 'box':
    case 'plate':
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
}

function partGeometry(part: PartDefinition): THREE.BufferGeometry {
  const [x, y, z] = partFootprint(part);
  if (part.shape.kind === 'cylinder') {
    const g = new THREE.CylinderGeometry(
      part.shape.radius,
      part.shape.radius,
      part.shape.length,
      16,
    );
    g.rotateZ(Math.PI / 2); // axis along x by default
    return g;
  }
  return new THREE.BoxGeometry(x, y, z);
}

export class BuilderScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private readonly catalog = starterCatalog();
  private readonly placed: PlacedPartView[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane: THREE.Mesh;
  private ghost: THREE.Mesh | null = null;
  private selectedPartId: string | null = null;

  // Orbit state.
  private orbit = { theta: Math.PI / 4, phi: Math.PI / 3.2, radius: 2.2 };
  private readonly target = new THREE.Vector3(0, 0, 0.2);

  constructor(aspect: number) {
    this.scene.background = new THREE.Color(0x0b0d12);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const key = new THREE.DirectionalLight(0xffffff, 1.0);
    key.position.set(1, 1, 2);
    this.scene.add(key);

    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.05, 50);
    this.updateCamera();

    // Alliance-colored base plate under the build grid, like REBUILD's bots.
    const span = GRID_CELLS * CELL_SIZE;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(span, span, 0.04),
      new THREE.MeshLambertMaterial({ color: ALLIANCE_BLUE }),
    );
    base.position.z = -0.02;
    this.scene.add(base);

    const grid = new THREE.GridHelper(span, GRID_CELLS, 0x3a4150, 0x222835);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = 0.001;
    this.scene.add(grid);

    // Invisible plane for raycasting placement onto the floor.
    this.groundPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(span, span),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    this.scene.add(this.groundPlane);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  orbitBy(dTheta: number, dPhi: number): void {
    this.orbit.theta += dTheta;
    this.orbit.phi = Math.max(0.2, Math.min(Math.PI / 2 - 0.05, this.orbit.phi + dPhi));
    this.updateCamera();
  }

  zoomBy(factor: number): void {
    this.orbit.radius = Math.max(0.8, Math.min(6, this.orbit.radius * factor));
    this.updateCamera();
  }

  private updateCamera(): void {
    const { theta, phi, radius } = this.orbit;
    this.camera.position.set(
      this.target.x + radius * Math.sin(phi) * Math.cos(theta),
      this.target.y + radius * Math.sin(phi) * Math.sin(theta),
      this.target.z + radius * Math.cos(phi),
    );
    this.camera.up.set(0, 0, 1);
    this.camera.lookAt(this.target);
  }

  selectPart(partId: string | null): void {
    this.selectedPartId = partId;
    if (this.ghost) {
      this.scene.remove(this.ghost);
      this.ghost = null;
    }
    if (partId) {
      const part = this.catalog.get(partId);
      if (part) {
        this.ghost = new THREE.Mesh(
          partGeometry(part),
          new THREE.MeshLambertMaterial({ color: GHOST_OK, transparent: true, opacity: 0.5 }),
        );
        this.scene.add(this.ghost);
      }
    }
  }

  /** Converts a screen point (NDC) to a snapped grid cell under the cursor. */
  private cellUnderCursor(ndc: THREE.Vector2): [number, number, number] | null {
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    // Intersect the z=0 build plane analytically; more robust than mesh picking
    // and works headlessly without a render pass.
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const point = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, point)) return null;
    return [Math.round(point.x / CELL_SIZE), Math.round(point.y / CELL_SIZE), 0];
  }

  /** Moves the ghost to the cursor and colors it by whether placement is valid. */
  hover(ndc: THREE.Vector2): void {
    if (!this.ghost || !this.selectedPartId) return;
    const cell = this.cellUnderCursor(ndc);
    if (!cell) return;
    this.ghost.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, cell[2] * CELL_SIZE + 0.05);
    const ok = !this.isOccupied(cell);
    (this.ghost.material as THREE.MeshLambertMaterial).color.setHex(ok ? GHOST_OK : GHOST_BAD);
  }

  private isOccupied(cell: [number, number, number]): boolean {
    return this.placed.some(
      (p) => p.cell[0] === cell[0] && p.cell[1] === cell[1] && p.cell[2] === cell[2],
    );
  }

  /** Places the selected part at the cursor. Returns true if it was placed. */
  placeAt(ndc: THREE.Vector2, group?: string): boolean {
    if (!this.selectedPartId) return false;
    const part = this.catalog.get(this.selectedPartId);
    if (!part) return false;
    const cell = this.cellUnderCursor(ndc);
    if (!cell || this.isOccupied(cell)) return false;

    const mesh = new THREE.Mesh(
      partGeometry(part),
      new THREE.MeshLambertMaterial({ color: PART_COLOR }),
    );
    mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, cell[2] * CELL_SIZE + 0.05);
    this.scene.add(mesh);
    const view: PlacedPartView = { partId: part.id, cell, orientation: 0, mesh };
    if (group) view.group = group;
    this.placed.push(view);
    return true;
  }

  /** Removes the most recently placed part. */
  undo(): void {
    const last = this.placed.pop();
    if (last) this.scene.remove(last.mesh);
  }

  clear(): void {
    for (const p of this.placed) this.scene.remove(p.mesh);
    this.placed.length = 0;
  }

  /**
   * A blueprint that is always safe to compute stats from, even mid-build.
   * compileBlueprint requires a drivetrain and at least one part; while the
   * player is still placing parts, fall back to a tiny valid stand-in so the
   * stat panel shows zeros instead of throwing.
   */
  toBlueprintSafe(): RobotBlueprint {
    const hasDrive = this.placed.some((p) => this.catalog.get(p.partId)?.role === 'drivetrain');
    if (this.placed.length === 0 || !hasDrive) {
      return {
        formatVersion: 1,
        name: 'Incomplete',
        placements: [{ partId: 'swerve-module', cell: [0, 0, 0], orientation: 0 }],
        groups: [],
      };
    }
    return this.toBlueprint('Robot');
  }

  /** The current robot as a blueprint input (orientation filled by the schema). */
  toBlueprint(name: string): RobotBlueprint {
    const groups = new Map<string, string>();
    for (const p of this.placed) if (p.group) groups.set(p.group, this.roleForGroup(p.group));
    return {
      formatVersion: 1,
      name,
      placements: this.placed.map((p) => ({
        partId: p.partId,
        cell: p.cell,
        orientation: p.orientation,
        ...(p.group ? { group: p.group } : {}),
      })),
      groups: [...groups].map(([id, role]) => ({ id, role }) as RobotBlueprint['groups'][number]),
    };
  }

  private roleForGroup(group: string): string {
    const first = this.placed.find((p) => p.group === group);
    return first ? (this.catalog.get(first.partId)?.role ?? 'structure') : 'structure';
  }

  get partCount(): number {
    return this.placed.length;
  }

  dispose(): void {
    this.clear();
  }
}
