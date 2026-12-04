import {
  GEM_VALUE,
  HARVEST_RATE,
  HARVESTER_CAPACITY,
  ORE_GROW,
  ORE_GROW_CAP,
  ORE_GROW_INTERVAL,
  ORE_SPREAD_CHANCE,
  ORE_SPREAD_MIN,
  ORE_SPREAD_SEED,
  UNLOAD_RATE,
} from '../data/units';
import { bfsFind } from '../pathfinding';
import { randInt } from '../rng';
import { DIFFICULTY, oreRegrows } from '../rules';
import { TILE, type Entity, type Order, type World } from '../types';
import { areAllies, distSqToEntity, tileOf, weaponOf } from '../world';
import { clearPath, followPath, isMoving, setPath } from './movement';
import { powerEfficiency } from './production';

type HarvestOrder = Extract<Order, { t: 'harvest' }>;

/** Smart harvesters: how far from an enemy unit they start to worry, in tiles. Defenses count from their weapon range plus this margin. */
const ALERT_TILES = 7;
const DEFENSE_MARGIN_TILES = 2;
/** Smart harvesters: after a scare they wait this long at the refinery before going back out. */
const FLEE_WAIT = 60;
/** How often (in ticks) smart harvesters look around. */
const LOOK_EVERY = 5;

interface Danger {
  x: number;
  y: number;
  r2: number;
}

/** Armed enemy units and defenses that `owner`'s team can see right now. Anything hiding in fog or forest is not on the list. */
function dangersFor(world: World, owner: number): Danger[] {
  const seen = world.visible[owner];
  const out: Danger[] = [];
  for (const d of world.entities.values()) {
    if (d.build >= 0 || areAllies(world, d.owner, owner)) continue;
    const weapon = weaponOf(d);
    if (!weapon || !seen[tileOf(world, d.x, d.y)]) continue;
    const r = d.kind === 'building' ? weapon.range + DEFENSE_MARGIN_TILES * TILE : ALERT_TILES * TILE;
    out.push({ x: d.x, y: d.y, r2: r * r });
  }
  return out;
}

const inDanger = (list: Danger[], x: number, y: number) => list.some((d) => (d.x - x) ** 2 + (d.y - y) ** 2 <= d.r2);

/** Whether a visible armed enemy is close enough to worry a harvester. Shown to the player as a warning mark, whatever the harvester rule. */
export function harvesterThreatened(world: World, e: Entity): boolean {
  return inDanger(dangersFor(world, e.owner), e.x, e.y);
}

export function startHarvesting(e: Entity, tx = -1, ty = -1): void {
  e.order = { t: 'harvest', state: 'seek', tx, ty, refinery: 0 };
  clearPath(e);
}

export function updateHarvester(world: World, e: Entity): void {
  const o = e.order as HarvestOrder;
  const smart = world.rules.harvesters === 'smart';
  // Smart harvesters pull back to the refinery when an enemy they can see gets close, carrying whatever they have.
  if (smart && (o.state === 'seek' || o.state === 'toOre' || o.state === 'mining') && (world.tick + e.id) % LOOK_EVERY === 0) {
    if (harvesterThreatened(world, e)) {
      o.state = 'flee';
      o.until = world.tick + FLEE_WAIT;
      clearPath(e);
      return;
    }
  }
  switch (o.state) {
    case 'seek': {
      const danger = smart ? dangersFor(world, e.owner) : [];
      const ore = findOre(world, e, o, danger);
      if (ore < 0) {
        // Ore left, but all of it near enemies: wait it out at the refinery.
        if (danger.length && bfsFind(world, tileOf(world, e.x, e.y), (i) => world.ore[i] > 0) >= 0) {
          o.state = 'flee';
          o.until = world.tick + FLEE_WAIT;
          clearPath(e);
          return;
        }
        if (e.cargo > 0) o.state = 'toRefinery';
        else e.order = { t: 'idle' }; // Nothing left to mine.
        return;
      }
      o.tx = ore % world.w;
      o.ty = Math.floor(ore / world.w);
      setPath(world, e, o.tx * TILE + TILE / 2, o.ty * TILE + TILE / 2);
      o.state = 'toOre';
      return;
    }
    case 'toOre': {
      const i = o.ty * world.w + o.tx;
      if (world.ore[i] === 0) {
        o.state = 'seek';
        return;
      }
      if (followPath(world, e)) {
        o.state = tileOf(world, e.x, e.y) === i ? 'mining' : 'seek';
        // If we could not reach it, mark by moving the search origin to where we are.
        if (o.state === 'seek') {
          o.tx = -1;
          o.ty = -1;
        }
      }
      return;
    }
    case 'mining': {
      const i = o.ty * world.w + o.tx;
      const take = Math.min(HARVEST_RATE, world.ore[i], HARVESTER_CAPACITY - e.cargo);
      if (take > 0) {
        world.ore[i] -= take;
        e.cargo += take;
        if (world.gems[i]) e.gemCargo += take;
        world.oreVersion++;
      }
      if (e.cargo >= HARVESTER_CAPACITY) o.state = 'toRefinery';
      else if (world.ore[i] === 0) o.state = 'seek';
      return;
    }
    case 'toRefinery': {
      let ref = o.refinery ? world.entities.get(o.refinery) : undefined;
      if (!ref || ref.owner !== e.owner || ref.type !== 'refinery') {
        ref = nearestRefinery(world, e);
        if (!ref) {
          clearPath(e);
          return;
        }
        o.refinery = ref.id;
        clearPath(e);
      }
      const near = distSqToEntity(e.x, e.y, ref) <= (TILE * 1.6) ** 2;
      if (near && !isMoving(e)) {
        o.state = 'unloading';
        return;
      }
      if (!isMoving(e) && world.tick >= e.repathAt) {
        setPath(world, e, (ref.tx + 1) * TILE + TILE / 2, (ref.ty + ref.h) * TILE + TILE / 2);
        e.repathAt = world.tick + 20;
      }
      followPath(world, e);
      return;
    }
    case 'flee': {
      let ref = o.refinery ? world.entities.get(o.refinery) : undefined;
      if (!ref || ref.owner !== e.owner || ref.type !== 'refinery') {
        ref = nearestRefinery(world, e);
        if (!ref) {
          clearPath(e);
          return;
        }
        o.refinery = ref.id;
        clearPath(e);
      }
      const near = distSqToEntity(e.x, e.y, ref) <= (TILE * 1.6) ** 2;
      if (near && !isMoving(e)) {
        if (e.cargo > 0) o.state = 'unloading';
        else {
          if ((world.tick + e.id) % LOOK_EVERY === 0 && harvesterThreatened(world, e)) o.until = world.tick + FLEE_WAIT;
          if (world.tick >= (o.until ?? 0)) o.state = 'seek';
        }
        return;
      }
      if (!isMoving(e) && world.tick >= e.repathAt) {
        setPath(world, e, (ref.tx + 1) * TILE + TILE / 2, (ref.ty + ref.h) * TILE + TILE / 2);
        e.repathAt = world.tick + 20;
      }
      followPath(world, e);
      return;
    }
    case 'unloading': {
      const ref = world.entities.get(o.refinery);
      if (!ref) {
        o.state = 'toRefinery';
        o.refinery = 0;
        return;
      }
      const p = world.players[e.owner];
      // Full power rules: at low power, unload on only that share of ticks.
      if (world.rules.power === 'full') {
        const eff = powerEfficiency(world, p);
        if (eff < 100 && Math.floor((world.tick * eff) / 100) === Math.floor(((world.tick - 1) * eff) / 100)) return;
      }
      const amount = Math.min(UNLOAD_RATE, e.cargo);
      const gems = Math.min(amount, e.gemCargo);
      e.cargo -= amount;
      e.gemCargo -= gems;
      const pct = Math.floor((DIFFICULTY[p.difficulty].income * p.handicap) / 100);
      const income = Math.floor(((amount + gems * (GEM_VALUE - 1)) * pct) / 100);
      p.credits += income;
      p.stats.creditsHarvested += income;
      if (e.cargo === 0) o.state = 'seek';
      return;
    }
  }
}

function nearestRefinery(world: World, e: Entity): Entity | undefined {
  let best: Entity | undefined;
  let bestD = Infinity;
  for (const r of world.entities.values()) {
    if (r.owner !== e.owner || r.type !== 'refinery') continue;
    const d = distSqToEntity(e.x, e.y, r);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}

/** Nearest ore tile, preferring the last field we worked and avoiding tiles claimed by other harvesters. */
function findOre(world: World, e: Entity, o: HarvestOrder, danger: Danger[]): number {
  const claimed = new Set<number>();
  for (const h of world.entities.values()) {
    if (h === e || h.order.t !== 'harvest') continue;
    const ho = h.order;
    if ((ho.state === 'toOre' || ho.state === 'mining') && ho.tx >= 0) claimed.add(ho.ty * world.w + ho.tx);
  }
  let origin = tileOf(world, e.x, e.y);
  if (o.tx >= 0 && o.ty >= 0) {
    const pref = o.ty * world.w + o.tx;
    if (!world.blocked[pref]) origin = pref;
  }
  const safe = (i: number) => danger.length === 0 || !inDanger(danger, (i % world.w) * TILE + TILE / 2, Math.floor(i / world.w) * TILE + TILE / 2);
  const accept = (i: number) => world.ore[i] > 0 && !claimed.has(i) && safe(i);
  const found = bfsFind(world, origin, accept);
  if (found >= 0) return found;
  // Everything nearby is claimed; share a tile rather than idle.
  return bfsFind(world, origin, (i) => world.ore[i] > 0 && safe(i));
}

/**
 * Regrowing ore: every ORE_GROW_INTERVAL ticks, ore tiles in the bed grow, and
 * empty bed tiles next to a rich tile may be seeded. A field mined bare stays bare.
 */
export function updateOre(world: World): void {
  if (!oreRegrows(world.rules) || world.tick % ORE_GROW_INTERVAL !== 0) return;
  const { w, h, ore, oreBed, buildingAt } = world;
  // Decide seeding from the ore as it was before this step, so the scan order doesn't matter.
  const before = ore.slice();
  const rich = (j: number) => before[j] >= ORE_SPREAD_MIN;
  let changed = false;
  for (let i = 0; i < ore.length; i++) {
    if (!oreBed[i] || buildingAt[i] || world.gems[i]) continue;
    if (before[i] > 0) {
      if (before[i] < ORE_GROW_CAP) {
        ore[i] = Math.min(ORE_GROW_CAP, before[i] + ORE_GROW);
        changed = true;
      }
      continue;
    }
    const x = i % w;
    const y = Math.floor(i / w);
    const nearRich = (x > 0 && rich(i - 1)) || (x < w - 1 && rich(i + 1)) || (y > 0 && rich(i - w)) || (y < h - 1 && rich(i + w));
    if (nearRich && randInt(world.rng, 1, ORE_SPREAD_CHANCE) === 1) {
      ore[i] = ORE_SPREAD_SEED;
      changed = true;
    }
  }
  if (changed) world.oreVersion++;
}
