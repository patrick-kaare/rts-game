import { NetTransport, type StartInfo } from '../net/net';
import { TEAM_OPTIONS, sideCount, type MatchPlayer, type SlotInfo, type SlotSetting } from '../net/protocol';
import { TEAM } from '../render/palette';
import { MAP_SIDES, MAX_PLAYERS, generateMap, mapSideFor, resolveSymmetry, type GeneratedMap } from '../sim/map';
import { MAP_PRESETS, applyPreset, presetOf } from '../sim/presets';
import { Terrain } from '../sim/types';
import {
  CREDIT_OPTIONS,
  DEFAULT_RULES,
  DIFFICULTY_OPTIONS,
  FOG_OPTIONS,
  HANDICAP_OPTIONS,
  HARVESTER_OPTIONS,
  MAP_SIZE_OPTIONS,
  MAX_SEED,
  SYMMETRY_OPTIONS,
  CONSTRUCTION_OPTIONS,
  ORE_OPTIONS,
  POWER_OPTIONS,
  START_UNITS_OPTIONS,
  TERRAIN_OPTIONS,
  cleanRules,
  isValidRules,
  type Difficulty,
  type GameRules,
  type MapSizeRule,
  hasGems,
} from '../sim/rules';
import { ChatBox, chatColor } from './chat';

export interface LobbyHooks {
  /** `spectator`: the host watches; every player is an AI. */
  playLocal(seed: number, players: MatchPlayer[], rules: GameRules, spectator: boolean): void;
  playOnline(net: NetTransport, info: StartInfo): void;
}

const NAME_KEY = 'rts-name';
const RULES_KEY = 'rts-rules';
const tokenKey = (code: string) => `rts-token-${code}`;

/** Web storage can throw (private mode, blocked storage); none of this is essential. */
function storage(kind: 'local' | 'session') {
  const get = () => (kind === 'local' ? localStorage : sessionStorage);
  return {
    get(key: string): string | null {
      try {
        return get().getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string) {
      try {
        get().setItem(key, value);
      } catch {
        /* ignore */
      }
    },
    remove(key: string) {
      try {
        get().removeItem(key);
      } catch {
        /* ignore */
      }
    },
  };
}

const store = storage('local');
const session = storage('session');

function loadRules(): GameRules {
  try {
    const stored: unknown = JSON.parse(store.get(RULES_KEY) ?? 'null');
    // Rules saved before a setting existed get its default.
    const r: unknown = stored && typeof stored === 'object' ? { ...DEFAULT_RULES, ...stored } : stored;
    if (isValidRules(r)) return cleanRules(r);
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_RULES };
}

const FOG_TEXT = { full: 'Fog of war', explored: 'Map revealed', off: 'No fog' };
const START_UNITS_TEXT = { none: 'Construction yard only', squad: '2 riflemen', army: '4 riflemen, 2 tanks' };
const TERRAIN_TEXT = { rich: 'Rivers, roads and forests', classic: 'Classic' };
const POWER_TEXT = { full: 'Full effects', basic: 'Slower builds only', off: 'No effects' };
const HARVESTER_TEXT = { basic: 'Basic: mine and unload', smart: 'Smart: retreat from enemies' };
const SYMMETRY_TEXT = { auto: 'Auto', point: 'Rotated 180°', mirror: 'Mirrored', free: 'None' };
const CONSTRUCTION_TEXT = { safe: 'Indestructible', vulnerable: 'Can be attacked' };
const ORE_TEXT = { both: 'Regrows, gem fields', regrow: 'Regrows', gems: 'Gem fields', finite: 'Finite' };
const MAP_SIZE_TEXT = { auto: 'Auto', small: 'Small', medium: 'Medium', large: 'Large', huge: 'Huge' };
const SLOT_TEXT = { open: 'Open', ai: 'AI', closed: 'Closed' };
const DIFFICULTY_TEXT = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };

/** Slots of a new offline game: you against one AI. */
function localSlots(name: string): SlotInfo[] {
  return Array.from({ length: MAX_PLAYERS }, (_, i) => ({
    kind: i === 0 ? 'human' : i === 1 ? 'ai' : 'closed',
    name: i === 0 ? name || 'You' : '',
    connected: true,
    team: 0,
    difficulty: 'normal',
    spectator: false,
    handicap: 100,
    ready: true,
  }));
}

/**
 * Rejoin tokens live in sessionStorage (so two tabs in one browser keep
 * separate seats) and in localStorage (so closing the tab and opening the
 * link again still finds the seat).
 */
const tokens = {
  get: (code: string) => session.get(tokenKey(code)) ?? store.get(tokenKey(code)),
  set(code: string, token: string) {
    session.set(tokenKey(code), token);
    store.set(tokenKey(code), token);
  },
  remove(code: string) {
    session.remove(tokenKey(code));
    store.remove(tokenKey(code));
  },
};

function serverUrl(): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

function setRoomInUrl(code: string | null) {
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  history.replaceState(null, '', url);
}

declare const __COMMIT__: string;

/**
 * Start menu and game lobby. A new game starts out in the browser; setting a
 * slot to Open moves the lobby to the game server so others can join. Games
 * with only AI opponents never need the server.
 */
export class Lobby {
  readonly el = document.createElement('div');
  private net: NetTransport | null = null;
  private slots: SlotInfo[] = [];
  /** Online: names of people watching with Watch. */
  private spectators: string[] = [];
  private rules: GameRules = loadRules();
  /** The offline lobby while it is moving to the server, restored if that fails. */
  private pendingLocal: SlotInfo[] | null = null;
  private boxEl: HTMLDivElement | null = null;
  /** Which screen the box shows, to animate only when it changes. */
  private screen = '';
  /** Online lobbies only. Lives outside the box, so re-rendering the box keeps the draft and focus. */
  private chat = new ChatBox('lobby', chatColor);

  constructor(private hooks: LobbyHooks) {
    this.el.id = 'lobby';
    this.el.append(this.chat.el, h('div', `BUILD ${__COMMIT__}`, 'build-hash'));
  }

  /** Show the menu, or go straight back into a game this browser has a seat in. */
  open() {
    this.el.hidden = false;
    const code = new URL(location.href).searchParams.get('room')?.toUpperCase() ?? '';
    const token = code ? tokens.get(code) : null;
    if (code && token) {
      this.renderMessage(`Rejoining game ${code}…`);
      this.connect().rejoin(code, token);
    } else this.renderMenu(code);
  }

  hide() {
    this.el.hidden = true;
  }

  /** After an online game, or when backing out of a lobby: forget the seat and show the menu. */
  leave() {
    if (this.net?.code) tokens.remove(this.net.code);
    this.net?.close();
    this.net = null;
    this.pendingLocal = null;
    this.chat.clear();
    setRoomInUrl(null);
    this.el.hidden = false;
    this.renderMenu('');
  }

  /** After an offline game: back to its lobby, same slots and rules. */
  backToRoom() {
    this.el.hidden = false;
    // Started straight from ?seed=, without a lobby.
    if (!this.slots.length) this.slots = localSlots(store.get(NAME_KEY) ?? '');
    this.renderRoom();
  }

  private get online(): boolean {
    return this.net !== null && this.pendingLocal === null;
  }

  private connect(): NetTransport {
    this.net?.close();
    const net = new NetTransport(serverUrl());
    this.net = net;
    this.chat.clear();
    this.chat.onSend = (text, allies) => net.chat(text, allies);
    net.onChat = (msg) => (msg ? this.chat.add(msg) : this.chat.setMessages(net.chatLog));
    net.onJoined = (code, _slot, token) => {
      this.pendingLocal = null;
      tokens.set(code, token);
      setRoomInUrl(code);
    };
    net.onLobby = (slots, rules, spectators) => {
      this.slots = slots;
      this.spectators = spectators;
      const mine = slots[net.slot];
      this.chat.canAllies = !!mine && !mine.spectator && mine.team > 0;
      this.rules = rules;
      this.renderRoom();
    };
    net.onStart = (info) => {
      net.onChat = undefined;
      this.hide();
      this.hooks.playOnline(net, info);
    };
    net.onError = (msg) => {
      // Our seat is gone (or never existed): drop the stale token and start over.
      if (net.code) tokens.remove(net.code);
      const code = net.code;
      net.close();
      this.net = null;
      setRoomInUrl(null);
      const local = this.pendingLocal;
      this.pendingLocal = null;
      if (local) {
        // Couldn't move online: stay in the offline lobby.
        this.slots = local;
        this.renderRoom(msg);
      } else this.renderMenu(code, msg);
    };
    net.onConnection = (lost) => {
      if (lost && !this.el.hidden) this.renderMessage('Connection lost — reconnecting…');
    };
    return net;
  }

  private renderMenu(code: string, error = '') {
    const box = this.box('menu');
    this.chat.show(false);
    const name = input('Your name', store.get(NAME_KEY) ?? '');
    name.maxLength = 20;
    name.addEventListener('change', () => store.set(NAME_KEY, name.value.trim()));
    name.addEventListener('input', () => name.classList.remove('invalid'));
    /** False, with the field flagged and focused, while the name is empty. */
    const named = () => {
      if (name.value.trim()) return true;
      name.classList.add('invalid');
      name.focus();
      return false;
    };

    const create = button('New game', () => {
      if (!named()) return;
      store.set(NAME_KEY, name.value.trim());
      this.net = null;
      this.slots = localSlots(name.value.trim());
      this.renderRoom();
    });

    const codeIn = input('Code', code);
    codeIn.maxLength = 4;
    codeIn.className = 'code-input';
    codeIn.addEventListener('input', () => (codeIn.value = codeIn.value.toUpperCase()));
    const enter = (mode: 'join' | 'watch') => {
      const c = codeIn.value.trim().toUpperCase();
      if (!named()) return;
      if (!c) return codeIn.focus();
      store.set(NAME_KEY, name.value.trim());
      this.renderMessage(`${mode === 'join' ? 'Joining' : 'Watching'} ${c}…`);
      const net = this.connect();
      if (mode === 'join') net.join(c, name.value.trim());
      else net.watch(c, name.value.trim());
    };
    const join = button('Join', () => enter('join'));
    const watch = button('Watch', () => enter('watch'), 'secondary');
    watch.title = 'Watch as a spectator, also once the game has started';

    if (code) {
      // Came with a game code (an invite link): name and Join are one step, and there is no new game to start.
      name.addEventListener('keydown', (ev) => ev.key === 'Enter' && join.click());
      const other = button('Start a new game instead', () => {
        setRoomInUrl(null);
        this.renderMenu('');
      }, 'secondary small');
      box.append(h('h1', 'Shape RTS'), h('h2', `Join game ${code}`), row(label('Name'), name), row(join, watch), row(other));
      if (error) box.append(p(error, 'error'));
      name.focus();
      return;
    }
    codeIn.addEventListener('keydown', (ev) => ev.key === 'Enter' && join.click());

    box.append(h('h1', 'Shape RTS'), row(label('Name'), name), row(create), h('h2', 'Join a game'), row(codeIn, join, watch));
    if (error) box.append(p(error, 'error'));
  }

  private renderMessage(text: string) {
    const box = this.box('message');
    this.chat.show(false);
    box.append(h('h1', 'Shape RTS'), p(text));
    box.append(row(button('Cancel', () => (this.pendingLocal ? this.stayLocal() : this.leave()), 'secondary')));
  }

  /** The lobby of a new game, offline or on the server. */
  private renderRoom(error = '') {
    const net = this.online ? this.net : null;
    // -1 for someone who joined with Watch.
    const you = net ? net.slot : 0;
    const isHost = you === 0;
    const box = this.box('room');
    if (net) {
      const link = new URL(location.href);
      link.search = `?room=${net.code}`;
      const copy = button('Copy invite link', () => {
        navigator.clipboard?.writeText(link.href).then(
          () => (copy.textContent = 'Copied!'),
          () => (copy.textContent = link.href),
        );
      }, 'secondary');
      box.append(h('h1', 'Game lobby'), row(label('Code'), h('span', net.code, 'room-code'), copy));
    } else box.append(h('h1', 'New game'));

    const list = document.createElement('div');
    list.className = 'slots';
    this.slots.forEach((s, i) => {
      const r = document.createElement('div');
      r.className = `slot ${s.kind}`;
      const swatch = document.createElement('i');
      swatch.style.background = TEAM[i].css;
      r.append(swatch);
      if (s.kind === 'human') {
        const me = i === you ? ' (you)' : '';
        const host = net && i === 0 ? ' · host' : '';
        const watching = s.spectator ? ' · spectating' : '';
        r.append(h('span', `${s.name}${me}${host}${watching}${s.connected ? '' : ' · away'}`));
        if (net && isHost && i !== 0) r.append(button('Remove', () => this.setSlot(i, 'open'), 'secondary small'));
        if (isHost && i === 0) {
          const toggle = button(s.spectator ? 'Play' : 'Spectate', () => this.setSpectate(!s.spectator), 'secondary small');
          toggle.title = s.spectator ? 'Take part in the match' : 'Watch the match instead of playing';
          r.append(toggle);
        }
      } else if (isHost) {
        const sel = document.createElement('select');
        for (const v of ['open', 'ai', 'closed'] as const) {
          sel.append(new Option(!net && v === 'open' ? 'Open (invite online)' : SLOT_TEXT[v], v, false, s.kind === v));
        }
        sel.addEventListener('change', () => this.setSlot(i, sel.value as SlotSetting));
        r.append(sel);
      } else {
        r.append(h('span', SLOT_TEXT[s.kind]));
      }
      if (s.kind === 'ai') r.append(this.difficultyPicker(i, s.difficulty, isHost));
      if ((s.kind === 'human' && !s.spectator) || s.kind === 'ai') {
        r.append(this.handicapPicker(i, s.handicap, isHost));
        r.append(this.teamPicker(i, s.team, isHost || i === you));
      }
      // Ready check: online humans other than the host agree to the rules before the host can start.
      if (net && s.kind === 'human' && !s.spectator && i !== 0) r.append(this.readyControl(i === you, s.ready));
      list.append(r);
    });
    // Rules on the left, slots on the right; stacks on narrow screens.
    const rulesCol = document.createElement('div');
    rulesCol.className = 'room-col rules-col';
    rulesCol.append(h('h2', 'Rules'), this.rulesPanel(isHost));
    const slotsCol = document.createElement('div');
    slotsCol.className = 'room-col slots-col';
    slotsCol.append(h('h2', 'Players'), list);
    if (this.online && this.spectators.length) slotsCol.append(p(`Spectators: ${this.spectators.join(', ')}`, 'hint'));
    const cols = document.createElement('div');
    cols.className = 'room-cols';
    cols.append(rulesCol, slotsCol);
    box.classList.add('wide');
    box.append(cols);
    // Only online, next to the box. Left alone if already shown, so the input keeps its focus.
    this.chat.show(!!net);

    const taken = this.slots.filter((s) => (s.kind === 'human' && !s.spectator) || s.kind === 'ai');
    const oneSide = taken.length >= 2 && sideCount(taken.map((s) => s.team)) < 2;
    const waiting = net ? this.slots.filter((s, i) => i !== 0 && s.kind === 'human' && !s.spectator && !s.ready).map((s) => s.name) : [];
    const actions = row();
    if (isHost) {
      const start = button(`Start (${taken.length} players)`, () => this.start());
      start.disabled = taken.length < 2 || oneSide || waiting.length > 0;
      actions.append(start);
      const teams = button('Auto teams', () => this.autoTeams(), 'secondary');
      teams.title = 'Split everyone into two teams, or clear the teams if there are any';
      actions.append(teams);
    } else actions.append(p(you < 0 ? 'Watching — waiting for the host to start…' : 'Waiting for the host to start…'));
    actions.append(button('Leave', () => this.leave(), 'secondary'));
    box.append(actions);
    if (oneSide) box.append(p('Everyone is on the same team. Put someone on another team to start.', 'error'));
    if (isHost && waiting.length) box.append(p(`Waiting for ${waiting.join(', ')} to be ready.`, 'hint'));
    if (error) box.append(p(error, 'error'));
    box.append(
      p(
        net
          ? 'Open slots that nobody has joined are left out when the game starts.'
          : 'Set a slot to Open to invite people: the game moves to the server and you get a code to share.',
        'hint',
      ),
    );
  }

  /** Team of a taken slot: "–" for no team (free-for-all), or Team 1–5. */
  private teamPicker(i: number, team: number, editable: boolean): HTMLElement {
    const text = (t: number) => (t ? `Team ${t}` : 'No team');
    if (!editable) return h('span', text(team), 'team');
    const sel = document.createElement('select');
    sel.className = 'team';
    for (const t of TEAM_OPTIONS) sel.append(new Option(text(t), String(t), false, t === team));
    sel.addEventListener('change', () => this.setTeam(i, Number(sel.value)));
    return sel;
  }

  private setTeam(i: number, team: number) {
    if (this.online) return this.net!.setTeam(i, team);
    this.slots[i] = { ...this.slots[i], team };
    this.renderRoom();
  }

  /** Percent more or less starting credits, build speed and income; only the host changes it. */
  private handicapPicker(i: number, handicap: number, editable: boolean): HTMLElement {
    const text = (v: number) => (v === 100 ? 'Even' : `${v > 100 ? '+' : '−'}${Math.abs(v - 100)}%`);
    if (!editable) return h('span', handicap === 100 ? '' : text(handicap), 'handicap');
    const sel = document.createElement('select');
    sel.className = 'handicap';
    sel.title = 'Handicap: scales starting credits, build speed and income';
    for (const v of HANDICAP_OPTIONS) sel.append(new Option(text(v), String(v), false, v === handicap));
    sel.addEventListener('change', () => this.setHandicap(i, Number(sel.value)));
    return sel;
  }

  private setHandicap(i: number, handicap: number) {
    if (this.online) return this.net!.setHandicap(i, handicap);
    this.slots[i] = { ...this.slots[i], handicap };
    this.renderRoom();
  }

  /** Your own button to say you agree to the rules; everyone else's status as a badge. */
  private readyControl(mine: boolean, ready: boolean): HTMLElement {
    if (!mine) return h('span', ready ? '✓ Ready' : 'Not ready', `ready-badge${ready ? ' on' : ''}`);
    const b = button(ready ? '✓ Ready' : 'Ready', () => this.net?.setReady(!ready), ready ? 'small ready on' : 'small ready');
    b.title = ready ? 'Click to take it back' : 'Tell the host you agree to the rules';
    return b;
  }

  /** Host: split the players into two teams, in slot order, or clear all teams if some are set. */
  private autoTeams() {
    const taken = this.slots.map((s, i) => [s, i] as const).filter(([s]) => (s.kind === 'human' && !s.spectator) || s.kind === 'ai');
    const clear = taken.some(([s]) => s.team > 0);
    taken.forEach(([, i], k) => this.setTeam(i, clear ? 0 : (k % 2) + 1));
  }

  private difficultyPicker(i: number, difficulty: Difficulty, editable: boolean): HTMLElement {
    if (!editable) return h('span', DIFFICULTY_TEXT[difficulty], 'difficulty');
    const sel = document.createElement('select');
    sel.className = 'difficulty';
    for (const d of DIFFICULTY_OPTIONS) sel.append(new Option(DIFFICULTY_TEXT[d], d, false, d === difficulty));
    sel.addEventListener('change', () => this.setDifficulty(i, sel.value as Difficulty));
    return sel;
  }

  private setDifficulty(i: number, difficulty: Difficulty) {
    if (this.online) return this.net!.setDifficulty(i, difficulty);
    this.slots[i] = { ...this.slots[i], difficulty };
    this.renderRoom();
  }

  private rulesPanel(editable: boolean): HTMLElement {
    const rules = this.rules;
    // Map sizes too small for the players that might take part are bumped up by the sim.
    const players = this.slots.filter((s) => s.kind !== 'closed').length;
    const sizeText = (v: MapSizeRule) => {
      const side = mapSideFor(v, players);
      return `${MAP_SIZE_TEXT[v]} (${side}×${side})`;
    };
    const fields: [string, string[], string, (v: string) => string, (v: string) => void, (v: string) => boolean][] = [
      ['Credits', CREDIT_OPTIONS.map(String), String(rules.credits), (v) => Number(v).toLocaleString('en-US'), (v) => (rules.credits = Number(v)), () => false],
      ['Fog', FOG_OPTIONS, rules.fog, (v) => FOG_TEXT[v as GameRules['fog']], (v) => (rules.fog = v as GameRules['fog']), () => false],
      [
        'Map',
        MAP_SIZE_OPTIONS,
        rules.mapSize,
        (v) => sizeText(v as MapSizeRule),
        (v) => (rules.mapSize = v as MapSizeRule),
        (v) => v !== 'auto' && mapSideFor(v as MapSizeRule, players) !== MAP_SIDES[v as Exclude<MapSizeRule, 'auto'>],
      ],
      ['Terrain', TERRAIN_OPTIONS, rules.terrain, (v) => TERRAIN_TEXT[v as GameRules['terrain']], (v) => (rules.terrain = v as GameRules['terrain']), () => false],
      ['Ore', ORE_OPTIONS, rules.ore, (v) => ORE_TEXT[v as GameRules['ore']], (v) => (rules.ore = v as GameRules['ore']), () => false],
      ['Units', START_UNITS_OPTIONS, rules.startUnits, (v) => START_UNITS_TEXT[v as GameRules['startUnits']], (v) => (rules.startUnits = v as GameRules['startUnits']), () => false],
      ['Building', CONSTRUCTION_OPTIONS, rules.construction, (v) => CONSTRUCTION_TEXT[v as GameRules['construction']], (v) => (rules.construction = v as GameRules['construction']), () => false],
      ['Low power', POWER_OPTIONS, rules.power, (v) => POWER_TEXT[v as GameRules['power']], (v) => (rules.power = v as GameRules['power']), () => false],
      ['Harvesters', HARVESTER_OPTIONS, rules.harvesters, (v) => HARVESTER_TEXT[v as GameRules['harvesters']], (v) => (rules.harvesters = v as GameRules['harvesters']), () => false],
    ];
    const grid = document.createElement('div');
    grid.className = 'rules';
    this.mapFields(grid, editable, players);
    for (const [name, options, current, text, set, disabled] of fields) {
      grid.append(label(name));
      if (!editable) {
        grid.append(h('span', text(current)));
        continue;
      }
      const sel = document.createElement('select');
      for (const v of options) {
        const opt = new Option(text(v), v, false, v === current);
        opt.disabled = disabled(v) && v !== current;
        sel.append(opt);
      }
      sel.addEventListener('change', () => {
        set(sel.value);
        this.changeRules();
      });
      grid.append(sel);
    }
    return grid;
  }

  /** The map picker: a preset, the seed (empty = a new random map every match), symmetry, and a preview of the result. */
  private mapFields(grid: HTMLElement, editable: boolean, players: number) {
    const rules = this.rules;
    const preset = presetOf(rules);
    const current = preset ? preset.id : rules.seed ? 'custom' : 'random';
    grid.append(label('Map preset'));
    if (!editable) grid.append(h('span', preset ? preset.name : rules.seed ? 'Custom' : 'Random'));
    else {
      const sel = document.createElement('select');
      sel.append(new Option('Random (new every match)', 'random', false, current === 'random'));
      for (const m of MAP_PRESETS) {
        const o = new Option(m.name, m.id, false, current === m.id);
        o.title = m.text;
        sel.append(o);
      }
      if (current === 'custom') sel.append(new Option('Custom', 'custom', true, true));
      sel.addEventListener('change', () => {
        if (sel.value === 'random') rules.seed = 0;
        else {
          const m = MAP_PRESETS.find((x) => x.id === sel.value);
          if (m) applyPreset(rules, m);
        }
        this.changeRules();
      });
      grid.append(sel);
    }

    grid.append(label('Seed'));
    if (!editable) grid.append(h('span', rules.seed ? String(rules.seed) : 'Random'));
    else {
      const seed = input('Random', rules.seed ? String(rules.seed) : '');
      seed.inputMode = 'numeric';
      seed.maxLength = String(MAX_SEED).length;
      seed.className = 'seed-input';
      seed.title = 'Leave empty for a new random map every match. The same seed and settings always give the same map.';
      seed.addEventListener('input', () => (seed.value = seed.value.replace(/\D/g, '')));
      seed.addEventListener('change', () => {
        rules.seed = Math.min(MAX_SEED, Number(seed.value) || 0);
        this.changeRules();
      });
      const roll = button('Roll', () => {
        rules.seed = 1 + Math.floor(Math.random() * MAX_SEED);
        this.changeRules();
      }, 'secondary small');
      roll.title = 'Pick a random seed, so you can see the map before the match';
      const wrap = document.createElement('div');
      wrap.className = 'seed-row';
      wrap.append(seed, roll);
      grid.append(wrap);
    }

    const resolved = resolveSymmetry(rules.symmetry, players);
    grid.append(label('Symmetry'));
    const symText = (v: GameRules['symmetry']) => {
      const t = SYMMETRY_TEXT[v];
      if (v === 'auto') return `${t} (${SYMMETRY_TEXT[resolveSymmetry('auto', players)].toLowerCase()})`;
      return (v === 'point' || v === 'mirror') && players % 2 !== 0 ? `${t} (needs an even number of players)` : t;
    };
    if (!editable) grid.append(h('span', symText(rules.symmetry)));
    else {
      const sel = document.createElement('select');
      for (const v of SYMMETRY_OPTIONS) sel.append(new Option(symText(v), v, false, v === rules.symmetry));
      sel.addEventListener('change', () => {
        rules.symmetry = sel.value as GameRules['symmetry'];
        this.changeRules();
      });
      grid.append(sel);
    }

    const note = resolved === 'free' ? 'Not symmetric: starts and terrain are not mirrored.' : resolved === 'point' ? 'Fair: every base has an identical twin on the opposite side.' : 'Fair: every base has an identical twin across the middle.';
    const preview = this.mapPreview(players);
    preview.classList.add('map-preview');
    const wrap = document.createElement('div');
    wrap.className = 'map-preview-wrap';
    wrap.append(preview, h('small', rules.seed ? note : 'Pick a preset or roll a seed to see the map. Random maps are made when the match starts.', 'hint'));
    grid.append(wrap);
  }

  private previewCache: { key: string; map: GeneratedMap } | null = null;

  /** A small picture of the map the current rules make for this many players; a placeholder for random maps. */
  private mapPreview(players: number): HTMLCanvasElement {
    const rules = this.rules;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const g = canvas.getContext('2d');
    if (!g) return canvas;
    g.fillStyle = '#0b0f14';
    g.fillRect(0, 0, 160, 160);
    if (!rules.seed) {
      g.fillStyle = '#5b6573';
      g.font = '14px sans-serif';
      g.textAlign = 'center';
      g.fillText('Random map', 80, 84);
      return canvas;
    }
    const count = Math.min(MAX_PLAYERS, Math.max(2, players));
    const key = `${rules.seed}|${count}|${rules.mapSize}|${rules.terrain}|${rules.symmetry}|${hasGems(rules)}`;
    if (this.previewCache?.key !== key) {
      this.previewCache = { key, map: generateMap(rules.seed, count, rules.mapSize, rules.terrain, hasGems(rules), rules.symmetry) };
    }
    const { w, terrain, ore, gems, starts } = this.previewCache.map;
    const scale = 160 / w;
    const colors: Record<number, string> = {
      [Terrain.Grass]: '#2f4a2c',
      [Terrain.Rock]: '#6b6e73',
      [Terrain.Water]: '#245a86',
      [Terrain.Forest]: '#1d4d22',
      [Terrain.Road]: '#85734f',
      [Terrain.Bridge]: '#7a5a36',
    };
    const img = g.createImageData(160, 160);
    const rgb = (css: string) => [parseInt(css.slice(1, 3), 16), parseInt(css.slice(3, 5), 16), parseInt(css.slice(5, 7), 16)];
    for (let y = 0; y < 160; y++) {
      for (let x = 0; x < 160; x++) {
        const i = Math.floor(y / scale) * w + Math.floor(x / scale);
        const c = rgb(gems[i] ? '#6fd0ff' : ore[i] ? '#e0a82e' : colors[terrain[i]] ?? '#2f4a2c');
        const o = (y * 160 + x) * 4;
        img.data.set([c[0], c[1], c[2], 255], o);
      }
    }
    g.putImageData(img, 0, 0);
    starts.forEach((s, i) => {
      g.fillStyle = TEAM[i].css;
      g.strokeStyle = '#000';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc((s.x + 1.5) * scale, (s.y + 1.5) * scale, 5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    });
    return canvas;
  }

  private changeRules() {
    store.set(RULES_KEY, JSON.stringify(this.rules));
    if (this.online) this.net!.setRules(this.rules);
    else this.renderRoom();
  }

  private setSlot(i: number, kind: SlotSetting) {
    if (this.online) return this.net!.setSlot(i, kind);
    if (kind === 'open') return this.goOnline(i);
    this.slots[i] = { kind, name: '', connected: true, team: this.slots[i].team, difficulty: this.slots[i].difficulty, spectator: false, handicap: this.slots[i].handicap, ready: true };
    this.renderRoom();
  }

  /** Host: watch the match instead of playing in it. */
  private setSpectate(on: boolean) {
    if (this.online) return this.net!.setSpectate(on);
    this.slots[0] = { ...this.slots[0], spectator: on };
    this.renderRoom();
  }

  /** Move the offline lobby to the server, with `open` as an open slot. */
  private goOnline(open: number) {
    const local = this.slots;
    const setup = local.slice(1).map((s, k) => (k + 1 === open ? 'open' : s.kind === 'ai' ? 'ai' : 'closed'));
    this.renderMessage('Creating online game…');
    const net = this.connect();
    this.pendingLocal = local;
    net.create(
      local[0].name,
      this.rules,
      setup,
      local.map((s) => s.team),
      local.map((s) => s.difficulty),
      local.map((s) => s.handicap),
      local[0].spectator,
    );
  }

  /** Give up moving online and go back to the offline lobby. */
  private stayLocal() {
    this.net?.close();
    this.net = null;
    this.slots = this.pendingLocal!;
    this.pendingLocal = null;
    this.renderRoom();
  }

  private start() {
    if (this.online) return this.net!.start();
    const players: MatchPlayer[] = [];
    const spectator = this.slots[0].spectator;
    this.slots.forEach((s, i) => {
      if (s.kind === 'human' && !s.spectator) players.push({ name: s.name, ai: false, team: s.team, difficulty: 'normal', handicap: s.handicap });
      else if (s.kind === 'ai') players.push({ name: `AI ${i + 1}`, ai: true, team: s.team, difficulty: s.difficulty, handicap: s.handicap });
    });
    this.hide();
    this.hooks.playLocal(this.rules.seed || (Math.random() * 2 ** 31) | 0, players, { ...this.rules }, spectator);
  }

  /** A fresh, empty lobby box. Only a change of screen animates in; re-rendering the same one stays still. */
  private box(screen: string): HTMLDivElement {
    this.boxEl?.remove();
    const box = document.createElement('div');
    box.className = 'lobby-box';
    if (screen !== this.screen) box.classList.add('enter');
    this.screen = screen;
    this.el.prepend(box);
    this.boxEl = box;
    return box;
  }
}

function h(tag: string, text: string, cls = '') {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function p(text: string, cls = '') {
  return h('p', text, cls);
}

function label(text: string) {
  return h('label', text);
}

function input(placeholder: string, value: string) {
  const e = document.createElement('input');
  e.placeholder = placeholder;
  e.value = value;
  e.spellcheck = false;
  return e;
}

function button(text: string, onClick: () => void, cls = '') {
  const b = document.createElement('button');
  b.textContent = text;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

function row(...children: HTMLElement[]) {
  const d = document.createElement('div');
  d.className = 'row';
  d.append(...children);
  return d;
}
