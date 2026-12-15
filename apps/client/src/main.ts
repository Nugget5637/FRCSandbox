import * as THREE from 'three';
import {
  compileBlueprint,
  computeStats,
  createSimulation,
  loadBlueprint,
  loadGamePack,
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
import { BuilderUI } from './builder/builder-ui';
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
 * Compiles a blueprint into a drive-ready spec, clamped to the pack's robot
 * rules so a player's creation is always legal to drive. Milestone 4 stage 1
 * derives rough capabilities; the sample blueprint stands in until the player
 * builds their own in The Pits (press B).
 */
function specFromBlueprint(bp: Parameters<typeof loadBlueprint>[0]): RobotSpec {
  const { spec } = compileBlueprint(loadBlueprint(bp));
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
  return {
    ...spec,
    frame: { length, width, height },
    mass: Math.min(spec.mass, r.maxMass),
  };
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
});
builderUI.hide();

/** Recomputes stats, the robot-check panel, and the resize panel from the build. */
function refreshBuilder(): void {
  builderUI.update(computeStats(builder.toBlueprintSafe()));
  builderUI.setProblems(validateBlueprint(builder.toBlueprint('My robot'), builderCatalog));
  // Show the resize panel only when the last placed part is resizable.
  const last = builder.lastPlaced;
  const size =
    last && builder.lastResizable() ? (last.size ?? builder.baseSize(last.partId)) : null;
  builderUI.showResize(size);
}

let mode: 'drive' | 'build' = 'drive';

// Pointer handling for the builder: left-drag orbits, click places, wheel zooms.
const ndc = new THREE.Vector2();
let dragging = false;
let dragMoved = false;
let lastPointer = { x: 0, y: 0 };

function toNdc(e: PointerEvent): void {
  const rect = view.getBoundingClientRect();
  ndc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
}

view.addEventListener('pointerdown', (e) => {
  if (mode !== 'build') return;
  dragging = true;
  dragMoved = false;
  lastPointer = { x: e.clientX, y: e.clientY };
});
view.addEventListener('pointermove', (e) => {
  if (mode !== 'build') return;
  toNdc(e);
  if (dragging) {
    const dx = e.clientX - lastPointer.x;
    const dy = e.clientY - lastPointer.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
    builder.orbitBy(-dx * 0.01, -dy * 0.01);
    lastPointer = { x: e.clientX, y: e.clientY };
  } else {
    builder.hover(ndc);
  }
});
/** Clears the palette selection in both the scene and the palette highlight. */
function deselectPalette(): void {
  builder.selectPart(null);
  builderUI.clearPaletteSelection();
}

view.addEventListener('pointerup', (e) => {
  if (mode !== 'build') return;
  if (!dragMoved) {
    toNdc(e);
    if (builder.activeContainerIndex !== null) {
      // A hopper is open: clicks drop parts into its interior.
      const result = builder.tryPlaceInsideCursor(ndc);
      if (result.ok) refreshBuilder();
      else builderUI.toast(result.reason);
    } else if (builder.hasSelectedPart) {
      // Placement mode: a left-click on the grid places the part. (Deselect is
      // served by re-clicking the palette item, Esc, and right-click; see the
      // contextmenu handler below.)
      const result = builder.tryPlace(ndc);
      if (result.ok) refreshBuilder();
      else builderUI.toast(result.reason);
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
  }
  dragging = false;
});

// Right-click is an unambiguous "deselect / click empty to exit" gesture that
// cannot collide with left-click-to-place: it exits the open container, else
// clears the placed selection, else deselects the palette part.
view.addEventListener('contextmenu', (e) => {
  if (mode !== 'build') return;
  e.preventDefault();
  if (builder.activeContainerIndex !== null) {
    builder.exitContainer();
    builderUI.showContainerMode(null);
  } else if (builder.selectedIndex !== null) {
    builder.selectPlaced(null);
  } else if (builder.hasSelectedPart) {
    deselectPalette();
  }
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
  hud.draw(snapshot, sim.getEvents(), cameras.label());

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
