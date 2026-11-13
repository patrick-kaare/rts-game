import { BUILDINGS, MAX_WALL_LINE } from '../data/buildings';
import { itemProgressTotal } from '../data/items';
import { isBuildable } from '../data/terrain';
import { TILE, type BuildingType, type World } from '../types';
import { areAllies, buildingDef, inBounds } from '../world';
import { buildStep, spawnUnit } from './production';

/** Whether `owner` may place `type` with its top-left at (tx, ty): free ground within the build radius of a finished allied building. */
export function canPlace(world: World, owner: number, type: BuildingType, tx: number, ty: number): boolean {
  const def = BUILDINGS[type];
  if (!inBounds(world, tx, ty) || !inBounds(world, tx + def.w - 1, ty + def.h - 1)) return false;
  for (let y = ty; y < ty + def.h; y++) {
    for (let x = tx; x < tx + def.w; x++) {
      const i = y * world.w + x;
      if (!isBuildable(world.terrain[i]) || world.blocked[i]) return false;
    }
  }
  let near = false;
  for (const e of world.entities.values()) {
    if (e.kind === 'unit') {
      const ux = Math.floor(e.x / TILE);
      const uy = Math.floor(e.y / TILE);
      if (ux >= tx && ux < tx + def.w && uy >= ty && uy < ty + def.h) return false;
    } else if (!near && e.build < 0 && areAllies(world, e.owner, owner)) {
      const gapX = Math.max(e.tx - (tx + def.w), tx - (e.tx + e.w), 0);
      const gapY = Math.max(e.ty - (ty + def.h), ty - (e.ty + e.h), 0);
      if (Math.max(gapX, gapY) <= buildingDef(e).buildRadius) near = true;
    }
  }
  return near;
}

/** Per-tile validity for the placement ghost (ignores the adjacency rule). */
export function tileBuildable(world: World, tx: number, ty: number): boolean {
  if (!inBounds(world, tx, ty)) return false;
  const i = ty * world.w + tx;
  return isBuildable(world.terrain[i]) && !world.blocked[i];
}

function unitOnTile(world: World, tx: number, ty: number): boolean {
  for (const e of world.entities.values()) {
    if (e.kind === 'unit' && Math.floor(e.x / TILE) === tx && Math.floor(e.y / TILE) === ty) return true;
  }
  return false;
}

/** The straight line of tiles from (x, y) towards (x2, y2): snapped to its main axis, at most MAX_WALL_LINE long. */
export function wallLineTiles(x: number, y: number, x2: number, y2: number): [number, number][] {
  const dx = x2 - x;
  const dy = y2 - y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const len = Math.min(MAX_WALL_LINE, (horizontal ? Math.abs(dx) : Math.abs(dy)) + 1);
  const sx = horizontal ? Math.sign(dx) : 0;
  const sy = horizontal ? 0 : Math.sign(dy);
  const out: [number, number][] = [];
  for (let k = 0; k < len; k++) out.push([x + sx * k, y + sy * k]);
  return out;
}

/**
 * The wall segments `owner` can actually lay along that line: the first must pass canPlace,
 * each later one must be free. Every segment is paid for from `credits`. Stops at the first tile that fails.
 */
export function wallLine(world: World, owner: number, x: number, y: number, x2: number, y2: number, credits: number): [number, number][] {
  const out: [number, number][] = [];
  const cost = BUILDINGS.wall.cost;
  for (const [tx, ty] of wallLineTiles(x, y, x2, y2)) {
    if (credits < (out.length + 1) * cost) break;
    if (out.length === 0) {
      if (!canPlace(world, owner, 'wall', tx, ty)) break;
    } else if (!tileBuildable(world, tx, ty) || unitOnTile(world, tx, ty)) break;
    out.push([tx, ty]);
  }
  return out;
}

/** Advance every structure under construction; several can be built at once. Completed ones start working. */
export function updateConstruction(world: World): void {
  for (const e of world.entities.values()) {
    if (e.kind !== 'building' || e.build < 0) continue;
    const owner = world.players[e.owner];
    const total = itemProgressTotal(e.type as BuildingType);
    const next = Math.min(total, e.build + buildStep(world, owner));
    // Health grows from the scaffold's 10% to 100% with the progress.
    const gain = Math.floor((e.maxHp * 9 * next) / (10 * total)) - Math.floor((e.maxHp * 9 * e.build) / (10 * total));
    e.hp = Math.min(e.maxHp, e.hp + gain);
    e.build = next;
    if (next < total) continue;
    e.build = -1;
    owner.stats.buildingsBuilt++;
    if (e.type === 'refinery') spawnUnit(world, e.owner, 'harvester', e);
  }
}
