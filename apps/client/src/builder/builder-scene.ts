import * as THREE from 'three';
import {
  CELL_SIZE,
  DEFAULT_BUMPER_RULES,
  HOPPER_WALL_FRACTION,
  bumperEdgeBox,
  canContain,
  coveredIntervals,
  edgeLength,
  frameRect,
  isIllegalInteriorChild,
  partOverlapsBumperRing,
  placementWorldBox,
  starterCatalog,
  type BumperEdge,
  type BumperRules,
  type FrameRect,
  type GapSegment,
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
  /**
   * Index into the placed list of the hopper this part lives inside. When set,
   * `cell` is in that hopper's LOCAL interior frame (cells), not the world grid.
   */
  parentIndex?: number;
  mesh: THREE.Mesh;
}

/**
 * A copied placement held on the internal clipboard: the plain placement data
 * (no mesh), with `parentIndex` rewritten to index WITHIN the clipboard array
 * so a copied container and its children stay linked independently of their
 * original placed[] slots.
 */
interface ClipboardPlacement {
  partId: string;
  cell: [number, number, number];
  orientation: number;
  group?: string;
  size?: [number, number, number];
  parentIndex?: number;
}

function partFootprint(
  part: PartDefinition,
  sizeOverride?: readonly [number, number, number],
): [number, number, number] {
  if (sizeOverride && part.resizable) return [...sizeOverride];
  switch (part.shape.kind) {
    case 'box':
    case 'plate':
    // A notched plate occupies its full rectangle; the corner cutouts are only
    // a rendered detail, so grid/overlap math uses the whole rectangle.
    case 'notched-plate':
      return part.shape.size;
    case 'cylinder':
      return [part.shape.radius * 2, part.shape.length, part.shape.radius * 2];
  }
}

function partGeometry(
  part: PartDefinition,
  size?: readonly [number, number, number],
): THREE.BufferGeometry {
  const [x, y, z] = partFootprint(part, size);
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

/**
 * Builds a single-bend plate mesh (bent Lexan) as two flat panel legs that meet
 * at the bend, so the override SCALES both legs and keeps the bend. The first
 * leg lies flat along x; the second tilts up by `bendAngle` from the bend
 * corner. Both share the plate thickness `z` and the panel width `y`. The group
 * is returned centered on the footprint origin like the other part meshes.
 */
function bentPlateMesh(
  size: readonly [number, number, number],
  bendAngle: number,
  material: THREE.Material,
): THREE.Group {
  const [x, y, z] = size;
  const group = new THREE.Group();
  const legA = x * 0.5;
  const legB = x - legA;
  const start = -x / 2;
  const cornerX = start + legA;

  const flat = new THREE.Mesh(new THREE.BoxGeometry(legA, y, z), material);
  flat.position.set(start + legA / 2, 0, 0);
  group.add(flat);

  const bent = new THREE.Mesh(new THREE.BoxGeometry(legB, y, z), material);
  // Rotate about y so the leg tilts up, then push its center out from the bend
  // corner along the tilted direction so the two legs stay joined at the bend.
  bent.rotation.y = -bendAngle;
  bent.position.set(
    cornerX + Math.cos(bendAngle) * (legB / 2),
    0,
    Math.sin(bendAngle) * (legB / 2),
  );
  group.add(bent);
  return group;
}

/**
 * Builds the belly-pan mesh: a rectangle of size [x, y] and thickness z with a
 * rectangular notch removed from each of the four corners, each notch cut[0] by
 * cut[1] meters. A swerve module passes up through each corner notch, so the pan
 * reads as the chassis floor resting across the four modules. Built as a
 * THREE.Shape outline that steps IN at every corner (the eight-point notched
 * rectangle) and extruded to the plate thickness, so the holes are real gaps in
 * the geometry, not painted on. Returned centered on the footprint origin in
 * x/y (extrude runs along +z, so the group is shifted down by z/2) like the
 * other part meshes. Notch sizes are clamped to under half the plate so a large
 * cut cannot collapse the outline.
 */
function notchedPlateMesh(
  size: readonly [number, number, number],
  cornerCut: readonly [number, number],
  material: THREE.Material,
): THREE.Group {
  const [x, y, z] = size;
  const cx = Math.min(cornerCut[0], x * 0.49);
  const cy = Math.min(cornerCut[1], y * 0.49);
  const hx = x / 2;
  const hy = y / 2;
  // Trace the outline counter-clockwise from the bottom-left, cutting a
  // rectangular step out of each corner. Each corner contributes two inset
  // points instead of the single square corner.
  const shape = new THREE.Shape();
  shape.moveTo(-hx + cx, -hy);
  shape.lineTo(hx - cx, -hy); // bottom edge
  shape.lineTo(hx - cx, -hy + cy); // step up into bottom-right notch
  shape.lineTo(hx, -hy + cy);
  shape.lineTo(hx, hy - cy); // right edge
  shape.lineTo(hx - cx, hy - cy); // step into top-right notch
  shape.lineTo(hx - cx, hy);
  shape.lineTo(-hx + cx, hy); // top edge
  shape.lineTo(-hx + cx, hy - cy); // step into top-left notch
  shape.lineTo(-hx, hy - cy);
  shape.lineTo(-hx, -hy + cy); // left edge
  shape.lineTo(-hx + cx, -hy + cy); // step into bottom-left notch
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, { depth: z, bevelEnabled: false });
  const mesh = new THREE.Mesh(geometry, material);
  // ExtrudeGeometry runs from z=0 to z=depth; center it on the footprint so the
  // plate base sits at -z/2 like a boxed plate.
  mesh.position.z = -z / 2;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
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
        const t = Math.min(x, y) * HOPPER_WALL_FRACTION;
        // Open-topped and translucent so contained modules are visible inside.
        const mat = lambert(color, { transparent: true, opacity: 0.45 });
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
        // Extension cue: an extendable hopper telescopes a lip out past its +x
        // base edge by its commanded `extend` amount. Draw it as a thin tray so
        // the deployed reach is visible; a stowed hopper (extend 0) draws none.
        const extend = part.props.extend ?? 0;
        if (extend > 0) {
          const lip = new THREE.Mesh(new THREE.BoxGeometry(extend, y, t), mat);
          lip.position.set(x / 2 + extend / 2, 0, -z / 2 + t / 2);
          group.add(lip);
        }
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
      // Structure parts (plates, tubes): honor the size override so a resize
      // actually rebuilds the mesh at the new dimensions. A bent plate becomes
      // two tilted legs; a belly pan becomes a notched rectangle; everything
      // else is a box sized to [x, y, z].
      if (part.shape.kind === 'notched-plate') {
        // Scale the corner cut with a resize so the notches keep clearing the
        // modules as the pan grows. The base cut is a fraction of the base size.
        const [bx, by] = part.shape.size;
        const cut: [number, number] = [
          (part.shape.cornerCut[0] / bx) * x,
          (part.shape.cornerCut[1] / by) * y,
        ];
        group.add(notchedPlateMesh([x, y, z], cut, lambert(color)));
      } else if (part.shape.kind === 'plate' && part.shape.bendAngle > 0) {
        group.add(bentPlateMesh([x, y, z], part.shape.bendAngle, lambert(color)));
      } else {
        group.add(new THREE.Mesh(partGeometry(part, size), lambert(color)));
      }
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
  /** Index into placed[] of the currently selected placed part, if any. */
  private selectedPlacedIndex: number | null = null;
  /**
   * Extra selected placed indices beyond the primary selectedPlacedIndex, used
   * by select-all / multi-select. The full selection is selectedPlacedIndex (if
   * any) plus these; kept disjoint so the clipboard and delete can walk it.
   */
  private selectedPlacedExtra: number[] = [];
  /** Index of the hopper currently open for interior placement, if any. */
  private activeContainer: number | null = null;

  /**
   * Undo/redo history. Each mutating action snapshots the whole build as a
   * blueprint onto `undoStack` BEFORE it changes anything; undo() restores that
   * snapshot (pushing the current state onto `redoStack`), redo() replays from
   * `redoStack`. Any new mutating action clears `redoStack`, so redo only ever
   * replays states that were themselves undone.
   */
  private readonly undoStack: RobotBlueprint[] = [];
  private readonly redoStack: RobotBlueprint[] = [];

  /**
   * Internal builder clipboard (NOT the OS clipboard): deep copies of the
   * copied placements as plain data. A copied container is stored with its
   * children, each child's `parentIndex` pointing at the container's position
   * WITHIN this clipboard array (not the live placed[] slot), so paste can
   * remap it to the freshly-appended parent.
   */
  private clipboard: ClipboardPlacement[] = [];

  // Orbit state.
  private orbit = { theta: Math.PI / 4, phi: Math.PI / 3.2, radius: 2.2 };
  private readonly target = new THREE.Vector3(0, 0, 0.2);

  /**
   * Open resize-gesture session (item #6). A continuous slider drag should
   * collapse to ONE undo entry: the first resize of a part snapshots history
   * once (the pre-gesture state) and records the part's index here; later
   * resizes of the SAME part skip pushHistory so they coalesce. The session
   * ends on a debounce gap (resizeSessionMs of no size change) or when any other
   * mutating action runs, so the next resize starts a fresh undo entry.
   */
  private resizeSessionIndex: number | null = null;
  private resizeSessionTimer: ReturnType<typeof setTimeout> | undefined;
  /** Debounce before an idle resize session auto-closes. Injectable for tests. */
  resizeSessionMs = 2500;

  /**
   * Bumper state (item #3): a per-robot TOGGLE plus carved perimeter gaps, not a
   * placeable part. When enabled, a ring of bumper boxes is drawn around the
   * frame perimeter at the bumper band height, with each carved gap omitted.
   * `transparentBumper` renders that ring translucent so parts behind it stay
   * visible. The ring mesh is rebuilt from scratch on every change.
   */
  private bumperEnabled = false;
  private bumperGaps: GapSegment[] = [];
  private transparentBumper = false;
  /** The selected gap width (m) the next carve-gap click uses. */
  private gapWidth = 0.1524; // 6 in default section width
  private bumperRing: THREE.Group | null = null;
  /** Active bumper rules used for the ring geometry and collision checks. */
  private bumperRules: BumperRules = { ...DEFAULT_BUMPER_RULES };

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

  /**
   * Orbits locked to a single axis: whichever of the horizontal (theta) or
   * vertical (phi) drag delta is larger drives the rotation and the other is
   * dropped (item #7, Alt+right-drag). Keeps the same clamps as orbitBy.
   */
  orbitConstrained(dTheta: number, dPhi: number): void {
    if (Math.abs(dTheta) >= Math.abs(dPhi)) this.orbitBy(dTheta, 0);
    else this.orbitBy(0, dPhi);
  }

  /**
   * Pans the view by translating the orbit target in the camera's screen plane
   * (item #7, middle-drag / Pan-mode left-drag): `dx` moves along screen-right,
   * `dy` along screen-up, both in world meters. The camera keeps its angle and
   * distance, so only the look-at point slides. Pan ends any resize session.
   */
  panBy(dx: number, dy: number): void {
    this.endResizeSession();
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    this.camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
    this.target.addScaledVector(right, dx);
    this.target.addScaledVector(up, dy);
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

  /** True if a palette part is currently selected for placement. */
  get hasSelectedPart(): boolean {
    return this.selectedPartId !== null;
  }

  /**
   * World-space position of the placement ghost, or null when no ghost is shown.
   * Exposed so a headless test can assert the ghost preview (set by hover) and
   * the committed placement land at the identical spot.
   */
  ghostPosition(): THREE.Vector3 | null {
    return this.ghost ? this.ghost.position.clone() : null;
  }

  selectPart(partId: string | null): void {
    this.endResizeSession();
    this.selectedPartId = partId;
    // Choosing a palette part (or clearing it) is mutually exclusive with having
    // a placed part selected: entering placement mode drops any placed selection.
    if (partId !== null) this.selectPlaced(null);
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

  /**
   * The grid cell the cursor is really over, honoring existing geometry. When
   * the cursor is over a placed part, this returns that part's x/y cell (so a
   * new part previews/places ON that part, resting on its top once stackHeight
   * lifts it), instead of the bare z=0 cell BEHIND the part that a flat
   * ground-plane raycast would hit. Over empty grid it falls back to the floor
   * cell. The returned z is always 0; stackHeight() then lifts the drop onto
   * whatever sits under the footprint. Exposed for headless placement tests.
   */
  pickCell(ndc: THREE.Vector2): [number, number, number] | null {
    const hit = this.placedUnderCursor(ndc);
    if (hit !== null) {
      const part = this.placed[hit];
      if (part) return [part.cell[0], part.cell[1], 0];
    }
    return this.cellUnderCursor(ndc);
  }

  /**
   * The full target cell (x, y, AND z) for placing `part` at the cursor,
   * resolving which FACE of the hovered part the cursor is on (item #1). The
   * returned cell is the authoritative placement both the ghost (hover) and the
   * commit (tryPlace) use, so they can never disagree.
   *
   * - Over a placed part's TOP face: the new part stacks on top (its base one
   *   cell above the hovered part's top), the existing on-top behavior.
   * - Over a BOTTOM face: the new part hangs flush under the hovered part.
   * - Over a SIDE face (+/-x, +/-y): the new part attaches beside the hovered
   *   part at the SAME base level (it does NOT stack), its inner face flush
   *   against that side, centered on the hovered part's extent on the other two
   *   axes.
   * - Over empty grid: the bare floor cell (z=0), unchanged.
   */
  facePlacementCell(
    ndc: THREE.Vector2,
    part: PartDefinition,
    size?: [number, number, number],
  ): [number, number, number] | null {
    const face = this.faceUnderCursor(ndc);
    if (face !== null) {
      const hovered = this.placed[face.index];
      const hoveredPart = hovered ? this.catalog.get(hovered.partId) : undefined;
      if (hovered && hoveredPart) {
        return this.placementAgainstFace(hoveredPart, hovered, face.normal, part, size);
      }
    }
    // The real-box ray missed every part (e.g. a short part sitting below the
    // camera's look-at point). Fall back to the footprint-COLUMN pick, which
    // tracks the part the cursor is visually over at any orbit angle, and treat
    // it as an on-top placement, the legacy top-stacking behavior.
    const column = this.placedUnderCursor(ndc);
    if (column !== null) {
      const hovered = this.placed[column];
      if (hovered) {
        return [hovered.cell[0], hovered.cell[1], this.stackHeight(part, hovered.cell)];
      }
    }
    // Empty grid: the floor cell, then stacked onto anything under it (keeps the
    // bare-floor path working and still supports footprint auto-stacking).
    const floor = this.cellUnderCursor(ndc);
    if (!floor) return null;
    return [floor[0], floor[1], this.stackHeight(part, floor)];
  }

  /**
   * The target cell for `part` placed flush against the `normal` face of the
   * hovered part. Offsets come from each part's footprint in CELLS (the same
   * rounding occupiedCells uses) so the bounds/overlap checks agree with the
   * drawn geometry. Side placements share the hovered part's base z; top/bottom
   * placements step one cell above/below the hovered part's occupied span.
   */
  private placementAgainstFace(
    hoveredPart: PartDefinition,
    hovered: PlacedPartView,
    normal: [number, number, number],
    part: PartDefinition,
    size?: [number, number, number],
  ): [number, number, number] {
    const hb = this.occupiedCells(hoveredPart, hovered.cell, hovered.size);
    const [fx, fy, fz] = partFootprint(part, size);
    const nx = Math.max(1, Math.round(fx / CELL_SIZE));
    const ny = Math.max(1, Math.round(fy / CELL_SIZE));
    const nz = Math.max(1, Math.round(fz / CELL_SIZE));
    const halfX = Math.floor(nx / 2);
    const halfY = Math.floor(ny / 2);
    // Default to the hovered part's centered column (used by top/bottom faces).
    let cx = hovered.cell[0];
    let cy = hovered.cell[1];
    let cz = hovered.cell[2];
    if (normal[0] === 1) {
      // +x side: new part's min-x cell sits one past the hovered max-x.
      cx = hb.max[0] + 1 + halfX;
      cz = hb.min[2];
    } else if (normal[0] === -1) {
      // -x side: new part's max-x cell sits one before the hovered min-x.
      cx = hb.min[0] - nx + halfX;
      cz = hb.min[2];
    } else if (normal[1] === 1) {
      cy = hb.max[1] + 1 + halfY;
      cz = hb.min[2];
    } else if (normal[1] === -1) {
      cy = hb.min[1] - ny + halfY;
      cz = hb.min[2];
    } else if (normal[2] === -1) {
      // Bottom face: hang flush under the hovered part's base.
      cz = hb.min[2] - nz;
    } else {
      // Top face (+z): rest on top of whatever sits under this footprint.
      cz = this.stackHeight(part, [cx, cy, 0]);
    }
    return [cx, cy, cz];
  }

  /**
   * Moves the ghost to the cursor and colors it by whether placement is valid.
   *
   * The ghost must mirror tryPlaceCell exactly: parts auto-stack, so the ghost
   * is positioned at the STACKED drop z (resting on top of whatever sits under
   * its footprint) rather than phasing into those parts at z=0, and its color
   * comes from the same validity check the click uses, so green/red can never
   * disagree with whether the click actually places.
   */
  hover(ndc: THREE.Vector2): void {
    if (!this.ghost || !this.selectedPartId) return;
    const part = this.catalog.get(this.selectedPartId);
    if (!part) return;
    // Interior mode: a hopper is open OR the cursor is over a hopper the selected
    // part can drop into, so preview the ghost ON that hopper's interior floor at
    // the real drop spot, not stacked on the world grid above the hopper.
    const container = this.selectedContainerTarget(ndc);
    if (container !== null) {
      const interior = this.interiorGhostPlacement(ndc, container);
      if (!interior) return;
      this.ghost.position.copy(interior.position);
      (this.ghost.material as THREE.MeshLambertMaterial).color.setHex(
        interior.ok ? GHOST_OK : GHOST_BAD,
      );
      return;
    }
    // World mode: resolve the face the cursor is on and preview the new part
    // flush against it (or on the bare floor over empty grid). This is the exact
    // same resolver the commit uses, so the ghost and the placed part agree on
    // cell, face, and flush height.
    const cell = this.facePlacementCell(ndc, part);
    if (!cell) return;
    const z = this.dropZ(part, cell);
    this.ghost.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, z);
    const ok = this.placementReason(part, cell) === null;
    (this.ghost.material as THREE.MeshLambertMaterial).color.setHex(ok ? GHOST_OK : GHOST_BAD);
  }

  /**
   * Whether the hovered cell would be accepted as a placement, mirroring the
   * ghost color: true where the ghost is green, false where it is red. The
   * stacking z is applied first (like tryPlaceCell and hover), so a part dropped
   * over existing parts reads as placeable, while an off-grid cell does not.
   */
  canPlaceAtCell(partId: string, cell: [number, number, number]): boolean {
    const part = this.catalog.get(partId);
    if (!part) return false;
    const stackZ = this.stackHeight(part, cell);
    return this.placementReason(part, [cell[0], cell[1], stackZ]) === null;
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

  /**
   * Visual z of a part's center when placed at `cell`.
   *
   * The center sits half a height above the part's resting BOTTOM face. For a
   * floor part (nothing under its footprint) the bottom is the cell's own z
   * level; for a stacked/face-placed part the bottom is the REAL top surface of
   * whatever sits under its footprint, in meters, so the two faces touch with
   * no gap (item #2). Deriving the drop from the real surface-top Z rather than
   * from the stacked integer cell avoids the per-part half-cell rounding
   * overshoot that `occupiedCells` (which rounds each height up to whole cells)
   * would otherwise introduce.
   */
  private dropZ(
    part: PartDefinition,
    cell: [number, number, number],
    size?: [number, number, number],
    excludeIndex?: number,
  ): number {
    const [, , fz] = partFootprint(part, size);
    return this.restingBottomZ(part, cell, size, excludeIndex) + fz / 2;
  }

  /**
   * The world-meters z of a part's resting BOTTOM face at `cell`: the real top
   * surface of the tallest placed part whose x/y footprint overlaps this one and
   * that sits at or below this cell's level, or the cell's own floor z when
   * nothing is under it. `excludeIndex` skips a placed slot (the part being
   * repositioned/resized) so it never rests on itself.
   *
   * Using each existing part's RENDERED top (`mesh center + half height`) keeps
   * stacking flush and composable: a part dropped on a part that was itself
   * dropped flush inherits that exact surface, with no rounding drift per layer.
   */
  private restingBottomZ(
    part: PartDefinition,
    cell: [number, number, number],
    size: [number, number, number] | undefined,
    excludeIndex?: number,
  ): number {
    const probe = this.occupiedCells(part, [cell[0], cell[1], 0], size);
    // The real top surface of the tallest supporting part, if any sits under
    // this footprint. Starts unset so a found support REPLACES the integer floor
    // level rather than being max'd against it: the integer stack cell overshoots
    // the true surface by up to half a cell, which is exactly the gap to remove.
    let supportTop: number | null = null;
    this.placed.forEach((p, i) => {
      if (i === excludeIndex || p.parentIndex !== undefined) return;
      const existing = this.catalog.get(p.partId);
      if (!existing) return;
      const b = this.occupiedCells(existing, p.cell, p.size);
      const xyOverlap =
        probe.min[0] <= b.max[0] &&
        probe.max[0] >= b.min[0] &&
        probe.min[1] <= b.max[1] &&
        probe.max[1] >= b.min[1];
      if (!xyOverlap) return;
      // Only treat a part as the SUPPORT when this part rests at its natural
      // stacking level (one cell above the support's occupied top). A part
      // nudged deliberately higher (cell z above that) floats at its commanded
      // level instead of snapping back down onto the support, and a side part
      // sharing a lower base is not climbed onto.
      if (cell[2] < b.min[2] || cell[2] > b.max[2] + 1) return;
      const [, , efz] = partFootprint(existing, p.size);
      const realTop = p.mesh.position.z + efz / 2;
      if (supportTop === null || realTop > supportTop) supportTop = realTop;
    });
    // Rest on the real support surface when present; otherwise the cell's own
    // floor level (bare floor, or a deliberately raised z via nudge).
    return supportTop ?? cell[2] * CELL_SIZE;
  }

  /**
   * World-space center of a contained child, given its local interior cell and
   * its parent hopper. The child sits on the hopper interior floor corner, then
   * offset by its local cell; it is centered on its own footprint in x/y and
   * rests its base at the local cell's z, mirroring world-grid placement.
   */
  private containedWorldPosition(
    parent: PlacedPartView,
    parentPart: PartDefinition,
    child: PartDefinition,
    localCell: [number, number, number],
    childSize?: [number, number, number],
  ): THREE.Vector3 {
    const [px, py, pz] = partFootprint(parentPart, parent.size);
    const wall = Math.min(px, py) * HOPPER_WALL_FRACTION;
    const [cfx, cfy, cfz] = partFootprint(child, childSize);
    // Parent mesh center in world.
    const parentCenterX = parent.cell[0] * CELL_SIZE;
    const parentCenterY = parent.cell[1] * CELL_SIZE;
    // Use the parent's already-rendered center so a child rests on the parent's
    // real (flush-stacked) surface without re-deriving a drop that would include
    // the parent in its own footprint overlap.
    const parentCenterZ = parent.mesh.position.z;
    // Interior floor corner (inside walls, on top of floor).
    const floorCornerX = parentCenterX - px / 2 + wall;
    const floorCornerY = parentCenterY - py / 2 + wall;
    const floorBottomZ = parentCenterZ - pz / 2 + wall;
    return new THREE.Vector3(
      floorCornerX + (localCell[0] + cfx / CELL_SIZE / 2) * CELL_SIZE,
      floorCornerY + (localCell[1] + cfy / CELL_SIZE / 2) * CELL_SIZE,
      floorBottomZ + localCell[2] * CELL_SIZE + cfz / 2,
    );
  }

  /**
   * Tries to place the selected part at the cursor. Returns a result with a
   * reason when it fails, so the UI can show why (off-grid, overlap, at limit).
   */
  tryPlace(ndc: THREE.Vector2, group?: string): { ok: true } | { ok: false; reason: string } {
    if (!this.selectedPartId) return { ok: false, reason: 'Pick a part first.' };
    const part = this.catalog.get(this.selectedPartId);
    if (!part) return { ok: false, reason: 'Unknown part.' };
    // Resolve the face the cursor is on (item #1) to a full target cell. This is
    // the SAME resolver hover() previews with, so the committed part lands
    // exactly where the ghost showed it. The cell already carries the resolved z
    // (stacked on a top face, beside a side face, under a bottom face), so it is
    // placed as-is without a second round of stacking.
    const cell = this.facePlacementCell(ndc, part);
    if (!cell) return { ok: false, reason: 'Point at the build grid.' };
    const reason = this.placementReason(part, cell);
    if (reason !== null) return { ok: false, reason };
    this.addPlacement(part, cell, group);
    return { ok: true };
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

    const reason = this.placementReason(part, placed);
    if (reason !== null) return { ok: false, reason };

    this.addPlacement(part, placed, group);
    return { ok: true };
  }

  /**
   * Shared placement validity check for an already-stacked cell. Returns null
   * when the part may be placed there, or the reason string to show otherwise.
   * Both tryPlaceCell and the hover/ghost preview call this, so the ghost color
   * can never disagree with whether the click actually places.
   */
  private placementReason(part: PartDefinition, cell: [number, number, number]): string | null {
    if (!this.withinGrid(part, cell)) {
      return `${part.name} would go off the grid.`;
    }
    if (part.maxCount) {
      const count = this.placed.filter((p) => p.partId === part.id).length;
      if (count >= part.maxCount) {
        return `Limit of ${part.maxCount} ${part.name} reached.`;
      }
    }
    // A part may not share space with the bumper ring (outside a carved gap).
    if (this.overlapsBumper(part, cell)) {
      return `${part.name} would overlap the bumper. Carve a gap or move it inside the frame.`;
    }
    return null;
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
    this.pushHistory();
    const mesh = buildPartMesh(part);
    mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, this.dropZ(part, cell));
    this.scene.add(mesh);
    const view: PlacedPartView = { partId: part.id, cell, orientation: 0, mesh };
    if (group) view.group = group;
    this.placed.push(view);
    // A new part can grow the frame, so the bumper ring may need to re-wrap it.
    if (this.bumperEnabled) this.rebuildBumperRing();
  }

  // --- Interior placement (parts inside a hollow hopper) ---

  /**
   * Enters "place inside this hopper" mode for the placement at `index` (must be
   * a hollow part). Returns false if that placement is not a container. While
   * active, tryPlaceInside drops parts into the hopper's local interior frame.
   */
  enterContainer(index: number): boolean {
    const target = this.placed[index];
    if (!target) return false;
    const part = this.catalog.get(target.partId);
    if (!part?.hollow) return false;
    this.activeContainer = index;
    return true;
  }

  /** Leaves interior-placement mode. */
  exitContainer(): void {
    this.activeContainer = null;
  }

  /** The active container index, or null. */
  get activeContainerIndex(): number | null {
    return this.activeContainer;
  }

  /** The hollow placement under the cursor, for click-to-enter, or null. */
  containerUnderCursor(ndc: THREE.Vector2): number | null {
    const index = this.placedUnderCursor(ndc);
    if (index === null) return null;
    return this.isHollowContainer(index) ? index : null;
  }

  /**
   * With a palette part selected, the hollow container the cursor is over that
   * the selected part could drop INTO, or null. This is the fix for the
   * interior-placement regression (item #2): selecting an interior-legal part
   * (a roller intake or an indexer) and clicking a hopper should route the drop
   * into the hopper's open interior, not stack it on the hopper's top surface.
   * Returns null when no part is selected, the selected part may never be
   * contained (drivetrain/shooter/another hopper), or the cursor is not over a
   * hollow container. A container already open (activeContainer) short-circuits
   * to itself so hover/commit keep using the open interior.
   */
  selectedContainerTarget(ndc: THREE.Vector2): number | null {
    if (!this.selectedPartId) return null;
    if (this.activeContainer !== null) return this.activeContainer;
    const child = this.catalog.get(this.selectedPartId);
    if (!child || isIllegalInteriorChild(child)) return null;
    return this.containerUnderCursor(ndc);
  }

  /**
   * The top-most placed part under the cursor, or null. Unlike
   * containerUnderCursor this matches ALL top-level placed parts (not just
   * hollow hoppers), so the selection model can pick any part to select; the
   * hopper-enter path then asks isHollowContainer about the hit. Contained
   * children (parentIndex set) are skipped, matching containerUnderCursor.
   */
  placedUnderCursor(ndc: THREE.Vector2): number | null {
    // Intersect the CURRENT camera ray with each top-level part's world-space
    // bounding box and keep the NEAREST hit. This follows the part the cursor
    // visually touches at any orbit angle, unlike an x/y probe built from the
    // z=0 plane (which, once the view is rotated, lands on the cell BEHIND a
    // tall part). Contained children are skipped, matching the old behavior.
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const ray = this.raycaster.ray;
    let found: number | null = null;
    let bestTop = -Infinity;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    this.placed.forEach((p, i) => {
      const part = this.catalog.get(p.partId);
      if (!part || p.parentIndex !== undefined) return;
      this.partWorldBox(part, p, box);
      const top = box.max.z;
      // Test the part's x/y FOOTPRINT COLUMN, not just its own-height box: a part
      // is under the cursor when the camera ray passes over its footprint at any
      // height. Extending z to a tall column keeps the pick correct at any orbit
      // angle (the z=0-plane probe landed on the cell behind a tall part) while
      // still letting stacked parts at the same footprint both qualify.
      box.min.z = -100;
      box.max.z = 100;
      if (ray.intersectBox(box, point) === null) return;
      // Among the footprint columns the ray crosses, prefer the highest-topped
      // part: the surface the cursor visually lands on when parts stack.
      if (top > bestTop) {
        bestTop = top;
        found = i;
      }
    });
    return found;
  }

  /**
   * Writes the world-space axis-aligned bounding box of a placed part into
   * `out`. The box matches how the part is drawn: centered on its cell in x/y
   * at its footprint size, with its base resting at the cell's z level (so the
   * box spans [base, base + height]). Used by the camera-ray pick so the hit
   * test runs against the real geometry the player sees.
   */
  private partWorldBox(part: PartDefinition, view: PlacedPartView, out: THREE.Box3): THREE.Box3 {
    const [fx, fy, fz] = partFootprint(part, view.size);
    const cx = view.cell[0] * CELL_SIZE;
    const cy = view.cell[1] * CELL_SIZE;
    // Use the mesh's rendered center z so the box tracks a flush-stacked part's
    // real resting height, not the integer cell level it would nominally sit at.
    const centerZ = view.mesh.position.z;
    out.min.set(cx - fx / 2, cy - fy / 2, centerZ - fz / 2);
    out.max.set(cx + fx / 2, cy + fy / 2, centerZ + fz / 2);
    return out;
  }

  /**
   * Casts the current camera ray (from an NDC point) against each top-level
   * placed part's REAL world box (the drawn geometry, not the z-forced footprint
   * column used by placedUnderCursor) and returns the NEAREST hit together with
   * the normal of the box face the ray entered through. Used by face-aware
   * placement: the returned normal says which side of the hovered part the new
   * part should attach to (+z top, -z bottom, +/-x and +/-y the four sides).
   *
   * The face is the box face the entry point lies closest to (see
   * boxFaceNormal): of the six faces, the one with the smallest gap to the entry
   * coordinate wins, and its sign is the face the ray came in through. Returns
   * null when the ray misses every part. Pure w.r.t. scene state (only reads),
   * so a headless test can drive it with a synthesized camera ray.
   */
  faceUnderCursor(
    ndc: THREE.Vector2,
  ): { index: number; normal: [number, number, number]; point: THREE.Vector3 } | null {
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const ray = this.raycaster.ray;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    let bestIndex: number | null = null;
    let bestDist = Infinity;
    const bestPoint = new THREE.Vector3();
    this.placed.forEach((p, i) => {
      const part = this.catalog.get(p.partId);
      if (!part || p.parentIndex !== undefined) return;
      this.partWorldBox(part, p, box);
      if (ray.intersectBox(box, point) === null) return;
      const dist = ray.origin.distanceToSquared(point);
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
        bestPoint.copy(point);
      }
    });
    if (bestIndex === null) return null;
    const hit = this.placed[bestIndex]!;
    const part = this.catalog.get(hit.partId)!;
    this.partWorldBox(part, hit, box);
    return {
      index: bestIndex,
      normal: this.boxFaceNormal(box, bestPoint),
      point: bestPoint.clone(),
    };
  }

  /**
   * The outward unit normal of the box face the `point` lies on: whichever axis
   * the point is closest to a face of (min or max) wins, and the sign points out
   * of the box on that side. Ties (a corner/edge hit) resolve to the axis with
   * the smallest gap. The box extents are at least one cell, so the epsilon-free
   * "closest face" comparison is robust for the builder's part sizes.
   */
  private boxFaceNormal(box: THREE.Box3, point: THREE.Vector3): [number, number, number] {
    const gaps: Array<{ axis: 0 | 1 | 2; sign: number; gap: number }> = [
      { axis: 0, sign: -1, gap: Math.abs(point.x - box.min.x) },
      { axis: 0, sign: 1, gap: Math.abs(point.x - box.max.x) },
      { axis: 1, sign: -1, gap: Math.abs(point.y - box.min.y) },
      { axis: 1, sign: 1, gap: Math.abs(point.y - box.max.y) },
      { axis: 2, sign: -1, gap: Math.abs(point.z - box.min.z) },
      { axis: 2, sign: 1, gap: Math.abs(point.z - box.max.z) },
    ];
    let best = gaps[0]!;
    for (const g of gaps) if (g.gap < best.gap) best = g;
    const normal: [number, number, number] = [0, 0, 0];
    normal[best.axis] = best.sign;
    return normal;
  }

  /** True if the placement at `index` is a hollow container (enterable hopper). */
  isHollowContainer(index: number): boolean {
    const p = this.placed[index];
    if (!p || p.parentIndex !== undefined) return false;
    return this.catalog.get(p.partId)?.hollow === true;
  }

  // --- Selected placed part (the surface the clipboard ops build on) ---

  /** Index into placed[] of the currently selected placed part, or null. */
  get selectedIndex(): number | null {
    return this.selectedPlacedIndex;
  }

  /**
   * Selects (or clears, with null) a placed part by index. Selecting a placed
   * part is mutually exclusive with palette placement mode: it clears any
   * palette selection and its ghost. An out-of-range index clears the selection.
   */
  selectPlaced(index: number | null): void {
    this.endResizeSession();
    // Any single-selection also collapses a prior multi-selection.
    this.selectedPlacedExtra = [];
    if (index === null) {
      this.selectedPlacedIndex = null;
      return;
    }
    if (index < 0 || index >= this.placed.length) {
      this.selectedPlacedIndex = null;
      return;
    }
    // Entering placed-selection drops palette placement mode.
    if (this.selectedPartId !== null) this.selectPart(null);
    this.selectedPlacedIndex = index;
  }

  /**
   * Every placed index currently selected: the primary selection plus any extra
   * indices from select-all / multi-select, in ascending order with no repeats.
   * Returns an empty list when nothing is selected.
   */
  get selectedIndices(): number[] {
    const set = new Set<number>(this.selectedPlacedExtra);
    if (this.selectedPlacedIndex !== null) set.add(this.selectedPlacedIndex);
    return [...set].sort((a, b) => a - b);
  }

  /** Clears both the palette selection and the placed-part selection. */
  deselectAll(): void {
    this.selectPart(null);
    this.selectedPlacedIndex = null;
    this.selectedPlacedExtra = [];
  }

  /**
   * Selects every top-level placed part. Contained children (parentIndex set)
   * are left out of the explicit selection: they travel with their container on
   * copy/cut/delete, so adding them here would double-count. The first top-level
   * part becomes the primary selection; the rest go into the multi-selection.
   */
  selectAll(): void {
    if (this.selectedPartId !== null) this.selectPart(null);
    const topLevel = this.placed
      .map((p, i) => (p.parentIndex === undefined ? i : -1))
      .filter((i) => i >= 0);
    if (topLevel.length === 0) {
      this.selectedPlacedIndex = null;
      this.selectedPlacedExtra = [];
      return;
    }
    this.selectedPlacedIndex = topLevel[0]!;
    this.selectedPlacedExtra = topLevel.slice(1);
  }

  /**
   * Box-select (item #7): selects every top-level placed part whose projected
   * center falls inside the screen-space rubber-band rectangle, given its two
   * NDC corners (each component in [-1, 1]). Contained children (parentIndex
   * set) are skipped so they travel with their container on copy/delete, exactly
   * like selectAll. The corners may arrive in any order. Parts behind the camera
   * (projected z outside [-1, 1]) are excluded. The resulting selection feeds
   * the existing Ctrl+C / Delete, so a drag-select can be copied or removed.
   * Returns the selected indices (ascending). Headless-testable: no render pass.
   */
  selectInScreenRect(ndcA: THREE.Vector2, ndcB: THREE.Vector2): number[] {
    const minX = Math.min(ndcA.x, ndcB.x);
    const maxX = Math.max(ndcA.x, ndcB.x);
    const minY = Math.min(ndcA.y, ndcB.y);
    const maxY = Math.max(ndcA.y, ndcB.y);
    this.camera.updateMatrixWorld();
    const projected = new THREE.Vector3();
    const inside: number[] = [];
    this.placed.forEach((p, i) => {
      if (p.parentIndex !== undefined) return;
      const part = this.catalog.get(p.partId);
      if (!part) return;
      // The mesh world position is the part's visual center; project it to NDC.
      projected.copy(p.mesh.position).project(this.camera);
      if (projected.z < -1 || projected.z > 1) return; // behind the camera
      if (
        projected.x >= minX &&
        projected.x <= maxX &&
        projected.y >= minY &&
        projected.y <= maxY
      ) {
        inside.push(i);
      }
    });
    this.selectPart(null);
    if (inside.length === 0) {
      this.selectedPlacedIndex = null;
      this.selectedPlacedExtra = [];
      return [];
    }
    this.selectedPlacedIndex = inside[0]!;
    this.selectedPlacedExtra = inside.slice(1);
    return inside;
  }

  // --- Internal clipboard (copy / cut / paste / delete) ---

  /**
   * Copies the selected placed part(s) to the internal clipboard as plain data.
   * `indices` overrides the current selection (used by select-all callers). For
   * each copied container every child placement (parentIndex pointing at it) is
   * copied too, with its clipboard parentIndex rewritten to the container's
   * position within the clipboard array, so paste can relink the copied children
   * to the freshly-appended container. Children are only copied once, with their
   * container; a child picked directly (without its container) is skipped, since
   * a contained part has no meaning without its hopper.
   */
  copyPlaced(indices?: Iterable<number>): void {
    const roots = indices !== undefined ? [...indices] : this.selectedIndices;
    // Keep only top-level roots; a contained child travels with its container.
    const topRoots = roots.filter((i) => {
      const p = this.placed[i];
      return p !== undefined && p.parentIndex === undefined;
    });
    const clip: ClipboardPlacement[] = [];
    for (const rootIndex of topRoots) {
      const root = this.placed[rootIndex];
      if (!root) continue;
      const clipParentPos = clip.length;
      clip.push(this.toClipboard(root));
      // Copy the container's children, pointing them at the container's clip pos.
      this.placed.forEach((child) => {
        if (child.parentIndex !== rootIndex) return;
        clip.push({ ...this.toClipboard(child), parentIndex: clipParentPos });
      });
    }
    this.clipboard = clip;
  }

  /** Plain-data copy of a placement (no mesh, no parentIndex). */
  private toClipboard(view: PlacedPartView): ClipboardPlacement {
    const out: ClipboardPlacement = {
      partId: view.partId,
      cell: [...view.cell],
      orientation: view.orientation,
    };
    if (view.group !== undefined) out.group = view.group;
    if (view.size !== undefined) out.size = [...view.size];
    return out;
  }

  /**
   * Pastes the clipboard contents as NEW placements and selects them. A single
   * top-level part is offset by a couple of cells in x/y so the copy is visibly
   * separate and selectable; a container is appended first, then each copied
   * child is appended with a FRESH parentIndex pointing at the newly-appended
   * container (not the original). Multi-item clipboards keep each child linked
   * to its own pasted parent. No-op (no history) when the clipboard is empty.
   */
  pastePlaced(): void {
    if (this.clipboard.length === 0) return;
    this.pushHistory();
    const PASTE_OFFSET = 2; // cells, so the pasted copy does not hide the original
    // Map each clipboard position to the placed[] slot it lands in, so children
    // can resolve their (clipboard) parentIndex to the pasted parent's slot.
    const clipPosToSlot: number[] = new Array(this.clipboard.length).fill(-1);
    const pastedSlots: number[] = [];
    this.clipboard.forEach((item, clipPos) => {
      const part = this.catalog.get(item.partId);
      if (!part) return;
      if (item.parentIndex === undefined) {
        // Top-level part: offset so it is visibly separate, then append.
        const cell: [number, number, number] = [
          item.cell[0] + PASTE_OFFSET,
          item.cell[1] + PASTE_OFFSET,
          item.cell[2],
        ];
        const mesh = buildPartMesh(part, item.size);
        mesh.position.set(
          cell[0] * CELL_SIZE,
          cell[1] * CELL_SIZE,
          this.dropZ(part, cell, item.size),
        );
        this.scene.add(mesh);
        const view: PlacedPartView = { partId: part.id, cell, orientation: item.orientation, mesh };
        if (item.group !== undefined) view.group = item.group;
        if (item.size !== undefined) view.size = item.size;
        clipPosToSlot[clipPos] = this.placed.length;
        pastedSlots.push(this.placed.length);
        this.placed.push(view);
      } else {
        // Contained child: resolve its clipboard parent to the pasted slot.
        const parentSlot = clipPosToSlot[item.parentIndex] ?? -1;
        if (parentSlot < 0) return;
        const parent = this.placed[parentSlot];
        const parentPart = parent ? this.catalog.get(parent.partId) : undefined;
        if (!parent || !parentPart) return;
        const mesh = buildPartMesh(part, item.size);
        mesh.position.copy(
          this.containedWorldPosition(parent, parentPart, part, item.cell, item.size),
        );
        this.scene.add(mesh);
        const view: PlacedPartView = {
          partId: part.id,
          cell: [...item.cell],
          orientation: item.orientation,
          parentIndex: parentSlot,
          mesh,
        };
        if (item.group !== undefined) view.group = item.group;
        if (item.size !== undefined) view.size = item.size;
        clipPosToSlot[clipPos] = this.placed.length;
        this.placed.push(view);
      }
    });
    // Select the pasted top-level parts (children travel with their container).
    this.selectedPlacedExtra = [];
    if (pastedSlots.length === 0) {
      this.selectedPlacedIndex = null;
    } else {
      this.selectedPlacedIndex = pastedSlots[0]!;
      this.selectedPlacedExtra = pastedSlots.slice(1);
    }
  }

  /**
   * Copies the current selection to the clipboard, then deletes it. The copy
   * captures container children, so a cut hopper can be pasted back whole.
   */
  cutPlaced(): void {
    const selection = this.selectedIndices;
    if (selection.length === 0) return;
    this.copyPlaced(selection);
    this.deleteSelected();
  }

  /**
   * Removes the selected placed part(s). Routes through removePlacedIndices so a
   * selected hopper cascade-removes its contents and surviving parentIndex
   * pointers re-index. Clears the active container if it was removed. No-op (no
   * history) when nothing is selected.
   */
  deleteSelected(): void {
    const selection = this.selectedIndices;
    if (selection.length === 0) return;
    this.pushHistory();
    const keep = this.activeContainer;
    const movedContainer = this.removePlacedIndices(selection, keep ?? -1);
    if (keep !== null) {
      // The container was removed if it was in the selection or cascaded out.
      this.activeContainer = movedContainer >= 0 ? movedContainer : null;
    }
    // removePlacedIndices already re-indexed/cleared the selection; a deleted
    // primary selection becomes null there, so no extra clearing is needed.
  }

  /**
   * Local-interior cell under the cursor for `containerIndex` (default the
   * active container), or null. Takes an explicit index so the hover ghost can
   * preview into a hopper the cursor is over before it is formally entered.
   */
  private interiorCellUnderCursor(
    ndc: THREE.Vector2,
    containerIndex: number | null = this.activeContainer,
  ): [number, number, number] | null {
    if (containerIndex === null) return null;
    const parent = this.placed[containerIndex];
    if (!parent) return null;
    const parentPart = this.catalog.get(parent.partId);
    if (!parentPart?.hollow) return null;
    const cell = this.cellUnderCursor(ndc);
    if (!cell) return null;
    const [px, py] = partFootprint(parentPart, parent.size);
    const wall = Math.min(px, py) * HOPPER_WALL_FRACTION;
    // Floor corner in world (x/y), then back out to a local cell index.
    const floorCornerX = parent.cell[0] * CELL_SIZE - px / 2 + wall;
    const floorCornerY = parent.cell[1] * CELL_SIZE - py / 2 + wall;
    const lx = Math.round((cell[0] * CELL_SIZE - floorCornerX) / CELL_SIZE);
    const ly = Math.round((cell[1] * CELL_SIZE - floorCornerY) / CELL_SIZE);
    return [lx, ly, 0];
  }

  /** The lowest free local-z for a child at a local x/y, stacking over siblings. */
  private interiorStackHeight(
    parentIndex: number,
    child: PartDefinition,
    localCell: [number, number, number],
    size?: [number, number, number],
  ): number {
    const probe = this.interiorCellBox(child, [localCell[0], localCell[1], 0], size);
    let top = 0;
    this.placed.forEach((p) => {
      if (p.parentIndex !== parentIndex) return;
      const sib = this.catalog.get(p.partId);
      if (!sib) return;
      const b = this.interiorCellBox(sib, p.cell, p.size);
      const xy =
        probe.min[0] <= b.max[0] &&
        probe.max[0] >= b.min[0] &&
        probe.min[1] <= b.max[1] &&
        probe.max[1] >= b.min[1];
      if (xy) top = Math.max(top, b.max[2] + 1);
    });
    return top;
  }

  /** Inclusive local-cell box of a contained part (local frame, origin corner). */
  private interiorCellBox(
    part: PartDefinition,
    localCell: [number, number, number],
    size?: [number, number, number],
  ): { min: [number, number, number]; max: [number, number, number] } {
    const [fx, fy, fz] = partFootprint(part, size);
    const cx = Math.max(1, Math.round(fx / CELL_SIZE));
    const cy = Math.max(1, Math.round(fy / CELL_SIZE));
    const cz = Math.max(1, Math.round(fz / CELL_SIZE));
    return {
      min: [localCell[0], localCell[1], localCell[2]],
      max: [localCell[0] + cx - 1, localCell[1] + cy - 1, localCell[2] + cz - 1],
    };
  }

  /**
   * True if `child` at `localCell` would overlap any sibling already inside the
   * hopper at `parentIndex`, tested on all three axes in the local interior
   * frame. Shared by the real interior placement and the interior ghost so the
   * ghost's green/red can never disagree with whether the click places.
   */
  private interiorOverlaps(
    parentIndex: number,
    child: PartDefinition,
    localCell: [number, number, number],
  ): boolean {
    const box = this.interiorCellBox(child, localCell);
    return this.placed.some((p) => {
      if (p.parentIndex !== parentIndex) return false;
      const sib = this.catalog.get(p.partId);
      if (!sib) return false;
      const b = this.interiorCellBox(sib, p.cell, p.size);
      return (
        box.min[0] <= b.max[0] &&
        box.max[0] >= b.min[0] &&
        box.min[1] <= b.max[1] &&
        box.max[1] >= b.min[1] &&
        box.min[2] <= b.max[2] &&
        box.max[2] >= b.min[2]
      );
    });
  }

  /**
   * World position and validity of the interior ghost for the active container,
   * or null when no container is open / nothing resolves. The ghost sits on the
   * hopper interior floor at the real drop spot (interiorCellUnderCursor lifted
   * by interiorStackHeight), via containedWorldPosition, so it previews exactly
   * where tryPlaceInside would drop the part rather than floating above the
   * hopper. `ok` mirrors tryPlaceInside (canContain + the interior overlap
   * check), so the ghost color agrees with whether the click places. Exposed for
   * headless tests of the interior ghost z.
   */
  interiorGhostPlacement(
    ndc: THREE.Vector2,
    containerIndex: number | null = this.activeContainer,
  ): { position: THREE.Vector3; ok: boolean } | null {
    if (containerIndex === null || !this.selectedPartId) return null;
    const parent = this.placed[containerIndex];
    if (!parent) return null;
    const parentPart = this.catalog.get(parent.partId);
    if (!parentPart?.hollow) return null;
    const child = this.catalog.get(this.selectedPartId);
    if (!child) return null;
    const local = this.interiorCellUnderCursor(ndc, containerIndex);
    if (!local) return null;
    const stackZ = this.interiorStackHeight(containerIndex, child, local);
    const placedCell: [number, number, number] = [local[0], local[1], stackZ];
    const position = this.containedWorldPosition(parent, parentPart, child, placedCell);
    const ok =
      canContain(parentPart, parent.size, child, placedCell) &&
      !this.interiorOverlaps(containerIndex, child, placedCell);
    return { position, ok };
  }

  /**
   * Places the selected part inside a hopper at the cursor. The target is the
   * open container if one is active; otherwise, when a part is selected and the
   * cursor is over a hopper the part may drop into, that hopper is entered and
   * used (item #2: selecting a roller/indexer and clicking a hopper routes into
   * its interior instead of stacking on its top). Returns a reason on failure.
   */
  tryPlaceInsideCursor(ndc: THREE.Vector2): { ok: true } | { ok: false; reason: string } {
    if (!this.selectedPartId) return { ok: false, reason: 'Pick a part first.' };
    const container = this.selectedContainerTarget(ndc);
    if (container === null) return { ok: false, reason: 'No container is open.' };
    // Open the container the drop routes into so later clicks keep landing in it.
    if (this.activeContainer !== container) this.activeContainer = container;
    const local = this.interiorCellUnderCursor(ndc, container);
    if (!local) return { ok: false, reason: 'Point inside the hopper.' };
    return this.tryPlaceInside(container, this.selectedPartId, local);
  }

  /**
   * Places `childPartId` inside the hopper at `parentIndex`, at a local interior
   * cell. Runs the sim containment fits-check and an interior overlap check, and
   * auto-stacks over sibling contents. Returns a reason on failure.
   */
  tryPlaceInside(
    parentIndex: number,
    childPartId: string,
    localCell: [number, number, number],
  ): { ok: true } | { ok: false; reason: string } {
    const parent = this.placed[parentIndex];
    if (!parent) return { ok: false, reason: 'Container not found.' };
    const parentPart = this.catalog.get(parent.partId);
    if (!parentPart?.hollow) return { ok: false, reason: 'That part is not a container.' };
    const child = this.catalog.get(childPartId);
    if (!child) return { ok: false, reason: 'Unknown part.' };

    // Stack over any siblings already under this local x/y footprint.
    const stackZ = this.interiorStackHeight(parentIndex, child, localCell);
    const placedCell: [number, number, number] = [localCell[0], localCell[1], stackZ];

    if (!canContain(parentPart, parent.size, child, placedCell)) {
      return { ok: false, reason: `${child.name} won't fit inside ${parentPart.name}.` };
    }
    if (this.interiorOverlaps(parentIndex, child, placedCell)) {
      return { ok: false, reason: `${child.name} overlaps another part inside.` };
    }

    this.pushHistory();
    const mesh = buildPartMesh(child);
    mesh.position.copy(
      this.containedWorldPosition(parent, parentPart, child, placedCell, undefined),
    );
    this.scene.add(mesh);
    this.placed.push({
      partId: child.id,
      cell: placedCell,
      orientation: 0,
      parentIndex,
      mesh,
    });
    return { ok: true };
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
    // Only snapshot once we know the nudge will actually move the part, so a
    // blocked (off-grid/floor) nudge leaves undo history untouched.
    this.pushHistory();
    last.cell = newCell;
    last.mesh.position.z = this.dropZ(part, newCell, last.size, this.placed.length - 1);
    return true;
  }

  /** Resizes the last placed part (if resizable) to the given size in meters. */
  resizeLast(size: [number, number, number]): boolean {
    if (this.placed.length === 0) return false;
    return this.resizePlacement(this.placed.length - 1, size);
  }

  /**
   * Resizes the placement at `index` (if resizable) to the given size in meters.
   * When the resized part is a hollow hopper, its contained children are
   * reflowed: repositioned for the new interior, or dropped if they no longer
   * fit (so contents are never left detached from the hopper).
   */
  resizePlacement(index: number, size: [number, number, number]): boolean {
    const view = this.placed[index];
    if (!view) return false;
    const part = this.catalog.get(view.partId);
    if (!part?.resizable) return false;
    // Coalesce a continuous resize into one undo entry: snapshot history only on
    // the first resize of a session (or when the target part changed), then skip
    // it for later ticks of the same part. The debounce (or any other mutating
    // action) closes the session so the next resize is a fresh undo entry.
    if (this.resizeSessionIndex !== index) {
      this.endResizeSession();
      this.pushHistory();
      this.resizeSessionIndex = index;
    }
    this.armResizeSessionTimer();
    view.size = size;
    this.scene.remove(view.mesh);
    view.mesh = buildPartMesh(part, size);
    view.mesh.position.set(
      view.cell[0] * CELL_SIZE,
      view.cell[1] * CELL_SIZE,
      this.dropZ(part, view.cell, size, index),
    );
    this.scene.add(view.mesh);
    if (part.hollow) this.reflowContainedChildren(index, view, part);
    return true;
  }

  /**
   * Repositions a hopper's contained children after its interior changed, and
   * removes any whose local footprint no longer fits the new interior. Chosen
   * behavior: keep-if-fits, drop-if-not, so contents never float outside.
   */
  private reflowContainedChildren(
    hopperIndex: number,
    hopper: PlacedPartView,
    hopperPart: PartDefinition,
  ): void {
    // First reposition the children that still fit, and collect the indices of
    // those that no longer do. We remove the dropped ones in a single pass
    // afterwards so `parentIndex` pointers stay consistent (removePlacedIndices
    // re-indexes survivors; a per-child splice here would corrupt later
    // hoppers' children whose positional parentIndex sits above the drop).
    const drop: number[] = [];
    this.placed.forEach((childView, i) => {
      if (childView.parentIndex !== hopperIndex) return;
      const childPart = this.catalog.get(childView.partId);
      if (!childPart) return;
      if (canContain(hopperPart, hopper.size, childPart, childView.cell, childView.size)) {
        childView.mesh.position.copy(
          this.containedWorldPosition(
            hopper,
            hopperPart,
            childPart,
            childView.cell,
            childView.size,
          ),
        );
      } else {
        drop.push(i);
      }
    });
    if (drop.length > 0) this.removePlacedIndices(drop);
  }

  /**
   * Removes the placed parts at `indices` from the scene and `placed[]`, and
   * keeps every surviving part's `parentIndex` (a positional index into
   * `placed[]`) pointing at the same part afterwards. Any part contained by a
   * removed part is cascade-removed (its parent is gone), transitively.
   *
   * `parentIndex` is positional, so a mid-list removal shifts the pointers of
   * every later part. Both the reflow-drop and undo-orphan paths route through
   * here so the re-index stays correct even when several parts are removed.
   * The method returns the new index of the part that was at `keepIndex`, or
   * -1 if that part was itself removed, so callers can track a moved slot
   * (e.g. the active container).
   */
  private removePlacedIndices(indices: Iterable<number>, keepIndex = -1): number {
    const toRemove = new Set<number>(indices);
    // Cascade: a part whose parent is being removed must also be removed.
    let grew = true;
    while (grew) {
      grew = false;
      this.placed.forEach((p, i) => {
        if (!toRemove.has(i) && p.parentIndex !== undefined && toRemove.has(p.parentIndex)) {
          toRemove.add(i);
          grew = true;
        }
      });
    }
    // Build an old-index -> new-index map over the survivors (removed -> -1),
    // then rebuild placed[] and remap each survivor's parentIndex in one pass.
    const remap: number[] = new Array(this.placed.length).fill(-1);
    const survivors: PlacedPartView[] = [];
    this.placed.forEach((p, i) => {
      if (toRemove.has(i)) {
        this.scene.remove(p.mesh);
      } else {
        remap[i] = survivors.length;
        survivors.push(p);
      }
    });
    for (const p of survivors) {
      if (p.parentIndex !== undefined) {
        // A survivor's parent is also a survivor (children of removed parents
        // were cascaded above), so the mapped index is always >= 0.
        p.parentIndex = remap[p.parentIndex] ?? -1;
      }
    }
    // `placed` is readonly (the reference), so rebuild its contents in place.
    this.placed.splice(0, this.placed.length, ...survivors);
    // Keep the placed-part selection pointing at the same part, or clear it if
    // that part was removed; positional indices shift on a mid-list removal.
    if (this.selectedPlacedIndex !== null) {
      const moved = remap[this.selectedPlacedIndex] ?? -1;
      this.selectedPlacedIndex = moved >= 0 ? moved : null;
    }
    // Re-index (and drop removed) the multi-selection extras the same way.
    this.selectedPlacedExtra = this.selectedPlacedExtra
      .map((i) => remap[i] ?? -1)
      .filter((i) => i >= 0);
    return keepIndex >= 0 ? (remap[keepIndex] ?? -1) : -1;
  }

  /** Base size (meters) of a part, for seeding the resize controls. */
  baseSize(partId: string): [number, number, number] | null {
    const part = this.catalog.get(partId);
    return part ? partFootprint(part) : null;
  }

  // --- Resize gesture session (item #6: coalesce ticks into one undo entry) ---

  /**
   * Closes the open resize session (if any) so the next resizePlacement starts a
   * fresh undo entry. Called at the top of every other mutating action and by
   * the debounce timer, and exposed so tests can simulate the debounce gap
   * without a real wall-clock wait.
   */
  endResizeSession(): void {
    this.resizeSessionIndex = null;
    if (this.resizeSessionTimer !== undefined) {
      clearTimeout(this.resizeSessionTimer);
      this.resizeSessionTimer = undefined;
    }
  }

  /** (Re)starts the idle debounce that auto-closes a resize session. */
  private armResizeSessionTimer(): void {
    if (this.resizeSessionTimer !== undefined) clearTimeout(this.resizeSessionTimer);
    // A non-positive window disables auto-close (tests drive endResizeSession()).
    if (this.resizeSessionMs <= 0) return;
    this.resizeSessionTimer = setTimeout(() => this.endResizeSession(), this.resizeSessionMs);
  }

  // --- Undo/redo history ---

  /**
   * Records the current build as a snapshot on the undo stack and clears the
   * redo stack. Called at the start of every public mutating action (place,
   * place-inside, resize, delete, paste/cut) so undo() can restore the state
   * from just before it. Clearing redo here enforces the usual editor rule:
   * doing anything new after an undo discards the redone-forward history.
   */
  private pushHistory(): void {
    // Any snapshotting action other than a continuing resize closes an open
    // resize session, so a place/delete/paste/etc. between two resizes splits
    // them into separate undo entries. resizePlacement sets its session index
    // AFTER calling pushHistory, so its own snapshot is not undone by this.
    this.endResizeSession();
    this.undoStack.push(this.toBlueprint('history'));
    this.redoStack.length = 0;
  }

  /**
   * Restores the previous snapshot, undoing the last mutating action. The
   * current state is pushed onto the redo stack first so redo() can replay it.
   * Selection and the active container reset on restore (loadBlueprint rebuilds
   * placed[] from scratch); this is acceptable for an undo. No-op with no
   * history. Keeps the long-standing public signature the Undo button relies on.
   */
  undo(): void {
    this.endResizeSession();
    const previous = this.undoStack.pop();
    if (previous === undefined) return;
    this.redoStack.push(this.toBlueprint('history'));
    this.restoreSnapshot(previous);
  }

  /** Replays the most recently undone snapshot, if any. */
  redo(): void {
    this.endResizeSession();
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.toBlueprint('history'));
    this.restoreSnapshot(next);
  }

  /** Restores a history snapshot without touching the undo/redo stacks. */
  private restoreSnapshot(blueprint: RobotBlueprint): void {
    // loadBlueprint clears placed[], the selection, and the active container.
    this.loadBlueprint(blueprint);
    this.selectedPlacedIndex = null;
    this.selectedPlacedExtra = [];
    this.activeContainer = null;
  }

  clear(): void {
    this.endResizeSession();
    for (const p of this.placed) this.scene.remove(p.mesh);
    this.placed.length = 0;
    this.selectedPlacedIndex = null;
    this.selectedPlacedExtra = [];
    this.bumperEnabled = false;
    this.bumperGaps = [];
    this.rebuildBumperRing();
  }

  /** Replaces the current build with the parts from a blueprint. */
  loadBlueprint(blueprint: RobotBlueprint): void {
    this.clear();
    this.activeContainer = null;
    // A parentIndex points at a position in blueprint.placements[]. We skip any
    // part the catalog doesn't know, which shifts the placed[] indices, so
    // remap each original index to its new placed[] slot (or -1 when skipped)
    // and resolve parentIndex through that map. This keeps a contained part
    // pointing at its real parent even when an unknown part precedes it.
    const remap: number[] = new Array(blueprint.placements.length).fill(-1);
    let nextSlot = 0;
    blueprint.placements.forEach((placement, originalIndex) => {
      if (this.catalog.get(placement.partId)) remap[originalIndex] = nextSlot++;
    });
    blueprint.placements.forEach((placement) => {
      const part = this.catalog.get(placement.partId);
      if (!part) return;
      const size = placement.size as [number, number, number] | undefined;
      const cell = placement.cell;
      const mesh = buildPartMesh(part, size);
      // Remap the stored parentIndex (an original-placements index) to the new
      // placed[] index; -1 means the parent was skipped (unknown part).
      const mappedParent =
        placement.parentIndex !== undefined ? (remap[placement.parentIndex] ?? -1) : -1;
      if (placement.parentIndex !== undefined && mappedParent >= 0) {
        const parent = this.placed[mappedParent];
        const parentPart = parent ? this.catalog.get(parent.partId) : undefined;
        if (parent && parentPart) {
          mesh.position.copy(this.containedWorldPosition(parent, parentPart, part, cell, size));
        } else {
          mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, this.dropZ(part, cell, size));
        }
      } else {
        mesh.position.set(cell[0] * CELL_SIZE, cell[1] * CELL_SIZE, this.dropZ(part, cell, size));
      }
      this.scene.add(mesh);
      const view: PlacedPartView = {
        partId: part.id,
        cell,
        orientation: placement.orientation,
        mesh,
      };
      if (placement.group) view.group = placement.group;
      if (size) view.size = size;
      if (placement.parentIndex !== undefined && mappedParent >= 0) {
        view.parentIndex = mappedParent;
      }
      this.placed.push(view);
    });
    // Restore the bumper toggle + gaps, then rebuild the ring from the loaded
    // frame. Emitted conditionally in toBlueprint, so an absent field means off.
    if (blueprint.bumper) {
      this.bumperEnabled = blueprint.bumper.enabled;
      this.bumperGaps = blueprint.bumper.gaps.map((g) => ({ ...g }));
    }
    this.rebuildBumperRing();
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
    const bp: RobotBlueprint = {
      formatVersion: 1,
      name,
      placements: this.placed.map((p) => ({
        partId: p.partId,
        cell: p.cell,
        orientation: p.orientation,
        ...(p.group ? { group: p.group } : {}),
        ...(p.size ? { size: p.size } : {}),
        ...(p.parentIndex !== undefined ? { parentIndex: p.parentIndex } : {}),
      })),
      groups: [...groups].map(([id, role]) => ({ id, role }) as RobotBlueprint['groups'][number]),
    };
    // Emit bumper state only when the toggle has been touched (enabled or with
    // gaps), so a bumperless robot round-trips with no bumper field at all.
    if (this.bumperEnabled || this.bumperGaps.length > 0) {
      bp.bumper = { enabled: this.bumperEnabled, gaps: this.bumperGaps.map((g) => ({ ...g })) };
    }
    return bp;
  }

  // --- Bumper toggle + gap editor (item #3) ---

  /** True if the bumper toggle is on. */
  get isBumperEnabled(): boolean {
    return this.bumperEnabled;
  }

  /** The carved bumper gaps (a copy; mutating it does not change scene state). */
  get bumperGapList(): GapSegment[] {
    return this.bumperGaps.map((g) => ({ ...g }));
  }

  /** True if the bumper ring is rendered translucent ("view transparent bumper"). */
  get isBumperTransparent(): boolean {
    return this.transparentBumper;
  }

  /** The currently selected gap width (m) the next carve-gap click uses. */
  get selectedGapWidth(): number {
    return this.gapWidth;
  }

  /** Replaces the pack-declared bumper rules used for the ring and collisions. */
  setBumperRules(rules: Partial<BumperRules>): void {
    this.bumperRules = { ...DEFAULT_BUMPER_RULES, ...this.bumperRules, ...rules };
    this.rebuildBumperRing();
  }

  /** Turns the bumper on or off and rebuilds its ring. Snapshots history. */
  setBumperEnabled(enabled: boolean): void {
    if (this.bumperEnabled === enabled) return;
    this.pushHistory();
    this.bumperEnabled = enabled;
    this.rebuildBumperRing();
  }

  /** Toggles the translucent bumper view; no history (a view-only preference). */
  setTransparentBumper(transparent: boolean): void {
    this.transparentBumper = transparent;
    this.rebuildBumperRing();
  }

  /** Sets the gap width (m) used by the next carve-gap click. Clamped positive. */
  setGapWidth(width: number): void {
    this.gapWidth = Math.max(CELL_SIZE, width);
  }

  /**
   * Carves a gap of the selected width at the perimeter section the cursor is
   * over. Resolves which frame edge and offset the cursor points at, snaps both
   * to the grid, and appends a gap. Returns false when the bumper is off, there
   * is no frame yet, or the cursor is not over the perimeter. Snapshots history.
   */
  carveGapAtCursor(ndc: THREE.Vector2): boolean {
    if (!this.bumperEnabled) return false;
    const section = this.perimeterSectionUnderCursor(ndc);
    if (!section) return false;
    this.pushHistory();
    this.bumperGaps.push({ side: section.side, start: section.start, width: this.gapWidth });
    this.rebuildBumperRing();
    return true;
  }

  /** Removes all carved gaps. Snapshots history. */
  clearBumperGaps(): void {
    if (this.bumperGaps.length === 0) return;
    this.pushHistory();
    this.bumperGaps = [];
    this.rebuildBumperRing();
  }

  /**
   * The frame edge and snapped offset (m) of the perimeter section the cursor is
   * over, or null when the ray misses the perimeter band. Projects the cursor
   * ray onto the bumper band plane (z at the band center) and picks the nearest
   * frame edge, then snaps the offset-from-corner to the grid minus half the
   * gap width so the carved gap is centered on the clicked section.
   */
  perimeterSectionUnderCursor(ndc: THREE.Vector2): { side: BumperEdge; start: number } | null {
    const frame = this.frameRectForBumper();
    if (!frame) return null;
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const bandZ = this.bumperRules.bumperHeight / 2;
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -bandZ);
    const point = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, point)) return null;
    // Distance from the point to each edge line; nearest edge wins.
    const dists: Array<{ side: BumperEdge; d: number }> = [
      { side: 'north', d: Math.abs(point.y - frame.maxY) },
      { side: 'south', d: Math.abs(point.y - frame.minY) },
      { side: 'east', d: Math.abs(point.x - frame.maxX) },
      { side: 'west', d: Math.abs(point.x - frame.minX) },
    ];
    let best = dists[0]!;
    for (const d of dists) if (d.d < best.d) best = d;
    const length = edgeLength(frame, best.side);
    const along =
      best.side === 'north' || best.side === 'south' ? point.x - frame.minX : point.y - frame.minY;
    // Snap the gap center to the grid, then back out the start so the gap of
    // gapWidth is centered on the clicked cell, clamped within the edge.
    const centerCell = Math.round(along / CELL_SIZE) * CELL_SIZE;
    let start = centerCell - this.gapWidth / 2;
    start = Math.max(0, Math.min(length - this.gapWidth, start));
    return { side: best.side, start };
  }

  /** The frame rectangle used for the bumper ring, or null with no parts yet. */
  private frameRectForBumper(): FrameRect | null {
    if (this.placed.length === 0) return null;
    return frameRect(this.toBlueprint('bumper'), this.catalog);
  }

  /**
   * Whether placing `part` at `cell` (world meters box) would collide with the
   * bumper ring outside a gap. Used by the placement guard so a part cannot
   * share space with the bumper. Returns false when the bumper is off.
   */
  private overlapsBumper(
    part: PartDefinition,
    cell: [number, number, number],
    size?: [number, number, number],
  ): boolean {
    if (!this.bumperEnabled) return false;
    const frame = this.frameRectForBumper();
    if (!frame) return false;
    const [fx, fy, fz] = partFootprint(part, size);
    const cx = cell[0] * CELL_SIZE;
    const cy = cell[1] * CELL_SIZE;
    const baseZ = cell[2] * CELL_SIZE;
    const box = {
      min: [cx - fx / 2, cy - fy / 2, baseZ] as [number, number, number],
      max: [cx + fx / 2, cy + fy / 2, baseZ + fz] as [number, number, number],
    };
    return partOverlapsBumperRing(box, frame, this.bumperGaps, this.bumperRules);
  }

  /**
   * Rebuilds the bumper ring mesh from the current frame, gaps, and rules. The
   * ring is four edge strips; each strip is split into covered sub-boxes with the
   * carved gaps omitted. Removed and skipped entirely when the bumper is off or
   * there is no frame. Translucent when transparentBumper is on.
   */
  private rebuildBumperRing(): void {
    if (this.bumperRing) {
      this.scene.remove(this.bumperRing);
      this.bumperRing = null;
    }
    if (!this.bumperEnabled) return;
    const frame = this.frameRectForBumper();
    if (!frame) return;
    const t = this.bumperRules.bumperThickness;
    const h = this.bumperRules.bumperHeight;
    const material = new THREE.MeshLambertMaterial({
      color: 0xb91c1c,
      ...(this.transparentBumper ? { transparent: true, opacity: 0.35 } : {}),
    });
    const group = new THREE.Group();
    const edges: BumperEdge[] = ['north', 'east', 'south', 'west'];
    for (const edge of edges) {
      const strip = bumperEdgeBox(frame, edge, t, 0, h);
      const length = edgeLength(frame, edge);
      const gaps = this.bumperGaps.filter((g) => g.side === edge);
      const alongX = edge === 'north' || edge === 'south';
      for (const seg of coveredIntervals(length, gaps)) {
        const segLen = seg.end - seg.start;
        if (segLen <= 0) continue;
        // Build a box covering [seg.start, seg.end] along the edge axis, keeping
        // the strip's extent on the other axes.
        const origin = alongX ? frame.minX : frame.minY;
        let box: { min: [number, number, number]; max: [number, number, number] };
        if (alongX) {
          box = {
            min: [origin + seg.start, strip.min[1], strip.min[2]],
            max: [origin + seg.end, strip.max[1], strip.max[2]],
          };
        } else {
          box = {
            min: [strip.min[0], origin + seg.start, strip.min[2]],
            max: [strip.max[0], origin + seg.end, strip.max[2]],
          };
        }
        const sx = box.max[0] - box.min[0];
        const sy = box.max[1] - box.min[1];
        const sz = box.max[2] - box.min[2];
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
        mesh.position.set(
          (box.min[0] + box.max[0]) / 2,
          (box.min[1] + box.max[1]) / 2,
          (box.min[2] + box.max[2]) / 2,
        );
        group.add(mesh);
      }
    }
    this.bumperRing = group;
    this.scene.add(group);
  }

  private roleForGroup(group: string): string {
    const first = this.placed.find((p) => p.group === group);
    return first ? (this.catalog.get(first.partId)?.role ?? 'structure') : 'structure';
  }

  get partCount(): number {
    return this.placed.length;
  }

  /**
   * The top occupied cell-z of the placement at `index` (inclusive), honoring
   * its size override. Exposed for headless tests that assert a stacked part
   * lands strictly above the part beneath it.
   */
  occupiedTopZ(index: number): number {
    const view = this.placed[index];
    if (!view) return -1;
    const part = this.catalog.get(view.partId);
    if (!part) return -1;
    return this.occupiedCells(part, view.cell, view.size).max[2];
  }

  /**
   * World-space center of the placement at `index` (its mesh position), or null
   * for an out-of-range index. Exposed so headless tests can project a part's
   * center to NDC and build a box-select rectangle around known parts.
   */
  placedCenter(index: number): THREE.Vector3 | null {
    const view = this.placed[index];
    return view ? view.mesh.position.clone() : null;
  }

  /**
   * World-space size (x, y, z extents in meters) of the RENDERED mesh at
   * `index`, or null for an out-of-range index. Exposed so headless tests can
   * assert a resize actually rebuilds the mesh at the new dimensions (item #4),
   * rather than only changing the footprint math.
   */
  meshWorldSize(index: number): THREE.Vector3 | null {
    const view = this.placed[index];
    if (!view) return null;
    view.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(view.mesh);
    return box.getSize(new THREE.Vector3());
  }

  /** True if the current build has at least one drivetrain part (drivable). */
  hasDrivetrain(): boolean {
    return this.placed.some((p) => this.catalog.get(p.partId)?.role === 'drivetrain');
  }

  dispose(): void {
    this.clear();
  }
}
