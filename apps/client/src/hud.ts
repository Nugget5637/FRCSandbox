import type { GamePack, SimEvent, SimSnapshot } from '@frcsandbox/sim';
import { SIM_HZ } from '@frcsandbox/sim';

/**
 * How the bottom-left storage indicator is drawn, from the robot's capacity.
 * High-capacity robots (>= 3) show a running stored number; low-capacity
 * pick-and-place robots (<= 2, e.g. REEFSCAPE) show a green/red light instead.
 */
export function storageDisplayMode(capacity: number): 'number' | 'light' {
  return capacity >= 3 ? 'number' : 'light';
}

/**
 * The storage light color for a low-capacity robot: green while a slot is open
 * (held < capacity), red once the robot is full (held >= capacity).
 */
export function storageLightColor(held: number, capacity: number): 'green' | 'red' {
  return held < capacity ? 'green' : 'red';
}

/**
 * Draws the heads-up display (score, clock, hub status, event log, storage
 * indicator, controls) onto a 2D canvas layered over the 3D view.
 */
export class Hud {
  private readonly ctx: CanvasRenderingContext2D;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly pack: GamePack,
    private readonly controlsHint: string,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('HUD canvas 2D is not available');
    this.ctx = ctx;
  }

  draw(
    snapshot: SimSnapshot,
    events: readonly SimEvent[],
    cameraLabel: string,
    storageCapacity: number,
  ): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Score and clock, centered at the top.
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f87171';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.fillText(`${snapshot.score.red}`, w / 2 - 90, 34);
    ctx.fillStyle = '#60a5fa';
    ctx.fillText(`${snapshot.score.blue}`, w / 2 + 90, 34);

    ctx.fillStyle = '#f9fafb';
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.fillText(
      snapshot.finished
        ? 'MATCH OVER'
        : `${(snapshot.period ?? '').toUpperCase()}  ${this.remaining(snapshot.time).toFixed(1)}`,
      w / 2,
      30,
    );

    // Hub status.
    // Only for packs with a few goals that switch on and off (REBUILT hubs).
    if (snapshot.goals.length > 0 && snapshot.goals.length <= 4) {
      ctx.font = '13px system-ui, sans-serif';
      const text = snapshot.finished
        ? 'match over'
        : snapshot.goals
            .map((g) => `${g.alliance} ${g.active ? 'ACTIVE' : 'inactive'}`)
            .join('   ');
      ctx.fillStyle = '#d1d5db';
      ctx.fillText(text, w / 2, 54);
    }

    // Storage indicator, bottom-left, just above the event log so the two do
    // not overlap. A running number for roomy robots; a green/red light for
    // low-capacity pick-and-place robots.
    this.drawStorage(w, h, snapshot, storageCapacity);

    // Elevator height readout, just above the storage indicator, when the
    // controlled robot has a pick-and-place elevator. Minimal: a single line in
    // meters so the driver can see the carriage position during a timed move.
    const elevatorHeight = snapshot.robots[0]?.elevatorHeight;
    if (elevatorHeight != null) {
      ctx.textAlign = 'left';
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.fillStyle = '#e5e7eb';
      ctx.fillText(`ELEVATOR ${elevatorHeight.toFixed(2)} m`, 16, h - 132);
    }

    // Event log, bottom-left.
    ctx.textAlign = 'left';
    ctx.font = '12px ui-monospace, monospace';
    ctx.fillStyle = '#9ca3af';
    events.slice(-5).forEach((event, i) => {
      ctx.fillText(this.describe(event), 16, h - 92 + i * 16);
    });

    // Camera and controls, bottom.
    ctx.fillStyle = '#d1d5db';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(`Camera: ${cameraLabel}  (Tab to change)`, 16, h - 16);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#6b7280';
    ctx.fillText(this.controlsHint, w - 16, h - 16);
  }

  /**
   * Draws the storage indicator at the bottom-left, above the event log. The
   * held count is the controlled robot's stored pieces; capacity decides the
   * form (running number vs. green/red light).
   */
  private drawStorage(w: number, h: number, snapshot: SimSnapshot, capacity: number): void {
    void w;
    const held = snapshot.robots[0]?.storedPieces.length ?? 0;
    const ctx = this.ctx;
    const x = 16;
    const y = h - 112;
    ctx.textAlign = 'left';

    if (storageDisplayMode(capacity) === 'number') {
      ctx.textBaseline = 'alphabetic';
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.fillStyle = '#e5e7eb';
      ctx.fillText(`STORED ${held}/${capacity}`, x, y);
      return;
    }

    // Low-capacity: a labeled light that is green while a slot is open, red once full.
    const color = storageLightColor(held, capacity);
    const radius = 7;
    const cx = x + radius;
    const cy = y - radius + 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = color === 'green' ? '#22c55e' : '#ef4444';
    ctx.fill();
    ctx.fillStyle = '#e5e7eb';
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('STORAGE', cx + radius + 8, cy + 1);
    ctx.textBaseline = 'alphabetic';
  }

  private remaining(time: number): number {
    let start = 0;
    for (const period of this.pack.match.periods) {
      const end = start + period.durationSeconds;
      if (time < end) return end - time;
      start = end;
    }
    return 0;
  }

  private describe(event: SimEvent): string {
    const t = `${(event.tick / SIM_HZ).toFixed(1)}s`;
    switch (event.type) {
      case 'periodStarted':
        return `${t}  ${event.period} started`;
      case 'matchEnded':
        return `${t}  match ended`;
      case 'pieceAcquired':
        return `${t}  ${event.robotId} picked up piece ${event.pieceId}`;
      case 'pieceReleased':
        return `${t}  ${event.robotId} released piece ${event.pieceId}`;
      case 'pieceFed':
        return `${t}  ${event.station} fed piece ${event.pieceId}`;
      case 'pieceLeftField':
        return `${t}  piece ${event.pieceId} left the field`;
      case 'pieceReturned':
        return `${t}  piece ${event.pieceId} put back by a referee`;
      case 'pieceScored':
        return `${t}  piece ${event.pieceId} ${event.active ? `+${event.points} ${event.alliance}` : 'inactive hub'}`;
    }
  }
}
