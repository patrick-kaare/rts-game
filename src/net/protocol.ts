import { BUILDINGS } from '../sim/data/buildings';
import { UNITS } from '../sim/data/units';
import { MAX_PLAYERS } from '../sim/map';
import type { Difficulty, GameRules } from '../sim/rules';
import type { Command, PlayerCommand } from '../sim/types';

/**
 * Messages between browser and game server (JSON over one WebSocket).
 *
 * The server owns the clock: every tick it broadcasts the commands it
 * received since the previous one (`tick`, possibly empty). Clients run a
 * tick once its bundle has arrived, so a missing or slow player never
 * stalls anyone else.
 */

export const SLOT_COUNT = MAX_PLAYERS;
/** How often clients report a state hash, in ticks. */
export const HASH_INTERVAL = 100;

/** Lobby teams; 0 means no team (free-for-all). */
export const TEAM_OPTIONS = [0, 1, 2, 3, 4, 5];
export const isTeam = (v: unknown): v is number => TEAM_OPTIONS.includes(v as number);

/** Number of sides a set of lobby teams makes: each team counts once, each player without one counts alone. */
export function sideCount(teams: number[]): number {
  return new Set(teams.filter((t) => t > 0)).size + teams.filter((t) => t === 0).length;
}

/** What a lobby slot holds. 'human' slots are taken by a connected or disconnected person. */
export type SlotKind = 'open' | 'ai' | 'closed' | 'human';
/** What the host can set a free slot to. */
export type SlotSetting = 'open' | 'ai' | 'closed';

export interface SlotInfo {
  kind: SlotKind;
  name: string;
  connected: boolean;
  team: number;
  /** Only meaningful for AI slots. */
  difficulty: Difficulty;
  /** The host (slot 0) watches instead of playing. */
  spectator: boolean;
  /** Percent, 100 = none. */
  handicap: number;
  /** Humans only: agrees to the current rules. The host starts the game once every other player is ready. */
  ready: boolean;
}

/** A participant in a running match; the array index is the sim player id. */
export interface MatchPlayer {
  name: string;
  ai: boolean;
  team: number;
  /** Always Normal for humans. */
  difficulty: Difficulty;
  handicap: number;
}

/**
 * A chat line. `player` is the sender's sim player id, or -1 when sent in the
 * lobby or by a spectator. `slot` is -1 for watchers, who have no slot.
 */
export interface ChatMsg {
  slot: number;
  player: number;
  name: string;
  text: string;
  /** Only the sender's team sees it. */
  allies: boolean;
  /** Sent by a spectator during the match: only spectators see it. */
  spectator: boolean;
}

/** Most watchers one room takes. */
export const MAX_WATCHERS = 20;

export const MAX_CHAT = 200;
/** How many chat lines the server and clients keep. */
export const CHAT_HISTORY = 50;

/** Strip control characters and trim; '' for anything that isn't text. */
export function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

/** Commands for one tick, as stored in a match log. Ticks with no commands are omitted. */
export type TickBundle = [tick: number, cmds: PlayerCommand[]];

export type ClientMsg =
  /**
   * `slots` is the setup of every slot after the host's own (slot 0), e.g. from an offline lobby.
   * `teams` and `difficulties` hold every slot's setting, the host's included.
   * `spectate`: the host watches instead of playing.
   */
  | { t: 'create'; name: string; rules: GameRules; slots: SlotSetting[]; teams: number[]; difficulties: Difficulty[]; handicaps?: number[]; spectate?: boolean }
  | { t: 'join'; code: string; name: string }
  /** Watch a game as a spectator, in the lobby or mid-match. Takes no slot. */
  | { t: 'watch'; code: string; name: string }
  | { t: 'rejoin'; code: string; token: string }
  /** Host only. Setting a human's seat to 'open' removes them. */
  | { t: 'slot'; index: number; kind: SlotSetting }
  /** In the lobby: the host can set any slot's team, others only their own. */
  | { t: 'team'; index: number; team: number }
  /** Host only, in the lobby. */
  | { t: 'difficulty'; index: number; difficulty: Difficulty }
  /** Host only, in the lobby. */
  | { t: 'handicap'; index: number; handicap: number }
  /** In the lobby: this seat agrees (or no longer agrees) to the current rules. */
  | { t: 'ready'; on: boolean }
  /** Host only, in the lobby. */
  | { t: 'rules'; rules: GameRules }
  /** Host only, in the lobby: watch the match instead of playing in it. */
  | { t: 'spectate'; on: boolean }
  | { t: 'start' }
  | { t: 'cmd'; cmd: Command }
  | { t: 'chat'; text: string; allies: boolean }
  | { t: 'hash'; tick: number; hash: number };

export type ServerMsg =
  /** `slot` is -1 for watchers. */
  | { t: 'joined'; code: string; slot: number; token: string; spectator: boolean }
  /** `spectators` are the watchers' names (a spectating host shows in its slot). */
  | { t: 'lobby'; slots: SlotInfo[]; rules: GameRules; spectators: string[] }
  /**
   * Sent when the match starts, and again on every rejoin. `tick` is the next tick the server will run.
   * `you` is -1 for spectators.
   */
  | { t: 'start'; seed: number; rules: GameRules; players: MatchPlayer[]; you: number; tick: number; log: TickBundle[] }
  | { t: 'tick'; tick: number; cmds: PlayerCommand[] }
  /** Per sim player: is a human connected (AIs are always true). */
  | { t: 'presence'; connected: boolean[] }
  | { t: 'desync'; tick: number }
  | { t: 'chat'; msg: ChatMsg }
  /** Every chat line this seat may see; sent on every join and rejoin. */
  | { t: 'chatLog'; msgs: ChatMsg[] }
  | { t: 'error'; msg: string };

export const isSlotSetting = (v: unknown): v is SlotSetting => v === 'open' || v === 'ai' || v === 'closed';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isCoord = (v: unknown) => isInt(v) && v >= -1 && v < 4096;
const isIds = (v: unknown) => Array.isArray(v) && v.length <= 500 && v.every((id) => isInt(id) && id > 0);

/**
 * Strict shape check for a command from the network. applyCommand assumes
 * well-formed input, and a malformed command that threw would crash every
 * client in the same way, so the server drops anything that doesn't match.
 */
export function isValidCommand(c: unknown): c is Command {
  if (!c || typeof c !== 'object') return false;
  const cmd = c as Record<string, unknown>;
  switch (cmd.t) {
    case 'move':
    case 'attackMove':
    case 'harvest':
    case 'rally':
      return isIds(cmd.ids) && isCoord(cmd.x) && isCoord(cmd.y);
    case 'attack':
      return isIds(cmd.ids) && isInt(cmd.target);
    case 'dock':
      return isIds(cmd.ids) && isInt(cmd.refinery);
    case 'stop':
      return isIds(cmd.ids);
    case 'build':
    case 'cancel':
      return typeof cmd.item === 'string' && Object.hasOwn(UNITS, cmd.item) && isInt(cmd.from) && cmd.from > 0;
    case 'cancelBuild':
      return isInt(cmd.id) && cmd.id > 0;
    case 'giveCredits':
      return isInt(cmd.to) && cmd.to >= 0 && cmd.to < SLOT_COUNT && isInt(cmd.amount) && cmd.amount > 0 && cmd.amount <= 1_000_000;
    case 'giveUnits':
      return isIds(cmd.ids) && isInt(cmd.to) && cmd.to >= 0 && cmd.to < SLOT_COUNT;
    case 'surrender':
      return true;
    case 'place':
      return (
        typeof cmd.item === 'string' &&
        Object.hasOwn(BUILDINGS, cmd.item) &&
        isCoord(cmd.x) &&
        isCoord(cmd.y) &&
        (cmd.x2 === undefined || isCoord(cmd.x2)) &&
        (cmd.y2 === undefined || isCoord(cmd.y2))
      );
    default:
      return false;
  }
}

/** Copy only the fields a command type uses, so extra junk never reaches the log. */
export function cleanCommand(cmd: Command): Command {
  switch (cmd.t) {
    case 'move':
    case 'attackMove':
    case 'harvest':
    case 'rally':
      return { t: cmd.t, ids: [...cmd.ids], x: cmd.x, y: cmd.y };
    case 'attack':
      return { t: 'attack', ids: [...cmd.ids], target: cmd.target };
    case 'dock':
      return { t: 'dock', ids: [...cmd.ids], refinery: cmd.refinery };
    case 'stop':
      return { t: 'stop', ids: [...cmd.ids] };
    case 'build':
    case 'cancel':
      return { t: cmd.t, item: cmd.item, from: cmd.from };
    case 'cancelBuild':
      return { t: 'cancelBuild', id: cmd.id };
    case 'giveCredits':
      return { t: 'giveCredits', to: cmd.to, amount: cmd.amount };
    case 'giveUnits':
      return { t: 'giveUnits', ids: [...cmd.ids], to: cmd.to };
    case 'surrender':
      return { t: 'surrender' };
    case 'place':
      return cmd.x2 === undefined && cmd.y2 === undefined
        ? { t: 'place', item: cmd.item, x: cmd.x, y: cmd.y }
        : { t: 'place', item: cmd.item, x: cmd.x, y: cmd.y, x2: cmd.x2 ?? cmd.x, y2: cmd.y2 ?? cmd.y };
  }
}
