/**
 * 盲弹赛后「和声与首调级数 X 光」纯领域分析服务。
 *
 * 仅在作答完成后的揭晓/复盘阶段调用（绝不在答题中泄音高）：
 * - `midiToSolfegeDegree`：将任意 MIDI 音映射为相对 `keyRoot` 的首调音级（数字与唱名）。
 * - `analyzePhraseHarmony`：将一段盲弹步骤按窗口聚类，推断各段最匹配的自然和弦级数（I / ii / iii / IV / V / vi）。
 * - `dominantMissedInterval`：从错音步骤中找出最常漏按/按错的旋律跨度对应的 `INTERVALS` id，驱动跨模块弱项直通车。
 */

import { CHORDS } from '../content/chords';
import { INTERVALS } from '../content/intervals';
import { NUMERALS } from '../content/numerals';
import type { BlindStepResult } from './blind-stream';
import type { BlindStep } from './fingering';

export interface SolfegeDegreeInfo {
  readonly semitone: number;
  readonly number: string;
  readonly solfege: string;
}

const SOLFEGE_TABLE: readonly SolfegeDegreeInfo[] = [
  { semitone: 0, number: '1', solfege: 'Do' },
  { semitone: 1, number: '♯1', solfege: 'Di' },
  { semitone: 2, number: '2', solfege: 'Re' },
  { semitone: 3, number: '♭3', solfege: 'Me' },
  { semitone: 4, number: '3', solfege: 'Mi' },
  { semitone: 5, number: '4', solfege: 'Fa' },
  { semitone: 6, number: '♯4', solfege: 'Fi' },
  { semitone: 7, number: '5', solfege: 'Sol' },
  { semitone: 8, number: '♭6', solfege: 'Le' },
  { semitone: 9, number: '6', solfege: 'La' },
  { semitone: 10, number: '♭7', solfege: 'Te' },
  { semitone: 11, number: '7', solfege: 'Ti' },
];

export function midiToSolfegeDegree(midi: number, keyRoot: number): SolfegeDegreeInfo {
  const semi = (((midi - keyRoot) % 12) + 12) % 12;
  return SOLFEGE_TABLE[semi] as SolfegeDegreeInfo;
}

export interface HarmonyChordSpan {
  readonly startStep: number;
  readonly endStep: number;
  readonly numeral: string;
  readonly rootOffset: number;
}

export interface PhraseHarmonyXRay {
  /** 每一步各音的首调信息（与 `step.notes` 顺序一致）。 */
  readonly stepDegrees: readonly (readonly SolfegeDegreeInfo[])[];
  /** 合并相邻相同和弦后的级数进行骨架。 */
  readonly chords: readonly HarmonyChordSpan[];
}

const DIATONIC_CANDIDATES = ['I', 'ii', 'iii', 'IV', 'V', 'vi'] as const;

function chordPitchClasses(numeral: string): readonly number[] {
  const def = NUMERALS[numeral];
  if (def === undefined) return [0, 4, 7];
  const semis = CHORDS[def.quality]?.semitones ?? [0, 4, 7];
  return semis.map((s) => (def.root + s) % 12);
}

function inferWindowNumeral(steps: readonly BlindStep[], keyRoot: number): string {
  const pcWeights = new Map<number, number>();
  let lowestMidi = Infinity;
  for (const step of steps) {
    const durWeight = Math.max(0.5, step.durBeats ?? 1);
    for (const note of step.notes) {
      const pc = (((note.midi - keyRoot) % 12) + 12) % 12;
      const bassBoost = note.hand === 'L' ? 1.8 : 1.0;
      pcWeights.set(pc, (pcWeights.get(pc) ?? 0) + durWeight * bassBoost);
      if (note.midi < lowestMidi) lowestMidi = note.midi;
    }
  }
  const lowestPc = Number.isFinite(lowestMidi) ? (((lowestMidi - keyRoot) % 12) + 12) % 12 : -1;

  let bestNumeral = 'I';
  let bestScore = -Infinity;
  for (const numeral of DIATONIC_CANDIDATES) {
    const pcs = chordPitchClasses(numeral);
    const rootPc = NUMERALS[numeral]?.root ?? 0;
    let score = 0;
    for (const [pc, w] of pcWeights) {
      if (pcs.includes(pc)) {
        score += pc === rootPc ? w * 1.45 : w;
      } else {
        score -= w * 0.25;
      }
    }
    if (lowestPc === rootPc) {
      score += 1.2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestNumeral = numeral;
    }
  }
  return bestNumeral;
}

export function analyzePhraseHarmony(
  steps: readonly BlindStep[],
  keyRoot: number,
  stepsPerChord = 4,
): PhraseHarmonyXRay {
  const stepDegrees = steps.map((step) =>
    step.notes.map((n) => midiToSolfegeDegree(n.midi, keyRoot)),
  );
  if (steps.length === 0) {
    return { stepDegrees, chords: [] };
  }

  const windowSize = Math.max(2, Math.round(stepsPerChord));
  const rawSpans: HarmonyChordSpan[] = [];
  for (let start = 0; start < steps.length; start += windowSize) {
    const end = Math.min(steps.length, start + windowSize);
    const slice = steps.slice(start, end);
    const numeral = inferWindowNumeral(slice, keyRoot);
    const rootOffset = NUMERALS[numeral]?.root ?? 0;
    const prev = rawSpans[rawSpans.length - 1];
    if (prev !== undefined && prev.numeral === numeral) {
      rawSpans[rawSpans.length - 1] = {
        startStep: prev.startStep,
        endStep: end,
        numeral,
        rootOffset,
      };
    } else {
      rawSpans.push({ startStep: start, endStep: end, numeral, rootOffset });
    }
  }

  return { stepDegrees, chords: rawSpans };
}

const SEMI_TO_INTERVAL_ID: Record<number, string> = (() => {
  const out: Record<number, string> = {};
  for (const [id, info] of Object.entries(INTERVALS)) {
    if (info.semitones >= 1 && info.semitones <= 12 && out[info.semitones] === undefined) {
      out[info.semitones] = id;
    }
  }
  return out;
})();

/**
 * 统计失误步中最常卡壳的旋律跳进音程（1..12 半音），返回 `INTERVALS` 中的 id；
 * 全对或无有效音程跨度时返回 null。
 */
export function dominantMissedInterval(
  steps: readonly BlindStep[],
  stepResults: readonly BlindStepResult[],
): string | null {
  const counts = new Map<string, number>();
  for (let i = 1; i < steps.length; i += 1) {
    const res = stepResults[i];
    if (res === undefined || res.clean) continue;
    const prevStep = steps[i - 1];
    const currStep = steps[i];
    if (prevStep === undefined || currStep === undefined) continue;
    const prevTop = Math.max(...prevStep.notes.map((n) => n.midi));
    const currTop = Math.max(...currStep.notes.map((n) => n.midi));
    const diff = Math.abs(currTop - prevTop);
    if (diff < 1 || diff > 12) continue;
    const intervalId = SEMI_TO_INTERVAL_ID[diff];
    if (intervalId !== undefined) {
      counts.set(intervalId, (counts.get(intervalId) ?? 0) + 1);
    }
  }

  let bestId: string | null = null;
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestId = id;
    }
  }
  return bestId;
}
