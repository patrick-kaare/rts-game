import { BUILDINGS } from '../data/buildings';
import { PRODUCER, isBuildingType, itemCost, itemPrereq, itemProgressTotal, queueKindOf } from '../data/items';
import { DIFFICULTY } from '../rules';
import { bfsFind } from '../pathfinding';
import { TILE, type Entity, type ItemType, type Player, type UnitType, type World } from '../types';
import { addUnit, hasBuilding, ownsBuilding } from '../world';
import { startHarvesting } from './economy';
import { setPath } from './movement';

export const MAX_UNIT_QUEUE = 10;

export function updatePower(world: World): void {
  for (const p of world.players) {
    p.powerProduced = 0;
    p.powerUsed = 0;
  }
  // Full power rules: damaged producers yield in proportion to their health.
  const scaled = world.rules.power === 'full';
  for (const e of world.entities.values()) {
    if (e.kind !== 'building') continue;
    const pw = BUILDINGS[e.type as keyof typeof BUILDINGS].power;
    const p = world.players[e.owner];
    if (e.build >= 0) continue; // Still under construction.
    if (pw > 0) p.powerProduced += scaled ? Math.floor((pw * e.hp) / e.maxHp) : pw;
    else p.powerUsed -= pw;
  }
}

export function isLowPower(p: Player): boolean {
  return p.powerUsed > p.powerProduced;
}

/** Whether a shortage has any effect under the match's power rule. */
export function powerMatters(world: World): boolean {
  return world.rules.power !== 'off';
}

/** Low power with effects switched on: what switches defenses off and darkens the minimap. */
export function isPowerShort(world: World, p: Player): boolean {
  return powerMatters(world) && isLowPower(p);
}

/** Lowest efficiency under full power rules, however big the shortfall. */
export const MIN_POWER_EFFICIENCY = 25;

/**
 * Percentage of normal speed for production and refining. Basic rules halve it at
 * low power; full rules scale it with produced / used, down to MIN_POWER_EFFICIENCY.
 */
export function powerEfficiency(world: World, p: Player): number {
  if (world.rules.power === 'off' || !isLowPower(p)) return 100;
  if (world.rules.power === 'basic') return 50;
  return Math.max(MIN_POWER_EFFICIENCY, Math.floor((p.powerProduced * 100) / p.powerUsed));
}

/**
 * Whether the item's prerequisites and producer exist for this player. Structures need a finished
 * construction yard, except the yard itself: only one at a time, so a destroyed one can be rebuilt.
 */
export function canBuild(world: World, owner: number, item: ItemType): boolean {
  const kind = queueKindOf(item);
  if (isBuildingType(item)) {
    if (!BUILDINGS[item].buildable) return false;
    if (item === 'cy' ? ownsBuilding(world, owner, 'cy') : !hasBuilding(world, owner, 'cy')) return false;
  } else if (!kind || !hasBuilding(world, owner, PRODUCER[kind])) return false;
  return itemPrereq(item).every((req) => hasBuilding(world, owner, req));
}

/** Progress per tick for the player's production and construction: build speed scaled by power efficiency. */
export function buildStep(world: World, p: Player): number {
  return Math.floor((((DIFFICULTY[p.difficulty].build * p.handicap) / 100) * 2 * powerEfficiency(world, p)) / 100);
}

export function updateProduction(world: World): void {
  const steps = world.players.map((p) => buildStep(world, p));
  // Every finished barracks and factory works through its own queue, in parallel.
  for (const producer of world.entities.values()) {
    const q = producer.queue;
    if (!q || q.items.length === 0 || producer.build >= 0) continue;
    const p = world.players[producer.owner];
    if (p.defeated) continue;
    const item = q.items[0];
    const total = itemProgressTotal(item);
    if (q.progress < total) {
      const next = Math.min(total, q.progress + steps[p.id]);
      const targetSpent = Math.floor((itemCost(item) * next) / total);
      const need = targetSpent - q.spent;
      if (need > p.credits) continue; // Stalled on funds.
      p.credits -= need;
      q.spent = targetSpent;
      q.progress = next;
    }
    if (q.progress < total) continue;
    if (spawnUnit(world, p.id, item as UnitType, producer)) {
      q.items.shift();
      q.progress = 0;
      q.spent = 0;
    }
  }
}

/** Spawn a unit at the nearest free tile below the producer, sending it to the rally point if set. */
export function spawnUnit(world: World, owner: number, type: UnitType, producer: Entity): Entity | null {
  const exitX = producer.tx + Math.floor(producer.w / 2);
  const exitY = Math.min(world.h - 1, producer.ty + producer.h);
  const start = exitY * world.w + exitX;
  const occupied = new Set<number>();
  for (const e of world.entities.values()) {
    if (e.kind === 'unit') occupied.add(Math.floor(e.y / TILE) * world.w + Math.floor(e.x / TILE));
  }
  const tile = bfsFind(world, start, (i) => !world.blocked[i] && !occupied.has(i), 400);
  if (tile < 0) return null;
  const x = (tile % world.w) * TILE + TILE / 2;
  const y = Math.floor(tile / world.w) * TILE + TILE / 2;
  const u = addUnit(world, owner, type, x, y);
  world.players[owner].stats.unitsBuilt++;
  if (type === 'harvester') startHarvesting(u);
  else if (producer.rallyX >= 0) {
    const rx = producer.rallyX * TILE + TILE / 2;
    const ry = producer.rallyY * TILE + TILE / 2;
    u.order = { t: 'move', x: rx, y: ry };
    setPath(world, u, rx, ry);
  }
  return u;
}
