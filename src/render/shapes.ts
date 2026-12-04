import type { Graphics } from 'pixi.js';
import { HARVESTER_CAPACITY } from '../sim/data/units';
import { TILE_PX } from '../client';
import { COLORS, shade, type TeamColors } from './palette';

/** Rotate a list of local [x, y] points by `angle` around (cx, cy). */
function rotated(cx: number, cy: number, angle: number, pts: number[]): number[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const out: number[] = [];
  for (let i = 0; i < pts.length; i += 2) {
    out.push(cx + pts[i] * c - pts[i + 1] * s, cy + pts[i] * s + pts[i + 1] * c);
  }
  return out;
}

/** One local point, rotated and moved. */
function at(cx: number, cy: number, angle: number, lx: number, ly: number): [number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [cx + lx * c - ly * s, cy + lx * s + ly * c];
}

const SHADOW = { color: 0x000000, alpha: 0.3 };

// ---------------------------------------------------------------------------
// Unit shadows: drawn on their own layer under everything standing on the ground.
// ---------------------------------------------------------------------------

export function drawUnitShadow(g: Graphics, type: string, x: number, y: number, facing: number) {
  const dx = x + 3;
  const dy = y + 4;
  if (type === 'rifleman') g.ellipse(dx, dy + 1, 6, 4.5).fill(SHADOW);
  else if (type === 'jeep') g.poly(rotated(dx, dy, facing, [-9, -6, 9, -6, 9, 6, -9, 6])).fill(SHADOW);
  else if (type === 'tank') g.poly(rotated(dx, dy, facing, [-12, -9, 12, -9, 12, 9, -12, 9])).fill(SHADOW);
  else g.poly(rotated(dx, dy, facing, [15, 0, 6, -12, -14, -10, -14, 10, 6, 12])).fill(SHADOW);
}

export function drawBuildingShadow(g: Graphics, type: string, x: number, y: number, wTiles: number, hTiles: number) {
  const w = wTiles * TILE_PX;
  const h = hTiles * TILE_PX;
  if (type === 'pillbox') g.circle(x + w / 2 + 3, y + h / 2 + 4, TILE_PX / 2 - 1).fill(SHADOW);
  else if (type === 'wall' || type === 'turret') g.rect(x + 4, y + 5, w - 2, h - 2).fill(SHADOW);
  else g.rect(x + 5, y + 6, w - 3, h - 3).fill(SHADOW);
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

export function drawRifleman(g: Graphics, x: number, y: number, aim: number, team: TeamColors) {
  // Rifle, held a little to the side.
  const [bx, by] = at(x, y, aim, 2, 3);
  const [mx, my] = at(x, y, aim, 6, 3);
  const [ex, ey] = at(x, y, aim, 11, 3);
  g.moveTo(bx, by).lineTo(ex, ey).stroke({ width: 2, color: 0x15171a });
  g.moveTo(bx, by).lineTo(mx, my).stroke({ width: 2.5, color: 0x4a4036 });
  // Shoulders, then helmet.
  g.poly(rotated(x, y, aim, [-3, -6, 2, -6, 3, -3, 3, 3, 2, 6, -3, 6])).fill(team.dark).stroke({ width: 1, color: shade(team.dark, -0.4) });
  g.circle(x, y, 4).fill(team.main).stroke({ width: 1.2, color: team.dark });
  g.circle(x - 1, y - 1.2, 1.6).fill({ color: team.light, alpha: 0.75 });
}

export function drawJeep(g: Graphics, x: number, y: number, facing: number, aim: number, team: TeamColors) {
  // Wheels, with hubs.
  for (const [wx, wy] of [[-5.5, -7], [5.5, -7], [-5.5, 7], [5.5, 7]]) {
    g.poly(rotated(x, y, facing, [wx - 3, wy - 1.8, wx + 3, wy - 1.8, wx + 3, wy + 1.8, wx - 3, wy + 1.8])).fill(0x1b1c1e);
  }
  // Body: boxy rear, sloped bonnet.
  g.poly(rotated(x, y, facing, [-9, -5.5, 5, -5.5, 9, -3.5, 9, 3.5, 5, 5.5, -9, 5.5])).fill(team.dark).stroke({ width: 1.5, color: team.main });
  // Bonnet stripe and highlight along the top edge.
  g.poly(rotated(x, y, facing, [5, -1.6, 9, -1.2, 9, 1.2, 5, 1.6])).fill(team.main);
  const [h0x, h0y] = at(x, y, facing, -8, -4.5);
  const [h1x, h1y] = at(x, y, facing, 4, -4.5);
  g.moveTo(h0x, h0y).lineTo(h1x, h1y).stroke({ width: 1, color: team.light, alpha: 0.6 });
  // Windscreen.
  g.poly(rotated(x, y, facing, [2, -4, 4.5, -3.6, 4.5, 3.6, 2, 4])).fill(0x9fb8cc).stroke({ width: 0.8, color: 0x35495a });
  // Gun on a pintle mount.
  g.moveTo(x - 2, y).lineTo(x - 2 + Math.cos(aim) * 10, y + Math.sin(aim) * 10).stroke({ width: 1.8, color: 0x121315 });
  g.circle(x - 2, y, 3).fill(team.main).stroke({ width: 1, color: team.dark });
  g.circle(x - 2.8, y - 0.8, 1).fill({ color: team.light, alpha: 0.8 });
}

export function drawTank(g: Graphics, x: number, y: number, facing: number, aim: number, team: TeamColors) {
  // Tracks with tread marks.
  g.poly(rotated(x, y, facing, [-12, -9.5, 12, -9.5, 12, -5, -12, -5])).fill(0x1e1f22).stroke({ width: 0.8, color: 0x0c0c0d });
  g.poly(rotated(x, y, facing, [-12, 5, 12, 5, 12, 9.5, -12, 9.5])).fill(0x1e1f22).stroke({ width: 0.8, color: 0x0c0c0d });
  for (let k = -10; k <= 10; k += 3) {
    for (const [a, b] of [[-9.5, -5], [5, 9.5]]) {
      const [ax, ay] = at(x, y, facing, k, a);
      const [bx, by] = at(x, y, facing, k, b);
      g.moveTo(ax, ay).lineTo(bx, by);
    }
  }
  g.stroke({ width: 1, color: 0x3d4045 });
  // Hull with a chamfered nose.
  g.poly(rotated(x, y, facing, [-11, -6.5, 8, -6.5, 12, -3.5, 12, 3.5, 8, 6.5, -11, 6.5])).fill(team.dark).stroke({ width: 1.5, color: team.main });
  const [t0x, t0y] = at(x, y, facing, -10, -5.5);
  const [t1x, t1y] = at(x, y, facing, 7, -5.5);
  g.moveTo(t0x, t0y).lineTo(t1x, t1y).stroke({ width: 1, color: team.light, alpha: 0.5 });
  // Gun: barrel with a muzzle brake.
  const c = Math.cos(aim);
  const s = Math.sin(aim);
  g.moveTo(x, y).lineTo(x + c * 16, y + s * 16).stroke({ width: 3.2, color: 0x16171a });
  g.moveTo(x + c * 13, y + s * 13).lineTo(x + c * 17, y + s * 17).stroke({ width: 4.6, color: 0x101113 });
  g.moveTo(x + c * 2, y + s * 2 - 1).lineTo(x + c * 14, y + s * 14 - 1).stroke({ width: 0.8, color: 0x4a4d52, alpha: 0.8 });
  // Turret: hexagonal, with a hatch.
  g.poly(rotated(x, y, aim, [-6, -4, -2, -6.5, 4, -5.5, 6.5, 0, 4, 5.5, -2, 6.5, -6, 4])).fill(team.main).stroke({ width: 1.2, color: team.dark });
  g.circle(x - 1.5, y - 1.5, 2.6).fill({ color: team.light, alpha: 0.55 });
  g.circle(x - 1.2, y + 0.4, 1.8).fill(shade(team.dark, -0.2)).stroke({ width: 0.8, color: team.dark });
}

export function drawHarvester(g: Graphics, x: number, y: number, facing: number, cargo: number, team: TeamColors) {
  // Tracks.
  g.poly(rotated(x, y, facing, [-12, -12, 7, -12, 7, -8, -12, -8])).fill(0x1e1f22);
  g.poly(rotated(x, y, facing, [-12, 8, 7, 8, 7, 12, -12, 12])).fill(0x1e1f22);
  // Hull, pointed at the front where the scoop is.
  g.poly(rotated(x, y, facing, [15, 0, 6, -10, -13, -9, -13, 9, 6, 10])).fill(team.dark).stroke({ width: 2, color: team.main });
  // Scoop teeth.
  for (const ly of [-4, 0, 4]) {
    const [ax, ay] = at(x, y, facing, 13, ly);
    const [bx, by] = at(x, y, facing, 17, ly);
    g.moveTo(ax, ay).lineTo(bx, by);
  }
  g.stroke({ width: 1.5, color: 0xb9bec6 });
  // Cargo hopper: fills up with ore.
  g.poly(rotated(x, y, facing, [-9, -5.5, 3, -5.5, 3, 5.5, -9, 5.5])).fill(0x15171a).stroke({ width: 1, color: shade(team.dark, -0.4) });
  const frac = cargo / HARVESTER_CAPACITY;
  if (frac > 0) {
    const w = 12 * frac;
    g.poly(rotated(x, y, facing, [-9, -4.5, -9 + w, -4.5, -9 + w, 4.5, -9, 4.5])).fill(COLORS.ore);
    g.poly(rotated(x, y, facing, [-9, -4.5, -9 + w, -4.5, -9 + w, -2.5, -9, -2.5])).fill({ color: 0xffffff, alpha: 0.25 });
  }
  // Cab.
  g.poly(rotated(x, y, facing, [5, -3.5, 9, -2.5, 9, 2.5, 5, 3.5])).fill(0x9fb8cc).stroke({ width: 0.8, color: 0x35495a });
}

/** Charred hull left behind by a destroyed vehicle. */
export function drawWreck(g: Graphics, x: number, y: number, facing: number, type: string, alpha: number) {
  const body = { color: COLORS.fx.wreck, alpha };
  const edge = { width: 1.5, color: COLORS.fx.wreckEdge, alpha };
  if (type === 'tank') {
    g.poly(rotated(x, y, facing, [-11, -8, 11, -8, 11, 8, -11, 8])).fill(body).stroke(edge);
    // Turret knocked askew, barrel snapped short.
    const turret = facing + 0.7;
    g.moveTo(x, y)
      .lineTo(x + Math.cos(turret) * 9, y + Math.sin(turret) * 9)
      .stroke({ width: 3, color: 0x111111, alpha });
    g.circle(x, y, 5).fill({ color: 0x171513, alpha });
  } else if (type === 'jeep') {
    g.poly(rotated(x, y, facing, [-8, -5, 6, -5, 8, -3, 8, 3, 6, 5, -8, 5])).fill(body).stroke(edge);
    g.poly(rotated(x, y, facing, [2, -4, 4, -4, 4, 4, 2, 4])).fill({ color: 0x111111, alpha });
  } else {
    g.poly(rotated(x, y, facing, [14, 0, 0, -11, -14, 0, 0, 11])).fill(body).stroke(edge);
    g.poly(rotated(x, y, facing, [-6, -4, 6, -4, 6, 4, -6, 4])).fill({ color: 0x111111, alpha });
  }
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

/**
 * Buildings: team-tinted body with a simple symbol per type. (x, y) is the top-left in pixels.
 * `aim` is the gun angle for defenses.
 */
export function drawBuilding(g: Graphics, type: string, x: number, y: number, wTiles: number, hTiles: number, team: TeamColors, dim = false, aim = Math.PI / 2) {
  const w = wTiles * TILE_PX;
  const h = hTiles * TILE_PX;
  const m = 2;
  const alpha = dim ? 0.55 : 1;
  if (type === 'wall' || type === 'pillbox' || type === 'turret') {
    drawDefense(g, type, x + w / 2, y + h / 2, team, alpha, aim);
    return;
  }
  // Plate: dark rim, lighter inner deck, bevel lit from the top left, team stripe and rivets.
  g.rect(x + m, y + m, w - m * 2, h - m * 2).fill({ color: 0x23272d, alpha }).stroke({ width: 2, color: team.main, alpha });
  g.rect(x + m + 3, y + m + 3, w - m * 2 - 6, h - m * 2 - 6).fill({ color: 0x353b44, alpha });
  g.moveTo(x + m + 3, y + h - m - 3).lineTo(x + m + 3, y + m + 3).lineTo(x + w - m - 3, y + m + 3).stroke({ width: 1, color: 0xffffff, alpha: 0.16 * alpha });
  g.moveTo(x + m + 3, y + h - m - 3).lineTo(x + w - m - 3, y + h - m - 3).lineTo(x + w - m - 3, y + m + 3).stroke({ width: 1, color: 0x000000, alpha: 0.4 * alpha });
  g.rect(x + m + 5, y + m + 5, w - m * 2 - 10, 2.5).fill({ color: team.main, alpha: 0.85 * alpha });
  for (const [rx, ry] of [[m + 6, m + 11], [w - m - 6, m + 11], [m + 6, h - m - 6], [w - m - 6, h - m - 6]]) {
    g.circle(x + rx, y + ry, 1.4).fill({ color: team.light, alpha: 0.7 * alpha });
  }
  const cx = x + w / 2;
  const cy = y + h / 2;
  const sym = { color: team.light, alpha };
  const dark = { color: team.dark, alpha };
  switch (type) {
    case 'cy': {
      g.rect(x + 10, y + 14, w - 20, h - 24).fill(dark).stroke({ width: 1, color: shade(team.dark, -0.4), alpha });
      // Hazard stripes on the pad.
      for (let k = 0; k < 5; k++) g.poly([x + 14 + k * 11, y + h - 12, x + 20 + k * 11, y + h - 12, x + 16 + k * 11, y + h - 17, x + 10 + k * 11, y + h - 17]).fill({ color: 0xfacc15, alpha: 0.75 * alpha });
      // Crane: mast, jib and hook.
      g.moveTo(x + 15, y + h - 20).lineTo(x + 15, y + 16).lineTo(x + w - 14, y + 16).stroke({ width: 4, ...sym });
      g.moveTo(x + w - 20, y + 16).lineTo(x + w - 20, y + 32).stroke({ width: 1.5, color: 0xcfd4da, alpha });
      g.rect(x + w - 25, y + 32, 10, 7).fill(sym);
      g.circle(x + 15, y + 16, 3).fill({ color: 0xffffff, alpha: 0.5 * alpha });
      break;
    }
    case 'power': {
      for (const [tx, ty] of [[x + 20, y + 24], [x + w - 20, y + h - 20]]) {
        g.circle(tx, ty, 12).fill(dark).stroke({ width: 2, ...sym });
        g.circle(tx, ty, 7).stroke({ width: 1, color: team.light, alpha: 0.5 * alpha });
        g.circle(tx - 3, ty - 3, 3).fill({ color: 0xffffff, alpha: 0.2 * alpha });
      }
      g.poly([cx + 3, cy - 12, cx - 6, cy + 2, cx, cy + 2, cx - 3, cy + 12, cx + 6, cy - 2, cx, cy - 2]).fill({ color: 0xfde047, alpha }).stroke({ width: 1, color: 0xa16207, alpha });
      break;
    }
    case 'refinery': {
      // Storage silo with ore, pipes and a conveyor to the dock.
      g.circle(x + 22, cy, 14).fill(dark).stroke({ width: 2, ...sym });
      g.circle(x + 22, cy, 8).fill({ color: COLORS.ore, alpha }).stroke({ width: 1, color: COLORS.oreDark, alpha });
      g.circle(x + 19, cy - 3, 3).fill({ color: 0xffffff, alpha: 0.3 * alpha });
      g.rect(x + 42, y + 14, w - 52, 14).fill(dark).stroke({ width: 1, ...sym });
      g.rect(x + 42, y + 34, w - 52, 5).fill({ color: 0x15171a, alpha });
      for (let k = 0; k < 4; k++) g.rect(x + 46 + k * 9, y + 35, 3, 3).fill({ color: COLORS.ore, alpha });
      g.moveTo(x + 36, cy).lineTo(x + 42, cy).stroke({ width: 3, color: 0x9aa1ab, alpha });
      // Dock marker along the bottom-middle edge.
      g.rect(x + TILE_PX + 4, y + h - 7, TILE_PX - 8, 4).fill({ color: COLORS.ore, alpha });
      break;
    }
    case 'barracks': {
      g.poly([x + 8, y + h - 10, cx, y + 14, x + w - 8, y + h - 10]).fill(dark).stroke({ width: 2, ...sym });
      // Ridge and the lit side of the roof.
      g.poly([x + 8, y + h - 10, cx, y + 14, cx, y + h - 10]).fill({ color: team.main, alpha: 0.28 * alpha });
      g.moveTo(cx, y + 14).lineTo(cx, y + h - 10).stroke({ width: 1, color: team.light, alpha: 0.6 * alpha });
      g.rect(cx - 5, y + h - 23, 10, 13).fill({ color: 0x111111, alpha });
      break;
    }
    case 'factory': {
      g.rect(x + 10, y + 12, w - 20, h - 38).fill(dark).stroke({ width: 1, color: shade(team.dark, -0.4), alpha });
      // Roof panels and a smokestack.
      for (let k = 1; k < 4; k++) g.moveTo(x + 10 + (k * (w - 20)) / 4, y + 12).lineTo(x + 10 + (k * (w - 20)) / 4, y + h - 26).stroke({ width: 1, color: team.light, alpha: 0.25 * alpha });
      g.rect(x + w - 24, y + 16, 8, 8).fill({ color: 0x15171a, alpha }).stroke({ width: 1, ...sym });
      // Garage door with slats.
      g.rect(x + 20, y + h - 30, w - 40, 24).fill({ color: 0x111111, alpha });
      for (let k = 0; k < 4; k++) g.rect(x + 22, y + h - 28 + k * 6, w - 44, 3).fill(sym);
      break;
    }
  }
}

/** Walls, pillboxes and turrets: 1×1 concrete with no building plate. (cx, cy) is the tile centre. */
function drawDefense(g: Graphics, type: string, cx: number, cy: number, team: TeamColors, alpha: number, aim: number) {
  const half = TILE_PX / 2;
  const c = Math.cos(aim);
  const s = Math.sin(aim);
  if (type === 'wall') {
    g.rect(cx - half, cy - half, TILE_PX, TILE_PX).fill({ color: COLORS.concrete, alpha }).stroke({ width: 1, color: COLORS.concreteEdge, alpha });
    // Lit top-left, shaded bottom-right.
    g.moveTo(cx - half + 1, cy + half - 1).lineTo(cx - half + 1, cy - half + 1).lineTo(cx + half - 1, cy - half + 1).stroke({ width: 1.5, color: 0xffffff, alpha: 0.25 * alpha });
    g.moveTo(cx - half + 1, cy + half - 1).lineTo(cx + half - 1, cy + half - 1).lineTo(cx + half - 1, cy - half + 1).stroke({ width: 1.5, color: 0x000000, alpha: 0.3 * alpha });
    g.rect(cx - half + 4, cy - half + 4, TILE_PX - 8, TILE_PX - 8).stroke({ width: 1, color: COLORS.concreteEdge, alpha: alpha * 0.6 });
    g.rect(cx - 3, cy - 3, 6, 6).fill({ color: team.main, alpha }).stroke({ width: 1, color: team.dark, alpha });
    return;
  }
  if (type === 'pillbox') {
    const r = half - 2;
    const pts: number[] = [];
    for (let k = 0; k < 8; k++) pts.push(cx + Math.cos((k + 0.5) * (Math.PI / 4)) * r, cy + Math.sin((k + 0.5) * (Math.PI / 4)) * r);
    g.poly(pts).fill({ color: COLORS.concrete, alpha }).stroke({ width: 2, color: team.main, alpha });
    g.circle(cx, cy, r - 5).fill({ color: COLORS.concreteEdge, alpha });
    g.circle(cx - 3, cy - 3, r - 9).fill({ color: 0xffffff, alpha: 0.1 * alpha });
    // Firing slit and machine gun, both facing the target.
    g.poly(rotated(cx, cy, aim, [r - 6, -4, r - 1, -5, r - 1, 5, r - 6, 4])).fill({ color: 0x111111, alpha });
    g.moveTo(cx, cy).lineTo(cx + c * (r + 3), cy + s * (r + 3)).stroke({ width: 2, color: 0x111111, alpha });
    g.circle(cx, cy, 3).fill({ color: team.main, alpha });
    return;
  }
  // Gun turret: concrete base, team-coloured rotating head with a long barrel.
  g.rect(cx - half + 2, cy - half + 2, TILE_PX - 4, TILE_PX - 4).fill({ color: COLORS.concrete, alpha }).stroke({ width: 1, color: COLORS.concreteEdge, alpha });
  g.moveTo(cx - half + 3, cy + half - 3).lineTo(cx - half + 3, cy - half + 3).lineTo(cx + half - 3, cy - half + 3).stroke({ width: 1, color: 0xffffff, alpha: 0.25 * alpha });
  g.moveTo(cx, cy).lineTo(cx + c * 17, cy + s * 17).stroke({ width: 3.5, color: 0x1a1a1a, alpha });
  g.moveTo(cx + c * 14, cy + s * 14).lineTo(cx + c * 18, cy + s * 18).stroke({ width: 5, color: 0x101010, alpha });
  g.circle(cx, cy, 8).fill({ color: team.dark, alpha }).stroke({ width: 2, color: team.main, alpha });
  g.circle(cx - c * 3, cy - s * 3, 3).fill({ color: team.light, alpha });
}
