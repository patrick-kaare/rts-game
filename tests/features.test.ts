import { describe, expect, it } from 'vitest';
import { isValidCommand } from '../src/net/protocol';
import { applyCommand } from '../src/sim/commands';
import { stateHash } from '../src/sim/hash';
import { MAP_PRESETS, applyPreset, presetOf } from '../src/sim/presets';
import { DEFAULT_RULES, HANDICAP_OPTIONS, cleanRules, isValidRules, type GameRules } from '../src/sim/rules';
import { stepWorld } from '../src/sim/step';
import { buildStep, isPowerShort, powerEfficiency } from '../src/sim/systems/production';
import { TILE, type World } from '../src/sim/types';
import { addBuilding, addUnit, createWorld } from '../src/sim/world';
import { harvesterThreatened } from '../src/sim/systems/economy';
import { flatWorld } from './helpers';

const run = (w: World, n: number) => {
  for (let i = 0; i < n; i++) stepWorld(w);
};

describe('ally sharing', () => {
  // Players 0 and 1 are allies, 2 is an enemy.
  const world = () => createWorld(5, 3, DEFAULT_RULES, [1, 1, 0]);

  it('sends credits to a living ally, never more than you have', () => {
    const w = world();
    w.players[0].credits = 1000;
    const before = w.players[1].credits;
    applyCommand(w, 0, { t: 'giveCredits', to: 1, amount: 400 });
    expect(w.players[0].credits).toBe(600);
    expect(w.players[1].credits).toBe(before + 400);
    applyCommand(w, 0, { t: 'giveCredits', to: 1, amount: 5000 });
    expect(w.players[0].credits).toBe(0);
    expect(w.players[1].credits).toBe(before + 1000);
  });

  it('refuses enemies, itself, defeated allies and nonsense', () => {
    const w = world();
    w.players[0].credits = 1000;
    const enemy = w.players[2].credits;
    applyCommand(w, 0, { t: 'giveCredits', to: 2, amount: 100 });
    applyCommand(w, 0, { t: 'giveCredits', to: 0, amount: 100 });
    applyCommand(w, 0, { t: 'giveCredits', to: 9, amount: 100 });
    applyCommand(w, 0, { t: 'giveCredits', to: 1, amount: -50 });
    w.players[1].defeated = true;
    applyCommand(w, 0, { t: 'giveCredits', to: 1, amount: 100 });
    expect(w.players[0].credits).toBe(1000);
    expect(w.players[2].credits).toBe(enemy);
  });

  it('hands units over without orders, but not buildings, enemies or other players\' units', () => {
    const w = world();
    const mine = [...w.entities.values()].filter((e) => e.owner === 0 && e.kind === 'unit');
    const building = [...w.entities.values()].find((e) => e.owner === 0 && e.kind === 'building')!;
    const theirs = [...w.entities.values()].find((e) => e.owner === 2 && e.kind === 'unit')!;
    mine[0].order = { t: 'move', x: 3 * TILE, y: 3 * TILE };
    applyCommand(w, 0, { t: 'giveUnits', ids: [mine[0].id, building.id, theirs.id], to: 1 });
    expect(mine[0].owner).toBe(1);
    expect(mine[0].order.t).toBe('idle');
    expect(building.owner).toBe(0);
    expect(theirs.owner).toBe(2);
    applyCommand(w, 0, { t: 'giveUnits', ids: [mine[1].id], to: 2 });
    expect(mine[1].owner).toBe(0);
  });

  it('is accepted from the network only in well-formed shape', () => {
    expect(isValidCommand({ t: 'giveCredits', to: 1, amount: 500 })).toBe(true);
    expect(isValidCommand({ t: 'giveCredits', to: 1, amount: 0 })).toBe(false);
    expect(isValidCommand({ t: 'giveCredits', to: 1.5, amount: 5 })).toBe(false);
    expect(isValidCommand({ t: 'giveCredits', to: 99, amount: 5 })).toBe(false);
    expect(isValidCommand({ t: 'giveUnits', to: 1, ids: [1, 2] })).toBe(true);
    expect(isValidCommand({ t: 'giveUnits', to: 1, ids: ['x'] })).toBe(false);
  });

  it('keeps a match with gifts deterministic', () => {
    const play = () => {
      const w = world();
      run(w, 20);
      applyCommand(w, 0, { t: 'giveCredits', to: 1, amount: 300 });
      applyCommand(w, 1, { t: 'giveUnits', ids: [...w.entities.values()].filter((e) => e.owner === 1 && e.kind === 'unit').map((e) => e.id), to: 0 });
      run(w, 100);
      return stateHash(w);
    };
    expect(play()).toBe(play());
  });
});

describe('handicap', () => {
  it('scales starting credits and build speed', () => {
    const w = createWorld(1, 2, DEFAULT_RULES, [], [], [60, 140]);
    expect(w.players[0].credits).toBe(DEFAULT_RULES.credits * 0.6);
    expect(w.players[1].credits).toBe(DEFAULT_RULES.credits * 1.4);
    expect(buildStep(w, w.players[0])).toBe(120);
    expect(buildStep(w, w.players[1])).toBe(280);
    expect(HANDICAP_OPTIONS).toContain(100);
  });

  it('scales harvest income', () => {
    const income = (handicap: number) => {
      const w = createWorld(1, 2, DEFAULT_RULES, [], [], [handicap, 100]);
      w.players[0].credits = 0;
      const ref = addBuilding(w, 0, 'refinery', 40, 40);
      addBuilding(w, 0, 'power', 44, 40);
      const harv = addUnit(w, 0, 'harvester', 41 * TILE, 44 * TILE);
      harv.cargo = 400;
      harv.order = { t: 'harvest', state: 'unloading', tx: -1, ty: -1, refinery: ref.id };
      for (let k = 0; k < 40 && harv.cargo > 0; k++) stepWorld(w);
      return w.players[0].credits;
    };
    expect(income(100)).toBe(400);
    expect(income(60)).toBe(240);
    expect(income(140)).toBe(560);
  });
});

describe('low power setting', () => {
  it('"off" makes a shortage harmless', () => {
    for (const power of ['full', 'basic', 'off'] as const) {
      const w = createWorld(1, 2, { ...DEFAULT_RULES, power });
      const p = w.players[0];
      p.powerUsed = 100;
      p.powerProduced = 10;
      expect(isPowerShort(w, p)).toBe(power !== 'off');
      expect(powerEfficiency(w, p)).toBe(power === 'off' ? 100 : power === 'basic' ? 50 : 25);
    }
  });
});

describe('harvester setting', () => {
  /** A refinery, a harvester heading for ore, and room for an enemy tank to show up. */
  const setup = (harvesters: GameRules['harvesters']) => {
    const w = flatWorld();
    w.rules = { ...w.rules, harvesters, fog: 'off' };
    w.visible[0].fill(1);
    addBuilding(w, 0, 'power', 9, 5);
    addBuilding(w, 0, 'refinery', 5, 5);
    for (let y = 18; y < 22; y++) for (let x = 18; x < 22; x++) w.ore[y * w.w + x] = 300;
    const harv = addUnit(w, 0, 'harvester', 6 * TILE, 9 * TILE);
    harv.order = { t: 'harvest', state: 'seek', tx: -1, ty: -1, refinery: 0 };
    return { w, harv };
  };
  const state = (e: { order: { t: string; state?: string } }) => (e.order.t === 'harvest' ? e.order.state : 'idle');

  it('smart harvesters pull back to the refinery when an enemy shows up, then go back to work', () => {
    const { w, harv } = setup('smart');
    run(w, 40);
    expect(['toOre', 'mining']).toContain(state(harv));
    const tank = addUnit(w, 1, 'tank', 24 * TILE, 20 * TILE);
    tank.hp = tank.maxHp = 100000;
    // Keep the tank passive so it stays a fixed danger.
    for (let i = 0; i < 300 && state(harv) !== 'flee'; i++) stepWorld(w);
    expect(state(harv)).toBe('flee');
    // Nothing safe to mine: it waits near the refinery instead of walking into the tank.
    run(w, 400);
    expect(tank.hp).toBeGreaterThan(0);
    expect(Math.hypot(harv.x - 6 * TILE, harv.y - 6 * TILE)).toBeLessThan(6 * TILE);
    w.entities.delete(tank.id);
    run(w, 400);
    expect(['toOre', 'mining', 'toRefinery', 'unloading', 'seek']).toContain(state(harv));
    expect(w.players[0].credits).toBeGreaterThan(0);
  });

  it('basic harvesters carry on regardless', () => {
    const { w, harv } = setup('basic');
    run(w, 40);
    const tank = addUnit(w, 1, 'tank', 24 * TILE, 20 * TILE);
    tank.hp = tank.maxHp = 100000;
    for (let i = 0; i < 100; i++) {
      stepWorld(w);
      expect(state(harv)).not.toBe('flee');
      if (!w.entities.has(harv.id)) break;
    }
  });

  it('warns about a threatened harvester whatever the setting', () => {
    const { w, harv } = setup('basic');
    expect(harvesterThreatened(w, harv)).toBe(false);
    addUnit(w, 1, 'rifleman', harv.x + 3 * TILE, harv.y);
    expect(harvesterThreatened(w, harv)).toBe(true);
  });

  it('does not see enemies it has no sight of', () => {
    const { w, harv } = setup('smart');
    w.rules.fog = 'full';
    w.visible[0].fill(0);
    addUnit(w, 1, 'rifleman', harv.x + 3 * TILE, harv.y);
    expect(harvesterThreatened(w, harv)).toBe(false);
  });
});

describe('map picker rules', () => {
  it('validates and cleans the new rules', () => {
    expect(isValidRules({ ...DEFAULT_RULES, seed: 4711, symmetry: 'mirror', harvesters: 'smart', power: 'off' })).toBe(true);
    expect(isValidRules({ ...DEFAULT_RULES, seed: -1 })).toBe(false);
    expect(isValidRules({ ...DEFAULT_RULES, seed: 1.5 })).toBe(false);
    expect(isValidRules({ ...DEFAULT_RULES, seed: 10_000_000 })).toBe(false);
    expect(isValidRules({ ...DEFAULT_RULES, symmetry: 'diagonal' })).toBe(false);
    expect(isValidRules({ ...DEFAULT_RULES, harvesters: 'psychic' })).toBe(false);
    expect(cleanRules({ ...DEFAULT_RULES, seed: 5, extra: 1 } as GameRules)).toEqual({ ...DEFAULT_RULES, seed: 5 });
  });

  it('presets round-trip through the rules', () => {
    expect(presetOf(DEFAULT_RULES)).toBeUndefined();
    for (const preset of MAP_PRESETS) {
      const rules = { ...DEFAULT_RULES };
      applyPreset(rules, preset);
      expect(rules.seed).toBeGreaterThan(0);
      expect(presetOf(rules)).toBe(preset);
      // The same preset and players always make the same map.
      const a = createWorld(rules.seed, 4, rules);
      const b = createWorld(rules.seed, 4, rules);
      expect(Array.from(a.terrain)).toEqual(Array.from(b.terrain));
      expect(stateHash(a)).toBe(stateHash(b));
    }
    expect(new Set(MAP_PRESETS.map((p) => p.id)).size).toBe(MAP_PRESETS.length);
  });

  it('the symmetry rule changes the map and is part of the state hash', () => {
    const point = createWorld(9, 4, { ...DEFAULT_RULES, symmetry: 'point' });
    const mirror = createWorld(9, 4, { ...DEFAULT_RULES, symmetry: 'mirror' });
    expect(Array.from(point.terrain)).not.toEqual(Array.from(mirror.terrain));
    expect(stateHash(point)).not.toBe(stateHash(mirror));
  });
});
