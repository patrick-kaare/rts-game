import type { Graphics } from 'pixi.js';

/** How long a mark lives, and how much of that it holds at full strength before fading. */
const LIFE_MS = 5000;
const HOLD = 0.15;
/** Hard cap on live marks; the oldest go first. */
const MAX_SEGS = 4000;
/** Distance a vehicle must move before it lays the next piece of track. */
const STEP_PX = 4;
/** A jump bigger than this (teleport, view change) starts a fresh trail instead of a long line. */
const MAX_JUMP_PX = 40;
const FADE_LEVELS = 5;

/** Wheel or tread lines per vehicle: lateral offsets from its centre, and how thick each mark is. */
const GEAR: Record<string, { offsets: number[]; width: number }> = {
  jeep: { offsets: [-7, 7], width: 2 },
  tank: { offsets: [-7.2, 7.2], width: 3 },
  harvester: { offsets: [-10, 10], width: 3 },
};

/** Ground kinds that take a mark, as indexes into GROUND: grass, road, forest. Anything else (bridge, water) does not. */
const GROUND = [
  { color: 0x0e1709, alpha: 0.42 },
  { color: 0x32271a, alpha: 0.36 },
  { color: 0x0c150b, alpha: 0.34 },
];

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  born: number;
  ground: number;
  thick: number;
}

interface Trail {
  cx: number;
  cy: number;
  /** Last point laid, per wheel line. */
  pts: number[];
  frame: number;
}

/** Wheel and tread marks left by driving vehicles. Client-side only; never touches the sim. */
export class Tracks {
  private segs: Seg[] = [];
  private trails = new Map<number, Trail>();
  private frame = 0;

  reset() {
    this.segs = [];
    this.trails.clear();
  }

  /**
   * Call once per frame for each vehicle that is on a visible tile. `groundAt` says what the vehicle is
   * driving on (see GROUND), or -1 for ground that takes no marks.
   */
  step(id: number, type: string, x: number, y: number, facing: number, now: number, groundAt: (x: number, y: number) => number) {
    const gear = GEAR[type];
    if (!gear) return;
    const c = Math.cos(facing);
    const s = Math.sin(facing);
    const here = gear.offsets.flatMap((o) => [x - s * o, y + c * o]);
    const trail = this.trails.get(id);
    if (!trail) {
      this.trails.set(id, { cx: x, cy: y, pts: here, frame: this.frame });
      return;
    }
    trail.frame = this.frame;
    const moved = Math.hypot(x - trail.cx, y - trail.cy);
    if (moved < STEP_PX) return;
    const ground = groundAt(x, y);
    if (moved <= MAX_JUMP_PX && ground >= 0) {
      for (let k = 0; k < gear.offsets.length; k++) {
        this.segs.push({ x0: trail.pts[k * 2], y0: trail.pts[k * 2 + 1], x1: here[k * 2], y1: here[k * 2 + 1], born: now, ground, thick: gear.width });
      }
      if (this.segs.length > MAX_SEGS) this.segs.splice(0, this.segs.length - MAX_SEGS);
    }
    trail.cx = x;
    trail.cy = y;
    trail.pts = here;
  }

  /** Expire old marks and forget vehicles that have not been seen for a while. */
  update(now: number) {
    this.frame++;
    if (this.segs.length && now - this.segs[0].born > LIFE_MS) this.segs = this.segs.filter((sg) => now - sg.born < LIFE_MS);
    if (this.frame % 120 === 0) for (const [id, t] of this.trails) if (t.frame < this.frame - 120) this.trails.delete(id);
  }

  /** Draw the marks inside the view, batched by ground, thickness and fade level so it stays a handful of strokes. */
  draw(g: Graphics, now: number, view: { x0: number; y0: number; x1: number; y1: number }) {
    const buckets = new Map<number, number[]>();
    for (const sg of this.segs) {
      if ((sg.x0 < view.x0 && sg.x1 < view.x0) || (sg.x0 > view.x1 && sg.x1 > view.x1) || (sg.y0 < view.y0 && sg.y1 < view.y0) || (sg.y0 > view.y1 && sg.y1 > view.y1)) continue;
      const t = (now - sg.born) / LIFE_MS;
      const strength = t < HOLD ? 1 : 1 - (t - HOLD) / (1 - HOLD);
      const level = Math.min(FADE_LEVELS - 1, Math.floor((1 - strength) * FADE_LEVELS));
      const key = (sg.ground * 4 + sg.thick) * FADE_LEVELS + level;
      let pts = buckets.get(key);
      if (!pts) buckets.set(key, (pts = []));
      pts.push(sg.x0, sg.y0, sg.x1, sg.y1);
    }
    for (const [key, pts] of buckets) {
      const level = key % FADE_LEVELS;
      const rest = Math.floor(key / FADE_LEVELS);
      const thick = rest % 4;
      const ground = GROUND[Math.floor(rest / 4)];
      for (let k = 0; k < pts.length; k += 4) g.moveTo(pts[k], pts[k + 1]).lineTo(pts[k + 2], pts[k + 3]);
      g.stroke({ width: thick, color: ground.color, alpha: ground.alpha * (1 - level / FADE_LEVELS), cap: 'butt' });
    }
  }
}
