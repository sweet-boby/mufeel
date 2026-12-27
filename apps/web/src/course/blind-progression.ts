/**
 * 盲听盲弹（blindplay）进阶难度阶梯（产品课程层，遵循 AGENTS.md 边界）：
 *   把原本平铺的 7+ 个正交参数（篇幅/小节/织体/声部/倍速/引导梯度/错音模式）
 *   收拢为符合钢琴教学规律的单向进阶路线：
 *     1. 右手识曲（2 小节 · 先用最熟悉的右手主旋律建立耳朵校验）
 *     2. 左手低音（2 小节 · 慢速 0.75× 独立摸熟左手单音低音）
 *     3. 慢速合手（2 小节 · 0.75× 把前两阶练熟的右手旋律 + 左手低音原样合在一起）
 *     4. 原速脱键（2 小节 · 同一套双手按键提回原速 + L2 半盲仅看指法）
 *     5. 和弦进阶（2 小节 · 回到 0.75× 完整引导，升级成和弦丰富版）
 *     6. 完整盲弹（原速全曲跟弹 + 原曲完整版 + L3 纯盲卡位挑战）
 */

import type {
  BlindErrorMode,
  BlindGuidanceTier,
  BlindHandFocus,
  RepertoireBarsPerPhrase,
  RepertoireTextureMode,
} from '@yuegan/core';
import type { BlindTempoScale } from '../infrastructure/progress';
import type { BlindPracticeScope } from '../questions/types';

export type BlindStageId =
  | 's1-rh-melody'
  | 's2-lh-harmony'
  | 's3-slow-together'
  | 's4-tempo-fade'
  | 's5-full-texture'
  | 's6-blind-run'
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

const POP_BOTH_STAGES: readonly BlindStageDef[] = [
  {
    id: 's1-rh-melody',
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
      tier: 'guided',
    },
  },
  {
    id: 's2-lh-harmony',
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
      tier: 'guided',
    },
  },
  {
    id: 's3-slow-together',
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
      tier: 'guided',
    },
  },
  {
    id: 's4-tempo-fade',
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
      tier: 'fingering',
    },
  },
  {
    id: 's5-full-texture',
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
  {
    id: 's6-blind-run',
    order: 6,
    shortLabelKey: 'blindplay.stage.s6.short',
    goalKey: 'blindplay.stage.s6.goal',
    summaryKey: 'blindplay.stage.s6.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'follow',
      barsPerPhrase: 4,
      textureMode: 'full',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'blind',
      l3ErrorMode: 'gate',
    },
  },
];

const TRADITIONAL_BOTH_STAGES: readonly BlindStageDef[] = [
  {
    id: 's1-rh-melody',
    order: 1,
    shortLabelKey: 'blindplay.stage.s1.short',
    goalKey: 'blindplay.stage.s1.goal',
    summaryKey: 'blindplay.stage.trad.s1.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'rh',
      tempoScale: 1,
      tier: 'guided',
    },
  },
  {
    id: 's2-lh-harmony',
    order: 2,
    shortLabelKey: 'blindplay.stage.s2.short',
    goalKey: 'blindplay.stage.s2.goal',
    summaryKey: 'blindplay.stage.trad.s2.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'lh',
      tempoScale: 0.75,
      tier: 'guided',
    },
  },
  {
    id: 's3-slow-together',
    order: 3,
    shortLabelKey: 'blindplay.stage.s3.short',
    goalKey: 'blindplay.stage.s3.goal',
    summaryKey: 'blindplay.stage.trad.s3.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'guided',
    },
  },
  {
    id: 's4-tempo-fade',
    order: 4,
    shortLabelKey: 'blindplay.stage.s4.short',
    goalKey: 'blindplay.stage.s4.goal',
    summaryKey: 'blindplay.stage.trad.s4.summary',
    passAccuracyPct: 85,
    params: {
      scope: 'phrase',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'fingering',
    },
  },
  {
    id: 's6-blind-run',
    order: 5,
    shortLabelKey: 'blindplay.stage.s6.short',
    goalKey: 'blindplay.stage.s6.goal',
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
    if (Math.abs(current.tempoScale - p.tempoScale) >= 0.02) continue;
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
