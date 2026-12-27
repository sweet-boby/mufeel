/**
 * 盲听盲弹（blindplay）听觉优先 5 阶渐进路线（产品课程层，遵循 AGENTS.md 边界）：
 *   把原本平铺的 7+ 个正交参数（篇幅/小节/密度/左右手/倍速/引导梯度/错音模式）
 *   收拢为符合听觉内化规律的单向进阶路线（全部锁定 2 小节，绝不中途突然翻倍）：
 *     1. 听唱旋律（2 小节 · 右手单音 · 原速 · L1+ 首音锚定）
 *     2. 听找低音（2 小节 · 左手低音 · 0.75× · L1+ 首音锚定）
 *     3. 双手听合（2 小节 · 双手合奏 · 0.75× 自动递增提速 · L1+ 首音锚定）
 *     4. 纯耳盲弹（2 小节 · 双手合奏 · 原速 · L3 纯盲卡位）
 *     5. 和弦弹唱（2 小节 · 双手和弦丰富版 · 0.75× · L1 全引导）
 */

import type {
  BlindErrorMode,
  BlindGuidanceTier,
  BlindHandFocus,
  RepertoireBarsPerPhrase,
  RepertoireTextureMode,
} from '@yuegan/core';
import type { BlindTempoScale } from '../infrastructure/progress';
import type {
  BlindPhraseRange,
  BlindPracticeScope,
  BlindSongSegmentView,
} from '../questions/types';

export type BlindStageId =
  | 's1-ear-melody'
  | 's2-ear-bass'
  | 's3-ear-together'
  | 's4-pure-ear'
  | 's5-pop-play'
  | 's5-trad-full'
  | 'sh1-slow-guide'
  | 'sh2-tempo-guide'
  | 'sh3-semi-blind'
  | 'sh4-pure-blind';

export interface BlindStageParams {
  readonly scope: BlindPracticeScope;
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  readonly textureMode?: RepertoireTextureMode;
  readonly handFocus: BlindHandFocus;
  readonly tempoScale: BlindTempoScale;
  readonly tier: BlindGuidanceTier;
  readonly l3ErrorMode?: BlindErrorMode;
  readonly autoRamp?: boolean;
}

export interface BlindStageDef {
  readonly id: BlindStageId;
  readonly order: number;
  readonly shortLabelKey: string;
  readonly goalKey: string;
  readonly summaryKey: string;
  readonly passAccuracyPct: number;
  readonly params: BlindStageParams;
}

export interface BlindQuestionCapabilities {
  readonly pieceHands: 'rh' | 'lh' | 'both';
  readonly hasTexture: boolean;
  readonly hasBars: boolean;
}

export interface BlindActiveParamsSnapshot {
  readonly scope: BlindPracticeScope;
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  readonly textureMode?: RepertoireTextureMode;
  readonly handFocus: BlindHandFocus;
  readonly tempoScale: number;
  readonly tier: BlindGuidanceTier;
}

export type StitchNextAction =
  | {
      readonly kind: 'stitch-4bar';
      readonly labelKey: 'blindplay.stage.stitch4Bar';
      readonly startBar: number;
    }
  | {
      readonly kind: 'stitch-chorus';
      readonly labelKey: 'blindplay.stage.stitchChorus';
      readonly phraseRange: BlindPhraseRange;
    }
  | {
      readonly kind: 'stitch-full';
      readonly labelKey: 'blindplay.stage.stitchFull';
    };

export interface StitchNextInput {
  readonly scope: BlindPracticeScope;
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  readonly phraseIndex: number;
  readonly segments: readonly BlindSongSegmentView[];
  readonly phraseMastery: Readonly<Record<string, 0 | 1>>;
  readonly phraseRange?: BlindPhraseRange | null;
}

const POP_BOTH_STAGES: readonly BlindStageDef[] = [
  {
    id: 's1-ear-melody',
    order: 1,
    shortLabelKey: 'blindplay.stage.s1.short',
    goalKey: 'blindplay.stage.s1.goal',
    summaryKey: 'blindplay.stage.s1.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'rh',
      tempoScale: 1,
      tier: 'anchor',
    },
  },
  {
    id: 's2-ear-bass',
    order: 2,
    shortLabelKey: 'blindplay.stage.s2.short',
    goalKey: 'blindplay.stage.s2.goal',
    summaryKey: 'blindplay.stage.s2.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'lh',
      tempoScale: 0.75,
      tier: 'anchor',
    },
  },
  {
    id: 's3-ear-together',
    order: 3,
    shortLabelKey: 'blindplay.stage.s3.short',
    goalKey: 'blindplay.stage.s3.goal',
    summaryKey: 'blindplay.stage.s3.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'anchor',
      autoRamp: true,
    },
  },
  {
    id: 's4-pure-ear',
    order: 4,
    shortLabelKey: 'blindplay.stage.s4.short',
    goalKey: 'blindplay.stage.s4.goal',
    summaryKey: 'blindplay.stage.s4.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'blind',
      l3ErrorMode: 'gate',
    },
  },
  {
    id: 's5-pop-play',
    order: 5,
    shortLabelKey: 'blindplay.stage.s5.short',
    goalKey: 'blindplay.stage.s5.goal',
    summaryKey: 'blindplay.stage.s5.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'chords',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'guided',
    },
  },
];

const TRADITIONAL_BOTH_STAGES: readonly BlindStageDef[] = [
  {
    id: 's1-ear-melody',
    order: 1,
    shortLabelKey: 'blindplay.stage.s1.short',
    goalKey: 'blindplay.stage.trad.s1.goal',
    summaryKey: 'blindplay.stage.trad.s1.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'rh',
      tempoScale: 1,
      tier: 'anchor',
    },
  },
  {
    id: 's2-ear-bass',
    order: 2,
    shortLabelKey: 'blindplay.stage.s2.short',
    goalKey: 'blindplay.stage.trad.s2.goal',
    summaryKey: 'blindplay.stage.trad.s2.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'lh',
      tempoScale: 0.75,
      tier: 'anchor',
    },
  },
  {
    id: 's3-ear-together',
    order: 3,
    shortLabelKey: 'blindplay.stage.s3.short',
    goalKey: 'blindplay.stage.trad.s3.goal',
    summaryKey: 'blindplay.stage.trad.s3.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'anchor',
      autoRamp: true,
    },
  },
  {
    id: 's4-pure-ear',
    order: 4,
    shortLabelKey: 'blindplay.stage.s4.short',
    goalKey: 'blindplay.stage.trad.s4.goal',
    summaryKey: 'blindplay.stage.trad.s4.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'blind',
      l3ErrorMode: 'gate',
    },
  },
  {
    id: 's5-trad-full',
    order: 5,
    shortLabelKey: 'blindplay.stage.trad.s5.short',
    goalKey: 'blindplay.stage.trad.s5.goal',
    summaryKey: 'blindplay.stage.trad.s5.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'follow',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'blind',
      l3ErrorMode: 'gate',
    },
  },
];

function singleHandStages(hand: 'rh' | 'lh'): readonly BlindStageDef[] {
  return [
    {
      id: 'sh1-slow-guide',
      order: 1,
      shortLabelKey: 'blindplay.stage.sh1.short',
      goalKey: 'blindplay.stage.sh1.goal',
      summaryKey: 'blindplay.stage.sh1.summary',
      passAccuracyPct: 85,
      params: { scope: 'phrase', handFocus: hand, tempoScale: 0.75, tier: 'guided' },
    },
    {
      id: 'sh2-tempo-guide',
      order: 2,
      shortLabelKey: 'blindplay.stage.sh2.short',
      goalKey: 'blindplay.stage.sh2.goal',
      summaryKey: 'blindplay.stage.sh2.summary',
      passAccuracyPct: 85,
      params: { scope: 'phrase', handFocus: hand, tempoScale: 1, tier: 'guided' },
    },
    {
      id: 'sh3-semi-blind',
      order: 3,
      shortLabelKey: 'blindplay.stage.sh3.short',
      goalKey: 'blindplay.stage.sh3.goal',
      summaryKey: 'blindplay.stage.sh3.summary',
      passAccuracyPct: 85,
      params: { scope: 'phrase', handFocus: hand, tempoScale: 1, tier: 'fingering' },
    },
    {
      id: 'sh4-pure-blind',
      order: 4,
      shortLabelKey: 'blindplay.stage.sh4.short',
      goalKey: 'blindplay.stage.sh4.goal',
      summaryKey: 'blindplay.stage.sh4.summary',
      passAccuracyPct: 85,
      params: {
        scope: 'follow',
        handFocus: hand,
        tempoScale: 1,
        tier: 'blind',
        l3ErrorMode: 'gate',
      },
    },
  ];
}

const SINGLE_HAND_RH_STAGES = singleHandStages('rh');
const SINGLE_HAND_LH_STAGES = singleHandStages('lh');
const AUTO_RAMP_MATCH_TEMPOS: readonly number[] = [0.75, 0.9, 1];

export function stagesForBlindQuestion(caps: BlindQuestionCapabilities): readonly BlindStageDef[] {
  if (caps.pieceHands === 'both') {
    return caps.hasTexture ? POP_BOTH_STAGES : TRADITIONAL_BOTH_STAGES;
  }
  return caps.pieceHands === 'lh' ? SINGLE_HAND_LH_STAGES : SINGLE_HAND_RH_STAGES;
}

export function matchActiveBlindStage(
  current: BlindActiveParamsSnapshot,
  stages: readonly BlindStageDef[],
): BlindStageDef | null {
  for (const stage of stages) {
    const p = stage.params;
    if (current.scope !== p.scope) continue;
    if (current.handFocus !== p.handFocus) continue;
    if (current.tier !== p.tier) continue;
    if (p.autoRamp === true) {
      const tempoMatches = AUTO_RAMP_MATCH_TEMPOS.some(
        (scale) => Math.abs(current.tempoScale - scale) < 0.02,
      );
      if (!tempoMatches) continue;
    } else if (Math.abs(current.tempoScale - p.tempoScale) >= 0.02) {
      continue;
    }
    if (p.textureMode !== undefined && current.textureMode !== undefined) {
      if (current.textureMode !== p.textureMode) continue;
    }
    if (p.scope === 'phrase' && p.barsPerPhrase !== undefined && current.barsPerPhrase !== undefined) {
      if (current.barsPerPhrase !== p.barsPerPhrase) continue;
    }
    return stage;
  }
  return null;
}

function fourBarPairBucket(seg: BlindSongSegmentView): number {
  if (seg.startBar !== undefined && Number.isFinite(seg.startBar)) {
    return Math.floor(Math.max(0, seg.startBar - 1) / 4);
  }
  return Math.floor(Math.max(0, seg.phraseIndex) / 2);
}

/**
 * 渐进串句建议：在掌握 2 小节分句后自然引导串成 4 小节、连弹副歌、再到全曲跟弹，
 * 避免切换阶段时突然翻倍小节数造成认知过载。
 */
export function computeStitchNextAction(input: StitchNextInput): StitchNextAction | null {
  const { scope, barsPerPhrase, phraseIndex, segments, phraseMastery, phraseRange } = input;
  if (segments.length === 0) return null;

  const chorusSlices = segments.filter(
    (s) => s.isChorusHighlight === true || s.musicalSection === 'chorus',
  );
  const allChorusMastered =
    chorusSlices.length >= 2 &&
    chorusSlices.every((s) => phraseMastery[String(s.phraseIndex)] === 1);

  const masteredCount = segments.filter((s) => phraseMastery[String(s.phraseIndex)] === 1).length;

  // 已在副歌/A-B 区间跟弹且全部练熟 → 推荐串全曲
  if (scope === 'follow' && phraseRange !== null && phraseRange !== undefined) {
    const inRange = segments.filter(
      (s) => s.phraseIndex >= phraseRange.start && s.phraseIndex <= phraseRange.end,
    );
    if (inRange.length > 0 && inRange.every((s) => phraseMastery[String(s.phraseIndex)] === 1)) {
      return {
        kind: 'stitch-full',
        labelKey: 'blindplay.stage.stitchFull',
      };
    }
    return null;
  }

  // 4 小节及以上分句练熟 ≥4 句（或副歌全熟）→ 推荐串全曲
  if (scope === 'phrase' && barsPerPhrase !== undefined && barsPerPhrase >= 4) {
    if (masteredCount >= 4 || allChorusMastered) {
      return {
        kind: 'stitch-full',
        labelKey: 'blindplay.stage.stitchFull',
      };
    }
  }

  // 副歌全部切片（≥2 句）已掌握 → 推荐直接连弹整段副歌
  if (allChorusMastered && scope === 'phrase') {
    const firstChorusIdx = chorusSlices[0]!.phraseIndex;
    const lastChorusIdx = chorusSlices[chorusSlices.length - 1]!.phraseIndex;
    return {
      kind: 'stitch-chorus',
      labelKey: 'blindplay.stage.stitchChorus',
      phraseRange: { start: firstChorusIdx, end: lastChorusIdx },
    };
  }

  // 2 小节分句：当前句与同一 4 小节对的相邻句均已掌握 → 推荐合并为 4 小节连练
  if (scope === 'phrase' && barsPerPhrase === 2) {
    const cur = segments.find((s) => s.phraseIndex === phraseIndex);
    if (cur !== undefined && phraseMastery[String(cur.phraseIndex)] === 1) {
      const curBucket = fourBarPairBucket(cur);
      const sibling = segments.find(
        (s) =>
          (s.phraseIndex === cur.phraseIndex + 1 || s.phraseIndex === cur.phraseIndex - 1) &&
          fourBarPairBucket(s) === curBucket &&
          phraseMastery[String(s.phraseIndex)] === 1,
      );
      if (sibling !== undefined) {
        const curStartBar = cur.startBar ?? cur.phraseIndex * 2 + 1;
        const sibStartBar = sibling.startBar ?? sibling.phraseIndex * 2 + 1;
        return {
          kind: 'stitch-4bar',
          labelKey: 'blindplay.stage.stitch4Bar',
          startBar: Math.min(curStartBar, sibStartBar),
        };
      }
    }
  }

  return null;
}

export function recommendedNextStage(
  stages: readonly BlindStageDef[],
  currentStageId: BlindStageId | null,
  stageMastery: Readonly<Record<string, 0 | 1>>,
): BlindStageDef | null {
  if (stages.length === 0) return null;
  if (currentStageId !== null) {
    const idx = stages.findIndex((s) => s.id === currentStageId);
    if (idx >= 0) {
      if (idx + 1 < stages.length) {
        return stages[idx + 1]!;
      }
      return null;
    }
  }
  const firstUnmastered = stages.find((s) => stageMastery[s.id] !== 1);
  return firstUnmastered ?? stages[0]!;
}

/** 五度圈：按音高类（C=0..B=11）返回大调/自然小调最少升降号数量。 */
const MAJOR_SHARP_FLAT_COUNT: readonly number[] = [0, 5, 2, 3, 4, 1, 6, 1, 4, 3, 2, 5];

export interface WhiteKeyTransposeInfo {
  readonly semitones: number;
  readonly sharpFlatCount: number;
  readonly targetKeyIsMinor: boolean;
  readonly needsFriendlyKey: boolean;
}

/**
 * 计算将当前原调一键移到最亲手白键调（C 大调 / A 小调）的半音偏移，
 * 以及原调是否黑键过多（≥3 个升降号，建议提示新手切白键）。
 */
export function computeWhiteKeyTranspose(
  originalKeyRootMidi: number,
  keySignature?: string,
): WhiteKeyTransposeInfo {
  const pc = ((Math.round(originalKeyRootMidi) % 12) + 12) % 12;
  const targetKeyIsMinor =
    keySignature !== undefined && keySignature.toLowerCase().includes('min');
  const targetPc = targetKeyIsMinor ? 9 : 0;
  const relativeMajorPc = targetKeyIsMinor ? (pc + 3) % 12 : pc;
  const sharpFlatCount = MAJOR_SHARP_FLAT_COUNT[relativeMajorPc] ?? 0;

  let semitones = (targetPc - pc) % 12;
  if (semitones > 6) semitones -= 12;
  if (semitones <= -6) semitones += 12;

  return {
    semitones,
    sharpFlatCount,
    targetKeyIsMinor,
    needsFriendlyKey: sharpFlatCount >= 3,
  };
}
