import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type GameServer } from '../server/index';
import type { Room } from '../server/room';
import { NetTransport, type StartInfo } from '../src/net/net';
import { HASH_INTERVAL, MAX_CHAT, type SlotInfo, type SlotSetting } from '../src/net/protocol';
import { DEFAULT_RULES, type Difficulty, type GameRules } from '../src/sim/rules';
import { applyCommand } from '../src/sim/commands';
import { stateHash } from '../src/sim/hash';
import { stepWorld } from '../src/sim/step';
import { TILE, type World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

/** A headless client: a NetTransport plus its own copy of the world, run like the game loop does. */
class Client {
  net: NetTransport;
  world: World | null = null;
  info: StartInfo | null = null;
  lobby: SlotInfo[] = [];
  spectators: string[] = [];
  rules: GameRules | null = null;
  errors: string[] = [];
  desyncs: number[] = [];
  presence: boolean[] = [];
  /** Say "ready" whenever the lobby shows us as not ready (joined players only). */
  autoReady = true;

  constructor(url: string) {
    this.net = new NetTransport(url);
    this.net.onLobby = (s, r, w) => {
      if (this.autoReady && this.net.slot > 0 && s[this.net.slot]?.kind === 'human' && !s[this.net.slot].ready) this.net.setReady(true);
      this.lobby = s;
      this.rules = r;
      this.spectators = w;
    };
    this.net.onStart = (info) => {
      this.info = info;
      const { seed, players, rules } = info;
      this.world = createWorld(seed, players.length, rules, players.map((p) => p.team), players.map((p) => p.difficulty), players.map((p) => p.handicap));
    };
    this.net.onError = (m) => this.errors.push(m);
    this.net.onDesync = (t) => this.desyncs.push(t);
    this.net.onPresence = (c) => (this.presence = c);
  }

  /** Host a new room. An empty slot setup gets the server's defaults (slot 1 AI, the rest open). */
  create(name: string, rules: GameRules = DEFAULT_RULES, slots: SlotSetting[] = [], teams: number[] = [], difficulties: Difficulty[] = []) {
    this.net.create(name, rules, slots, teams, difficulties);
  }

  /** Chat lines received so far, as "name: text" (allies lines get a "*", spectators' a "~"). */
  get chat(): string[] {
    return this.net.chatLog.map((m) => `${m.allies ? '*' : ''}${m.spectator ? '~' : ''}${m.name}: ${m.text}`);
  }

  /** Run every tick that has arrived. */
  catchUp() {
    const w = this.world!;
    while (this.net.ready(w.tick)) {
      for (const c of this.net.take(w.tick)) applyCommand(w, c.player, c.cmd);
      stepWorld(w);
      if (w.tick % HASH_INTERVAL === 0) this.net.reportHash(w.tick, stateHash(w));
    }
  }
}

async function until(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

let server: GameServer;
let url: string;
const clients: Client[] = [];

function client() {
  const c = new Client(url);
  clients.push(c);
  return c;
}

beforeEach(async () => {
  server = await createServer(0, { manualClock: true });
  url = `ws://localhost:${server.port}/ws`;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.net.close();
  await server.close();
});

/** Host + one joined human; slot 2 is an AI. Returns the started room. */
async function startMatch() {
  const a = client();
  a.create('Alice');
  await until(() => a.net.slot === 0);
  a.net.setSlot(1, 'open');
  a.net.setSlot(2, 'ai');
  for (let i = 3; i < 10; i++) a.net.setSlot(i, 'closed');
  await until(() => a.lobby[2]?.kind === 'ai' && a.lobby[1]?.kind === 'open');
  const b = client();
  b.net.join(a.net.code, 'Bob');
  await until(() => a.lobby[1]?.kind === 'human');
  a.net.start();
  await until(() => !!a.info && !!b.info);
  const room = server.rooms.get(a.net.code)!;
  return { a, b, room };
}

async function runTicks(room: Room, n: number, ...cs: Client[]) {
  for (let i = 0; i < n; i++) room.tick();
  const target = room.currentTick - 1;
  await until(() => cs.every((c) => c.net.latest >= target));
  for (const c of cs) c.catchUp();
}

describe('game server', () => {
  it('only the host can change slots or start', async () => {
    const a = client();
    a.create('Alice');
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    // Slot 1 starts as AI, so Bob takes slot 2.
    await until(() => b.net.slot === 2 && a.lobby[2]?.name === 'Bob');
    b.net.setSlot(3, 'closed');
    b.net.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(server.rooms.get(a.net.code)!.phase).toBe('lobby');
    expect(a.lobby[3].kind).toBe('open');
    expect(b.info).toBeNull();
  });

  it('keeps clients in sync with each other and the server', async () => {
    const { a, b, room } = await startMatch();
    expect(a.info!.players.map((p) => p.ai)).toEqual([false, false, true]);
    expect(a.info!.you).toBe(0);
    expect(b.info!.you).toBe(1);

    const mine = [...a.world!.entities.values()].filter((e) => e.owner === 0 && e.kind === 'unit');
    a.net.send(0, { t: 'move', ids: mine.map((e) => e.id), x: 20, y: 20 });
    a.net.send(0, { t: 'place', item: 'power', x: 1, y: 1 });
    await until(() => room['pending'].length === 2);
    await runTicks(room, 450, a, b);

    expect(stateHash(a.world!)).toBe(room.serverHash);
    expect(stateHash(b.world!)).toBe(room.serverHash);
    // The server AI did something.
    expect(room['log'].some(([, cmds]) => cmds.some((c) => c.player === 2))).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.desyncs).toEqual([]);
    expect(b.desyncs).toEqual([]);
  });

  it("ignores commands for another player's units", async () => {
    const { a, b, room } = await startMatch();
    const alices = [...a.world!.entities.values()].filter((e) => e.owner === 0 && e.kind === 'unit');
    const before = alices.map((e) => [e.x, e.y]);
    b.net.send(1, { t: 'move', ids: alices.map((e) => e.id), x: 30, y: 30 });
    // Malformed commands are dropped by the server.
    b.net.send(1, { t: 'move', ids: 'nope', x: 1, y: 1 } as never);
    await runTicks(room, 60, a, b);
    for (const [k, e] of alices.entries()) expect([e.x, e.y]).toEqual(before[k]);
    expect(room['log'].every(([, cmds]) => cmds.every((c) => c.player !== 1 || Array.isArray((c.cmd as { ids?: unknown }).ids)))).toBe(true);
  });

  it('keeps going without a disconnected player, who can rejoin and catch up', async () => {
    const { a, b, room } = await startMatch();
    await runTicks(room, 100, a, b);
    const token = b.net.token;
    const code = b.net.code;
    b.net.close();
    await until(() => a.presence[1] === false);
    expect(room.phase).toBe('running');

    // Alice attacks Bob's base while he's away.
    const alices = [...a.world!.entities.values()].filter((e) => e.owner === 0 && e.kind === 'unit');
    const bobYard = [...a.world!.entities.values()].find((e) => e.owner === 1 && e.type === 'cy')!;
    a.net.send(0, { t: 'attackMove', ids: alices.map((e) => e.id), x: Math.floor(bobYard.x / TILE), y: Math.floor(bobYard.y / TILE) });
    await until(() => room['pending'].length >= 1);
    await runTicks(room, 600, a);
    expect(a.world!.tick).toBe(room.currentTick);

    const b2 = client();
    b2.net.rejoin(code, token);
    await until(() => !!b2.info);
    expect(b2.info!.you).toBe(1);
    expect(b2.info!.tick).toBe(room.currentTick);
    b2.catchUp();
    expect(b2.world!.tick).toBe(room.currentTick);
    expect(stateHash(b2.world!)).toBe(stateHash(a.world!));
    await until(() => a.presence[1] === true);

    // And they stay in sync afterwards.
    await runTicks(room, 100, a, b2);
    expect(stateHash(b2.world!)).toBe(room.serverHash);
  });

  it('takes the setup from create and lets only the host change the rules', async () => {
    const rules: GameRules = { ...DEFAULT_RULES, credits: 10000, fog: 'off', mapSize: 'large', startUnits: 'army', terrain: 'rich', power: 'full', ore: 'both', construction: 'safe' };
    const setup: SlotSetting[] = ['open', 'ai', ...Array<SlotSetting>(7).fill('closed')];
    const a = client();
    a.create('Alice', rules, setup);
    await until(() => !!a.rules);
    expect(a.rules).toEqual(rules);
    expect(a.lobby.map((s) => s.kind)).toEqual(['human', 'open', 'ai', ...Array(7).fill('closed')]);

    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => b.net.slot === 1 && !!b.rules);
    b.net.setRules({ ...rules, credits: 1000 });
    a.net.setRules({ ...rules, credits: 1234 });
    a.net.setRules({ ...rules, fog: 'explored', extra: 'junk' } as GameRules);
    await until(() => b.rules?.fog === 'explored');
    expect(b.rules).toEqual({ ...rules, fog: 'explored' });

    a.net.start();
    await until(() => !!a.info && !!b.info);
    expect(b.info!.rules).toEqual({ ...rules, fog: 'explored' });
    expect(a.world!.players.every((p) => p.credits === 10000)).toBe(true);
    const room = server.rooms.get(a.net.code)!;
    await runTicks(room, 300, a, b);
    expect(stateHash(a.world!)).toBe(room.serverHash);
    expect(stateHash(b.world!)).toBe(room.serverHash);
  });

  it('falls back to defaults for a malformed setup', async () => {
    const a = client();
    a.net.create('Alice', { credits: 7 } as GameRules, ['human' as SlotSetting], [9], ['brutal' as Difficulty]);
    await until(() => !!a.rules);
    expect(a.rules).toEqual(DEFAULT_RULES);
    expect(a.lobby[1].kind).toBe('ai');
    expect(a.lobby[2].kind).toBe('open');
    expect(a.lobby.every((s) => s.team === 0)).toBe(true);
    expect(a.lobby.every((s) => s.difficulty === 'normal')).toBe(true);
  });

  it('lets only the host set AI difficulty, and starts a match that stays in sync', async () => {
    const a = client();
    const setup: SlotSetting[] = ['open', 'ai', 'ai', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed'];
    a.create('Alice', DEFAULT_RULES, setup, [], ['normal', 'normal', 'easy', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal']);
    await until(() => a.net.slot === 0 && a.lobby.length > 0);
    expect(a.lobby[2].difficulty).toBe('easy');
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[1]?.kind === 'human');
    b.net.setDifficulty(2, 'hard'); // not the host
    a.net.setDifficulty(3, 'nope' as Difficulty);
    a.net.setDifficulty(3, 'hard');
    await until(() => a.lobby[3].difficulty === 'hard');
    expect(a.lobby[2].difficulty).toBe('easy');
    // Humans play Normal whatever their seat says.
    a.net.setDifficulty(1, 'hard');
    await until(() => a.lobby[1].difficulty === 'hard');
    a.net.start();
    await until(() => !!a.info && !!b.info);
    expect(b.info!.players.map((p) => p.difficulty)).toEqual(['normal', 'normal', 'easy', 'hard']);
    expect(b.world!.players.map((p) => p.difficulty)).toEqual(['normal', 'normal', 'easy', 'hard']);
    const room = server.rooms.get(a.net.code)!;
    await runTicks(room, 300, a, b);
    expect(stateHash(a.world!)).toBe(room.serverHash);
    expect(stateHash(b.world!)).toBe(room.serverHash);
  });

  it('lets the host set any team and guests only their own', async () => {
    const a = client();
    // Slot 1 AI, slot 2 open; teams for every slot from the offline lobby.
    a.create('Alice', DEFAULT_RULES, ['ai', 'open', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed'], [1, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    await until(() => a.net.slot === 0 && a.lobby.length > 0);
    expect(a.lobby.map((s) => s.team).slice(0, 3)).toEqual([1, 2, 0]);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[2]?.kind === 'human');
    b.net.setTeam(1, 1); // not Bob's slot
    b.net.setTeam(2, 9); // not a team
    b.net.setTeam(2, 2);
    a.net.setTeam(1, 3);
    await until(() => a.lobby[2].team === 2 && a.lobby[1].team === 3);
    expect(a.lobby[1].team).toBe(3);

    // Everyone on one side can't start.
    a.net.setTeam(0, 1);
    a.net.setTeam(1, 1);
    a.net.setTeam(2, 1);
    await until(() => a.lobby.slice(0, 3).every((s) => s.team === 1));
    const room = server.rooms.get(a.net.code)!;
    a.net.start();
    await until(() => a.errors.length > 0);
    expect(a.errors[0]).toMatch(/same team/);
    expect(room.phase).toBe('lobby');
  });

  it('starts a team match that stays in sync', async () => {
    const a = client();
    a.create('Alice', DEFAULT_RULES, ['open', 'ai', 'ai', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed'], [1, 1, 2, 2, 0, 0, 0, 0, 0, 0]);
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[1]?.kind === 'human');
    a.net.start();
    await until(() => !!a.info && !!b.info);
    expect(b.info!.players.map((p) => p.team)).toEqual([1, 1, 2, 2]);
    expect(b.world!.players[0].team).toBe(b.world!.players[1].team);
    expect(b.world!.players[0].team).not.toBe(b.world!.players[2].team);
    const room = server.rooms.get(a.net.code)!;
    await runTicks(room, 300, a, b);
    expect(stateHash(a.world!)).toBe(room.serverHash);
    expect(stateHash(b.world!)).toBe(room.serverHash);
  });

  it('reports a server it cannot reach', async () => {
    const c = new Client('ws://localhost:1/ws');
    clients.push(c);
    c.create('Nobody');
    await until(() => c.errors.length > 0);
    expect(c.errors[0]).toMatch(/reach/);
  });

  it('rejects a bad rejoin token', async () => {
    const { a } = await startMatch();
    const c = client();
    c.net.rejoin(a.net.code, 'not-a-token');
    await until(() => c.errors.length > 0);
    expect(c.info).toBeNull();
  });

  it('refuses new joins once the match has started', async () => {
    const { a } = await startMatch();
    const c = client();
    c.net.join(a.net.code, 'Late');
    await until(() => c.errors.length > 0);
    expect(c.errors[0]).toMatch(/started/);
  });

  it('relays lobby chat to everyone, cleaned up', async () => {
    const a = client();
    a.create('Alice');
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[2]?.name === 'Bob');
    a.net.chat('  hi\u0001 there  ', false);
    a.net.chat('   ', false);
    // Alice has no team, so she can't talk to allies.
    a.net.chat('nobody hears this', true);
    b.net.chat('x'.repeat(300), false);
    await until(() => a.chat.length === 2 && b.chat.length === 2);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.chat).toEqual(['Alice: hi there', `Bob: ${'x'.repeat(MAX_CHAT)}`]);
    expect(b.net.chatLog.map((m) => [m.slot, m.player])).toEqual([
      [0, -1],
      [2, -1],
    ]);
  });

  it('limits how fast one seat can chat', async () => {
    const a = client();
    a.create('Alice');
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[2]?.name === 'Bob');
    for (let i = 0; i < 10; i++) a.net.chat(`spam ${i}`, false);
    await until(() => b.chat.length === 5);
    await new Promise((r) => setTimeout(r, 50));
    expect(b.chat).toEqual([0, 1, 2, 3, 4].map((i) => `Alice: spam ${i}`));
  });

  it('keeps allies chat within the team, also on rejoin, and out of the match log', async () => {
    const a = client();
    a.create('Alice', DEFAULT_RULES, ['open', 'open', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed'], [1, 1, 2, 0, 0, 0, 0, 0, 0, 0]);
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[1]?.kind === 'human');
    const c = client();
    c.net.join(a.net.code, 'Cleo');
    await until(() => a.lobby[2]?.kind === 'human');
    a.net.chat('hello all', false);
    await until(() => c.chat.length === 1);
    a.net.start();
    await until(() => !!a.info && !!b.info && !!c.info);
    const room = server.rooms.get(a.net.code)!;

    a.net.chat('rush red', true);
    c.net.chat('turtle up', true);
    b.net.chat('gl hf', false);
    await until(() => a.chat.length === 3 && b.chat.length === 3 && c.chat.length === 3);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.chat).toEqual(['Alice: hello all', '*Alice: rush red', 'Bob: gl hf']);
    expect(b.chat).toEqual(a.chat);
    expect(c.chat).toEqual(['Alice: hello all', '*Cleo: turtle up', 'Bob: gl hf']);
    expect(a.net.chatLog[1].player).toBe(0);

    // A rejoining seat gets the history it may see.
    const token = c.net.token;
    c.net.close();
    const c2 = client();
    c2.net.rejoin(a.net.code, token);
    await until(() => !!c2.info && c2.chat.length === 3);
    expect(c2.chat).toEqual(c.chat);

    // Chat never touches the simulation.
    await runTicks(room, 200, a, b);
    expect(room['log']).toEqual([]);
    expect(stateHash(a.world!)).toBe(room.serverHash);
  });
});

describe('spectators', () => {
  it('can watch from the lobby without taking a slot, and stay in sync', async () => {
    const a = client();
    a.create('Alice');
    await until(() => a.net.slot === 0);
    const w = client();
    w.net.watch(a.net.code, 'Wanda');
    await until(() => w.net.spectator && w.lobby.length > 0 && a.spectators.length === 1);
    expect(w.net.slot).toBe(-1);
    expect(a.spectators).toEqual(['Wanda']);
    expect(a.lobby.filter((s) => s.kind === 'human').length).toBe(1);
    // Watchers can't run the lobby.
    w.net.start();
    await new Promise((r) => setTimeout(r, 50));
    const room = server.rooms.get(a.net.code)!;
    expect(room.phase).toBe('lobby');

    a.net.start();
    await until(() => !!a.info && !!w.info);
    expect(w.info!.you).toBe(-1);
    expect(w.info!.players.length).toBe(2);
    await runTicks(room, 300, a, w);
    expect(stateHash(w.world!)).toBe(room.serverHash);
  });

  it('can join mid-match, catch up, and never command anyone', async () => {
    const { a, b, room } = await startMatch();
    await runTicks(room, 150, a, b);
    const w = client();
    w.net.watch(a.net.code, 'Wanda');
    await until(() => !!w.info);
    expect(w.info!.you).toBe(-1);
    w.catchUp();
    expect(stateHash(w.world!)).toBe(stateHash(a.world!));

    const alices = [...w.world!.entities.values()].filter((e) => e.owner === 0 && e.kind === 'unit');
    w.net.send(-1, { t: 'move', ids: alices.map((e) => e.id), x: 30, y: 30 });
    w.net.send(-1, { t: 'place', item: 'power', x: 1, y: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect(room['pending']).toEqual([]);
    await runTicks(room, 100, a, b, w);
    expect(stateHash(w.world!)).toBe(room.serverHash);

    // Rejoining with the token gets the spectator seat back.
    const token = w.net.token;
    w.net.close();
    const w2 = client();
    w2.net.rejoin(a.net.code, token);
    await until(() => !!w2.info);
    expect(w2.net.spectator).toBe(true);
    expect(w2.info!.you).toBe(-1);
  });

  it('lets the host spectate a match between others', async () => {
    const a = client();
    a.create('Alice', DEFAULT_RULES, ['ai', ...Array<SlotSetting>(8).fill('closed')]);
    await until(() => a.net.slot === 0);
    a.net.setSpectate(true);
    await until(() => a.lobby[0]?.spectator === true && a.net.spectator);
    // Only one player left.
    a.net.start();
    await until(() => a.errors.length > 0);
    expect(a.errors[0]).toMatch(/two players/);

    a.net.setSlot(2, 'ai');
    await until(() => a.lobby[2]?.kind === 'ai');
    a.net.start();
    await until(() => !!a.info);
    expect(a.info!.you).toBe(-1);
    expect(a.info!.players.map((p) => p.ai)).toEqual([true, true]);
    const room = server.rooms.get(a.net.code)!;
    // The host's commands go nowhere.
    a.net.send(-1, { t: 'place', item: 'power', x: 1, y: 1 });
    await runTicks(room, 200, a);
    expect(room['log'].every(([, cmds]) => cmds.every((c) => c.player >= 0 && c.player < 2))).toBe(true);
    expect(stateHash(a.world!)).toBe(room.serverHash);
  });

  it('keeps spectator chat among spectators during the match, and shows them everything', async () => {
    const a = client();
    a.create('Alice', DEFAULT_RULES, ['open', ...Array<SlotSetting>(8).fill('closed')], [1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    await until(() => a.net.slot === 0);
    const b = client();
    b.net.join(a.net.code, 'Bob');
    await until(() => a.lobby[1]?.kind === 'human');
    const w = client();
    w.net.watch(a.net.code, 'Wanda');
    await until(() => !!w.net.token);
    // In the lobby spectators talk to everyone.
    w.net.chat('hi all', false);
    await until(() => a.chat.length === 1 && b.chat.length === 1);
    // Bob is on a team with nobody but Alice; give him another side to start.
    a.net.setTeam(1, 2);
    await until(() => a.lobby[1]?.team === 2);
    a.net.start();
    await until(() => !!a.info && !!w.info);

    w.net.chat('alice is winning', false);
    // Spectators have no allies.
    w.net.chat('nope', true);
    a.net.chat('team plan', true);
    a.net.chat('gl', false);
    await until(() => w.chat.length === 4 && a.chat.length === 3);
    await new Promise((r) => setTimeout(r, 50));
    expect(w.chat).toEqual(['Wanda: hi all', '~Wanda: alice is winning', '*Alice: team plan', 'Alice: gl']);
    expect(a.chat).toEqual(['Wanda: hi all', '*Alice: team plan', 'Alice: gl']);
    expect(b.chat).toEqual(['Wanda: hi all', 'Alice: gl']);
    expect(w.net.chatLog[1].slot).toBe(-1);

    // A rejoining player still doesn't get spectator lines.
    const token = b.net.token;
    b.net.close();
    const b2 = client();
    b2.net.rejoin(a.net.code, token);
    await until(() => !!b2.info && b2.chat.length === 2);
    expect(b2.chat).toEqual(b.chat);
  });
});

describe('lobby: ready check, handicap and map', () => {
  /** Host Alice, joined Bob (not auto-ready), slot 2 AI. */
  async function lobbyOf() {
    const a = client();
    a.create('Alice', DEFAULT_RULES, ['open', 'ai', ...Array<SlotSetting>(7).fill('closed')]);
    await until(() => a.net.slot === 0 && a.lobby[2]?.kind === 'ai');
    const b = client();
    b.autoReady = false;
    b.net.join(a.net.code, 'Bob');
    await until(() => b.net.slot === 1 && a.lobby[1]?.kind === 'human');
    return { a, b };
  }

  it('only starts once every other player is ready, and un-readies them when the rules change', async () => {
    const { a, b } = await lobbyOf();
    expect(a.lobby[1].ready).toBe(false);
    a.net.start();
    await until(() => a.errors.length > 0);
    expect(a.errors[0]).toMatch(/Waiting for Bob/);
    expect(server.rooms.get(a.net.code)!.phase).toBe('lobby');

    b.net.setReady(true);
    await until(() => a.lobby[1].ready);
    // The host is never asked, and AIs always count as ready.
    expect(a.lobby[0].ready).toBe(true);
    expect(a.lobby[2].ready).toBe(true);

    // New rules need agreeing to again.
    a.net.setRules({ ...DEFAULT_RULES, credits: 5000 });
    await until(() => !a.lobby[1].ready);
    a.net.setRules({ ...DEFAULT_RULES, credits: 5000 });
    b.net.setReady(true);
    await until(() => a.lobby[1].ready);
    a.net.start();
    await until(() => !!a.info && !!b.info);
  });

  it('drops the ready flag when a player leaves, and nobody else can set it for them', async () => {
    const { a, b } = await lobbyOf();
    a.net.setReady(true);
    b.net.setReady(true);
    await until(() => a.lobby[1].ready);
    const token = b.net.token;
    b.net.close();
    await until(() => !a.lobby[1].connected);
    expect(a.lobby[1].ready).toBe(false);
    const b2 = client();
    b2.autoReady = false;
    b2.net.rejoin(a.net.code, token);
    await until(() => b2.net.slot === 1);
    expect(a.lobby[1].ready).toBe(false);
  });

  it('lets only the host set handicaps, which carry into the match', async () => {
    const { a, b } = await lobbyOf();
    b.net.setHandicap(1, 140);
    a.net.setHandicap(1, 60);
    a.net.setHandicap(0, 140);
    a.net.setHandicap(2, 99 as number);
    await until(() => a.lobby[1].handicap === 60 && a.lobby[0].handicap === 140);
    expect(a.lobby[2].handicap).toBe(100);
    b.net.setReady(true);
    await until(() => a.lobby[1].ready);
    a.net.start();
    await until(() => !!a.info && !!b.info);
    expect(b.info!.players.map((p) => p.handicap)).toEqual([140, 60, 100]);
    expect(b.world!.players.map((p) => p.credits)).toEqual([DEFAULT_RULES.credits * 1.4, DEFAULT_RULES.credits * 0.6, DEFAULT_RULES.credits]);
    const room = server.rooms.get(a.net.code)!;
    await runTicks(room, 200, a, b);
    expect(stateHash(b.world!)).toBe(room.serverHash);
  });

  it('plays a fixed map seed from the rules, and a random one when the seed is 0', async () => {
    const fixed = { ...DEFAULT_RULES, seed: 4711, symmetry: 'mirror' as const, harvesters: 'smart' as const, power: 'off' as const };
    const a = client();
    a.create('Alice', fixed, ['ai', ...Array<SlotSetting>(8).fill('closed')]);
    await until(() => a.net.slot === 0);
    a.net.start();
    await until(() => !!a.info);
    expect(a.info!.seed).toBe(4711);
    expect(a.info!.rules).toEqual(fixed);
    const room = server.rooms.get(a.net.code)!;
    await runTicks(room, 300, a);
    expect(stateHash(a.world!)).toBe(room.serverHash);

    const r = client();
    r.create('Rob', DEFAULT_RULES, ['ai', ...Array<SlotSetting>(8).fill('closed')]);
    await until(() => r.net.slot === 0);
    r.net.start();
    await until(() => !!r.info);
    expect(r.info!.seed).not.toBe(0);
  });

  it('shares credits between allies through the server', async () => {
    const { a, b } = await lobbyOf();
    a.net.setTeam(0, 1);
    a.net.setTeam(1, 1);
    a.net.setTeam(2, 2);
    await until(() => a.lobby[1].team === 1 && a.lobby[2].team === 2);
    b.net.setReady(true);
    await until(() => a.lobby[1].ready);
    a.net.start();
    await until(() => !!a.info && !!b.info);
    const room = server.rooms.get(a.net.code)!;
    a.net.send(0, { t: 'giveCredits', to: 1, amount: 700 });
    a.net.send(0, { t: 'giveCredits', to: 2, amount: 700 });
    await new Promise((r) => setTimeout(r, 50));
    await runTicks(room, 5, a, b);
    expect(b.world!.players[1].credits).toBe(DEFAULT_RULES.credits + 700);
    // Only the ally's $700 left the host's account; the enemy AI's gift was refused.
    expect(b.world!.players[0].credits).toBe(DEFAULT_RULES.credits - 700);
    expect(stateHash(a.world!)).toBe(room.serverHash);
    expect(stateHash(b.world!)).toBe(room.serverHash);
  });
});
