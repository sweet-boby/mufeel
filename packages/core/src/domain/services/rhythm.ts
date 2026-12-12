/**
 * 节奏与拍感模块（Rhythm & Groove）纯领域服务。
 *
 * 负责 6 个渐进难度的节奏型生成（注入 `RandomSource`，可复现）
 * 以及基于贪心最近拍点匹配的毫秒级击键评估（`hit` / `early` / `late` / `miss`）。
 */

import type { RandomSource } from '../ports/random-source';

export type RhythmTimeSig = '4/4' | '3/4' | '6/8';

export type RhythmLevelTier =
  | 'quarters'
  | 'eighths'
  | 'waltz'
  | 'syncopated'
  | 'sixteenths'
  | 'compound';

export interface RhythmBeatEvent {
  /** 相对节奏型起点的拍位（以四分音符 = 1 拍计量，6/8 以八分音符 = 0.5 拍计量）。 */
  readonly beatPos: number;
  readonly durBeats: number;
  readonly accent: boolean;
}

export interface RhythmPattern {
  readonly tier: RhythmLevelTier;
  readonly timeSig: RhythmTimeSig;
  /** 每小节拍数（4/4 -> 4，3/4 -> 3，6/8 -> 3（按每大拍 1.5 拍计共 3 四分拍 = 6 八分））。 */
  readonly beatsPerBar: number;
  readonly bars: number;
  readonly bpm: number;
  readonly events: readonly RhythmBeatEvent[];
}

export type RhythmVerdict = 'hit' | 'early' | 'late' | 'miss';

export interface RhythmTapEval {
  readonly targetMs: number;
  readonly tapMs: number | null;
  /** 正值表示偏慢（晚），负值表示抢拍（早）。 */
  readonly offsetMs: number | null;
  readonly verdict: RhythmVerdict;
}

export interface RhythmSummary {
  readonly accuracyPct: number;
  readonly meanAbsOffsetMs: number | null;
  readonly onBeatCount: number;
  readonly totalTargets: number;
  readonly extraTaps: number;
  readonly isCorrect: boolean;
  readonly evals: readonly RhythmTapEval[];
}

interface BarTemplate {
  readonly beats: readonly number[];
}

const QUARTER_BARS: readonly BarTemplate[] = [
  { beats: [0, 1, 2, 3] },
  { beats: [0, 2, 3] },
  { beats: [0, 1, 2] },
  { beats: [0, 2] },
];

const EIGHTH_BARS: readonly BarTemplate[] = [
  { beats: [0, 0.5, 1, 2, 3] },
  { beats: [0, 1, 1.5, 2, 3] },
  { beats: [0, 1, 2, 2.5, 3] },
  { beats: [0, 0.5, 1, 2, 2.5, 3] },
];

const WALTZ_BARS: readonly BarTemplate[] = [
  { beats: [0, 1, 2] },
  { beats: [0, 1.5, 2] },
  { beats: [0, 1, 1.5, 2] },
  { beats: [0, 2] },
];

const SYNCOPATED_BARS: readonly BarTemplate[] = [
  { beats: [0, 1.5, 2, 3] },
  { beats: [0, 1, 2.5, 3] },
  { beats: [0, 0.5, 1.5, 3] },
  { beats: [0, 1.5, 3] },
];

const SIXTEENTH_BARS: readonly BarTemplate[] = [
  { beats: [0, 0.5, 0.75, 1, 2, 3] },
  { beats: [0, 0.75, 1, 2, 2.5, 2.75, 3] },
  { beats: [0, 1, 1.5, 1.75, 2, 3] },
  { beats: [0, 0.25, 0.5, 1, 2, 2.75, 3] },
];

const COMPOUND_BARS: readonly BarTemplate[] = [
  { beats: [0, 0.5, 1, 1.5, 2.5] },
  { beats: [0, 1, 1.5, 2, 2.5] },
  { beats: [0, 0.5, 1, 1.5, 2, 2.5] },
  { beats: [0, 1, 1.5, 2.5] },
];

function pickTemplate(list: readonly BarTemplate[], random: RandomSource): BarTemplate {
  const idx = Math.floor(random.next() * list.length) % list.length;
  return list[idx] as BarTemplate;
}

export function generateRhythmPattern(
  tier: RhythmLevelTier,
  random: RandomSource,
): RhythmPattern {
  const config: Record<
    RhythmLevelTier,
    { timeSig: RhythmTimeSig; beatsPerBar: number; bpm: number; pool: readonly BarTemplate[] }
  > = {
    quarters: { timeSig: '4/4', beatsPerBar: 4, bpm: 84, pool: QUARTER_BARS },
    eighths: { timeSig: '4/4', beatsPerBar: 4, bpm: 82, pool: EIGHTH_BARS },
    waltz: { timeSig: '3/4', beatsPerBar: 3, bpm: 92, pool: WALTZ_BARS },
    syncopated: { timeSig: '4/4', beatsPerBar: 4, bpm: 84, pool: SYNCOPATED_BARS },
    sixteenths: { timeSig: '4/4', beatsPerBar: 4, bpm: 74, pool: SIXTEENTH_BARS },
    compound: { timeSig: '6/8', beatsPerBar: 3, bpm: 76, pool: COMPOUND_BARS },
  };

  const { timeSig, beatsPerBar, bpm, pool } = config[tier];
  const bars = 2;
  const rawPositions: number[] = [];

  for (let bar = 0; bar < bars; bar += 1) {
    const tpl = pickTemplate(pool, random);
    for (const pos of tpl.beats) {
      rawPositions.push(bar * beatsPerBar + pos);
    }
  }

  const totalBeats = bars * beatsPerBar;
  const events: RhythmBeatEvent[] = rawPositions.map((beatPos, idx) => {
    const nextPos = rawPositions[idx + 1] ?? totalBeats;
    const durBeats = Math.max(0.25, nextPos - beatPos);
    const inBar = beatPos % beatsPerBar;
    return {
      beatPos,
      durBeats,
      accent: Math.abs(inBar) < 1e-6,
    };
  });

  return { tier, timeSig, beatsPerBar, bars, bpm, events };
}

export function patternTargetTimesMs(pattern: RhythmPattern): readonly number[] {
  const msPerBeat = 60_000 / pattern.bpm;
  return pattern.events.map((ev) => Math.round(ev.beatPos * msPerBeat));
}

export function evaluateRhythmTaps(
  pattern: RhythmPattern,
  tapOffsetsMs: readonly number[],
  hitWindowMs = 115,
  maxMatchMs = 240,
): RhythmSummary {
  const targets = patternTargetTimesMs(pattern);
  const sortedTaps = [...tapOffsetsMs].sort((a, b) => a - b);
  const usedTaps = new Set<number>();

  const evals: RhythmTapEval[] = targets.map((targetMs) => {
    let bestIdx = -1;
    let bestAbs = Infinity;
    for (let i = 0; i < sortedTaps.length; i += 1) {
      if (usedTaps.has(i)) continue;
      const abs = Math.abs((sortedTaps[i] as number) - targetMs);
      if (abs <= maxMatchMs && abs < bestAbs) {
        bestAbs = abs;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) {
      return { targetMs, tapMs: null, offsetMs: null, verdict: 'miss' };
    }
    usedTaps.add(bestIdx);
    const tapMs = sortedTaps[bestIdx] as number;
    const offsetMs = Math.round(tapMs - targetMs);
    const verdict: RhythmVerdict =
      Math.abs(offsetMs) <= hitWindowMs ? 'hit' : offsetMs < 0 ? 'early' : 'late';
    return { targetMs, tapMs, offsetMs, verdict };
  });

  const extraTaps = Math.max(0, sortedTaps.length - usedTaps.size);
  const onBeatCount = evals.filter((e) => e.verdict === 'hit').length;
  const matched = evals.filter((e) => e.offsetMs !== null);
  const meanAbsOffsetMs =
    matched.length > 0
      ? Math.round(matched.reduce((acc, e) => acc + Math.abs(e.offsetMs as number), 0) / matched.length)
      : null;

  const matchedScore = evals.reduce((acc, e) => {
    if (e.verdict === 'hit') return acc + 1;
    if (e.verdict === 'early' || e.verdict === 'late') return acc + 0.5;
    return acc;
  }, 0);
  const penalty = extraTaps * 0.25;
  const accuracyPct =
    targets.length > 0
      ? Math.max(0, Math.min(100, Math.round(((matchedScore - penalty) / targets.length) * 100)))
      : 100;

  return {
    accuracyPct,
    meanAbsOffsetMs,
    onBeatCount,
    totalTargets: targets.length,
    extraTaps,
    isCorrect: accuracyPct >= 75,
    evals,
  };
}
