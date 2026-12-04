import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { TILE_PX, type ClientState } from '../client';
import type { Camera } from '../input/camera';
import { BUILDINGS } from '../sim/data/buildings';
import { itemProgressTotal } from '../sim/data/items';
import { canPlace, tileBuildable, wallLine, wallLineTiles } from '../sim/systems/construction';
import { harvesterThreatened } from '../sim/systems/economy';
import { isPowerShort } from '../sim/systems/production';
import { TILE, Terrain, type BuildingType, type Entity, type SimEvent, type World } from '../sim/types';
import { areAllies, buildingDef } from '../sim/world';
import { Effects } from './effects';
import { COLORS, TEAM, hpColor, mix, shade } from './palette';
import { Tracks } from './tracks';
import { drawBuilding, drawBuildingShadow, drawHarvester, drawJeep, drawRifleman, drawTank, drawUnitShadow } from './shapes';

/** Tiles of solid fog drawn around the map, so its edge never shows a seam. */
const FOG_MARGIN = 2;

/** Ore is drawn in square chunks of this many tiles, so mining only redraws what changed. */
const ORE_CHUNK = 16;

/** Cheap deterministic hash of a tile and a salt, in [0, 1). */
function hash(x: number, y: number, k = 0): number {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(k, 1274126177)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1), so grass and moss form soft patches instead of per-tile speckle. */
function noise(x: number, y: number, k = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash(x0, y0, k);
  const b = hash(x0 + 1, y0, k);
  const c = hash(x0, y0 + 1, k);
  const d = hash(x0 + 1, y0 + 1, k);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Sim units → pixels. */
const S = TILE_PX / TILE;

interface Effect {
  kind: 'shot' | 'shell' | 'marker';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  born: number;
  life: number;
  color: number;
}

interface RememberedBuilding {
  id: number;
  owner: number;
  type: string;
  tx: number;
  ty: number;
  w: number;
  h: number;
}

export class Renderer {
  readonly root = new Container();
  private terrain = new Graphics();
  private ore = new Container();
  private oreChunks: Graphics[] = [];
  /** Dots last drawn per tile; a chunk is redrawn when any of its tiles changes. */
  private oreDots = new Uint8Array(0);
  private trackMarks = new Graphics();
  private shadows = new Graphics();
  private groundFx = new Graphics();
  private buildings = new Graphics();
  private units = new Graphics();
  private effectsG = new Graphics();
  private overlay = new Graphics();
  private screen = new Graphics();
  private fogCanvas = document.createElement('canvas');
  private fogCtx: CanvasRenderingContext2D;
  private fogImage: ImageData;
  private fogTexture: Texture;
  private fogSprite: Sprite;
  private effects: Effect[] = [];
  private fx = new Effects();
  private tracks = new Tracks();
  /** Tiles where the local player may currently place structures; rebuilt when the world ticks. */
  private buildMask = new Uint8Array(0);
  private buildMaskTick = -1;
  private oreVersion = -1;
  private fogTick = -1;
  private remembered = new Map<number, RememberedBuilding>();
  private world!: World;
  /** Whose eyes we see through: a player id, or -1 for the whole map (spectators). */
  private view = 0;
  /** Every tile visible, for the whole map view. */
  private allVisible = new Uint8Array(0);

  constructor(private app: Application) {
    this.fogCanvas.width = 64;
    this.fogCanvas.height = 64;
    this.fogCtx = this.fogCanvas.getContext('2d')!;
    this.fogImage = this.fogCtx.createImageData(64, 64);
    this.fogTexture = Texture.from(this.fogCanvas, true);
    this.fogSprite = new Sprite(this.fogTexture);
    this.root.addChild(this.terrain, this.ore, this.trackMarks, this.shadows, this.groundFx, this.buildings, this.units, this.effectsG, this.fogSprite, this.overlay);
    app.stage.addChild(this.root, this.screen);
  }

  setWorld(world: World, view: number) {
    this.world = world;
    this.view = view;
    if (this.allVisible.length !== world.w * world.h) this.allVisible = new Uint8Array(world.w * world.h).fill(1);
    this.remembered.clear();
    this.effects = [];
    this.fx.reset();
    this.tracks.reset();
    this.oreVersion = -1;
    this.oreDots = new Uint8Array(0);
    this.fogTick = -1;
    this.buildMaskTick = -1;
    // The fog extends FOG_MARGIN tiles past the map on every side. If it ended exactly
    // at the map edge, antialiasing (and fractional display scaling) would let a
    // sliver of terrain show through there, flickering as the fog updates.
    const fw = world.w + FOG_MARGIN * 2;
    const fh = world.h + FOG_MARGIN * 2;
    if (this.fogCanvas.width !== fw || this.fogCanvas.height !== fh) {
      this.fogCanvas.width = fw;
      this.fogCanvas.height = fh;
      this.fogImage = this.fogCtx.createImageData(fw, fh);
      // The margin is always fully fogged; the map area is rewritten every tick.
      for (let i = 3; i < this.fogImage.data.length; i += 4) this.fogImage.data[i] = 255;
      // Recreate the texture so it picks up the new canvas size.
      const old = this.fogTexture;
      this.fogTexture = Texture.from(this.fogCanvas, true);
      this.fogSprite.texture = this.fogTexture;
      old.destroy();
    }
    this.fogSprite.scale.set(TILE_PX);
    this.fogSprite.position.set(-FOG_MARGIN * TILE_PX, -FOG_MARGIN * TILE_PX);
    this.drawTerrain();
  }

  /**
   * Spectators switching view. The building memory starts over; enemy
   * buildings on tiles the player has explored stand in for what they remember.
   */
  setView(view: number) {
    this.view = view;
    this.remembered.clear();
    this.fogTick = -1;
    if (view < 0) return;
    const world = this.world;
    const exp = world.explored[view];
    for (const e of world.entities.values()) {
      if (e.kind !== 'building' || this.friendly(e.owner)) continue;
      let seen = false;
      for (let y = e.ty; y < e.ty + e.h && !seen; y++) for (let x = e.tx; x < e.tx + e.w; x++) if (exp[y * world.w + x]) seen = true;
      if (seen) this.remembered.set(e.id, { id: e.id, owner: e.owner, type: e.type, tx: e.tx, ty: e.ty, w: e.w, h: e.h });
    }
  }

  /** Tiles visible in the current view. */
  private get visible(): Uint8Array {
    return this.view < 0 ? this.allVisible : this.world.visible[this.view];
  }

  private get explored(): Uint8Array {
    return this.view < 0 ? this.allVisible : this.world.explored[this.view];
  }

  /** Owned by the viewed player or an ally; the whole map view counts everyone. Drawn live, never from memory. */
  private friendly(owner: number): boolean {
    return this.view < 0 || areAllies(this.world, owner, this.view);
  }

  handleEvents(events: SimEvent[]) {
    const now = performance.now();
    for (const ev of events) {
      if (ev.t === 'shot') {
        const jitter = ev.weapon === 'shell' ? 4 : 6;
        this.effects.push({
          kind: ev.weapon === 'shell' ? 'shell' : 'shot',
          x0: ev.x0 * S,
          y0: ev.y0 * S,
          x1: ev.x1 * S + (Math.random() - 0.5) * jitter,
          y1: ev.y1 * S + (Math.random() - 0.5) * jitter,
          born: now,
          life: ev.weapon === 'shell' ? 180 : 70,
          color: ev.weapon === 'shell' ? COLORS.shellShot : COLORS.bulletShot,
        });
        const shot = this.effects[this.effects.length - 1];
        this.fx.muzzleFlash(shot.x0, shot.y0, shot.x1, shot.y1, ev.weapon);
        this.fx.impact(shot.x1, shot.y1, ev.weapon);
      } else {
        this.fx.death(ev);
      }
    }
  }

  /** A client-side marker where a command was issued. */
  marker(tx: number, ty: number, color: number) {
    const x = tx * TILE_PX + TILE_PX / 2;
    const y = ty * TILE_PX + TILE_PX / 2;
    this.effects.push({ kind: 'marker', x0: x, y0: y, x1: 0, y1: 0, born: performance.now(), life: 450, color });
  }

  render(alpha: number, state: ClientState, camera: Camera) {
    const world = this.world;
    this.root.position.set(-Math.round(camera.x), -Math.round(camera.y));
    const me = this.view;
    const visible = this.visible;
    const view = { x0: camera.x - 64, y0: camera.y - 64, x1: camera.x + camera.viewW + 64, y1: camera.y + camera.viewH + 64 };

    if (world.oreVersion !== this.oreVersion) {
      this.oreVersion = world.oreVersion;
      this.drawOre();
    }
    if (world.tick !== this.fogTick) {
      this.fogTick = world.tick;
      this.updateFog();
      this.updateMemory();
    }

    // Buildings: own and allied ones live, enemy ones from memory (last seen state).
    const b = this.buildings.clear();
    const sh = this.shadows.clear();
    for (const e of world.entities.values()) {
      if (e.kind !== 'building' || !this.friendly(e.owner)) continue;
      drawBuildingShadow(sh, e.type, e.tx * TILE_PX, e.ty * TILE_PX, e.w, e.h);
      drawBuilding(b, e.type, e.tx * TILE_PX, e.ty * TILE_PX, e.w, e.h, TEAM[e.owner], e.build >= 0 || isOffline(world, e), aimOf(e));
      if (e.build >= 0) this.drawScaffold(b, e);
    }
    for (const r of this.remembered.values()) {
      const live = world.entities.get(r.id);
      const seen = live && this.buildingVisible(live);
      drawBuildingShadow(sh, r.type, r.tx * TILE_PX, r.ty * TILE_PX, r.w, r.h);
      drawBuilding(b, r.type, r.tx * TILE_PX, r.ty * TILE_PX, r.w, r.h, TEAM[r.owner], !seen || isOffline(world, live), seen ? aimOf(live) : undefined);
    }

    this.fx.update(performance.now());
    this.tracks.update(performance.now());
    this.tracks.draw(this.trackMarks.clear(), performance.now(), view);

    // Units, interpolated between the previous and current tick.
    const u = this.units.clear();
    const o = this.overlay.clear();
    for (const e of world.entities.values()) {
      if (e.kind !== 'unit') continue;
      const x = (e.px + (e.x - e.px) * alpha) * S;
      const y = (e.py + (e.y - e.py) * alpha) * S;
      if (e.owner !== me && !visible[Math.floor(e.y / TILE) * world.w + Math.floor(e.x / TILE)]) continue;
      const facing = Math.atan2(e.fy, e.fx);
      // Vehicles lay tracks wherever they are seen, even off screen, so a trail is there when the camera arrives.
      if (e.type !== 'rifleman') this.tracks.step(e.id, e.type, x, y, facing, performance.now(), this.groundAt);
      if (x < view.x0 || x > view.x1 || y < view.y0 || y > view.y1) continue;
      const team = TEAM[e.owner];
      const aim = e.targetId ? Math.atan2(e.ay, e.ax) : facing;
      drawUnitShadow(sh, e.type, x, y, facing);
      if (e.type === 'rifleman') drawRifleman(u, x, y, aim, team);
      else if (e.type === 'jeep') drawJeep(u, x, y, facing, aim, team);
      else if (e.type === 'tank') drawTank(u, x, y, facing, aim, team);
      else drawHarvester(u, x, y, facing, e.cargo, team);

      const selected = state.selection.has(e.id);
      const r = e.type === 'rifleman' ? 8 : e.type === 'jeep' ? 11 : 15;
      if (selected) {
        o.ellipse(x, y + 1, r + 2, r * 0.85 + 2).fill({ color: team.main, alpha: 0.14 });
        o.ellipse(x, y + 1, r + 2, r * 0.85 + 2).stroke({ width: 1.5, color: team.light, alpha: 0.95 });
      }
      if (selected || state.hovered === e.id) this.healthBar(o, x - r, y - r - 6, r * 2, e.hp / e.maxHp);
      // Harvesters with a visible armed enemy close by get a pulsing warning, however the harvester rule is set.
      if (e.type === 'harvester' && e.owner === me && harvesterThreatened(world, e)) this.warnMark(o, x, y - r - 12);
    }

    for (const e of world.entities.values()) {
      if (e.kind !== 'building') continue;
      const selected = state.selection.has(e.id);
      if (e.owner !== me && !this.buildingVisible(e)) continue;
      const x = e.tx * TILE_PX;
      const y = e.ty * TILE_PX;
      const w = e.w * TILE_PX;
      const h = e.h * TILE_PX;
      if (selected) {
        const weapon = buildingDef(e).weapon;
        if (weapon && e.build < 0) this.rangeCircle(o, e.x * S, e.y * S, weapon.range * S, TEAM[e.owner].light, isOffline(world, e));
        if (e.owner === me && e.build < 0 && buildingDef(e).category === 'base') this.buildSquare(o, e, TEAM[e.owner].light);
        this.brackets(o, x, y, w, h);
      }
      if (e.build >= 0) {
        // Under construction: a progress bar across the footprint.
        const frac = e.build / itemProgressTotal(e.type as BuildingType);
        o.roundRect(x + 3, y + h / 2 - 5, w - 6, 10, 4).fill({ color: 0x05070a, alpha: 0.85 }).stroke({ width: 1, color: 0x3a4554 });
        if (frac > 0) {
          o.roundRect(x + 5, y + h / 2 - 3, Math.max(3, (w - 10) * frac), 6, 3).fill(0x38bdf8);
          o.roundRect(x + 5, y + h / 2 - 3, Math.max(3, (w - 10) * frac), 2.5, 2).fill({ color: 0xffffff, alpha: 0.35 });
        }
      }
      if (selected && e.owner === me && e.rallyX >= 0) this.rallyLine(o, x + w / 2, y + h, e.rallyX, e.rallyY);
      // Scaffolds start at 10% health: that is construction, not damage, so no hp bar, smoke or fire.
      if (e.build < 0 && (selected || state.hovered === e.id)) this.healthBar(o, x + 4, y - 7, w - 8, e.hp / e.maxHp);
      if (e.build < 0 && x + w >= view.x0 && x <= view.x1 && y + h >= view.y0 && y <= view.y1) this.fx.buildingDamage(e);
    }

    const now = performance.now();
    const seen = (px: number, py: number) => {
      const tx = Math.floor(px / TILE_PX);
      const ty = Math.floor(py / TILE_PX);
      return tx >= 0 && ty >= 0 && tx < world.w && ty < world.h && visible[ty * world.w + tx] === 1;
    };
    this.fx.drawGround(this.groundFx.clear(), now, seen);
    this.fx.drawAir(this.effectsG.clear(), now, seen);
    this.drawEffects(visible);
    this.drawPlacement(state, camera);
    this.drawScreenOverlay(state);
  }

  /** What a vehicle at this pixel position is driving on, as an index for Tracks; -1 where no marks are left. */
  private groundAt = (px: number, py: number): number => {
    const w = this.world;
    const tx = Math.floor(px / TILE_PX);
    const ty = Math.floor(py / TILE_PX);
    if (tx < 0 || ty < 0 || tx >= w.w || ty >= w.h) return -1;
    const t = w.terrain[ty * w.w + tx];
    return t === Terrain.Grass ? 0 : t === Terrain.Road ? 1 : t === Terrain.Forest ? 2 : -1;
  };

  private buildingVisible(e: Entity): boolean {
    const vis = this.visible;
    for (let y = e.ty; y < e.ty + e.h; y++) for (let x = e.tx; x < e.tx + e.w; x++) if (vis[y * this.world.w + x]) return true;
    return false;
  }

  /** Update what the local player remembers about enemy buildings. */
  private updateMemory() {
    const world = this.world;
    for (const e of world.entities.values()) {
      if (e.kind === 'building' && !this.friendly(e.owner) && this.buildingVisible(e)) {
        this.remembered.set(e.id, { id: e.id, owner: e.owner, type: e.type, tx: e.tx, ty: e.ty, w: e.w, h: e.h });
      }
    }
    // Forget buildings we can see are gone.
    for (const r of this.remembered.values()) {
      if (world.entities.has(r.id)) continue;
      const vis = this.visible;
      let seen = false;
      for (let y = r.ty; y < r.ty + r.h && !seen; y++) for (let x = r.tx; x < r.tx + r.w; x++) if (vis[y * world.w + x]) seen = true;
      if (seen) this.remembered.delete(r.id);
    }
  }

  /** Diagonal scaffold struts over a building that is still going up. */
  private drawScaffold(g: Graphics, e: Entity) {
    const x = e.tx * TILE_PX;
    const y = e.ty * TILE_PX;
    const w = e.w * TILE_PX;
    const h = e.h * TILE_PX;
    const n = Math.max(e.w, e.h) * 2;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      // Lines at 45 degrees, clipped to the footprint.
      const a = t * (w + h);
      const x0 = Math.min(a, w);
      const y0 = a - x0;
      const y1 = Math.min(a, h);
      const x1 = a - y1;
      g.moveTo(x + x0, y + y0).lineTo(x + x1, y + y1);
    }
    g.stroke({ width: 1.5, color: 0xfacc15, alpha: 0.45 });
  }

  /** A pulsing red warning triangle with an exclamation mark, centred at (x, y). */
  private warnMark(g: Graphics, x: number, y: number) {
    const pulse = 0.65 + 0.35 * Math.sin(performance.now() / 140);
    g.poly([x, y - 7, x + 7, y + 5, x - 7, y + 5]).fill({ color: 0xdc2626, alpha: pulse }).stroke({ width: 1.2, color: 0xfecaca, alpha: pulse });
    g.rect(x - 0.8, y - 3, 1.6, 4.5).fill(0xffffff);
    g.rect(x - 0.8, y + 2, 1.6, 1.6).fill(0xffffff);
  }

  private healthBar(g: Graphics, x: number, y: number, w: number, frac: number) {
    g.roundRect(x - 0.5, y - 0.5, w + 1, 5, 2.5).fill({ color: 0x05070a, alpha: 0.85 }).stroke({ width: 1, color: 0x000000, alpha: 0.6 });
    if (frac > 0) {
      g.roundRect(x + 1, y + 1, Math.max(2, (w - 2) * frac), 2, 1).fill(hpColor(frac));
      g.roundRect(x + 1, y + 1, Math.max(2, (w - 2) * frac), 1, 0.5).fill({ color: 0xffffff, alpha: 0.35 });
    }
  }

  /** Line from a producer's exit to its rally point, with a small flag there. */
  private rallyLine(g: Graphics, x0: number, y0: number, tx: number, ty: number) {
    const x1 = tx * TILE_PX + TILE_PX / 2;
    const y1 = ty * TILE_PX + TILE_PX / 2;
    g.moveTo(x0, y0).lineTo(x1, y1).stroke({ width: 1, color: COLORS.rally, alpha: 0.6 });
    g.moveTo(x1, y1).lineTo(x1, y1 - 12).stroke({ width: 1.5, color: 0xffffff });
    g.poly([x1, y1 - 12, x1 + 8, y1 - 9, x1, y1 - 6]).fill(COLORS.rally);
  }

  /** Tiles beyond a finished building's edge where new structures may still go (mirrors canPlace). */
  private buildReach(e: Entity): number {
    return buildingDef(e).buildRadius + 1;
  }

  /** The square of ground a single building lets the player build on. */
  private buildSquare(g: Graphics, e: Entity, color: number) {
    const reach = this.buildReach(e);
    const x0 = Math.max(0, e.tx - reach);
    const y0 = Math.max(0, e.ty - reach);
    const x1 = Math.min(this.world.w, e.tx + e.w + reach);
    const y1 = Math.min(this.world.h, e.ty + e.h + reach);
    g.rect(x0 * TILE_PX, y0 * TILE_PX, (x1 - x0) * TILE_PX, (y1 - y0) * TILE_PX)
      .fill({ color, alpha: 0.05 })
      .stroke({ width: 1.5, color, alpha: 0.45 });
  }

  /** Everywhere the player can place structures right now: the union of every finished allied building's reach. */
  private updateBuildMask(player: number) {
    const world = this.world;
    if (this.buildMaskTick === world.tick && this.buildMask.length === world.w * world.h) return;
    this.buildMaskTick = world.tick;
    if (this.buildMask.length !== world.w * world.h) this.buildMask = new Uint8Array(world.w * world.h);
    const mask = this.buildMask;
    mask.fill(0);
    for (const e of world.entities.values()) {
      if (e.kind !== 'building' || e.build >= 0 || !areAllies(world, e.owner, player)) continue;
      const reach = this.buildReach(e);
      const x1 = Math.min(world.w, e.tx + e.w + reach);
      const y1 = Math.min(world.h, e.ty + e.h + reach);
      for (let y = Math.max(0, e.ty - reach); y < y1; y++) for (let x = Math.max(0, e.tx - reach); x < x1; x++) mask[y * world.w + x] = 1;
    }
  }

  /** While placing: tint the ground that can be built on and outline the edge of the build area. */
  private drawBuildArea(g: Graphics, player: number, camera: Camera) {
    this.updateBuildMask(player);
    const world = this.world;
    const mask = this.buildMask;
    const inMask = (x: number, y: number) => x >= 0 && y >= 0 && x < world.w && y < world.h && mask[y * world.w + x] === 1;
    const edges: number[] = [];
    // Only the tiles on screen; the mask itself spans the whole map, so edges stay right at the borders.
    const x0 = Math.max(0, Math.floor(camera.x / TILE_PX));
    const y0 = Math.max(0, Math.floor(camera.y / TILE_PX));
    const x1 = Math.min(world.w, Math.ceil((camera.x + camera.viewW) / TILE_PX));
    const y1 = Math.min(world.h, Math.ceil((camera.y + camera.viewH) / TILE_PX));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (!mask[y * world.w + x]) continue;
        const px = x * TILE_PX;
        const py = y * TILE_PX;
        // Ground that can't hold a building (water, cliffs, trees) stays untinted.
        if (tileBuildable(world, x, y)) g.rect(px, py, TILE_PX, TILE_PX).fill({ color: COLORS.valid, alpha: 0.11 });
        if (!inMask(x, y - 1)) edges.push(px, py, px + TILE_PX, py);
        if (!inMask(x, y + 1)) edges.push(px, py + TILE_PX, px + TILE_PX, py + TILE_PX);
        if (!inMask(x - 1, y)) edges.push(px, py, px, py + TILE_PX);
        if (!inMask(x + 1, y)) edges.push(px + TILE_PX, py, px + TILE_PX, py + TILE_PX);
      }
    }
    for (let k = 0; k < edges.length; k += 4) g.moveTo(edges[k], edges[k + 1]).lineTo(edges[k + 2], edges[k + 3]);
    g.stroke({ width: 2, color: COLORS.valid, alpha: 0.7 });
  }

  /** How far a defense can shoot: a soft disc with a dashed rim. Greyed out when the defense is offline. */
  private rangeCircle(g: Graphics, cx: number, cy: number, r: number, color: number, offline: boolean) {
    const c = offline ? 0x9aa1ab : color;
    g.circle(cx, cy, r).fill({ color: c, alpha: offline ? 0.04 : 0.07 });
    // Dashed rim: short arcs around the circle.
    const dashes = Math.max(24, Math.round((2 * Math.PI * r) / 14));
    const step = (Math.PI * 2) / dashes;
    for (let k = 0; k < dashes; k++) {
      const a = k * step;
      // Start each dash at its own first point; arc() would otherwise join it to the previous pen position.
      g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
        .arc(cx, cy, r, a, a + step * 0.55)
        .stroke({ width: 1.5, color: c, alpha: offline ? 0.35 : 0.75 });
    }
  }

  private brackets(g: Graphics, x: number, y: number, w: number, h: number) {
    const l = 9;
    const st = { width: 2, color: 0xffffff };
    g.rect(x, y, w, h).fill({ color: 0xffffff, alpha: 0.05 });
    g.moveTo(x, y + l).lineTo(x, y).lineTo(x + l, y).stroke(st);
    g.moveTo(x + w - l, y).lineTo(x + w, y).lineTo(x + w, y + l).stroke(st);
    g.moveTo(x, y + h - l).lineTo(x, y + h).lineTo(x + l, y + h).stroke(st);
    g.moveTo(x + w - l, y + h).lineTo(x + w, y + h).lineTo(x + w, y + h - l).stroke(st);
  }

  private drawEffects(visible: Uint8Array) {
    const now = performance.now();
    const g = this.effectsG;
    const w = this.world.w;
    this.effects = this.effects.filter((f) => now - f.born < f.life);
    for (const f of this.effects) {
      const t = (now - f.born) / f.life;
      const a = 1 - t;
      if (f.kind !== 'marker') {
        const tx = Math.floor(f.x0 / TILE_PX);
        const ty = Math.floor(f.y0 / TILE_PX);
        if (!visible[ty * w + tx]) continue;
      }
      switch (f.kind) {
        case 'shot':
          g.moveTo(f.x0, f.y0).lineTo(f.x1, f.y1).stroke({ width: 1, color: f.color, alpha: a });
          break;
        case 'shell':
          g.moveTo(f.x0, f.y0).lineTo(f.x1, f.y1).stroke({ width: 2, color: f.color, alpha: a * 0.8 });
          g.circle(f.x1, f.y1, 3 + t * 7).fill({ color: f.color, alpha: a * 0.6 });
          break;
        case 'marker': {
          const r = 10 * (1 - t) + 3;
          g.moveTo(f.x0 - r, f.y0 - r).lineTo(f.x0 + r, f.y0 + r).stroke({ width: 2, color: f.color, alpha: a });
          g.moveTo(f.x0 + r, f.y0 - r).lineTo(f.x0 - r, f.y0 + r).stroke({ width: 2, color: f.color, alpha: a });
          break;
        }
      }
    }
  }

  private drawPlacement(state: ClientState, camera: Camera) {
    if (!state.placing) return;
    this.drawBuildArea(this.overlay, state.localPlayer, camera);
    if (!state.mouse.inside) return;
    const def = BUILDINGS[state.placing];
    const { tx, ty } = placementOrigin(state, camera, def.w, def.h);
    if (state.wallStart) {
      this.drawWallLine(state, state.wallStart.tx, state.wallStart.ty, tx, ty);
      return;
    }
    const ok = canPlace(this.world, state.localPlayer, state.placing, tx, ty);
    const g = this.overlay;
    if (def.weapon) this.rangeCircle(g, (tx + def.w / 2) * TILE_PX, (ty + def.h / 2) * TILE_PX, def.weapon.range * S, TEAM[state.localPlayer].light, false);
    for (let y = ty; y < ty + def.h; y++) {
      for (let x = tx; x < tx + def.w; x++) {
        const good = ok || tileBuildable(this.world, x, y);
        g.rect(x * TILE_PX + 1, y * TILE_PX + 1, TILE_PX - 2, TILE_PX - 2).fill({
          color: ok ? COLORS.valid : good ? 0xeab308 : COLORS.invalid,
          alpha: 0.4,
        });
      }
    }
    g.rect(tx * TILE_PX, ty * TILE_PX, def.w * TILE_PX, def.h * TILE_PX).stroke({ width: 2, color: ok ? COLORS.valid : COLORS.invalid });
  }

  /** Ghost for a wall line being dragged: segments that will be placed in green, the rest red. */
  private drawWallLine(state: ClientState, x0: number, y0: number, x1: number, y1: number) {
    const p = this.world.players[state.localPlayer];
    const ok = wallLine(this.world, state.localPlayer, x0, y0, x1, y1, p.credits).length;
    const g = this.overlay;
    wallLineTiles(x0, y0, x1, y1).forEach(([x, y], k) => {
      const color = k < ok ? COLORS.valid : COLORS.invalid;
      g.rect(x * TILE_PX + 1, y * TILE_PX + 1, TILE_PX - 2, TILE_PX - 2).fill({ color, alpha: 0.4 }).stroke({ width: 1.5, color });
    });
  }

  private drawScreenOverlay(state: ClientState) {
    const g = this.screen.clear();
    const d = state.drag;
    if (!d) return;
    const x = Math.min(d.x0, d.x1);
    const y = Math.min(d.y0, d.y1);
    const w = Math.abs(d.x1 - d.x0);
    const h = Math.abs(d.y1 - d.y0);
    if (w < 4 && h < 4) return;
    g.rect(x, y, w, h).fill({ color: 0x22c55e, alpha: 0.08 }).stroke({ width: 1, color: 0x4ade80 });
  }

  private drawTerrain() {
    const world = this.world;
    const g = this.terrain.clear();
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= world.w || y >= world.h ? -1 : world.terrain[y * world.w + x]);
    const isRoad = (t: number) => t === Terrain.Road || t === Terrain.Bridge;
    const isWater = (t: number) => t === Terrain.Water;
    const isLand = (t: number) => t >= 0 && t !== Terrain.Water;
    const trees: [number, number, number, number][] = [];
    // Thin strokes are gathered per colour and drawn in one path each.
    const tuftsDark: number[] = [];
    const tuftsLight: number[] = [];
    const pebblesDark: number[] = [];
    const pebblesLight: number[] = [];
    const ripples: number[] = [];
    const foam: number[] = [];
    const specks: [number, number, number][] = [];

    for (let y = 0; y < world.h; y++) {
      for (let x = 0; x < world.w; x++) {
        const i = y * world.w + x;
        const t = world.terrain[i];
        const px = x * TILE_PX;
        const py = y * TILE_PX;
        if (t === Terrain.Grass || t === Terrain.Forest) {
          // Soft patches of lighter and darker grass from two noise scales.
          const n = noise(x * 0.18, y * 0.18) * 0.65 + noise(x * 0.55, y * 0.55, 1) * 0.35;
          const base = t === Terrain.Forest ? COLORS.forestFloor : mix(COLORS.grassDark, COLORS.grassLight, n);
          g.rect(px, py, TILE_PX, TILE_PX).fill(base);
          if (t === Terrain.Grass) {
            const blades = 3 + Math.floor(hash(x, y, 2) * 3);
            for (let k = 0; k < blades; k++) {
              const bx = px + 3 + hash(x, y, 3 + k) * (TILE_PX - 6);
              const by = py + 5 + hash(x, y, 9 + k) * (TILE_PX - 8);
              const lean = (hash(x, y, 15 + k) - 0.5) * 3;
              const list = hash(x, y, 21 + k) > 0.5 ? tuftsLight : tuftsDark;
              list.push(bx, by, bx + lean, by - 3 - hash(x, y, 27 + k) * 2);
            }
            if (hash(x, y, 33) > 0.9) specks.push([px + 4 + hash(x, y, 34) * 24, py + 4 + hash(x, y, 35) * 24, hash(x, y, 36) > 0.5 ? 0xe9e4a8 : 0xd9c3e8]);
          }
        } else if (t === Terrain.Rock) {
          const tone = hash(x, y, 4) * 0.12;
          g.rect(px, py, TILE_PX, TILE_PX).fill(shade(COLORS.rock, tone - 0.06));
          const h = Math.floor(hash(x, y, 5) * 4);
          // Faceted boulders: a lit face on the upper left, a shaded one below.
          g.poly([px + 4, py + 22, px + 9 + h, py + 7, px + 20, py + 10, px + 27 - h, py + 24]).fill(COLORS.rockEdge);
          g.poly([px + 4, py + 22, px + 9 + h, py + 7, px + 17, py + 12, px + 13, py + 22]).fill(COLORS.rockLight);
          g.poly([px + 17, py + 12, px + 20, py + 10, px + 27 - h, py + 24, px + 18, py + 24]).fill({ color: 0x000000, alpha: 0.18 });
          // Cliff face: a shadow where the rock drops down to open ground below or to the right.
          const open = (t2: number) => t2 >= 0 && t2 !== Terrain.Rock;
          if (open(at(x, y + 1))) {
            g.rect(px, py + TILE_PX - 7, TILE_PX, 7).fill(COLORS.rockShadow);
            g.rect(px, py + TILE_PX - 9, TILE_PX, 2).fill({ color: COLORS.rockShadow, alpha: 0.4 });
          }
          if (open(at(x + 1, y))) g.rect(px + TILE_PX - 4, py, 4, TILE_PX).fill({ color: COLORS.rockShadow, alpha: 0.8 });
          if (open(at(x, y - 1))) g.rect(px, py, TILE_PX, 2).fill({ color: 0xffffff, alpha: 0.14 });
          if (open(at(x - 1, y))) g.rect(px, py, 2, TILE_PX).fill({ color: 0xffffff, alpha: 0.1 });
        } else if (t === Terrain.Water) {
          // Shallows where the water meets land, deeper further out.
          let near = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && isLand(at(x + dx, y + dy))) near++;
          const depth = Math.min(1, near / 3);
          const wave = noise(x * 0.3, y * 0.3, 7);
          g.rect(px, py, TILE_PX, TILE_PX).fill(mix(mix(COLORS.waterDeep, COLORS.water, wave), COLORS.waterShallow, depth * 0.8));
          if ((x * 3 + y * 5) % 3 === 0) {
            const ry = py + 8 + hash(x, y, 6) * 16;
            ripples.push(px + 5, ry + 2, px + 12, ry, px + 20, ry + 2, px + 27, ry);
          }
          // Foam along every edge that touches land.
          if (isLand(at(x, y - 1))) foam.push(px, py + 1.5, px + TILE_PX, py + 1.5);
          if (isLand(at(x, y + 1))) foam.push(px, py + TILE_PX - 1.5, px + TILE_PX, py + TILE_PX - 1.5);
          if (isLand(at(x - 1, y))) foam.push(px + 1.5, py, px + 1.5, py + TILE_PX);
          if (isLand(at(x + 1, y))) foam.push(px + TILE_PX - 1.5, py, px + TILE_PX - 1.5, py + TILE_PX);
        } else if (t === Terrain.Bridge) {
          // Planks run across the direction of travel; rails along the sides facing water.
          const horizontal = isRoad(at(x - 1, y)) || isRoad(at(x + 1, y));
          // Shadow on the water below.
          g.rect(px + 2, py + 3, TILE_PX, TILE_PX).fill({ color: 0x000000, alpha: 0.2 });
          g.rect(px, py, TILE_PX, TILE_PX).fill(COLORS.bridge);
          for (let k = 4; k < TILE_PX; k += 6) {
            if (horizontal) g.rect(px + k, py, 1.5, TILE_PX).fill(COLORS.bridgePlank);
            else g.rect(px, py + k, TILE_PX, 1.5).fill(COLORS.bridgePlank);
          }
          if (horizontal) {
            if (!isRoad(at(x, y - 1))) {
              g.rect(px, py, TILE_PX, 3).fill(COLORS.bridgeRail);
              g.rect(px, py, TILE_PX, 1).fill({ color: 0xffffff, alpha: 0.2 });
            }
            if (!isRoad(at(x, y + 1))) g.rect(px, py + TILE_PX - 3, TILE_PX, 3).fill(COLORS.bridgeRail);
          } else {
            if (!isRoad(at(x - 1, y))) {
              g.rect(px, py, 3, TILE_PX).fill(COLORS.bridgeRail);
              g.rect(px, py, 1, TILE_PX).fill({ color: 0xffffff, alpha: 0.2 });
            }
            if (!isRoad(at(x + 1, y))) g.rect(px + TILE_PX - 3, py, 3, TILE_PX).fill(COLORS.bridgeRail);
          }
        } else if (t === Terrain.Road) {
          g.rect(px, py, TILE_PX, TILE_PX).fill(mix(COLORS.road, COLORS.roadLight, noise(x * 0.4, y * 0.4, 8) * 0.6));
          const edge = (x2: number, y2: number) => {
            const n = at(x2, y2);
            return n >= 0 && !isRoad(n);
          };
          if (edge(x, y - 1)) g.rect(px, py, TILE_PX, 3).fill(COLORS.roadEdge);
          if (edge(x, y + 1)) g.rect(px, py + TILE_PX - 3, TILE_PX, 3).fill(COLORS.roadEdge);
          if (edge(x - 1, y)) g.rect(px, py, 3, TILE_PX).fill(COLORS.roadEdge);
          if (edge(x + 1, y)) g.rect(px + TILE_PX - 3, py, 3, TILE_PX).fill(COLORS.roadEdge);
          for (let k = 0; k < 4; k++) {
            const bx = px + 3 + hash(x, y, 40 + k) * (TILE_PX - 6);
            const by = py + 3 + hash(x, y, 50 + k) * (TILE_PX - 6);
            (k % 2 ? pebblesLight : pebblesDark).push(bx, by, bx + 1.6, by + 0.4);
          }
        }
        if (t === Terrain.Forest) {
          // A few trees per tile at stable pseudo-random spots, drawn after all floors so crowns overlap neighbours.
          const n = 2 + (i % 2);
          for (let k = 0; k < n; k++) {
            const hx = ((i * 53 + k * 97) % 89) / 89;
            const hy = ((i * 71 + k * 61) % 83) / 83;
            trees.push([px + 5 + hx * 22, py + 5 + hy * 22, 6 + ((i + k * 3) % 4), COLORS.canopy[(i + k) % 3]]);
          }
        }
      }
    }

    // Wet, darker bank on grass and road where it meets water.
    for (let y = 0; y < world.h; y++) {
      for (let x = 0; x < world.w; x++) {
        const t = world.terrain[y * world.w + x];
        if (t === Terrain.Water || t === Terrain.Rock || t === Terrain.Bridge) continue;
        const px = x * TILE_PX;
        const py = y * TILE_PX;
        const bank = { color: 0x14210f, alpha: 0.35 };
        if (isWater(at(x, y - 1))) g.rect(px, py, TILE_PX, 4).fill(bank);
        if (isWater(at(x, y + 1))) g.rect(px, py + TILE_PX - 4, TILE_PX, 4).fill(bank);
        if (isWater(at(x - 1, y))) g.rect(px, py, 4, TILE_PX).fill(bank);
        if (isWater(at(x + 1, y))) g.rect(px + TILE_PX - 4, py, 4, TILE_PX).fill(bank);
      }
    }

    const strokeSegs = (pts: number[], width: number, color: number, alpha: number) => {
      if (!pts.length) return;
      for (let k = 0; k < pts.length; k += 4) g.moveTo(pts[k], pts[k + 1]).lineTo(pts[k + 2], pts[k + 3]);
      g.stroke({ width, color, alpha });
    };
    strokeSegs(tuftsDark, 1.2, COLORS.tuftDark, 0.55);
    strokeSegs(tuftsLight, 1.2, COLORS.tuftLight, 0.45);
    strokeSegs(pebblesDark, 2, COLORS.roadDark, 0.7);
    strokeSegs(pebblesLight, 2, 0xa18d68, 0.6);
    for (const [sx, sy, c] of specks) g.circle(sx, sy, 1.2).fill({ color: c, alpha: 0.8 });
    // Ripples: two joined strokes, so they read as a little wave.
    if (ripples.length) {
      for (let k = 0; k < ripples.length; k += 8) {
        g.moveTo(ripples[k], ripples[k + 1]).lineTo(ripples[k + 2], ripples[k + 3]).lineTo(ripples[k + 4], ripples[k + 5]).lineTo(ripples[k + 6], ripples[k + 7]);
      }
      g.stroke({ width: 1, color: COLORS.waterEdge, alpha: 0.7 });
    }
    strokeSegs(foam, 2, COLORS.foam, 0.28);

    for (const [cx, cy, r] of trees) g.circle(cx + 2, cy + 3, r).fill({ color: 0x000000, alpha: 0.28 });
    for (const [cx, cy, r, c] of trees) {
      g.circle(cx, cy, r).fill(shade(c, -0.15));
      g.circle(cx - r * 0.2, cy - r * 0.25, r * 0.78).fill(c);
      g.circle(cx - r * 0.35, cy - r * 0.4, r * 0.4).fill({ color: shade(c, 0.35), alpha: 0.55 });
    }
    // Faint grid.
    for (let x = 0; x <= world.w; x++) g.moveTo(x * TILE_PX, 0).lineTo(x * TILE_PX, world.h * TILE_PX);
    for (let y = 0; y <= world.h; y++) g.moveTo(0, y * TILE_PX).lineTo(world.w * TILE_PX, y * TILE_PX);
    g.stroke({ width: 1, color: COLORS.grid, alpha: 0.07 });
  }

  private drawOre() {
    const world = this.world;
    const cw = Math.ceil(world.w / ORE_CHUNK);
    const ch = Math.ceil(world.h / ORE_CHUNK);
    if (this.oreDots.length !== world.ore.length || this.oreChunks.length !== cw * ch) {
      for (const g of this.oreChunks) g.destroy();
      this.oreChunks = [];
      for (let i = 0; i < cw * ch; i++) this.oreChunks.push(this.ore.addChild(new Graphics()));
      this.oreDots = new Uint8Array(world.ore.length).fill(255);
    }
    const dirty = new Set<number>();
    for (let i = 0; i < world.ore.length; i++) {
      const amount = world.ore[i];
      // Low bits: dot count. Bit 3: gem tile.
      const dots = amount ? Math.min(5, 1 + Math.floor(amount / 100)) | (world.gems[i] ? 8 : 0) : 0;
      if (dots === this.oreDots[i]) continue;
      this.oreDots[i] = dots;
      dirty.add(Math.floor(Math.floor(i / world.w) / ORE_CHUNK) * cw + Math.floor((i % world.w) / ORE_CHUNK));
    }
    for (const c of dirty) this.drawOreChunk(c % cw, Math.floor(c / cw), this.oreChunks[c]);
  }

  private drawOreChunk(cx: number, cy: number, g: Graphics) {
    const world = this.world;
    g.clear();
    for (let y = cy * ORE_CHUNK; y < Math.min(world.h, (cy + 1) * ORE_CHUNK); y++) {
      for (let x = cx * ORE_CHUNK; x < Math.min(world.w, (cx + 1) * ORE_CHUNK); x++) {
        const i = y * world.w + x;
        const dots = this.oreDots[i] & 7;
        const gem = this.oreDots[i] & 8;
        if (!dots) continue;
        const px = x * TILE_PX;
        const py = y * TILE_PX;
        // Disturbed earth under the deposit, so ore sits in the ground instead of on it.
        g.circle(px + TILE_PX / 2, py + TILE_PX / 2 + 1, 12 + dots).fill({ color: gem ? 0x1d1740 : 0x3a2a10, alpha: 0.32 });
        for (let k = 0; k < dots; k++) {
          // Stable pseudo-random placement per tile.
          const hx = ((i * 73 + k * 151) % 97) / 97;
          const hy = ((i * 131 + k * 89) % 89) / 89;
          const r = 2.5 + (((i + k * 7) % 5) / 5) * 2.5;
          const ox = px + 6 + hx * 20;
          const oy = py + 6 + hy * 20;
          if (gem) {
            g.poly([ox, oy - r * 1.4, ox + r, oy, ox, oy + r * 1.4, ox - r, oy]).fill(COLORS.gem).stroke({ width: 1, color: COLORS.gemDark });
            // Facet: the lit upper-left half, and a glint.
            g.poly([ox, oy - r * 1.4, ox - r, oy, ox, oy]).fill({ color: 0xffffff, alpha: 0.4 });
            g.circle(ox - r * 0.3, oy - r * 0.5, 0.9).fill({ color: 0xffffff, alpha: 0.9 });
          } else {
            g.circle(ox + 0.8, oy + 1, r).fill({ color: 0x000000, alpha: 0.25 });
            g.circle(ox, oy, r).fill(COLORS.ore).stroke({ width: 1, color: COLORS.oreDark });
            g.circle(ox - r * 0.3, oy - r * 0.35, r * 0.4).fill({ color: 0xfff1b8, alpha: 0.8 });
          }
        }
      }
    }
  }

  private updateFog() {
    const world = this.world;
    const vis = this.visible;
    const exp = this.explored;
    const data = this.fogImage.data;
    const fw = world.w + FOG_MARGIN * 2;
    for (let y = 0; y < world.h; y++) {
      const row = (y + FOG_MARGIN) * fw + FOG_MARGIN;
      for (let x = 0; x < world.w; x++) {
        const i = y * world.w + x;
        data[(row + x) * 4 + 3] = vis[i] ? 0 : exp[i] ? 140 : 255;
      }
    }
    this.fogCtx.putImageData(this.fogImage, 0, 0);
    this.fogTexture.source.update();
  }

  get canvas() {
    return this.app.canvas;
  }
}

/** Top-left tile for a building footprint centred on the mouse. */
/** Gun angle for defenses. */
function aimOf(e: Entity): number {
  return Math.atan2(e.ay, e.ax);
}

/** Defenses stop firing at low power; they are drawn dimmed then. */
function isOffline(world: World, e: Entity): boolean {
  return buildingDef(e).category === 'defense' && isPowerShort(world, world.players[e.owner]);
}

export function placementOrigin(state: ClientState, camera: Camera, w: number, h: number) {
  const wx = state.mouse.x + camera.x;
  const wy = state.mouse.y + camera.y;
  return {
    tx: Math.floor(wx / TILE_PX - w / 2 + 0.5),
    ty: Math.floor(wy / TILE_PX - h / 2 + 0.5),
  };
}
