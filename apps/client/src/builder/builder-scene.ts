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
const GHOST_OK = 0x34d399;
const GHOST_BAD = 0xef4444;

/** Per-role colors so parts read as recognizable FRC objects, not gray blocks. */
const ROLE_COLOR: Record<string, number> = {
  structure: 0x9aa3b2, // aluminum
  drivetrain: 0x374151, // dark swerve module
  intake: 0x22c55e, // green roller
  transport: 0xf59e0b, // amber hopper/indexer
  shooter: 0xef4444, // red flywheel
  placer: 0x8b5cf6, // purple arm/gripper
  climber: 0x06b6d4, // cyan hook
};

const BLACK_ROLLER = 0x111827;

export interface PlacedPartView {
  partId: string;
  cell: [number, number, number];
  orientation: number;
  group?: string;
  /** Per-placement size override in meters, for resizable parts. */
  size?: [number, number, number];
  mesh: THREE.Mesh;
}

function partFootprint(
  part: PartDefinition,
  sizeOverride?: readonly [number, number, number],
): [number, number, number] {
  if (sizeOverride && part.resizable) return [...sizeOverride];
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

function lambert(
  color: number,
  opts: THREE.MeshLambertMaterialParameters = {},
): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, ...opts });
}

/**
 * Builds a simplified-but-recognizable FRC-object mesh for a part, instead of a
 * plain colored block. Each role gets a distinctive silhouette: swerve modules
 * get a wheel, intakes a black roller, hoppers an open-topped bin, shooters twin
 * flywheels, arms a pivot with a gripper, climbers a hook. Returns an invisible
 * container mesh holding the detail group, so callers treat it as one object.
 */
function buildPartMesh(part: PartDefinition, size?: [number, number, number]): THREE.Mesh {
  const [x, y, z] = partFootprint(part, size);
  const color = ROLE_COLOR[part.role] ?? 0x9aa3b2;
  const group = new THREE.Group();

  switch (part.role) {
    case 'drivetrain': {
      const body = new THREE.Mesh(new THREE.BoxGeometry(x, y, z * 0.7), lambert(color));
      body.position.z = z * 0.15;
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(z * 0.35, z * 0.35, Math.min(x, y) * 0.6, 16),
        lambert(BLACK_ROLLER),
      );
      wheel.rotation.x = Math.PI / 2;
      wheel.position.z = -z * 0.3;
      group.add(body, wheel);
      break;
    }
    case 'intake': {
      const roller = new THREE.Mesh(partGeometry(part), lambert(BLACK_ROLLER));
      group.add(roller);
      for (const s of [-1, 1]) {
        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(x * 0.55, x * 0.55, x * 0.08, 16),
          lambert(color),
        );
        cap.rotation.z = Math.PI / 2;
        cap.position.x = s * (y / 2);
        group.add(cap);
      }
      break;
    }
    case 'transport': {
      if (part.hollow) {
        const t = Math.min(x, y) * 0.08;
        const mat = lambert(color, { transparent: true, opacity: 0.85 });
        const wall = (w: number, h: number, px: number, py: number) => {
          const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, z), mat);
          m.position.set(px, py, 0);
          group.add(m);
        };
        wall(x, t, 0, y / 2 - t / 2);
        wall(x, t, 0, -y / 2 + t / 2);
        wall(t, y, x / 2 - t / 2, 0);
        wall(t, y, -x / 2 + t / 2, 0);
        const floor = new THREE.Mesh(new THREE.BoxGeometry(x, y, t), mat);
        floor.position.z = -z / 2 + t / 2;
        group.add(floor);
      } else {
        const body = new THREE.Mesh(new THREE.BoxGeometry(x, y, z * 0.7), lambert(color));
        body.position.z = -z * 0.15;
        const roller = new THREE.Mesh(
          new THREE.CylinderGeometry(z * 0.25, z * 0.25, y * 0.9, 12),
          lambert(BLACK_ROLLER),
        );
        roller.rotation.x = Math.PI / 2;
        roller.position.z = z * 0.3;
        group.add(body, roller);
      }
      break;
    }
    case 'shooter': {
      const body = new THREE.Mesh(new THREE.BoxGeometry(x, y, z * 0.8), lambert(color));
      group.add(body);
      for (const s of [-1, 1]) {
        const wheel = new THREE.Mesh(
          new THREE.CylinderGeometry(z * 0.3, z * 0.3, x * 0.5, 16),
          lambert(BLACK_ROLLER),
        );
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(0, s * y * 0.2, z * 0.35);
        group.add(wheel);
      }
      break;
    }
    case 'placer': {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(x * 0.5, y * 0.5, z), lambert(color));
      const grip = new THREE.Mesh(new THREE.BoxGeometry(x, y, z * 0.15), lambert(BLACK_ROLLER));
      grip.position.z = z / 2;
      group.add(arm, grip);
      break;
    }
    case 'climber': {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(x * 0.4, y * 0.4, z), lambert(color));
      const hook = new THREE.Mesh(
        new THREE.TorusGeometry(x * 0.4, x * 0.12, 8, 16, Math.PI),
        lambert(color),
      );
      hook.position.z = z / 2;
      hook.rotation.x = Math.PI / 2;
      group.add(rail, hook);
      break;
    }
    default: {
      group.add(new THREE.Mesh(partGeometry(part), lambert(color)));
    }
  }

  const container = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  container.add(group);
  return container;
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
    const part = this.catalog.get(this.selectedPartId);
    if (!cell || !part) return;
    const z = this.dropZ(part, cell);
    this.ghost.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, z);
    const ok = !this.overlaps(part, cell);
    (this.ghost.material as THREE.MeshLambertMaterial).color.setHex(ok ? GHOST_OK : GHOST_BAD);
  }

  /**
   * The cells a part occupies, matching how it is drawn: centered on `cell` in
   * x and y, and resting with its base at the cell's z level. This must agree
   * with mesh/ghost positioning (center at cell*CELL_SIZE, base at dropZ) or the
   * bounds and overlap checks won't match what the player sees.
   */
  private occupiedCells(
    part: PartDefinition,
    cell: [number, number, number],
    size?: [number, number, number],
  ): {
    min: [number, number, number];
    max: [number, number, number];
  } {
    const [fx, fy, fz] = partFootprint(part, size);
    const cx = Math.max(1, Math.round(fx / CELL_SIZE));
    const cy = Math.max(1, Math.round(fy / CELL_SIZE));
    const cz = Math.max(1, Math.round(fz / CELL_SIZE));
    const halfX = Math.floor(cx / 2);
    const halfY = Math.floor(cy / 2);
    return {
      min: [cell[0] - halfX, cell[1] - halfY, cell[2]],
      max: [cell[0] - halfX + cx - 1, cell[1] - halfY + cy - 1, cell[2] + cz - 1],
    };
  }

  /** True if placing `part` at `cell` would overlap any existing part's cells. */
  private overlaps(part: PartDefinition, cell: [number, number, number]): boolean {
    const a = this.occupiedCells(part, cell);
    return this.placed.some((p) => {
      const existing = this.catalog.get(p.partId);
      if (!existing) return false;
      const b = this.occupiedCells(existing, p.cell);
      // Axis-aligned cell-range intersection on all three axes.
      return (
        a.min[0] <= b.max[0] &&
        a.max[0] >= b.min[0] &&
        a.min[1] <= b.max[1] &&
        a.max[1] >= b.min[1] &&
        a.min[2] <= b.max[2] &&
        a.max[2] >= b.min[2]
      );
    });
  }

  /** Visual z of a part's center when placed at `cell`. */
  private dropZ(
    part: PartDefinition,
    cell: [number, number, number],
    size?: [number, number, number],
  ): number {
    const [, , fz] = partFootprint(part, size);
    return cell[2] * CELL_SIZE + fz / 2;
  }

  /**
   * Tries to place the selected part at the cursor. Returns a result with a
   * reason when it fails, so the UI can show why (off-grid, overlap, at limit).
   */
  tryPlace(ndc: THREE.Vector2, group?: string): { ok: true } | { ok: false; reason: string } {
    if (!this.selectedPartId) return { ok: false, reason: 'Pick a part first.' };
    const cell = this.cellUnderCursor(ndc);
    if (!cell) return { ok: false, reason: 'Point at the build grid.' };
    return this.tryPlaceCell(this.selectedPartId, cell, group);
  }

  /**
   * Places a part at a grid cell. If parts already sit under the footprint, the
   * new part auto-stacks on top of the tallest one (so you build upward), rather
   * than being rejected for overlap.
   */
  tryPlaceCell(
    partId: string,
    cell: [number, number, number],
    group?: string,
  ): { ok: true } | { ok: false; reason: string } {
    const part = this.catalog.get(partId);
    if (!part) return { ok: false, reason: 'Unknown part.' };

    // Raise z to rest on top of whatever is already under this x/y footprint.
    const stackZ = this.stackHeight(part, cell);
    const placed: [number, number, number] = [cell[0], cell[1], stackZ];

    if (!this.withinGrid(part, placed)) {
      return { ok: false, reason: `${part.name} would go off the grid.` };
    }
    if (part.maxCount) {
      const count = this.placed.filter((p) => p.partId === part.id).length;
      if (count >= part.maxCount) {
        return { ok: false, reason: `Limit of ${part.maxCount} ${part.name} reached.` };
      }
    }
    this.addPlacement(part, placed, group);
    return { ok: true };
  }

  /** The lowest z-cell at which a part's footprint rests on top of existing parts. */
  private stackHeight(part: PartDefinition, cell: [number, number, number]): number {
    const probe = this.occupiedCells(part, [cell[0], cell[1], 0]);
    let top = 0;
    for (const p of this.placed) {
      const existing = this.catalog.get(p.partId);
      if (!existing) continue;
      const b = this.occupiedCells(existing, p.cell, p.size);
      const xyOverlap =
        probe.min[0] <= b.max[0] &&
        probe.max[0] >= b.min[0] &&
        probe.min[1] <= b.max[1] &&
        probe.max[1] >= b.min[1];
      if (xyOverlap) top = Math.max(top, b.max[2] + 1);
    }
    return top;
  }

  /** Legacy boolean wrapper used by tests and simple callers. */
  placeAt(ndc: THREE.Vector2, group?: string): boolean {
    return this.tryPlace(ndc, group).ok;
  }

  /** True if the part's whole footprint stays inside the build grid. */
  private withinGrid(part: PartDefinition, cell: [number, number, number]): boolean {
    const { min, max } = this.occupiedCells(part, cell);
    const half = GRID_CELLS / 2;
    return min[0] >= -half && max[0] <= half && min[1] >= -half && max[1] <= half && min[2] >= 0;
  }

  private addPlacement(part: PartDefinition, cell: [number, number, number], group?: string): void {
    const mesh = buildPartMesh(part);
    mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, this.dropZ(part, cell));
    this.scene.add(mesh);
    const view: PlacedPartView = { partId: part.id, cell, orientation: 0, mesh };
    if (group) view.group = group;
    this.placed.push(view);
  }

  /** The most recently placed part, the target of raise/lower/resize. */
  get lastPlaced(): PlacedPartView | undefined {
    return this.placed[this.placed.length - 1];
  }

  /** Whether the last placed part can be resized (custom parts only). */
  lastResizable(): boolean {
    const last = this.lastPlaced;
    return !!last && !!this.catalog.get(last.partId)?.resizable;
  }

  /** Raises or lowers the last placed part by one cell. Returns false if blocked. */
  nudgeHeight(delta: number): boolean {
    const last = this.lastPlaced;
    if (!last) return false;
    const part = this.catalog.get(last.partId);
    if (!part) return false;
    const newCell: [number, number, number] = [last.cell[0], last.cell[1], last.cell[2] + delta];
    if (newCell[2] < 0 || !this.withinGrid(part, newCell)) return false;
    last.cell = newCell;
    last.mesh.position.z = this.dropZ(part, newCell, last.size);
    return true;
  }

  /** Resizes the last placed part (if resizable) to the given size in meters. */
  resizeLast(size: [number, number, number]): boolean {
    const last = this.lastPlaced;
    if (!last) return false;
    const part = this.catalog.get(last.partId);
    if (!part?.resizable) return false;
    last.size = size;
    this.scene.remove(last.mesh);
    last.mesh = buildPartMesh(part, size);
    last.mesh.position.set(
      last.cell[0] * CELL_SIZE,
      last.cell[1] * CELL_SIZE,
      this.dropZ(part, last.cell, size),
    );
    this.scene.add(last.mesh);
    return true;
  }

  /** Base size (meters) of a part, for seeding the resize controls. */
  baseSize(partId: string): [number, number, number] | null {
    const part = this.catalog.get(partId);
    return part ? partFootprint(part) : null;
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

  /** Replaces the current build with the parts from a blueprint. */
  loadBlueprint(blueprint: RobotBlueprint): void {
    this.clear();
    for (const placement of blueprint.placements) {
      const part = this.catalog.get(placement.partId);
      if (!part) continue;
      const size = placement.size as [number, number, number] | undefined;
      const mesh = buildPartMesh(part, size);
      const cell = placement.cell;
      mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, this.dropZ(part, cell, size));
      this.scene.add(mesh);
      const view: PlacedPartView = {
        partId: part.id,
        cell,
        orientation: placement.orientation,
        mesh,
      };
      if (placement.group) view.group = placement.group;
      if (size) view.size = size;
      this.placed.push(view);
    }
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
        ...(p.size ? { size: p.size } : {}),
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

  /** True if the current build has at least one drivetrain part (drivable). */
  hasDrivetrain(): boolean {
    return this.placed.some((p) => this.catalog.get(p.partId)?.role === 'drivetrain');
  }

  dispose(): void {
    this.clear();
  }
}
