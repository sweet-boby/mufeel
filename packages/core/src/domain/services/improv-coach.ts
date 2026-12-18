/**
 * 流行歌曲五步学习法——Step 5 间奏与尾奏安全即兴教练（Improv Coach，纯领域逻辑，零浏览器 API，零硬编码界面文案）。
 *
 * 核心职责：
 *   1. 计算五声音阶安全音区（大调 `[0,2,4,7,9]` / 小调 `[0,3,5,7,10]`）与当前和弦内音落脚点；
 *   2. 确定性生成 3–6 音 Call-and-Response 示范乐句（占窗口前半部分，留白后半部分给用户接龙）；
 *   3. 评估用户即兴演奏的安全音比例、强拍和弦内音落脚数、音高丰富度与语义徽章标签。
 */

import { CHORDS } from '../content/chords';
import type { ImprovWindow, SongChordSpan } from './song-blueprint';
import type { HarmonicQualityTag } from './step-coach';

export interface ImprovSafeZone {
  readonly pentatonicPcs: readonly number[];
  readonly chordTonePcs: readonly number[];
  readonly safeMidis: readonly number[];
  readonly landingMidis: readonly number[];
}

export interface CallResponseMotifNote {
  readonly midi: number;
  readonly beatOffset: number;
  readonly durBeats: number;
  readonly vel: number;
}

export interface CallResponseMotif {
  readonly windowId: string;
  readonly callNotes: readonly CallResponseMotifNote[];
  readonly callBeats: number;
  readonly responseStartBeat: number;
  readonly responseBeats: number;
}

export type ImprovBadgeTag =
  | 'harmonic-explorer'
  | 'pentatonic-flow'
  | 'groove-responder'
  | 'first-spark';

export interface ImprovTakeEvaluation {
  readonly safeRatioPct: number;
  readonly chordToneDownbeatHits: number;
  readonly pitchVariety: number;
  readonly totalNotes: number;
  readonly badgeTag: ImprovBadgeTag;
}

const MAJOR_PENTATONIC = [0, 2, 4, 7, 9] as const;
const MINOR_PENTATONIC = [0, 3, 5, 7, 10] as const;

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function qualityToChordIntervals(quality: HarmonicQualityTag): readonly number[] {
  switch (quality) {
    case 'power':
      return [0, 7];
    case 'dom7':
    case 'maj7':
    case 'min7':
    case 'dim':
    case 'aug':
    case 'sus2':
    case 'sus4':
    case 'min':
    case 'maj':
      return CHORDS[quality]?.semitones ?? [0, 4, 7];
  }
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createLcg(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * 计算给定调性与当前活动和弦下的「五声音阶安全音区 + 和弦内音落脚点」。
 */
export function computeImprovSafeZone(
  keyRoot: number,
  mode: 'major' | 'minor',
  activeChord:
    | SongChordSpan
    | { readonly rootPc: number; readonly quality: HarmonicQualityTag }
    | null
    | undefined,
  range: readonly [number, number] = [60, 84],
): ImprovSafeZone {
  const rootPc = mod12(keyRoot);
  const intervals = mode === 'minor' ? MINOR_PENTATONIC : MAJOR_PENTATONIC;
  const pentatonicPcs = intervals.map((off) => mod12(rootPc + off));
  const pentSet = new Set(pentatonicPcs);

  const chordTonePcs: number[] = [];
  if (activeChord !== null && activeChord !== undefined) {
    for (const off of qualityToChordIntervals(activeChord.quality)) {
      const pc = mod12(activeChord.rootPc + off);
      if (!chordTonePcs.includes(pc)) {
        chordTonePcs.push(pc);
      }
    }
  }
  const chordSet = new Set(chordTonePcs);

  const lo = Math.max(21, Math.min(108, Math.round(range[0])));
  const hi = Math.max(lo, Math.min(108, Math.round(range[1])));

  const safeMidis: number[] = [];
  const landingMidis: number[] = [];

  for (let m = lo; m <= hi; m += 1) {
    const pc = mod12(m);
    if (pentSet.has(pc)) {
      safeMidis.push(m);
    }
    if (chordSet.has(pc)) {
      landingMidis.push(m);
    }
  }

  return {
    pentatonicPcs,
    chordTonePcs,
    safeMidis,
    landingMidis,
  };
}

/**
 * 确定性生成 3–6 音 Call-and-Response 即兴引导乐句，占据窗口前 2 小节（或前一半拍数），
 * 将后半窗口留给用户接龙回弹。
 */
export function generateCallResponseMotif(
  improvWindow: ImprovWindow,
  keyRoot: number,
  mode: 'major' | 'minor',
  seed = 1,
): CallResponseMotif {
  const barCount = Math.max(1, improvWindow.endBar - improvWindow.startBar + 1);
  const beatsPerBar = Math.max(1, Math.round(improvWindow.beatDur / barCount));
  const callBeats = Math.min(beatsPerBar * 2, Math.max(2, Math.floor(improvWindow.beatDur / 2)));
  const responseStartBeat = callBeats;
  const responseBeats = Math.max(1, improvWindow.beatDur - callBeats);

  const activeChord = improvWindow.chordSpans[0] ?? null;
  const zone = computeImprovSafeZone(keyRoot, mode, activeChord, [60, 79]);
  const pool = zone.safeMidis.length > 0 ? zone.safeMidis : [60, 62, 64, 67, 69, 72];
  const landingPool = zone.landingMidis.length > 0 ? zone.landingMidis : pool;

  const rng = createLcg((seed >>> 0) ^ hashString(improvWindow.windowId));
  const noteCount = 3 + Math.floor(rng() * 4); // 3..6 notes

  const startIdx = Math.min(
    pool.length - 1,
    Math.max(0, Math.floor(pool.length * 0.35 + (rng() - 0.5) * 2)),
  );
  const pickedMidis: number[] = [pool[startIdx]!];

  let curIdx = startIdx;
  for (let i = 1; i < noteCount - 1; i += 1) {
    const step = rng() < 0.5 ? 1 : -1;
    const jump = rng() < 0.25 ? 2 : 1;
    curIdx = Math.max(0, Math.min(pool.length - 1, curIdx + step * jump));
    pickedMidis.push(pool[curIdx]!);
  }

  // 最后一音优先落在靠近当前和弦内音的稳定落点上
  const lastTarget = pickedMidis[pickedMidis.length - 1]!;
  let bestLanding = landingPool[0]!;
  let bestDist = Infinity;
  for (const cand of landingPool) {
    const d = Math.abs(cand - lastTarget);
    if (d < bestDist) {
      bestDist = d;
      bestLanding = cand;
    }
  }
  pickedMidis.push(bestLanding);

  const stepBeat = Math.max(0.5, Math.min(1, callBeats / (noteCount + 0.5)));
  const callNotes: CallResponseMotifNote[] = pickedMidis.map((midi, idx) => {
    const isLast = idx === pickedMidis.length - 1;
    const beatOffset = Math.round(idx * stepBeat * 2) / 2;
    const durBeats = isLast
      ? Math.max(0.75, callBeats - beatOffset)
      : stepBeat;
    return {
      midi,
      beatOffset,
      durBeats,
      vel: isLast ? 0.85 : 0.72,
    };
  });

  return {
    windowId: improvWindow.windowId,
    callNotes,
    callBeats,
    responseStartBeat,
    responseBeats,
  };
}

/**
 * 评估一次即兴接龙演奏：统计安全音占比、强拍和弦内音落点次数、音高丰富度并授予语义徽章标签。
 */
export function evaluateImprovTake(
  playedNotes: readonly { readonly midi: number; readonly atSec: number }[],
  improvWindow: ImprovWindow,
  keyRoot: number,
  mode: 'major' | 'minor',
): ImprovTakeEvaluation {
  const totalNotes = playedNotes.length;
  if (totalNotes === 0) {
    return {
      safeRatioPct: 0,
      chordToneDownbeatHits: 0,
      pitchVariety: 0,
      totalNotes: 0,
      badgeTag: 'first-spark',
    };
  }

  const baseZone = computeImprovSafeZone(keyRoot, mode, null);
  const pentSet = new Set(baseZone.pentatonicPcs);
  const barCount = Math.max(1, improvWindow.endBar - improvWindow.startBar + 1);
  const totalSec = Math.max(0.5, improvWindow.endSec - improvWindow.startSec);
  const barSec = totalSec / barCount;
  const beatSec = totalSec / Math.max(1, improvWindow.beatDur);

  let safeCount = 0;
  let chordToneDownbeatHits = 0;
  const uniqueMidis = new Set<number>();

  for (const note of playedNotes) {
    uniqueMidis.add(note.midi);
    const pc = mod12(note.midi);

    // 定位当前时刻的活动和弦
    let activeSpan = improvWindow.chordSpans[0];
    for (const sp of improvWindow.chordSpans) {
      if (note.atSec >= sp.startSec - 0.08 && note.atSec <= sp.endSec + 0.08) {
        activeSpan = sp;
        break;
      }
    }

    const chordToneSet = new Set<number>();
    if (activeSpan !== undefined) {
      for (const off of qualityToChordIntervals(activeSpan.quality)) {
        chordToneSet.add(mod12(activeSpan.rootPc + off));
      }
    }

    if (pentSet.has(pc) || chordToneSet.has(pc)) {
      safeCount += 1;
    }

    if (chordToneSet.has(pc)) {
      const relFromWin = note.atSec - improvWindow.startSec;
      const nearestBarOffset = Math.abs(relFromWin - Math.round(relFromWin / barSec) * barSec);
      const nearChordStart =
        activeSpan !== undefined && Math.abs(note.atSec - activeSpan.startSec) <= beatSec * 0.55;
      if (nearestBarOffset <= beatSec * 0.55 || nearChordStart) {
        chordToneDownbeatHits += 1;
      }
    }
  }

  const safeRatioPct = Math.round((safeCount / totalNotes) * 100);
  const pitchVariety = uniqueMidis.size;

  let badgeTag: ImprovBadgeTag;
  if (chordToneDownbeatHits >= 2 && safeRatioPct >= 80) {
    badgeTag = 'harmonic-explorer';
  } else if (totalNotes >= 4 && safeRatioPct >= 75 && pitchVariety >= 3) {
    badgeTag = 'pentatonic-flow';
  } else if (totalNotes >= 2) {
    badgeTag = 'groove-responder';
  } else {
    badgeTag = 'first-spark';
  }

  return {
    safeRatioPct,
    chordToneDownbeatHits,
    pitchVariety,
    totalNotes,
    badgeTag,
  };
}
