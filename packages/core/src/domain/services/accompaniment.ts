/**
 * 伴奏规划：听感训练里的「干扰音」。
 *
 * 干扰音不再是随机噪声，而是和目标声部处在同一个调里的音乐：持续低/高音、和弦进行、
 * 琶音、一条独立的旋律。四种质感（texture）对应视频 006/007 里由简单到复杂的干扰。
 *
 * 三条不变量（性质测试逐条守住）：
 *   1. **不泄露答案**：伴奏只知道「目标音里最低/最高的那个音」（anchor），不知道目标的排列顺序，
 *      所以它的走势不可能照着目标的高低顺序来。
 *   2. **不与目标同音区**：低音干扰整体在 anchor 之下至少 gap 个半音，高音干扰在其之上；
 *      gap 就是「距离」——远 12、近 3。
 *   3. **同调**：目标音只取该调大调五声音阶，伴奏取该调的和弦与音阶，所以放在一起是协和的。
 *
 * 时间用「槽」表示：一槽 = 一个目标音的起音间隔。平台侧把槽换算成秒，core 不管节拍。
 */

import { numeralChordSemitones, numeralContent } from '../content/numerals';
import { SCALES } from '../content/scales';
import { createDrillSpec } from '../entities/drill-spec';
import type { Exercise } from '../entities/exercise';
import { pickOne, type RandomSource } from '../ports/random-source';
import type { Semitones } from '../value-objects/pitch';
import { createExerciseGenerator } from './exercise-generator';

export type AccompanimentSide = 'low' | 'high';
export type AccompanimentTexture = 'drone' | 'chords' | 'arpeggio' | 'melody';
export type AccompanimentDistance = 'far' | 'near';
export type ProgressionStyle = 'pop' | 'classic';

/** 距离 → 伴奏与最近目标音之间至少隔多少个半音。 */
export const ACCOMPANIMENT_GAP: Record<AccompanimentDistance, number> = { far: 12, near: 3 };

/** 两种和弦进行（级数 id，见 content/numerals.ts）。 */
export const PROGRESSIONS: Record<ProgressionStyle, readonly string[]> = {
  pop: ['I', 'V', 'vi', 'IV'],
  classic: ['I', 'IV', 'V', 'I'],
};

/** 采样覆盖的音域（C1–A7，相对 C4）。伴奏必须落在里面，否则要补采样。 */
export const ACCOMPANIMENT_SAMPLE_RANGE = { min: -36, max: 45 } as const;

/** 低音干扰时目标音的音域（G3–G5）与高音干扰时的音域（E2–G4）：给伴奏在另一侧留出空间。 */
export const TARGET_RANGE_BY_SIDE = {
  low: { min: -5, max: 19 },
  high: { min: -19, max: 5 },
} as const;

/** 大调五声音阶：目标音只取这五个音级，和伴奏的和弦不冲突。 */
const PENTATONIC = [0, 2, 4, 7, 9] as const;

export interface AccompanimentNote {
  /** 同时发声的音高（和弦有多个）。 */
  readonly pitches: readonly Semitones[];
  /** 起音位置，单位：槽。 */
  readonly at: number;
  /** 持续时长，单位：槽。 */
  readonly length: number;
}

export interface AccompanimentOptions {
  /** 调的主音，0..11（相对 C 的半音数）。 */
  readonly keyRoot: number;
  readonly side: AccompanimentSide;
  readonly texture: AccompanimentTexture;
  readonly distance: AccompanimentDistance;
  readonly progression: ProgressionStyle;
  /** 目标音个数 = 槽数。 */
  readonly slots: number;
  /** 目标音里最低（低音干扰）或最高（高音干扰）的音。伴奏只许知道这一个数。 */
  readonly anchor: Semitones;
}

export interface AccompanimentPlan {
  readonly notes: readonly AccompanimentNote[];
}

function voiceChord(
  root: number,
  shape: readonly number[],
  side: AccompanimentSide,
  bound: number,
): number[] {
  const notes = shape.map((step) => root + step);
  const bottom = Math.min(...notes);
  const top = Math.max(...notes);
  if (side === 'low') {
    const shift = Math.floor((bound - top) / 12) * 12;
    const placed = notes.map((note) => note + shift);
    const bass = root + shift - 12;
    return bass >= ACCOMPANIMENT_SAMPLE_RANGE.min ? [bass, ...placed] : placed;
  }
  const shift = Math.ceil((bound - bottom) / 12) * 12;
  return notes.map((note) => note + shift);
}

/** 以 tonic 为主音、落在 [low, high] 里的大调音阶音高（升序）。 */
function scalePitchesBetween(keyRoot: number, low: number, high: number): number[] {
  const semitones = SCALES['major']?.semitones.slice(0, 7) ?? [];
  const result: number[] = [];
  for (let octave = -5; octave <= 5; octave += 1) {
    for (const step of semitones) {
      const value = keyRoot + octave * 12 + step;
      if (value >= low && value <= high) result.push(value);
    }
  }
  return result.sort((a, b) => a - b);
}

export function planAccompaniment(options: AccompanimentOptions, random: RandomSource): AccompanimentPlan {
  const { keyRoot, side, texture, distance, progression, slots, anchor } = options;
  const gap = ACCOMPANIMENT_GAP[distance];
  const bound = side === 'low' ? anchor - gap : anchor + gap;
  const numerals = PROGRESSIONS[progression];
  const chordAt = (slot: number): number[] => {
    const id = numerals[slot % numerals.length] as string;
    return voiceChord(keyRoot + numeralContent(id).root, numeralChordSemitones(id), side, bound);
  };

  if (texture === 'drone') {
    // 持续音只有一个音：低音干扰取「不越过上界的最高主音」，高音干扰取「不越过下界的最低主音」。
    const pitch = side === 'low'
      ? keyRoot + Math.floor((bound - keyRoot) / 12) * 12
      : keyRoot + Math.ceil((bound - keyRoot) / 12) * 12;
    return { notes: [{ pitches: [pitch], at: 0, length: slots }] };
  }

  if (texture === 'chords') {
    return {
      notes: Array.from({ length: slots }, (_, slot) => ({ pitches: chordAt(slot), at: slot, length: 0.9 })),
    };
  }

  if (texture === 'arpeggio') {
    // 起音落在 .25/.5/.75：永远不与目标音（整数槽）同时起音。
    const notes: AccompanimentNote[] = [];
    for (let slot = 0; slot < slots; slot += 1) {
      const chord = chordAt(slot);
      const tones = chord.length > 3 ? chord.slice(-3) : chord;
      tones.forEach((pitch, index) => notes.push({ pitches: [pitch], at: slot + 0.25 * (index + 1), length: 0.3 }));
    }
    return { notes };
  }

  // melody：在调内的音阶上做级进为主的随机游走，起音在 .25 / .75。
  const pool = side === 'low'
    ? scalePitchesBetween(keyRoot, bound - 12, bound)
    : scalePitchesBetween(keyRoot, bound, bound + 12);
  let index = Math.floor(random.next() * pool.length);
  const notes: AccompanimentNote[] = [];
  for (let step = 0; step < slots * 2; step += 1) {
    notes.push({
      pitches: [pool[Math.min(index, pool.length - 1)] as number],
      at: 0.25 + step * 0.5,
      length: 0.45,
    });
    const move = pickOne([-2, -1, -1, 1, 1, 2], random);
    index = Math.max(0, Math.min(pool.length - 1, index + move));
  }
  return { notes };
}

export interface AccompaniedExerciseOptions {
  readonly noteCount: number;
  readonly side: AccompanimentSide;
  readonly texture: AccompanimentTexture;
  readonly distance: AccompanimentDistance;
  readonly progression: ProgressionStyle;
}

export interface AccompaniedExercisePlan {
  readonly exercise: Exercise;
  readonly keyRoot: number;
  readonly side: AccompanimentSide;
  readonly accompaniment: AccompanimentPlan;
}

/** 出一道带伴奏的排序题：先选调，目标音取该调五声音阶，再按目标的最低/最高音规划伴奏。 */
export function planAccompaniedExercise(
  options: AccompaniedExerciseOptions,
  random: RandomSource,
): AccompaniedExercisePlan {
  const keyRoot = Math.min(11, Math.floor(random.next() * 12));
  const range = TARGET_RANGE_BY_SIDE[options.side];
  const pool: Semitones[] = [];
  for (let value = range.min; value <= range.max; value += 1) {
    const degree = (((value - keyRoot) % 12) + 12) % 12;
    if ((PENTATONIC as readonly number[]).includes(degree)) pool.push(value);
  }
  const spec = createDrillSpec({
    noteCount: options.noteCount,
    spanPattern: 'unrestricted',
    range,
    pool,
    label: options.side,
  });
  const exercise = createExerciseGenerator(random).generate(spec, 'accompanied');
  const anchor = options.side === 'low' ? Math.min(...exercise.pitches) : Math.max(...exercise.pitches);
  const accompaniment = planAccompaniment(
    { ...options, keyRoot, slots: options.noteCount, anchor },
    random,
  );
  return { exercise, keyRoot, side: options.side, accompaniment };
}
