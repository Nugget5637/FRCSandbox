import * as THREE from 'three';
import {
  compileBlueprint,
  computeStats,
  createSimulation,
  loadBlueprint,
  loadGamePack,
  smallestPieceDiameter,
  SIM_STEP_SECONDS,
  starterCatalog,
  validateBlueprint,
  type RobotEntry,
  type RobotSpec,
  type Simulation,
} from '@frcsandbox/sim';
import rebuiltData from '../../../game-packs/rebuilt-2026/pack.json';
import reefscapeData from '../../../game-packs/reefscape-2025/pack.json';
import { SAMPLE_BLUEPRINT } from './sample-robot';
import { BuilderScene } from './builder/builder-scene';
import { BuilderUI, type BuilderMode } from './builder/builder-ui';
import { DriverCameras } from './render/cameras';
import { FieldRenderer } from './render/field-renderer';
import { Hud } from './hud';
import { InputManager } from './input';
import { setupTouchControls } from './touch';

/**
 * Milestone 3: 3D rendering and driving.
 *
 * Runs the REBUILT pack in the real engine at a fixed 60 Hz step and renders it
 * in 3D with WebGL2. Rendering interpolates between steps so motion stays smooth
 * regardless of display frame rate. Three driver cameras (chase, broadcast,
 * driver station) cycle with Tab. The bot creator arrives in Milestone 4.
 */

const app = document.querySelector<HTMLElement>('#app');
const glCanvas = document.querySelector<HTMLCanvasElement>('#viewport');
const hudCanvasEl = document.querySelector<HTMLCanvasElement>('#hud');
const statusEl = document.querySelector<HTMLParagraphElement>('#status');
if (!app || !glCanvas || !hudCanvasEl || !statusEl) throw new Error('missing page elements');
const view: HTMLCanvasElement = glCanvas;
const hudCanvas: HTMLCanvasElement = hudCanvasEl;

// `?pack=reefscape` shows the 2025 field; REBUILT is the default until the
// game picker arrives in Milestone 6.
const reefscape = new URLSearchParams(location.search).get('pack') === 'reefscape';
const pack = loadGamePack(reefscape ? reefscapeData : rebuiltData);

/**
 * Compile options for this pack: the smallest game-piece singulation diameter so
 * a parametric indexer derives its feed rate against the pieces this game uses.
 * Built conditionally so `pieceSize` is never set to undefined (exactOptionalPropertyTypes).
 */
const packPieceSize = smallestPieceDiameter(pack.pieceTypes);
const compileOptions = {
  ...(packPieceSize !== undefined ? { pieceSize: packPieceSize } : {}),
  ...(pack.robotRules.bumperThickness !== undefined
    ? { bumperThickness: pack.robotRules.bumperThickness }
    : {}),
};

/**
 * The pack's bumper rules, passed to the builder scene and validateBlueprint so
 * a bumpered creation is checked against this season's limits. Fields the pack
 * omits fall back to DEFAULT_BUMPER_RULES in the validator and the scene.
 */
const packBumperRules = {
  ...(pack.robotRules.bumperHeight !== undefined
    ? { bumperHeight: pack.robotRules.bumperHeight }
    : {}),
  ...(pack.robotRules.bumperThickness !== undefined
    ? { bumperThickness: pack.robotRules.bumperThickness }
    : {}),
  ...(pack.robotRules.maxTotalGap !== undefined
    ? { maxTotalGap: pack.robotRules.maxTotalGap }
    : {}),
  ...(pack.robotRules.minContinuousSegment !== undefined
    ? { minContinuousSegment: pack.robotRules.minContinuousSegment }
    : {}),
};

/**
 * Compiles a blueprint into a drive-ready spec, clamped to the pack's robot
 * rules so a player's creation is always legal to drive. Milestone 4 stage 1
 * derives rough capabilities; the sample blueprint stands in until the player
 * builds their own in The Pits (press B).
 */
function specFromBlueprint(bp: Parameters<typeof loadBlueprint>[0]): RobotSpec {
  const { spec } = compileBlueprint(loadBlueprint(bp), starterCatalog(), compileOptions);
  const r = pack.robotRules;
  // Shrink the frame to fit the perimeter and height limits if needed.
  let { length, width, height } = spec.frame;
  const perimeter = 2 * (length + width);
  if (perimeter > r.maxFramePerimeter) {
    const k = r.maxFramePerimeter / perimeter;
    length *= k;
    width *= k;
  }
  height = Math.min(height, r.maxHeight);
  // Clamp a mechanism's extension to the pack's past-bumper-perimeter limit so a
  // player's over-extended creation is still legal to drive. Built conditionally
  // so maxExtension is never assigned undefined (exactOptionalPropertyTypes).
  const clamped: RobotSpec = {
    ...spec,
    frame: { length, width, height },
    mass: Math.min(spec.mass, r.maxMass),
  };
  if (spec.maxExtension !== undefined) {
    clamped.maxExtension = Math.min(spec.maxExtension, r.maxExtension);
  }
  return clamped;
}

/** Preload clamped to the robot's capacity, so the sim never rejects it. */
function legalPreload(spec: RobotSpec): number {
  return Math.min(pack.preload?.maxPerRobot ?? 0, spec.intake.capacity);
}

const initialSpec = specFromBlueprint(SAMPLE_BLUEPRINT);
const robot: RobotEntry = {
  id: 'blue-1',
  alliance: 'blue',
  spec: initialSpec,
  // REEFSCAPE robots start between the ROBOT STARTING LINE and the BARGE, facing the reef.
  start: reefscape ? { x: 7.9, y: 6.0, yaw: Math.PI } : { x: 2.0, y: 4.0345, yaw: 0 },
  preload: legalPreload(initialSpec),
};
/** Human player stations the player controls (their own alliance's). */
const ownStations = pack.humanPlayerStations
  .filter((s) => s.alliance === robot.alliance)
  .map((s) => s.id);

const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const field = new FieldRenderer(pack);
const cameras = new DriverCameras(glCanvas.clientWidth / glCanvas.clientHeight);
const hud = new Hud(
  hudCanvas,
  pack,
  'B build/drive · WASD drive · Q/E turn · J intake · K shoot · H feed · Space pause · R restart',
);
const input = new InputManager();
setupTouchControls(app, input);

// --- Bot creator (Milestone 4 builder stage) ---
const builderCatalog = starterCatalog();
const builder = new BuilderScene(view.clientWidth / view.clientHeight);
const builderUI = new BuilderUI(app, {
  onSelectPart: (id) => builder.selectPart(id),
  onUndo: () => {
    builder.undo();
    refreshBuilder();
  },
  onClear: () => {
    builder.clear();
    refreshBuilder();
  },
  onLoadStarter: () => {
    builder.loadBlueprint(loadBlueprint(SAMPLE_BLUEPRINT));
    refreshBuilder();
  },
  onResize: (size) => {
    builder.resizeLast(size);
    refreshBuilder();
  },
  onExit: () => exitBuilder(),
  onModeChange: (m) => {
    builderMode = m;
  },
  onToggleBumper: (enabled) => {
    builder.setBumperEnabled(enabled);
    if (!enabled) carveGapMode = false;
    refreshBuilder();
  },
  onToggleTransparentBumper: (transparent) => builder.setTransparentBumper(transparent),
  onGapWidth: (width) => builder.setGapWidth(width),
  onCarveGapMode: (active) => {
    carveGapMode = active;
  },
});
builder.setBumperRules(packBumperRules);
builderUI.hide();

/**
 * True while the UI's carve-gap mode is on: a plain left-click then carves a
 * bumper gap at the clicked perimeter section instead of placing/selecting.
 */
let carveGapMode = false;

/** Recomputes stats, the robot-check panel, and the resize panel from the build. */
function refreshBuilder(): void {
  builderUI.update(computeStats(builder.toBlueprintSafe(), builderCatalog, compileOptions));
  builderUI.setProblems(
    validateBlueprint(builder.toBlueprint('My robot'), builderCatalog, {
      maxExtension: pack.robotRules.maxExtension,
      ...packBumperRules,
    }),
  );
  // Show the resize panel only when the last placed part is resizable.
  const last = builder.lastPlaced;
  const size =
    last && builder.lastResizable() ? (last.size ?? builder.baseSize(last.partId)) : null;
  builderUI.showResize(size);
}

let mode: 'drive' | 'build' = 'drive';
/** Active builder interaction mode, mirrored from the toolbar (item #7). */
let builderMode: BuilderMode = 'select';

/**
 * Builder pointer handling (item #7). The drag that a press starts is decided
 * once, on pointerdown, from the button, Alt, and the toolbar mode:
 *   - Select/Place mode: left = box-select, right = orbit, Alt+right =
 *     constrained orbit, middle = pan.
 *   - Rotate mode: left = orbit (right/middle still orbit/pan).
 *   - Pan mode: left = pan (right/middle still orbit/pan).
 * A left press that never moves far enough still places/selects/enters on
 * release in Select/Place mode. Right/middle drags never place. Wheel zooms.
 */
type DragKind = 'orbit' | 'orbit-constrained' | 'pan' | 'box-select' | 'click';

const ndc = new THREE.Vector2();
let dragging = false;
let dragMoved = false;
let dragKind: DragKind = 'click';
let lastPointer = { x: 0, y: 0 };
// Box-select rubber-band: NDC at press and the current client-space rectangle.
const boxStartNdc = new THREE.Vector2();

// Rubber-band overlay rectangle, shown only while box-selecting (item #7).
const rubberBand = document.createElement('div');
rubberBand.className = 'builder-rubberband';
rubberBand.style.display = 'none';
app.appendChild(rubberBand);
let boxStartClient = { x: 0, y: 0 };

function toNdc(e: PointerEvent): void {
  const rect = view.getBoundingClientRect();
  ndc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
}

/** Decides which drag a press begins, from the mouse button and toolbar mode. */
function dragKindFor(button: number, altKey: boolean): DragKind {
  if (button === 1) return 'pan'; // middle: always pan
  if (button === 2) return altKey ? 'orbit-constrained' : 'orbit'; // right: always orbit
  // Left button: depends on the active toolbar mode.
  if (builderMode === 'rotate') return 'orbit';
  if (builderMode === 'pan') return 'pan';
  return 'box-select'; // Select/Place: a left-drag box-selects
}

/** Positions the rubber-band div to span the press point and the cursor. */
function updateRubberBand(clientX: number, clientY: number): void {
  const left = Math.min(boxStartClient.x, clientX);
  const top = Math.min(boxStartClient.y, clientY);
  rubberBand.style.left = `${left}px`;
  rubberBand.style.top = `${top}px`;
  rubberBand.style.width = `${Math.abs(clientX - boxStartClient.x)}px`;
  rubberBand.style.height = `${Math.abs(clientY - boxStartClient.y)}px`;
}

view.addEventListener('pointerdown', (e) => {
  if (mode !== 'build') return;
  dragging = true;
  dragMoved = false;
  dragKind = dragKindFor(e.button, e.altKey);
  lastPointer = { x: e.clientX, y: e.clientY };
  boxStartClient = { x: e.clientX, y: e.clientY };
  toNdc(e);
  boxStartNdc.copy(ndc);
  view.setPointerCapture(e.pointerId);
});
view.addEventListener('pointermove', (e) => {
  if (mode !== 'build') return;
  toNdc(e);
  if (!dragging) {
    builder.hover(ndc);
    return;
  }
  const dx = e.clientX - lastPointer.x;
  const dy = e.clientY - lastPointer.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
  switch (dragKind) {
    case 'orbit':
      builder.orbitBy(-dx * 0.01, -dy * 0.01);
      break;
    case 'orbit-constrained':
      builder.orbitConstrained(-dx * 0.01, -dy * 0.01);
      break;
    case 'pan':
      // Screen-right is +x, screen-up is +y; drag down should move the view up.
      builder.panBy(-dx * 0.0015, dy * 0.0015);
      break;
    case 'box-select':
      if (dragMoved) {
        rubberBand.style.display = 'block';
        updateRubberBand(e.clientX, e.clientY);
      }
      break;
    case 'click':
      break;
  }
  lastPointer = { x: e.clientX, y: e.clientY };
});
/** Clears the palette selection in both the scene and the palette highlight. */
function deselectPalette(): void {
  builder.selectPart(null);
  builderUI.clearPaletteSelection();
}

view.addEventListener('pointerup', (e) => {
  if (mode !== 'build') return;
  if (view.hasPointerCapture(e.pointerId)) view.releasePointerCapture(e.pointerId);
  const wasBoxSelect = dragKind === 'box-select';
  rubberBand.style.display = 'none';
  dragging = false;

  if (dragMoved) {
    // A real drag happened. In Select/Place mode a left-drag finalizes a
    // box-select; camera drags (orbit/pan) already applied live in pointermove.
    if (wasBoxSelect) {
      toNdc(e);
      builder.selectInScreenRect(boxStartNdc, ndc);
    }
    return;
  }

  // No drag: a plain click. Only the left button (Select/Place behavior) acts;
  // a right/middle click that did not drag is ignored (no deselect on
  // right-click anymore, per item #5).
  if (e.button !== 0) return;
  toNdc(e);
  if (carveGapMode) {
    // Carve-gap mode: click a perimeter section to carve a gap of the selected
    // width. Validity (gap rules) is reported by refreshBuilder's problem panel.
    if (builder.carveGapAtCursor(ndc)) refreshBuilder();
    else builderUI.toast('Point at the bumper perimeter to carve a gap.');
    return;
  }
  if (builder.activeContainerIndex !== null) {
    // A hopper is open: clicks drop parts into its interior.
    const result = builder.tryPlaceInsideCursor(ndc);
    if (result.ok) refreshBuilder();
    else builderUI.toast(result.reason);
  } else if (builder.hasSelectedPart) {
    // Placement mode. When an interior-legal part is clicked onto a hopper, route
    // the drop INTO that hopper's interior (item #2) rather than stacking it on
    // the hopper's top; otherwise place it on the world grid. Deselect is served
    // by re-clicking the palette item or Esc (item #5).
    const container = builder.selectedContainerTarget(ndc);
    const result = container !== null ? builder.tryPlaceInsideCursor(ndc) : builder.tryPlace(ndc);
    if (result.ok) {
      if (container !== null) builderUI.showContainerMode('Hollow hopper');
      refreshBuilder();
    } else builderUI.toast(result.reason);
  } else {
    // Nothing selected: clicking a placed hopper enters its interior; clicking
    // any other placed part selects it; clicking empty space clears any
    // placed selection.
    const hit = builder.placedUnderCursor(ndc);
    if (hit === null) {
      builder.selectPlaced(null);
    } else if (builder.isHollowContainer(hit) && builder.enterContainer(hit)) {
      builder.selectPlaced(null);
      builderUI.showContainerMode('Hollow hopper');
    } else {
      builder.selectPlaced(hit);
    }
  }
});

// Suppress the browser context menu so right-drag can orbit the camera (item
// #7) without a menu popping up. Right-click no longer deselects (item #5).
view.addEventListener('contextmenu', (e) => {
  if (mode !== 'build') return;
  e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  if (mode !== 'build') return;
  if (e.code !== 'Escape') return;
  // Leave Esc to the browser/input when a text field or slider is focused, to
  // match the Ctrl/Delete listener's input-focus guard.
  if (typingInInput(e)) return;
  // Esc precedence: exit an open container first, else clear a selected placed
  // part, else deselect the palette part.
  if (builder.activeContainerIndex !== null) {
    builder.exitContainer();
    builderUI.showContainerMode(null);
  } else if (builder.selectedIndex !== null) {
    builder.selectPlaced(null);
  } else if (builder.hasSelectedPart) {
    deselectPalette();
  }
});

/** True when a keystroke should be left to a focused text/slider input. */
function typingInInput(e: KeyboardEvent): boolean {
  const el = (e.target instanceof HTMLElement ? e.target : document.activeElement) ?? null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

// Standard Ctrl/Cmd editing shortcuts for the builder, acting on the selection
// model: undo/redo, copy/cut/paste the selected placed part(s), select-all, and
// delete. Gated on build mode and ignored while typing in an input/slider; only
// the combos the builder actually handles call preventDefault, so unrelated
// browser shortcuts are untouched.
window.addEventListener('keydown', (e) => {
  if (mode !== 'build') return;
  if (typingInInput(e)) return;

  // Delete/Backspace remove the current selection (no modifier needed).
  if ((e.code === 'Delete' || e.code === 'Backspace') && !e.ctrlKey && !e.metaKey) {
    if (builder.selectedIndex !== null) {
      e.preventDefault();
      builder.deleteSelected();
      refreshBuilder();
    }
    return;
  }

  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;

  switch (e.code) {
    case 'KeyZ': {
      e.preventDefault();
      if (e.shiftKey) builder.redo();
      else builder.undo();
      refreshBuilder();
      break;
    }
    case 'KeyY': {
      e.preventDefault();
      builder.redo();
      refreshBuilder();
      break;
    }
    case 'KeyC': {
      e.preventDefault();
      builder.copyPlaced();
      break;
    }
    case 'KeyX': {
      e.preventDefault();
      builder.cutPlaced();
      refreshBuilder();
      break;
    }
    case 'KeyV': {
      e.preventDefault();
      builder.pastePlaced();
      refreshBuilder();
      break;
    }
    case 'KeyA': {
      e.preventDefault(); // otherwise the browser selects all page text
      builder.selectAll();
      break;
    }
    default:
      break;
  }
});
view.addEventListener('wheel', (e) => {
  if (mode !== 'build') return;
  e.preventDefault();
  builder.zoomBy(e.deltaY > 0 ? 1.1 : 0.9);
});

let sim: Simulation;
let paused = false;
let accumulator = 0;
let last = performance.now();

async function restart(): Promise<void> {
  sim?.dispose();
  sim = await createSimulation({ pack, robots: [robot], seed: 1 });
  accumulator = 0;
}

function resize(): void {
  const w = view.clientWidth;
  const h = view.clientHeight;
  renderer.setSize(w, h, false);
  cameras.setAspect(w / h);
}

function resizeBuilder(): void {
  builder.setAspect(view.clientWidth / view.clientHeight);
}

function enterBuilder(): void {
  mode = 'build';
  // The builder starts empty (clean slate). The player can load the starter
  // robot with the "Load starter" button if they want a reference to edit.
  builderUI.show();
  hudCanvas.style.display = 'none';
  refreshBuilder();
  resizeBuilder();
}

function exitBuilder(): void {
  // If the player built a drivable robot, use it. If not, keep the robot they
  // were driving and tell them why, so Drive never leaves an empty field.
  if (builder.partCount > 0 && !builder.hasDrivetrain()) {
    builderUI.toast('Add a drivetrain part before you can drive.');
    return;
  }
  mode = 'drive';
  builderUI.hide();
  hudCanvas.style.display = '';
  if (builder.hasDrivetrain()) {
    robot.spec = specFromBlueprint(builder.toBlueprint('My robot'));
    robot.preload = legalPreload(robot.spec);
    void restart();
  }
}

function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  if (input.pressed('KeyB')) mode === 'build' ? exitBuilder() : enterBuilder();

  if (mode === 'build') {
    // R/F raise and lower the last placed part by one cell.
    if (input.pressed('KeyR')) {
      if (!builder.nudgeHeight(1)) builderUI.toast('Cannot raise any higher.');
    }
    if (input.pressed('KeyF')) {
      if (!builder.nudgeHeight(-1)) builderUI.toast('Already on the floor.');
    }
    runBuilder(dt);
    requestAnimationFrame(frame);
    return;
  }

  if (input.pressed('Tab')) cameras.cycle();
  if (input.pressed('KeyP') || input.pressed('Space')) paused = !paused;
  if (input.pressed('KeyR')) void restart();

  if (!paused && !sim.finished) {
    accumulator += dt;
    while (accumulator >= SIM_STEP_SECONDS) {
      const snapshot = sim.snapshot();
      const control = input.sample(cameras.controlFrame, snapshot.robots[0]?.pose.yaw ?? 0);
      const feed = input.held('KeyH');
      sim.step(
        { [robot.id]: control },
        Object.fromEntries(ownStations.map((id) => [id, { feed }])),
      );
      accumulator -= SIM_STEP_SECONDS;
    }
  }

  const snapshot = sim.snapshot();
  field.update(snapshot);
  if (snapshot.robots[0]) cameras.update({ pack, robot: snapshot.robots[0], dt });
  renderer.render(field.scene, cameras.camera);
  hud.draw(snapshot, sim.getEvents(), cameras.label(), robot.spec.intake.capacity);

  requestAnimationFrame(frame);
}

function runBuilder(dt: number): void {
  void dt;
  renderer.render(builder.scene, builder.camera);
}

window.addEventListener('resize', () => {
  resize();
  resizeBuilder();
});

statusEl.style.display = 'none';
void restart().then(() => {
  resize();
  requestAnimationFrame(frame);
});
