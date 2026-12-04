import type { GameRules, MapSizeRule, SymmetryRule, TerrainRule } from './rules';

/**
 * Named maps for the lobby's map picker: a fixed seed plus the settings that shape it. Picking one just sets those rules, so
 * nothing else in the game needs to know about presets. With a fixed seed the same players always get the same map.
 * Point and mirror presets are exactly symmetric whenever the player count is even, which makes them fair.
 */
export interface MapPreset {
  id: string;
  name: string;
  text: string;
  seed: number;
  symmetry: SymmetryRule;
  terrain: TerrainRule;
  size: MapSizeRule;
}

export const MAP_PRESETS: MapPreset[] = [
  { id: 'crossroads', name: 'Crossroads', text: 'Rivers, roads and forests, rotated 180° so opposite bases match', seed: 4711, symmetry: 'point', terrain: 'rich', size: 'auto' },
  { id: 'valley', name: 'Mirror Valley', text: 'Rivers, roads and forests, left half mirrored onto the right', seed: 2024, symmetry: 'mirror', terrain: 'rich', size: 'auto' },
  { id: 'plains', name: 'Open Plains', text: 'Rock and water blobs, rotated 180°', seed: 31337, symmetry: 'point', terrain: 'classic', size: 'auto' },
  { id: 'fields', name: 'Fair Fields', text: 'Rock and water blobs, mirrored left to right', seed: 1234, symmetry: 'mirror', terrain: 'classic', size: 'auto' },
  { id: 'highlands', name: 'Highlands', text: 'A large rich map, rotated 180°', seed: 8080, symmetry: 'point', terrain: 'rich', size: 'large' },
  { id: 'skirmish', name: 'Skirmish', text: 'A small rich map, mirrored: quick games', seed: 777, symmetry: 'mirror', terrain: 'rich', size: 'small' },
];

/** Set the rules a preset stands for. */
export function applyPreset(rules: GameRules, preset: MapPreset): void {
  rules.seed = preset.seed;
  rules.symmetry = preset.symmetry;
  rules.terrain = preset.terrain;
  rules.mapSize = preset.size;
}

/** The preset the rules currently describe, if any. */
export function presetOf(rules: GameRules): MapPreset | undefined {
  return MAP_PRESETS.find((p) => p.seed === rules.seed && p.symmetry === rules.symmetry && p.terrain === rules.terrain && p.size === rules.mapSize);
}
