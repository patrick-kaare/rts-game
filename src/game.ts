import type { Application } from 'pixi.js';
import { AIController } from './ai/ai';
import { TILE_PX, createClientState, type ClientState } from './client';
import { Camera } from './input/camera';
import { Input } from './input/input';
import { LocalTransport } from './net/local';
import type { NetTransport, StartInfo } from './net/net';
import { HASH_INTERVAL, type MatchPlayer } from './net/protocol';
import type { CommandTransport } from './net/transport';
import { Renderer } from './render/renderer';
import { applyCommand } from './sim/commands';
import { stateHash } from './sim/hash';
import type { GameRules } from './sim/rules';
import { stepWorld } from './sim/step';
import { TICK_MS, TILE, type Command, type PlayerCommand, type World } from './sim/types';
import { areAllies, createWorld } from './sim/world';
import { ChatBox, chatColor } from './ui/chat';
import { Sidebar } from './ui/sidebar';

const LOCAL_PLAYER = 0;
/** Max sim time spent per animation frame, so catching up stays responsive. */
const FRAME_BUDGET_MS = 12;
/** Max sim time per background timer call while the tab is hidden. */
const BACKGROUND_BUDGET_MS = 200;
/** If no frame has run for this long, the background timer drives the sim. */
const BACKGROUND_AFTER_MS = 200;
/** Online: ticks buffered beyond this are run as fast as the budget allows. */
const JITTER_TICKS = 2;
/** Online: show "catching up" when this many ticks behind the server. */
const CATCH_UP_NOTICE_TICKS = 40;

export interface GameHooks {
  /** Game over: the player wants to go back to the lobby (offline) or the menu (online). */
  onExit(online: boolean): void;
}

export class Game {
  world!: World;
  transport!: CommandTransport;
  state: ClientState = createClientState(LOCAL_PLAYER);
  camera!: Camera;
  players: MatchPlayer[] = [];
  /** Per player: is a human connected (online only). */
  connected: boolean[] = [];
  readonly renderer: Renderer;
  readonly input: Input;
  readonly sidebar: Sidebar;
  /** Online only. */
  readonly chat = new ChatBox('game', chatColor);
  private net: NetTransport | null = null;
  private ais: AIController[] = [];
  private localConfig: { players: MatchPlayer[]; rules: GameRules; spectator: boolean } | null = null;
  /** Real time owed to the sim, in ms. */
  private acc = 0;
  private lastPump = performance.now();
  private lastFrame = performance.now();
  /** The seat this client played from, kept when a defeated player turns into a spectator. -1 for a pure spectator. */
  private seat = -1;
  private gameOver = false;
  private shownDefeat = false;
  private connectionLost = false;
  private desyncTick = -1;

  constructor(
    private app: Application,
    viewport: HTMLElement,
    sidebarEl: HTMLElement,
    private overlayEl: HTMLElement,
    private statusEl: HTMLElement,
    private hooks: GameHooks,
  ) {
    this.renderer = new Renderer(app);
    this.input = new Input(viewport, this);
    this.sidebar = new Sidebar(sidebarEl, this);
    viewport.append(this.chat.el);
    app.ticker.add((t) => this.frame(t.deltaMS));
    // Browsers stop animation frames in hidden tabs, and throttle timers to
    // about once a second. That's fine: each call runs every tick that is due.
    setInterval(() => {
      if (this.world && performance.now() - this.lastFrame > BACKGROUND_AFTER_MS) this.pump(BACKGROUND_BUDGET_MS);
    }, 250);
    window.addEventListener('resize', () => this.resize());
  }

  get online(): boolean {
    return this.net !== null;
  }

  /** Watching rather than playing. */
  get spectator(): boolean {
    return this.state.localPlayer < 0;
  }

  /** Offline match: player 0 is the local human, the rest are AIs. A spectator watches AIs only. */
  startLocal(seed: number, players: MatchPlayer[], rules: GameRules, spectator = false) {
    this.localConfig = { players, rules, spectator };
    this.net = null;
    const transport = new LocalTransport();
    this.transport = transport;
    this.players = players;
    this.connected = this.players.map(() => true);
    this.chat.show(false);
    const world = createWorld(seed, players.length, rules, players.map((p) => p.team), players.map((p) => p.difficulty), players.map((p) => p.handicap));
    this.begin(world, spectator ? -1 : LOCAL_PLAYER);
    this.ais = this.players.flatMap((p, id) => (p.ai ? [new AIController(id, transport)] : []));
  }

  /** Online match; AIs run on the server. */
  startOnline(net: NetTransport, info: StartInfo) {
    this.net = net;
    this.transport = net;
    this.ais = [];
    this.players = info.players;
    this.connected = info.players.map(() => true);
    net.onPresence = (c) => (this.connected = c);
    net.onDesync = (tick) => (this.desyncTick = tick);
    net.onConnection = (lost) => (this.connectionLost = lost);
    net.onError = (msg) => this.showOverlay('Disconnected', msg, [this.endButton()]);
    this.chat.setMessages(net.chatLog);
    this.chat.spectators = info.you < 0;
    this.chat.canAllies = (info.players[info.you]?.team ?? 0) > 0;
    this.chat.onSend = (text, allies) => this.sendChat(net, text, allies);
    net.onChat = (msg) => (msg ? this.chat.add(msg) : this.chat.setMessages(net.chatLog));
    this.chat.show(true);
    // Messages keep arriving in hidden tabs, so run the sim on them too.
    net.onMessage = () => {
      if (performance.now() - this.lastFrame > BACKGROUND_AFTER_MS) this.pump(BACKGROUND_BUDGET_MS);
    };
    const { seed, players, rules } = info;
    this.begin(createWorld(seed, players.length, rules, players.map((p) => p.team), players.map((p) => p.difficulty), players.map((p) => p.handicap)), info.you);
  }

  private begin(world: World, you: number) {
    this.world = world;
    // The pointer hasn't moved just because a new game started.
    const mouse = this.state.mouse;
    this.state = createClientState(you);
    this.seat = you;
    this.state.mouse = mouse;
    this.camera = new Camera(this.world.w * TILE_PX, this.world.h * TILE_PX);
    this.resize();
    this.renderer.setWorld(this.world, you);
    this.sidebar.setWorld(this.world);
    this.acc = 0;
    this.lastPump = performance.now();
    this.gameOver = false;
    this.shownDefeat = false;
    this.connectionLost = false;
    this.desyncTick = -1;
    this.overlayEl.hidden = true;
    this.centerOnBase();
  }

  /** A line only this player sees, in the chat panel (online). */
  private notice(text: string) {
    this.chat.add({ slot: -1, player: -1, name: 'Game', text, allies: false, spectator: false });
  }

  /** Chat lines starting with / are commands: `/give <amount> <player>` and `/send <player>` (the selected units). Anything else is just chat. */
  private sendChat(net: NetTransport, text: string, allies: boolean) {
    if (!text.startsWith('/') || !this.chatCommand(text.slice(1).trim())) net.chat(text, allies);
  }

  private chatCommand(line: string): boolean {
    const [name, ...args] = line.split(/\s+/);
    if (name !== 'give' && name !== 'send') return false;
    const me = this.state.localPlayer;
    if (me < 0) {
      this.notice('Spectators have nothing to send.');
      return true;
    }
    const world = this.world;
    const allies = world.players.filter((p) => p.id !== me && !p.defeated && areAllies(world, p.id, me));
    const usage = name === 'give' ? 'Usage: /give <amount> <player>' : 'Usage: /send <player> (sends the selected units)';
    // The amount is the one number-only word; the rest is the player, by name (the start of it is enough) or by number.
    const amountAt = name === 'give' ? args.findIndex((a) => /^\d+$/.test(a)) : -1;
    if (name === 'give' && amountAt < 0) {
      this.notice(usage);
      return true;
    }
    const who = args.filter((_, i) => i !== amountAt).join(' ').toLowerCase();
    const nameOf = (id: number) => this.players[id]?.name ?? `Player ${id + 1}`;
    const target =
      allies.find((p) => String(p.id + 1) === who) ??
      allies.find((p) => nameOf(p.id).toLowerCase() === who) ??
      allies.find((p) => who && nameOf(p.id).toLowerCase().startsWith(who));
    if (!target) {
      this.notice(allies.length ? `${usage}. Allies: ${allies.map((p) => nameOf(p.id)).join(', ')}.` : 'You have no living allies.');
      return true;
    }
    if (name === 'give') {
      const amount = Math.min(Number(args[amountAt]), world.players[me].credits);
      if (amount <= 0) this.notice('Nothing to send.');
      else {
        this.send({ t: 'giveCredits', to: target.id, amount });
        this.notice(`Sending $${amount} to ${nameOf(target.id)}.`);
      }
    } else {
      const ids = [...this.state.selection].filter((id) => world.entities.get(id)?.kind === 'unit');
      if (!ids.length) this.notice('Select some units first.');
      else {
        this.send({ t: 'giveUnits', ids, to: target.id });
        this.notice(`Sending ${ids.length} unit${ids.length === 1 ? '' : 's'} to ${nameOf(target.id)}.`);
      }
    }
    return true;
  }

  /** Tell the receiver when an ally sent them credits or units. */
  private noteGift(c: PlayerCommand) {
    const me = this.state.localPlayer;
    const cmd = c.cmd;
    if (!this.net || me < 0 || c.player === me || (cmd.t !== 'giveCredits' && cmd.t !== 'giveUnits') || cmd.to !== me) return;
    if (!areAllies(this.world, c.player, me)) return;
    const from = this.players[c.player]?.name ?? `Player ${c.player + 1}`;
    this.notice(cmd.t === 'giveCredits' ? `${from} sent you $${cmd.amount}.` : `${from} sent you ${cmd.ids.length} unit${cmd.ids.length === 1 ? '' : 's'}.`);
  }

  /** Open the chat input (online only); `allies` sends to the own team only. */
  openChat(allies: boolean) {
    if (this.net) this.chat.open(allies);
  }

  send(cmd: Command) {
    // Spectators never command anyone.
    if (this.spectator) return;
    this.transport.send(this.state.localPlayer, cmd);
  }

  /** A defeated player keeps watching: from now on they are a spectator (whole map view, no orders). */
  private becomeSpectator() {
    const me = this.state.localPlayer;
    if (me < 0) return;
    this.state.localPlayer = -1;
    this.state.selection.clear();
    this.state.placing = null;
    this.state.wallStart = null;
    this.state.view = -1;
    this.renderer.setWorld(this.world, -1);
    this.sidebar.setWorld(this.world);
    this.showOverlay(null, '');
    this.centerOnBase();
  }

  /** Spectators: show the whole map (-1) or one player's view, and jump to that player's base. */
  setView(view: number) {
    if (!this.spectator || view >= this.world.players.length) return;
    if (view !== this.state.view) {
      this.state.view = view;
      this.state.selection.clear();
      this.renderer.setView(view);
      this.sidebar.setView();
    }
    this.centerOnBase();
  }

  /** Center on the viewed player's construction yard (or start); the whole map view centers on the middle. */
  centerOnBase() {
    if (!this.world) return;
    if (this.state.view < 0) {
      this.camera.centerOn((this.world.w / 2) * TILE_PX, (this.world.h / 2) * TILE_PX);
      return;
    }
    const me = this.world.players[this.state.view];
    for (const e of this.world.entities.values()) {
      if (e.owner === me.id && e.type === 'cy') {
        this.camera.centerOn((e.tx + 1.5) * TILE_PX, (e.ty + 1.5) * TILE_PX);
        return;
      }
    }
    this.camera.centerOn((me.startX + 1.5) * TILE_PX, (me.startY + 1.5) * TILE_PX);
  }

  private resize() {
    if (!this.camera) return;
    this.camera.resize(this.app.screen.width, this.app.screen.height);
  }

  private frame(dtMs: number) {
    if (!this.world) return;
    this.lastFrame = performance.now();
    this.camera.update(dtMs, this.input.keys);
    this.pump(FRAME_BUDGET_MS);
    this.input.prune();
    const st = this.state;
    st.hovered = st.mouse.inside && !st.placing ? (this.input.pick(st.mouse)?.id ?? null) : null;
    const alpha = Math.min(1, this.acc / TICK_MS);
    this.renderer.render(alpha, this.state, this.camera);
    this.sidebar.update();
    this.updateStatus();
  }

  /** Ticks we are behind: wall-clock debt offline, buffered server ticks online. */
  private behind(): number {
    return this.net ? this.net.backlog(this.world.tick) : Math.floor(this.acc / TICK_MS);
  }

  /**
   * Run every tick owed since the last call, within a time budget. Anything
   * left over carries to the next call, so after time away the game
   * fast-forwards until it is back to real time.
   *
   * Offline, the wall clock decides what is owed. Online, the server does:
   * a tick can only run once its bundle has arrived. A couple of buffered
   * ticks are paced by the clock to smooth out network jitter; anything
   * beyond that runs straight away.
   */
  private pump(budgetMs: number) {
    const now = performance.now();
    if (!this.gameOver) this.acc += now - this.lastPump;
    this.lastPump = now;
    const deadline = now + budgetMs;
    if (this.net) {
      while (!this.gameOver && this.net.ready(this.world.tick)) {
        if (this.acc < TICK_MS && this.behind() <= JITTER_TICKS) break;
        this.tick();
        this.acc = Math.max(0, this.acc - TICK_MS);
        if (performance.now() > deadline) break;
      }
      // Waiting on the server: don't bank time, or we'd burst when it arrives.
      if (!this.net.ready(this.world.tick)) this.acc = Math.min(this.acc, TICK_MS);
      return;
    }
    while (this.acc >= TICK_MS && !this.gameOver && this.transport.ready(this.world.tick)) {
      this.tick();
      this.acc -= TICK_MS;
      if (performance.now() > deadline) break;
    }
  }

  private tick() {
    const world = this.world;
    const local = this.transport instanceof LocalTransport ? this.transport : null;
    if (local) local.currentTick = world.tick;
    for (const ai of this.ais) ai.update(world);
    const quiet = document.hidden || this.behind() >= 4;
    for (const c of this.transport.take(world.tick)) {
      applyCommand(world, c.player, c.cmd);
      if (!quiet) this.noteGift(c);
    }
    stepWorld(world);
    if (local) local.currentTick = world.tick;
    if (this.net && world.tick % HASH_INTERVAL === 0) this.net.reportHash(world.tick, stateHash(world));
    // Skip visual effects nobody will see (hidden tab or fast-forwarding).
    if (!document.hidden && this.behind() < 4) {
      this.renderer.handleEvents(world.events);
      // Under-attack pings for whoever we're viewing (allies never target each other).
      const view = this.state.view;
      for (const ev of world.events) {
        if (ev.t === 'shot' && view >= 0 && ev.owner === view) this.sidebar.alert(Math.floor(ev.x1 / TILE), Math.floor(ev.y1 / TILE));
      }
    }
    if (world.winner >= 0 && !this.gameOver) {
      this.gameOver = true;
      // A defeated player who kept watching still counts as part of their side: their team may have won.
      const me = this.seat;
      const draw = world.winner >= world.players.length;
      const won = !draw && me >= 0 && areAllies(world, world.winner, me);
      const title = me < 0 ? 'Match over' : draw ? 'Draw' : won ? 'Victory' : 'Defeat';
      this.showOverlay(title, draw ? 'Nobody survived.' : this.winnerText(won), this.endButtons(), this.statsTable());
    } else if (world.winner < 0 && !this.shownDefeat && !this.spectator && world.players[this.state.localPlayer].defeated) {
      // Knocked out while others play on: let the player watch or leave.
      this.shownDefeat = true;
      const me = this.state.localPlayer;
      const alliesLeft = world.players.some((p) => p.id !== me && !p.defeated && areAllies(world, p.id, me));
      const text = alliesLeft ? 'Your base has been destroyed. Your allies fight on.' : 'Your base has been destroyed. The others play on.';
      this.showOverlay('Defeat', text, [
        { label: 'Keep watching', action: () => this.becomeSpectator() },
        ...this.endButtons(),
      ]);
    }
  }

  /** Who won: the winning player, or every member of the winning team. */
  private winnerText(won: boolean): string {
    const world = this.world;
    const team = world.players.filter((p) => areAllies(world, p.id, world.winner));
    if (team.length === 1) return won ? 'Every enemy base has been destroyed.' : `${this.players[world.winner]?.name ?? 'Someone'} wins.`;
    const names = team.map((p) => this.players[p.id]?.name ?? `Player ${p.id + 1}`).join(', ');
    return won ? `Your team wins: ${names}.` : `Team ${this.players[world.winner]?.team} wins: ${names}.`;
  }

  private updateStatus() {
    const lines: string[] = [];
    if (this.connectionLost) lines.push('Connection lost — reconnecting…');
    const behind = this.behind();
    if (this.net && behind > CATCH_UP_NOTICE_TICKS) lines.push(`Catching up… ${Math.ceil(behind / 20)}s behind`);
    if (this.desyncTick >= 0) lines.push(`Out of sync with the server since tick ${this.desyncTick}. Reload to rejoin.`);
    const text = lines.join('\n');
    if (this.statusEl.textContent !== text) this.statusEl.textContent = text;
    this.statusEl.hidden = !text;
  }

  private endButton(): OverlayButton {
    return {
      label: 'Back to menu',
      action: () => {
        this.net?.close();
        this.chat.show(false);
        this.chat.clear();
        this.hooks.onExit(true);
      },
    };
  }

  private endButtons(): OverlayButton[] {
    const local = this.localConfig;
    if (this.online || !local) return [this.endButton()];
    return [
      { label: 'Play again', action: () => this.startLocal(local.rules.seed || (Math.random() * 2 ** 31) | 0, local.players, local.rules, local.spectator) },
      {
        label: 'Back to lobby',
        action: () => {
          // Stop the sim; the AIs may still be playing on after a defeat.
          this.gameOver = true;
          this.hooks.onExit(false);
        },
      },
    ];
  }

  /** End-of-match summary: one row per player, grouped by team. */
  private statsTable(): HTMLElement {
    const world = this.world;
    const seconds = Math.floor(world.tick / 20);
    const wrap = document.createElement('div');
    wrap.className = 'match-stats';
    const caption = document.createElement('p');
    caption.textContent = `Match length ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const label of ['Player', 'Units built', 'Units lost', 'Units killed', 'Buildings built', 'Buildings lost', 'Buildings destroyed', 'Harvested']) {
      const th = document.createElement('th');
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    const rows = [...world.players].sort((a, b) => a.team - b.team || a.id - b.id);
    for (const p of rows) {
      const s = p.stats;
      const tr = body.insertRow();
      if (p.id === this.seat) tr.className = 'me';
      if (p.defeated) tr.classList.add('defeated');
      const name = this.players[p.id]?.name ?? `Player ${p.id + 1}`;
      const cells = [name, s.unitsBuilt, s.unitsLost, s.unitsKilled, s.buildingsBuilt, s.buildingsLost, s.buildingsDestroyed, `$${s.creditsHarvested}`];
      for (const c of cells) tr.insertCell().textContent = String(c);
    }
    wrap.append(caption, table);
    return wrap;
  }

  private showOverlay(title: string | null, text: string, buttons: OverlayButton[] = [], content?: HTMLElement) {
    const el = this.overlayEl;
    if (!title) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'overlay-box';
    const h = document.createElement('h1');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = text;
    box.append(h, p);
    if (content) box.append(content);
    const row = document.createElement('div');
    row.className = 'overlay-buttons';
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.textContent = b.label;
      btn.onclick = b.action;
      row.append(btn);
    }
    box.append(row);
    el.append(box);
  }
}

interface OverlayButton {
  label: string;
  action: () => void;
}
