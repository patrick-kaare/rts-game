import { BUILDINGS } from '../data/buildings';
import { UNITS } from '../data/units';
import type { Entity, Player, World } from '../types';
import { isWall, unitDef } from '../world';

/** Credits below which a player can't afford any armed unit. */
const CHEAPEST_ARMED = Math.min(...Object.values(UNITS).filter((u) => u.weapon).map((u) => u.cost));

/**
 * A player is out once they have no buildings left (walls don't count), or are logically dead:
 * no construction yard and no money for a new one, no armed unit, and no means of making one.
 * The match ends when only one team is still in it.
 */
export function updateVictory(world: World, force = false): void {
  if (world.winner >= 0 || (!force && world.tick % 10 !== 0)) return;
  const owned = new Map<number, Entity[]>();
  for (const e of world.entities.values()) {
    let list = owned.get(e.owner);
    if (!list) owned.set(e.owner, (list = []));
    list.push(e);
  }
  for (const p of world.players) if (!p.defeated && isOut(p, owned.get(p.id) ?? [])) p.defeated = true;
  const alive = world.players.filter((p) => !p.defeated);
  // `winner` is the first surviving player of the winning team, or players.length if nobody survived.
  if (alive.every((p) => p.team === alive[0]?.team)) world.winner = alive.length ? alive[0].id : world.players.length;
}

function isOut(p: Player, mine: Entity[]): boolean {
  if (!mine.some((e) => e.kind === 'building' && !isWall(e))) return true;
  if (mine.some((e) => e.type === 'cy') || p.credits >= BUILDINGS.cy.cost) return false;
  if (mine.some((e) => e.kind === 'unit' && unitDef(e).weapon)) return false;
  // Income or a producer that can still turn money into soldiers keeps them in it.
  if (mine.some((e) => e.type === 'harvester')) return false;
  const producers = mine.some((e) => (e.type === 'barracks' || e.type === 'factory') && e.build < 0);
  return !(producers && p.credits >= CHEAPEST_ARMED);
}
