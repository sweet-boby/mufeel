/**
 * 听旋律配伴奏（Harmonize by Ear）纯领域服务。
 *
 * 听右手旋律小节，为每一小节配出最贴合的左手和弦级数（I / ii / IV / V / vi / i / iv / VI）。
 * 支持用真实罗兰电钢琴弹单音低音根音或完整三和弦（任意转位）匹配到对应级数。
 */

import { CHORDS } from '../content/chords';
import { NUMERALS, type Mode } from '../content/numerals';
import type { RandomSource } from '../ports/random-source';

export type HarmonizeTier =
  | 'two-chord'
  | 'three-chord'
  | 'pop-four'
  | 'full-diatonic'
  | 'minor-basic';

export interface HarmonizeBar {
  readonly melodyMidis: readonly number[];
  readonly melodyDurBeats: readonly number[];
  readonly targetNumeral: string;
  readonly acceptableNumerals: readonly string[];
}

export interface HarmonizeExercise {
  readonly tier: HarmonizeTier;
  readonly keyRoot: number;
  readonly mode: Mode;
  readonly bpm: number;
  readonly pool: readonly string[];
  readonly bars: readonly HarmonizeBar[];
}

export interface HarmonizeBarGrade {
  readonly barIndex: number;
  readonly chosen: string | null;
  readonly target: string;
  readonly correct: boolean;
}

export interface HarmonizeGradeSummary {
  readonly barGrades: readonly HarmonizeBarGrade[];
  readonly matchedBars: number;
  readonly totalBars: number;
  readonly isCorrect: boolean;
}

interface ProgressionSeed {
  readonly numerals: readonly string[];
  readonly mode: Mode;
}

const SEEDS_BY_TIER: Record<HarmonizeTier, { pool: readonly string[]; seeds: readonly ProgressionSeed[] }> = {
  'two-chord': {
    pool: ['I', 'V'],
    seeds: [
      { numerals: ['I', 'V', 'V', 'I'], mode: 'major' },
      { numerals: ['I', 'I', 'V', 'I'], mode: 'major' },
      { numerals: ['I', 'V', 'I', 'V'], mode: 'major' },
    ],
  },
  'three-chord': {
    pool: ['I', 'IV', 'V'],
    seeds: [
      { numerals: ['I', 'IV', 'V', 'I'], mode: 'major' },
      { numerals: ['I', 'IV', 'I', 'V'], mode: 'major' },
      { numerals: ['I', 'V', 'IV', 'I'], mode: 'major' },
    ],
  },
  'pop-four': {
    pool: ['I', 'IV', 'V', 'vi'],
    seeds: [
      { numerals: ['I', 'V', 'vi', 'IV'], mode: 'major' },
      { numerals: ['I', 'vi', 'IV', 'V'], mode: 'major' },
      { numerals: ['vi', 'IV', 'I', 'V'], mode: 'major' },
    ],
  },
  'full-diatonic': {
    pool: ['I', 'ii', 'IV', 'V', 'vi'],
    seeds: [
      { numerals: ['I', 'vi', 'ii', 'V'], mode: 'major' },
      { numerals: ['IV', 'V', 'vi', 'I'], mode: 'major' },
      { numerals: ['I', 'ii', 'V', 'I'], mode: 'major' },
    ],
  },
  'minor-basic': {
    pool: ['i', 'iv', 'V', 'VI'],
    seeds: [
      { numerals: ['i', 'VI', 'iv', 'V'], mode: 'minor' },
      { numerals: ['i', 'iv', 'V', 'i'], mode: 'minor' },
      { numerals: ['i', 'VI', 'V', 'i'], mode: 'minor' },
    ],
  },
};

const MELODY_CONTOURS: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 2, 1],
  [2, 1, 0, 1],
  [0, 2, 1, 0],
  [1, 2, 1, 0],
];

const DUR_PATTERNS: readonly (readonly number[])[] = [
  [1, 1, 1, 1],
  [1.5, 0.5, 1, 1],
  [1, 1, 1.5, 0.5],
];

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

function chordTonesInRange(keyRoot: number, numeral: string): readonly number[] {
  const def = NUMERALS[numeral];
  if (def === undefined) return [keyRoot, keyRoot + 4, keyRoot + 7];
  const semis = CHORDS[def.quality]?.semitones ?? [0, 4, 7];
  const base = keyRoot + def.root;
  return semis.map((s) => {
    let m = base + s;
    while (m < keyRoot) m += 12;
    while (m > keyRoot + 14) m -= 12;
    return m;
  });
}

function pick<T>(items: readonly T[], random: RandomSource): T {
  return items[Math.floor(random.next() * items.length) % items.length] as T;
}

export function generateHarmonizeExercise(
  tier: HarmonizeTier,
  random: RandomSource,
): HarmonizeExercise {
  const cfg = SEEDS_BY_TIER[tier];
  const seed = pick(cfg.seeds, random);
  // C4..F4 舒适调性中心
  const keyPool = [60, 62, 65, 67] as const;
  const keyRoot = pick(keyPool, random);

  const bars: HarmonizeBar[] = seed.numerals.map((targetNumeral, idx) => {
    const tones = chordTonesInRange(keyRoot, targetNumeral);
    const contour = pick(MELODY_CONTOURS, random);
    const durs = idx === seed.numerals.length - 1 ? [1, 1, 2] : pick(DUR_PATTERNS, random);
    const melodyMidis = durs.map((_, i) => {
      const slot = contour[i % contour.length] as number;
      return tones[slot % tones.length] as number;
    });
    return {
      melodyMidis,
      melodyDurBeats: durs,
      targetNumeral,
      acceptableNumerals: [targetNumeral],
    };
  });

  return {
    tier,
    keyRoot,
    mode: seed.mode,
    bpm: 84,
    pool: cfg.pool,
    bars,
  };
}

/**
 * 将用户在电钢琴上弹出的单音（低音根音）或完整三和弦（含转位）映射到候选级数池。
 */
export function matchMidiNotesToNumeral(
  playedMidis: readonly number[],
  keyRoot: number,
  pool: readonly string[],
): string | null {
  if (playedMidis.length === 0) return null;
  const pcs = [...new Set(playedMidis.map((m) => mod12(m - keyRoot)))];

  // 单音：直接按根音匹配（适合初学左手弹根音伴奏）
  if (pcs.length === 1) {
    const rootPc = pcs[0] as number;
    for (const numeral of pool) {
      if (NUMERALS[numeral]?.root === rootPc) {
        return numeral;
      }
    }
    return null;
  }

  // 多音：按和弦音级集合精确匹配（任意转位均有效）
  if (pcs.length >= 3) {
    for (const numeral of pool) {
      const def = NUMERALS[numeral];
      if (def === undefined) continue;
      const semis = CHORDS[def.quality]?.semitones ?? [0, 4, 7];
      const expected = new Set(semis.map((s) => mod12(def.root + s)));
      if (expected.size === pcs.length && pcs.every((p) => expected.has(p))) {
        return numeral;
      }
    }
  }
  return null;
}

export function gradeHarmonizeBars(
  exercise: HarmonizeExercise,
  chosenNumerals: readonly (string | null)[],
): HarmonizeGradeSummary {
  const barGrades: HarmonizeBarGrade[] = exercise.bars.map((bar, barIndex) => {
    const chosen = chosenNumerals[barIndex] ?? null;
    const correct = chosen !== null && bar.acceptableNumerals.includes(chosen);
    return { barIndex, chosen, target: bar.targetNumeral, correct };
  });
  const matchedBars = barGrades.filter((g) => g.correct).length;
  return {
    barGrades,
    matchedBars,
    totalBars: exercise.bars.length,
    isCorrect: matchedBars === exercise.bars.length,
  };
}
