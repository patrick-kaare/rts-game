import { describe, expect, it } from 'vitest';
import { generateMap, resolveSymmetry } from '../src/sim/map';
import { isPassable } from '../src/sim/data/terrain';
import { TERRAIN_OPTIONS } from '../src/sim/rules';

function reach(map: ReturnType<typeof generateMap>) {
  const { w, h, terrain } = map;
  const seen = new Uint8Array(w * h);
  const stack = [map.starts[0].y * w + map.starts[0].x];
  seen[stack[0]] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]) {
      if (j >= 0 && !seen[j] && isPassable(terrain[j])) {
        seen[j] = 1;
        stack.push(j);
      }
    }
  }
  return seen;
}

describe('symmetry', () => {
  it('falls back to a free map for odd player counts', () => {
    expect(resolveSymmetry('mirror', 3)).toBe('free');
    expect(resolveSymmetry('point', 5)).toBe('free');
    expect(resolveSymmetry('auto', 4)).toBe('point');
    expect(resolveSymmetry('free', 4)).toBe('free');
  });

  describe.each(TERRAIN_OPTIONS)('%s terrain', (style) => {
    for (const sym of ['point', 'mirror'] as const) {
      for (const players of [2, 4, 6, 8, 10]) {
        it(`${sym} maps are exact for ${players} players`, () => {
          for (let seed = 1; seed <= 8; seed++) {
            const map = generateMap(seed * 37, players, 'auto', style, true, sym);
            const { w, h } = map;
            const twin = (x: number, y: number) => (sym === 'mirror' ? y * w + (w - 1 - x) : (h - 1 - y) * w + (w - 1 - x));
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const i = y * w + x;
                const j = twin(x, y);
                // Terrain after the connectivity pass can differ only where one half had an unreachable pocket; the layout itself must match.
                if (map.terrain[i] !== map.terrain[j] || map.ore[i] !== map.ore[j] || map.gems[i] !== map.gems[j]) {
                  throw new Error(`${sym} ${style} ${players}p seed ${seed}: tile ${x},${y} differs from its twin`);
                }
              }
            }
            // Every base has an exact twin with the same surroundings.
            const centres = map.starts.map((s) => `${s.x},${s.y}`);
            for (const s of map.starts) {
              const t = sym === 'mirror' ? { x: w - 1 - (s.x + 2), y: s.y } : { x: w - 1 - (s.x + 2), y: h - 1 - (s.y + 2) };
              expect(centres).toContain(`${t.x},${t.y}`);
            }
            const seen = reach(map);
            for (const s of map.starts) expect(seen[s.y * w + s.x]).toBe(1);
          }
        });
      }
    }
  });

  it('keeps the old point-symmetric maps unchanged by default', () => {
    const a = generateMap(123, 4, 'auto', 'rich', true);
    const b = generateMap(123, 4, 'auto', 'rich', true, 'point');
    expect(Array.from(a.terrain)).toEqual(Array.from(b.terrain));
    expect(a.starts).toEqual(b.starts);
  });
});
