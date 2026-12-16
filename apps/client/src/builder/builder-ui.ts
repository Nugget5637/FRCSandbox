import { STARTER_CATALOG, STAT_MAX, type RobotStats } from '@frcsandbox/sim';

/**
 * The DOM overlay for the bot creator: a parts palette grouped by role, the
 * REBUILD-style stat bars, and action buttons. The 3D view and placement live
 * in builder-scene.ts; this file only builds and updates the HTML.
 */

const STAT_ROWS: { key: keyof Omit<RobotStats, 'roles'>; label: string; unit: string }[] = [
  { key: 'speed', label: 'SPEED', unit: 'ft/s' },
  { key: 'acceleration', label: 'ACCELERATION', unit: 'ft/s2' },
  { key: 'push', label: 'PUSH', unit: 'lb' },
  { key: 'fireRate', label: 'FIRE RATE', unit: 'bps' },
  { key: 'intakeRate', label: 'INTAKE RATE', unit: 'bps' },
  { key: 'feedRate', label: 'FEED RATE', unit: 'bps' },
  { key: 'capacity', label: 'CAPACITY', unit: '' },
  { key: 'shootOnMove', label: 'SHOOT ON MOVE', unit: '%' },
];

const M_TO_FT = 3.281;
const N_TO_LB = 0.2248;

/** Converts an internal stat value to the unit shown on its bar. */
function displayValue(key: keyof Omit<RobotStats, 'roles'>, value: number): string {
  switch (key) {
    case 'speed':
    case 'acceleration':
      return `${(value * M_TO_FT).toFixed(1)} ft/s${key === 'acceleration' ? '2' : ''}`;
    case 'push':
      return `${Math.round(value * N_TO_LB)} lb`;
    case 'fireRate':
    case 'intakeRate':
      return `${value.toFixed(0)} bps`;
    case 'feedRate':
      return `${value.toFixed(1)} bps`;
    case 'capacity':
      return `${value.toFixed(0)}`;
    case 'shootOnMove':
      return `${Math.round(value * 100)}%`;
    default:
      return `${value}`;
  }
}

/**
 * The active builder interaction mode (item #7, SolidWorks-style toolbar). In
 * `select` (the default) a left-click places/selects and left-drag box-selects;
 * `rotate` and `pan` reassign LEFT-drag to orbit / pan the camera so trackpad
 * users without extra mouse buttons can still move the view. The direct mouse
 * gestures (right-drag orbit, middle-drag pan, etc.) work in every mode.
 */
export type BuilderMode = 'select' | 'rotate' | 'pan';

export interface BuilderCallbacks {
  /** Selects a palette part for placement, or deselects when passed null. */
  onSelectPart(partId: string | null): void;
  onUndo(): void;
  onClear(): void;
  onLoadStarter(): void;
  onResize(size: [number, number, number]): void;
  onExit(): void;
  /** Notifies the active interaction mode changed (toolbar toggle). */
  onModeChange?(mode: BuilderMode): void;
  /** Turns the bumper toggle on or off (item #3). */
  onToggleBumper?(enabled: boolean): void;
  /** Toggles the translucent "view transparent bumper" render (item #3 follow-up). */
  onToggleTransparentBumper?(transparent: boolean): void;
  /** Sets the carve-gap width in meters. */
  onGapWidth?(width: number): void;
  /** Enters or exits carve-gap mode (a grid-section click carves a gap). */
  onCarveGapMode?(active: boolean): void;
}

export interface BuilderProblem {
  severity: 'error' | 'warning';
  message: string;
}

export class BuilderUI {
  readonly root: HTMLElement;
  private readonly bars = new Map<string, { fill: HTMLElement; value: HTMLElement }>();
  private readonly chips: HTMLElement;
  private readonly problemsEl: HTMLElement;
  private readonly resizeEl: HTMLElement;
  private readonly resizeInputs: Record<'x' | 'y' | 'z', HTMLInputElement> = {} as never;
  private readonly resizeReadouts: Record<'x' | 'y' | 'z', HTMLElement> = {} as never;
  private readonly toastEl: HTMLElement;
  private readonly containerEl: HTMLElement;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private selectedButton: HTMLButtonElement | null = null;
  private readonly modeButtons = new Map<BuilderMode, HTMLButtonElement>();
  private mode: BuilderMode = 'select';
  // Bumper control state mirrored from the toggles (item #3).
  private bumperOn = false;
  private transparentOn = false;
  private carveGapActive = false;
  private gapWidthM = 0.1524;

  constructor(parent: HTMLElement, cb: BuilderCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'builder-ui';

    // Parts palette, grouped by role.
    const palette = document.createElement('div');
    palette.className = 'builder-palette';
    const byRole = new Map<string, typeof STARTER_CATALOG>();
    for (const part of STARTER_CATALOG) {
      (byRole.get(part.role) ?? byRole.set(part.role, []).get(part.role)!).push(part);
    }
    for (const [role, parts] of byRole) {
      const heading = document.createElement('div');
      heading.className = 'builder-role';
      heading.textContent = role.toUpperCase();
      palette.appendChild(heading);
      for (const part of parts) {
        const btn = document.createElement('button');
        btn.className = 'builder-part';
        btn.textContent = part.name;
        btn.addEventListener('click', () => {
          // Re-clicking the already-selected part deselects it (exits placement
          // mode); clicking a different part switches the selection.
          if (this.selectedButton === btn) {
            btn.classList.remove('selected');
            this.selectedButton = null;
            cb.onSelectPart(null);
            return;
          }
          this.selectedButton?.classList.remove('selected');
          btn.classList.add('selected');
          this.selectedButton = btn;
          cb.onSelectPart(part.id);
        });
        palette.appendChild(btn);
      }
    }

    // Stat panel, REBUILD style.
    const stats = document.createElement('div');
    stats.className = 'builder-stats';
    this.chips = document.createElement('div');
    this.chips.className = 'builder-chips';
    stats.appendChild(this.chips);
    for (const row of STAT_ROWS) {
      const wrap = document.createElement('div');
      wrap.className = 'stat-row';
      const top = document.createElement('div');
      top.className = 'stat-top';
      const label = document.createElement('span');
      label.textContent = row.label;
      const value = document.createElement('span');
      value.className = 'stat-value';
      top.append(label, value);
      const track = document.createElement('div');
      track.className = 'stat-track';
      const fill = document.createElement('div');
      fill.className = 'stat-fill';
      track.appendChild(fill);
      wrap.append(top, track);
      stats.appendChild(wrap);
      this.bars.set(row.key, { fill, value });
    }

    // Actions.
    const actions = document.createElement('div');
    actions.className = 'builder-actions';
    const mk = (text: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.addEventListener('click', fn);
      return b;
    };
    actions.append(
      mk('Load starter', cb.onLoadStarter),
      mk('Undo', cb.onUndo),
      mk('Clear', cb.onClear),
      mk('Drive ▶', cb.onExit),
    );

    // Bumper controls (item #3): a toggle, a translucent-view toggle, a gap-width
    // selector (cm), and a carve-gap mode button. Functional styling only; polish
    // is deferred to Milestone 6.
    const bumper = document.createElement('div');
    bumper.className = 'builder-bumper';
    const bumperHeading = document.createElement('div');
    bumperHeading.className = 'builder-role';
    bumperHeading.textContent = 'BUMPER';
    bumper.appendChild(bumperHeading);

    const bumperToggle = mk('Bumper: OFF', () => {
      this.bumperOn = !this.bumperOn;
      bumperToggle.textContent = `Bumper: ${this.bumperOn ? 'ON' : 'OFF'}`;
      bumperToggle.classList.toggle('active', this.bumperOn);
      if (!this.bumperOn) this.setCarveGapMode(false, carveBtn, cb);
      cb.onToggleBumper?.(this.bumperOn);
    });

    const transparentToggle = mk('View transparent: OFF', () => {
      this.transparentOn = !this.transparentOn;
      transparentToggle.textContent = `View transparent: ${this.transparentOn ? 'ON' : 'OFF'}`;
      transparentToggle.classList.toggle('active', this.transparentOn);
      cb.onToggleTransparentBumper?.(this.transparentOn);
    });

    const gapRow = document.createElement('label');
    gapRow.className = 'resize-row';
    const gapName = document.createElement('span');
    gapName.textContent = 'GAP (cm)';
    const gapInput = document.createElement('input');
    gapInput.type = 'range';
    gapInput.min = '5';
    gapInput.max = '40';
    gapInput.step = '1';
    gapInput.value = String(Math.round(this.gapWidthM * 100));
    const gapReadout = document.createElement('span');
    gapReadout.className = 'resize-readout';
    gapReadout.textContent = gapInput.value;
    gapInput.addEventListener('input', () => {
      gapReadout.textContent = gapInput.value;
      this.gapWidthM = Number(gapInput.value) / 100;
      cb.onGapWidth?.(this.gapWidthM);
    });
    gapRow.append(gapName, gapInput, gapReadout);

    const carveBtn = mk('Carve gap: OFF', () => {
      this.setCarveGapMode(!this.carveGapActive, carveBtn, cb);
    });

    bumper.append(bumperToggle, transparentToggle, gapRow, carveBtn);
    actions.appendChild(bumper);

    // SolidWorks-style mode toolbar across the top middle. Exactly one toggle is
    // active; clicking one switches the mode and tells main.ts to reassign
    // left-drag. Select/Place is the default (places parts, box-selects).
    const toolbar = document.createElement('div');
    toolbar.className = 'builder-toolbar';
    const modes: { mode: BuilderMode; label: string; title: string }[] = [
      { mode: 'select', label: 'Select / Place', title: 'Left-drag box-selects placed parts' },
      { mode: 'rotate', label: 'Rotate', title: 'Left-drag orbits the camera' },
      { mode: 'pan', label: 'Pan', title: 'Left-drag pans the view' },
    ];
    for (const { mode, label, title } of modes) {
      const btn = document.createElement('button');
      btn.className = 'builder-mode';
      btn.textContent = label;
      btn.title = title;
      if (mode === this.mode) btn.classList.add('active');
      btn.addEventListener('click', () => this.setMode(mode, cb));
      this.modeButtons.set(mode, btn);
      toolbar.appendChild(btn);
    }

    // Resize panel for the last placed resizable part. Hidden otherwise.
    this.resizeEl = document.createElement('div');
    this.resizeEl.className = 'builder-resize';
    this.resizeEl.style.display = 'none';
    const resizeTitle = document.createElement('div');
    resizeTitle.className = 'builder-role';
    resizeTitle.textContent = 'RESIZE LAST PART (cm)';
    this.resizeEl.appendChild(resizeTitle);
    const axes: ('x' | 'y' | 'z')[] = ['x', 'y', 'z'];
    for (const axis of axes) {
      const row = document.createElement('label');
      row.className = 'resize-row';
      const name = document.createElement('span');
      name.textContent = axis.toUpperCase();
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '5';
      input.max = '80';
      input.step = '1';
      const readout = document.createElement('span');
      readout.className = 'resize-readout';
      input.addEventListener('input', () => {
        readout.textContent = input.value;
        this.emitResize(cb);
      });
      this.resizeInputs[axis] = input;
      this.resizeReadouts[axis] = readout;
      row.append(name, input, readout);
      this.resizeEl.appendChild(row);
    }
    stats.appendChild(this.resizeEl);

    // Robot-check problems panel, under the stats.
    this.problemsEl = document.createElement('div');
    this.problemsEl.className = 'builder-problems';
    stats.appendChild(this.problemsEl);

    // Transient toast for placement failures (off-grid, overlap, at limit).
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'builder-toast';
    this.toastEl.style.display = 'none';

    // Interior-placement banner, shown when a hopper is open as a container.
    this.containerEl = document.createElement('div');
    this.containerEl.className = 'builder-container-mode';
    this.containerEl.style.display = 'none';

    this.root.append(palette, toolbar, stats, actions, this.containerEl, this.toastEl);
    parent.appendChild(this.root);
  }

  /** The active interaction mode (select/place by default). */
  get currentMode(): BuilderMode {
    return this.mode;
  }

  /** True while carve-gap mode is active (a grid-section click carves a gap). */
  get isCarveGapMode(): boolean {
    return this.carveGapActive;
  }

  /** Sets carve-gap mode, updating the button label and notifying main.ts. */
  private setCarveGapMode(active: boolean, btn: HTMLButtonElement, cb: BuilderCallbacks): void {
    if (this.carveGapActive === active) return;
    this.carveGapActive = active;
    btn.textContent = `Carve gap: ${active ? 'ON' : 'OFF'}`;
    btn.classList.toggle('active', active);
    cb.onCarveGapMode?.(active);
  }

  /** Switches the active mode, updating the toolbar highlight and notifying. */
  private setMode(mode: BuilderMode, cb: BuilderCallbacks): void {
    if (mode === this.mode) return;
    this.mode = mode;
    for (const [m, btn] of this.modeButtons) btn.classList.toggle('active', m === mode);
    cb.onModeChange?.(mode);
  }

  private emitResize(cb: BuilderCallbacks): void {
    cb.onResize([
      Number(this.resizeInputs.x.value) / 100,
      Number(this.resizeInputs.y.value) / 100,
      Number(this.resizeInputs.z.value) / 100,
    ]);
  }

  /**
   * Clears the highlighted palette button without notifying onSelectPart. Used
   * when deselection is driven from outside the palette (Esc, empty-space click)
   * so the .selected highlight stays in sync with the scene's selection state.
   */
  clearPaletteSelection(): void {
    this.selectedButton?.classList.remove('selected');
    this.selectedButton = null;
  }

  /** Shows the resize panel seeded with a size (meters), or hides it. */
  showResize(size: [number, number, number] | null): void {
    if (!size) {
      this.resizeEl.style.display = 'none';
      return;
    }
    this.resizeEl.style.display = 'block';
    const axes = ['x', 'y', 'z'] as const;
    axes.forEach((axis, i) => {
      const cm = Math.round((size[i] ?? 0) * 100);
      this.resizeInputs[axis].value = String(cm);
      this.resizeReadouts[axis].textContent = String(cm);
    });
  }

  /** Shows or hides the "placing inside a hopper" banner. */
  showContainerMode(label: string | null): void {
    if (!label) {
      this.containerEl.style.display = 'none';
      this.containerEl.textContent = '';
      return;
    }
    this.containerEl.style.display = 'block';
    this.containerEl.textContent = `Placing inside: ${label} — click interior cells; Esc to exit`;
  }

  /** Shows a brief message, e.g. why a placement was rejected. */
  toast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.style.display = 'block';
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toastEl.style.display = 'none'), 2200);
  }

  /** Updates the robot-check panel with current problems. */
  setProblems(problems: BuilderProblem[]): void {
    this.problemsEl.replaceChildren();
    if (problems.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'robot-check ok';
      ok.textContent = 'Robot check: ready';
      this.problemsEl.appendChild(ok);
      return;
    }
    const head = document.createElement('div');
    head.className = 'robot-check attention';
    head.textContent = 'Robot check: needs attention';
    this.problemsEl.appendChild(head);
    for (const p of problems) {
      const row = document.createElement('div');
      row.className = `problem ${p.severity}`;
      row.textContent = `${p.severity === 'error' ? '✕' : '⚠'} ${p.message}`;
      this.problemsEl.appendChild(row);
    }
  }

  update(stats: RobotStats): void {
    for (const row of STAT_ROWS) {
      const bar = this.bars.get(row.key);
      if (!bar) continue;
      const value = stats[row.key];
      const frac = Math.max(0, Math.min(1, value / STAT_MAX[row.key]));
      bar.fill.style.width = `${frac * 100}%`;
      // Red below a third, yellow to two-thirds, green above, like REBUILD.
      bar.fill.dataset.level = frac < 0.34 ? 'low' : frac < 0.67 ? 'mid' : 'high';
      bar.value.textContent = displayValue(row.key, value);
    }
    this.chips.replaceChildren(
      ...stats.roles.map((role) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = role.toUpperCase();
        return chip;
      }),
    );
  }

  show(): void {
    this.root.style.display = 'flex';
  }

  hide(): void {
    this.root.style.display = 'none';
  }
}
