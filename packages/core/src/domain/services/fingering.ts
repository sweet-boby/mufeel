/**
 * 盲听盲弹（blindplay）的钢琴手位锚点、指法规划与乐句生成（纯领域逻辑，零浏览器 API）。
 *
 * 规则要点：
 *   1. 手位基准（HandAnchor）只描述黑键组几何地形（2 黑键组 / 3 黑键组）与音域边界，
 *      不含任何面向用户的音名文案；
 *   2. 五指固定手位将大调前五音 [0, 2, 4, 5, 7] 直接映射到 1..5 指，遇到黑键标为 'black'；
 *   3. 八度扩指 / 穿跨指关卡用 5 状态动态规划（Viterbi DP）求人体工学代价最小的 1..5 指序列，
 *      禁止非拇指反向交叉与超生理极限跨度；
 *   4. 双手模式支持左右手交替应答（both-alt）与左手低音+右手旋律齐奏（both-dyad / both-full）。
 */

import {
  blindPieceContent,
  songPhraseContent,
  type SongPhraseContent,
} from '../content/songs';
import { type RandomSource } from '../ports/random-source';
import { planMelody } from './melody';
import type { ParsedMidiPiece } from './midi-file';

export type Hand = 'L' | 'R';
export type Finger = 1 | 2 | 3 | 4 | 5;
export type FingerGesture = 'home' | 'black' | 'stretch' | 'cross';
export type BlackKeyGroup = 2 | 3;
export type BlindHandFocus = 'both' | 'rh' | 'lh';
export type HandSize = 'small' | 'medium' | 'large';
export type CoreFingeringEngineId = 'classic-v2' | 'ergonomic-v3';
export type FingeringEngineId = CoreFingeringEngineId | 'ackit-beam' | 'lumikey-ai';

export interface FingeringMetrics {
  readonly totalNotes: number;
  readonly crossings: number;
  readonly stretches: number;
  readonly blackShortFingers: number;
  readonly weakFingerAlternations: number;
  readonly maxSpanCm: number;
  readonly avgSpanCm: number;
  readonly handShifts: number;
  readonly anatomicalViolations: number;
  readonly ergonomicScore: number; // 0..100, higher is smoother
}

export interface FingeringDiffSummary {
  readonly totalComparedNotes: number;
  readonly changedNotes: number;
  readonly agreementPct: number; // 0..100
  readonly diffStepIndices: readonly number[];
}

export interface FingerOverrideInput {
  readonly stepIndex: number;
  readonly hand: Hand;
  readonly midi: number;
  readonly finger: Finger;
}

export interface RetagFingeringResult {
  readonly steps: readonly BlindStep[];
  readonly repairedCount: number;
}

export interface AnchorTopography {
  readonly hand: Hand;
  readonly blackGroup: BlackKeyGroup;
  readonly groupOffset: number;
  readonly rootIsBlack: boolean;
}

export interface AccompanyNoteEvent {
  readonly target: FingerNoteTarget;
  /** 相对所属主步起点的八分音符偏移拍数（0 = 同时发声，> 0 = 补间伴奏步）。 */
  readonly offsetBeats: number;
  readonly durBeats: number;
}

export interface HandAnchor {
  readonly hand: Hand;
  readonly rootMidi: number;
  readonly lowMidi: number;
  readonly highMidi: number;
  /** 基准白键所在黑键组：C/D/E 为 2 黑键组，F/G/A/B 为 3 黑键组。 */
  readonly blackGroup: BlackKeyGroup;
  /** 在该黑键组内的白键序号（2 黑键组 C=0, D=1, E=2；3 黑键组 F=0, G=1, A=2, B=3）。 */
  readonly groupOffset: number;
}

export interface FingerNoteTarget {
  readonly midi: number;
  readonly hand: Hand;
  readonly finger: Finger;
  readonly gesture: FingerGesture;
}

export interface BlindStep {
  /** 单音步长 1；双手齐奏或扩展和弦步按左手→右手排列。 */
  readonly notes: readonly FingerNoteTarget[];
  /** 可选节拍时长（八分音符拍数），用于真实曲谱播放与手指同步。 */
  readonly durBeats?: number;
  /** 单手分手练（handFocus = 'rh' | 'lh'）时由系统代弹的对侧伴奏音。 */
  readonly accompany?: readonly AccompanyNoteEvent[];
}

export type BlindPhraseMode =
  | 'rh-five'
  | 'lh-five'
  | 'rh-black'
  | 'rh-span'
  | 'lh-span'
  | 'both-alt'
  | 'both-dyad'
  | 'both-full';

export interface BlindPhraseOptions {
  readonly keyRoot: number;
  readonly mode: BlindPhraseMode;
  readonly length: number;
  readonly degrees: readonly string[];
  readonly chromatic?: number;
}

export interface BlindPhrasePlan {
  readonly keyRoot: number;
  readonly anchors: readonly HandAnchor[];
  readonly steps: readonly BlindStep[];
  readonly keyRange: readonly [number, number];
  /** 分手模式下落在首个主手音之前的引导伴奏。 */
  readonly leadInAccompany?: readonly AccompanyNoteEvent[];
  readonly pieceHands?: 'rh' | 'lh' | 'both';
}

const FINGERS: readonly Finger[] = [1, 2, 3, 4, 5];
const FIVE_FINGER_OFFSETS = [0, 2, 4, 5, 7] as const;
const BLACK_CHROMAS = new Set([1, 3, 6, 8, 10]);
const CONSONANT_MOD12 = new Set([0, 3, 4, 7, 8, 9]);
const FORBIDDEN_COST = 1_000_000;

/**
 * 标准钢琴键盘物理几何尺寸（厘米，参考 Steinway / Yamaha 88 键标准规格）：
 * - 白键中心距 `2.35 cm`（八度 7 个白键跨度 `16.45 cm`）；
 * - 黑键相对白键前部内缩 `yCm = -4.2 cm`，并保留真实 2 黑键组 / 3 黑键组的横向偏心偏移。
 */
const WHITE_KEY_WIDTH_CM = 2.35;
const BLACK_KEY_Y_CM = -4.2;

/** 八度内 12 个半音相对 C 键中心的横向物理坐标（以白键宽度 2.35 cm 为单位）。 */
const CHROMA_X_WHITE_UNITS: readonly number[] = [
  0.0, // C
  0.42, // C# (略偏 C|D 缝左侧)
  1.0, // D
  1.58, // D# (略偏 D|E 缝右侧)
  2.0, // E
  3.0, // F
  3.38, // F# (略偏 F|G 缝左侧)
  4.0, // G
  4.5, // G# (居中于 G|A 缝)
  5.0, // A
  5.62, // A# (略偏 A|B 缝右侧)
  6.0, // B
];

/** 三档手掌物理跨度参数（以 1–5 指最大可及横向距离与比例系数建模）。 */
const HAND_SIZE_SPEC: Readonly<
  Record<HandSize, { readonly scale: number; readonly maxOctaveSpanCm: number }>
> = {
  small: { scale: 0.88, maxOctaveSpanCm: 16.8 },
  medium: { scale: 1.0, maxOctaveSpanCm: 19.0 },
  large: { scale: 1.12, maxOctaveSpanCm: 21.2 },
};

/** 10 对指间相对 1–5 最大物理跨度的解剖比例系数（用于 2D 厘米空间舒适/极限判断）。 */
const PAIR_CM_RATIO: Readonly<Record<string, { readonly comf: number; readonly max: number }>> = {
  '1-2': { comf: 0.44, max: 0.62 },
  '1-3': { comf: 0.60, max: 0.76 },
  '1-4': { comf: 0.72, max: 0.86 },
  '1-5': { comf: 0.86, max: 1.0 },
  '2-3': { comf: 0.28, max: 0.44 },
  '2-4': { comf: 0.44, max: 0.60 },
  '2-5': { comf: 0.60, max: 0.76 },
  '3-4': { comf: 0.22, max: 0.34 },
  '3-5': { comf: 0.40, max: 0.54 },
  '4-5': { comf: 0.24, max: 0.36 },
};

/**
 * PIG 启发式同向指法转移先验代价矩阵（行 = prevFinger - 1，列 = currFinger - 1）：
 * 数值越低越符合真实钢琴家常用手法（优先自然邻指级进 1→2→3→4→5 与顺手跨度 1→3 / 2→4 / 3→5）。
 */
const PIG_SAME_DIR_PRIOR: readonly (readonly number[])[] = [
  // -> 1,    2,    3,    4,    5
  [0.8, -0.55, -0.25, 0.25, 0.15], // from 1
  [0.9, 0.6, -0.6, -0.15, 0.45], // from 2
  [0.9, 0.7, 0.6, -0.45, -0.2], // from 3
  [1.1, 0.8, 0.6, 0.75, -0.3], // from 4
  [1.2, 0.9, 0.7, 0.6, 0.85], // from 5
];

/**
 * PIG 启发式穿指 / 跨指统计先验代价（行 = prevFinger - 1，列 = currFinger - 1）：
 * 鼓励经典音阶与琶音手法（3→1、2→1、1→3、1→2），轻微抑制 4→1（黑键上进一步重罚）。
 */
const PIG_CROSS_PRIOR: readonly (readonly number[])[] = [
  // -> 1,   2,    3,   4,   5
  [2.5, -0.35, -0.6, 0.65, 3.0], // from 1 (1→3 跨指最常见)
  [-0.35, 2.5, 2.5, 2.5, 2.5], // from 2
  [-0.65, 2.5, 2.5, 2.5, 2.5], // from 3 (3→1 穿指最常见)
  [0.75, 2.5, 2.5, 2.5, 2.5], // from 4
  [3.0, 2.5, 2.5, 2.5, 2.5], // from 5
];

/** 返回给定 MIDI 琴键在真实 2D 钢琴键盘上的中心物理坐标（cm）。 */
export function keyPhysicalPosCm(midi: number): { readonly xCm: number; readonly yCm: number } {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12);
  const chroma = ((rounded % 12) + 12) % 12;
  const xUnits = octave * 7 + (CHROMA_X_WHITE_UNITS[chroma] as number);
  return {
    xCm: Math.round(xUnits * WHITE_KEY_WIDTH_CM * 1000) / 1000,
    yCm: BLACK_CHROMAS.has(chroma) ? BLACK_KEY_Y_CM : 0,
  };
}

/** 返回两颗 MIDI 琴键在真实 2D 钢琴键盘表面的欧氏物理距离（cm）。 */
export function physicalKeyDistanceCm(midiA: number, midiB: number): number {
  const a = keyPhysicalPosCm(midiA);
  const b = keyPhysicalPosCm(midiB);
  return Math.round(Math.hypot(a.xCm - b.xCm, a.yCm - b.yCm) * 1000) / 1000;
}

export function isBlackMidi(midi: number): boolean {
  return BLACK_CHROMAS.has(((midi % 12) + 12) % 12);
}

/** 根据基准 MIDI 音计算其所在钢琴黑键组地形（纯几何坐标，无音名）。 */
export function buildHandAnchor(hand: Hand, rootMidi: number, spanSemitones = 7): HandAnchor {
  const chroma = ((rootMidi % 12) + 12) % 12;
  const whiteChroma = isBlackMidi(rootMidi) ? chroma - 1 : chroma;
  let blackGroup: BlackKeyGroup = 2;
  let groupOffset = 0;

  if (whiteChroma <= 4) {
    blackGroup = 2;
    groupOffset = whiteChroma === 0 ? 0 : whiteChroma === 2 ? 1 : 2;
  } else {
    blackGroup = 3;
    groupOffset = whiteChroma === 5 ? 0 : whiteChroma === 7 ? 1 : whiteChroma === 9 ? 2 : 3;
  }

  return {
    hand,
    rootMidi,
    lowMidi: rootMidi,
    highMidi: rootMidi + spanSemitones,
    blackGroup,
    groupOffset,
  };
}

/** 提取纯几何黑键组触觉路标（不含音名，不泄音高）。 */
export function describeAnchorTopography(anchor: HandAnchor): AnchorTopography {
  return {
    hand: anchor.hand,
    blackGroup: anchor.blackGroup,
    groupOffset: anchor.groupOffset,
    rootIsBlack: isBlackMidi(anchor.rootMidi),
  };
}

function fiveFingerTarget(hand: Hand, midi: number, rootMidi: number): FingerNoteTarget {
  const offset = midi - rootMidi;
  let bestSlot = 0;
  let bestDist = Infinity;
  for (let i = 0; i < FIVE_FINGER_OFFSETS.length; i += 1) {
    const slotOffset = FIVE_FINGER_OFFSETS[i] as number;
    const dist = Math.abs(offset - slotOffset);
    if (dist < bestDist) {
      bestDist = dist;
      bestSlot = i;
    }
  }
  const finger = (hand === 'R' ? bestSlot + 1 : 5 - bestSlot) as Finger;
  return {
    midi,
    hand,
    finger,
    gesture: isBlackMidi(midi) ? 'black' : 'home',
  };
}

interface TransitionResult {
  readonly cost: number;
  readonly gesture: FingerGesture;
}

interface FingerPairSpan {
  readonly minComf: number;
  readonly ideal: number;
  readonly maxComf: number;
  readonly maxPrac: number;
  readonly stiffWeight: number;
}

/**
 * 基于钢琴人体工学（Parncutt / Jacobs 10 对指间解剖跨度矩阵）的舒适与极限半音表：
 * - 1-2 虎口张开最轻松（舒适至 5 半音、极限 7 半音）；
 * - 3-4 与 4-5 肌腱牵连最紧（高僵硬权重，严惩强行扩指）。
 */
const PAIR_SPAN: Record<string, FingerPairSpan> = {
  '1-2': { minComf: 1, ideal: 2, maxComf: 5, maxPrac: 7, stiffWeight: 0.7 },
  '1-3': { minComf: 2, ideal: 4, maxComf: 7, maxPrac: 9, stiffWeight: 0.8 },
  '1-4': { minComf: 3, ideal: 5, maxComf: 8, maxPrac: 10, stiffWeight: 0.9 },
  '1-5': { minComf: 5, ideal: 7, maxComf: 10, maxPrac: 12, stiffWeight: 0.9 },
  '2-3': { minComf: 1, ideal: 2, maxComf: 3, maxPrac: 5, stiffWeight: 1.0 },
  '2-4': { minComf: 2, ideal: 4, maxComf: 5, maxPrac: 7, stiffWeight: 1.2 },
  '2-5': { minComf: 4, ideal: 5, maxComf: 7, maxPrac: 9, stiffWeight: 1.1 },
  '3-4': { minComf: 1, ideal: 2, maxComf: 2, maxPrac: 4, stiffWeight: 2.5 },
  '3-5': { minComf: 2, ideal: 4, maxComf: 5, maxPrac: 6, stiffWeight: 1.5 },
  '4-5': { minComf: 1, ideal: 2, maxComf: 3, maxPrac: 4, stiffWeight: 2.1 },
};

function pairSpanOf(f1: Finger, f2: Finger): FingerPairSpan {
  const lo = Math.min(f1, f2);
  const hi = Math.max(f1, f2);
  if (lo === hi) {
    return { minComf: 0, ideal: 0, maxComf: 0, maxPrac: 0, stiffWeight: 1.0 };
  }
  return PAIR_SPAN[`${lo}-${hi}`] as FingerPairSpan;
}

/** 按手型大小（small / medium / large）缩放指间解剖跨度；小手保底 `1-5 maxPrac >= 12` 以确保标准八度可弹。 */
export function getScaledPairSpan(
  f1: Finger,
  f2: Finger,
  handSize: HandSize = 'medium',
): FingerPairSpan {
  const base = pairSpanOf(f1, f2);
  if (handSize === 'medium') return base;
  const lo = Math.min(f1, f2);
  const hi = Math.max(f1, f2);
  const { scale } = HAND_SIZE_SPEC[handSize];
  const ideal = Math.max(1, Math.round(base.ideal * (handSize === 'small' ? 0.92 : 1.08) * 2) / 2);
  const maxComf = Math.max(base.minComf, Math.round(base.maxComf * scale));
  let maxPrac = Math.max(maxComf, Math.round(base.maxPrac * scale));
  if (lo === 1 && hi === 5) {
    maxPrac = handSize === 'small' ? Math.max(12, maxPrac) : Math.max(14, maxPrac);
  }
  return {
    minComf: base.minComf,
    ideal,
    maxComf,
    maxPrac,
    stiffWeight: base.stiffWeight,
  };
}

function pairCmLimits(
  f1: Finger,
  f2: Finger,
  handSize: HandSize,
): { readonly comfCm: number; readonly maxCm: number } {
  const lo = Math.min(f1, f2);
  const hi = Math.max(f1, f2);
  const ratio = PAIR_CM_RATIO[`${lo}-${hi}`]!;
  const maxOct = HAND_SIZE_SPEC[handSize].maxOctaveSpanCm;
  return {
    comfCm: ratio.comf * maxOct,
    maxCm: ratio.max * maxOct,
  };
}

function handSpanSemitoneLimit(handSize: HandSize): number {
  return getScaledPairSpan(1, 5, handSize).maxPrac;
}

/** 估算某根手指按下某音时的手掌中心物理横坐标（cm），用于衡量把位稳定性与换把次数。 */
function estimatedHandCenterXCm(hand: Hand, midi: number, finger: Finger): number {
  const pos = keyPhysicalPosCm(midi);
  return pos.xCm + (hand === 'R' ? 3 - finger : finger - 3) * WHITE_KEY_WIDTH_CM;
}

/** 短指（大拇指 1 / 小指 5）落黑键的人体工学惩罚；长指（2/3/4）落黑键自然无罚分。 */
function shortFingerBlackPenalty(finger: Finger, midi: number): number {
  if (!isBlackMidi(midi)) return 0;
  if (finger === 1) return 7;
  if (finger === 5) return 4.5;
  return 0;
}

/** 弱指轻微固有偏好成本：无明显跨度优势时，旋律优先交给更有力独立的 1-2-3 指。 */
function fingerStrengthCost(finger: Finger): number {
  if (finger === 4) return 0.45;
  if (finger === 5) return 0.35;
  return 0;
}

/** classic-v2 转移代价：保持原逻辑不变，用于真实 A/B 对比与向后兼容测试。 */
function evaluateTransitionClassic(
  hand: Hand,
  prevMidi: number,
  prevFinger: Finger,
  currMidi: number,
  currFinger: Finger,
  prevDurBeats = 1,
): TransitionResult {
  const ds = currMidi - prevMidi;
  const df = hand === 'R' ? currFinger - prevFinger : prevFinger - currFinger;
  const blackPenalty = shortFingerBlackPenalty(currFinger, currMidi);
  const strength = fingerStrengthCost(currFinger);

  if (ds === 0) {
    // 慢音同音保持同指；快节奏（<= 0.75 八分拍）同音鼓励轮指换指（如 3->2 / 2->1）防手腕僵硬
    const isFastRepeat = prevDurBeats <= 0.75;
    if (isFastRepeat) {
      const repeatCost = df === 0 ? 2.2 : Math.abs(df) === 1 ? 0.35 : 1.1;
      return {
        cost: repeatCost + blackPenalty + strength,
        gesture: isBlackMidi(currMidi) ? 'black' : 'home',
      };
    }
    return {
      cost: (df === 0 ? 0 : 2.6) + blackPenalty + strength * 0.5,
      gesture: isBlackMidi(currMidi) ? 'black' : 'home',
    };
  }

  const absDs = Math.abs(ds);
  const sameDir = (ds > 0 && df > 0) || (ds < 0 && df < 0);

  if (absDs > 12) {
    return { cost: 16 + absDs * 0.6 + blackPenalty + strength, gesture: 'stretch' };
  }

  if (sameDir) {
    const span = pairSpanOf(prevFinger, currFinger);
    if (absDs > span.maxPrac) {
      return { cost: FORBIDDEN_COST, gesture: 'stretch' };
    }
    let spanCost: number;
    let isStretch = false;
    if (absDs > span.maxComf) {
      const over = absDs - span.maxComf;
      spanCost = 3.2 + over * over * 2.6 * span.stiffWeight;
      isStretch = true;
    } else if (absDs < span.minComf) {
      const under = span.minComf - absDs;
      spanCost = 1.6 + under * under * 1.4 * span.stiffWeight;
    } else {
      const dev = absDs - span.ideal;
      spanCost = dev * dev * 0.45 * span.stiffWeight;
    }
    // 3-4 / 4-5 指跨越白→黑键斜向伸缩额外加罚，避开肌腱别扭区
    const blackStretchExtra =
      isStretch && isBlackMidi(currMidi) !== isBlackMidi(prevMidi) && span.stiffWeight >= 2.0
        ? 2.2
        : 0;
    const gesture: FingerGesture = isStretch ? 'stretch' : isBlackMidi(currMidi) ? 'black' : 'home';
    return {
      cost: spanCost + blackStretchExtra + blackPenalty + strength,
      gesture,
    };
  }

  // 反向或同指跨音：只允许拇指 1 与 2/3/4 指之间的穿指/跨指，且跨度在 1..5 半音内
  const validThumbCross =
    ((prevFinger === 1 && currFinger >= 2 && currFinger <= 4) ||
      (currFinger === 1 && prevFinger >= 2 && prevFinger <= 4)) &&
    absDs >= 1 &&
    absDs <= 5;

  if (!validThumbCross) {
    return { cost: FORBIDDEN_COST, gesture: 'cross' };
  }

  // 拇指穿到黑键上极为别扭，严惩；白键向黑键 3/4 跨指相对顺手
  const crossBlackPenalty =
    currFinger === 1 && isBlackMidi(currMidi)
      ? 10
      : prevFinger === 1 && isBlackMidi(prevMidi)
        ? 4
        : 0;
  // 2/3 指穿指比 4 指穿指更顺手
  const finger4CrossExtra = prevFinger === 4 || currFinger === 4 ? 1.8 : 0;
  return {
    cost: 7.2 + absDs * 0.9 + crossBlackPenalty + finger4CrossExtra + strength,
    gesture: 'cross',
  };
}

/**
 * ergonomic-v3 转移代价（物理 2D `(xCm, yCm)` 几何 + 手型大小缩放 + PIG 统计先验）：
 * - 基于真实白键宽 `2.35cm` 与黑键纵深 `-4.2cm` 计算 2D 欧氏距离与横向跨度；
 * - 依据 `handSize`（small / medium / large）动态缩放舒适与极限跨度；
 * - 融入紧凑的 PIG 启发式指法转移先验矩阵，偏好自然级进与经典穿指（1→2→3→1 / 3→2→1→3 / 1→2→3→4→1）。
 */
export function evaluateErgonomicTransition(
  hand: Hand,
  prevMidi: number,
  prevFinger: Finger,
  currMidi: number,
  currFinger: Finger,
  prevDurBeats = 1,
  handSize: HandSize = 'medium',
): TransitionResult {
  const ds = currMidi - prevMidi;
  const df = hand === 'R' ? currFinger - prevFinger : prevFinger - currFinger;
  const prevBlack = isBlackMidi(prevMidi);
  const currBlack = isBlackMidi(currMidi);
  const blackPenalty =
    shortFingerBlackPenalty(currFinger, currMidi) +
    (!prevBlack && currBlack && (currFinger === 1 || currFinger === 5) ? 1.8 : 0);
  const strength = fingerStrengthCost(currFinger);

  if (ds === 0) {
    const isFastRepeat = prevDurBeats <= 0.75;
    if (isFastRepeat) {
      const repeatCost = df === 0 ? 2.4 : Math.abs(df) === 1 ? 0.25 : 1.15;
      return {
        cost: repeatCost + blackPenalty + strength,
        gesture: currBlack ? 'black' : 'home',
      };
    }
    return {
      cost: (df === 0 ? 0 : 2.8) + blackPenalty + strength * 0.5,
      gesture: currBlack ? 'black' : 'home',
    };
  }

  const absDs = Math.abs(ds);
  const posPrev = keyPhysicalPosCm(prevMidi);
  const posCurr = keyPhysicalPosCm(currMidi);
  const distCm = Math.hypot(posCurr.xCm - posPrev.xCm, posCurr.yCm - posPrev.yCm);
  const horizCm = Math.abs(posCurr.xCm - posPrev.xCm);
  const depthDiff = posCurr.yCm - posPrev.yCm; // < 0 表示白→黑向内伸入
  const maxReachSemitones = handSpanSemitoneLimit(handSize);
  const sameDir = (ds > 0 && df > 0) || (ds < 0 && df < 0);

  if (absDs > maxReachSemitones || horizCm > HAND_SIZE_SPEC[handSize].maxOctaveSpanCm + 0.8) {
    const overCm = Math.max(0, horizCm - HAND_SIZE_SPEC[handSize].maxOctaveSpanCm);
    return {
      cost: 15 + overCm * 1.4 + absDs * 0.45 + blackPenalty + strength,
      gesture: 'stretch',
    };
  }

  if (sameDir) {
    const span = getScaledPairSpan(prevFinger, currFinger, handSize);
    const cmLim = pairCmLimits(prevFinger, currFinger, handSize);
    if (absDs > span.maxPrac) {
      // 非连奏抬手跳进（仅在无合法连奏/穿指可达时启用）：代价远高于舒适连奏与穿指，但低于非拇指反向交叉
      const over = absDs - span.maxPrac;
      const liftPenalty = 34 + over * 4.5 + blackPenalty + strength;
      return { cost: liftPenalty, gesture: 'stretch' };
    }

    const idealCm = (span.ideal / 2) * WHITE_KEY_WIDTH_CM;
    const effectiveSpanCm = horizCm + Math.abs(depthDiff) * 0.22;
    let spanCost: number;
    let isStretch = false;
    if (absDs > span.maxComf || horizCm > cmLim.comfCm) {
      const overSemi = Math.max(0, absDs - span.maxComf);
      const overCm = Math.max(0, horizCm - cmLim.comfCm) / WHITE_KEY_WIDTH_CM;
      const over = Math.max(overSemi, overCm);
      spanCost = 3.0 + over * over * 2.4 * span.stiffWeight;
      isStretch = true;
    } else if (absDs < span.minComf) {
      const under = span.minComf - absDs;
      spanCost = 1.5 + under * under * 1.3 * span.stiffWeight;
    } else {
      const devCm = (effectiveSpanCm - idealCm) / WHITE_KEY_WIDTH_CM;
      spanCost = devCm * devCm * 0.42 * span.stiffWeight;
    }

    // 僵硬指对（3-4 / 4-5）从白键斜向伸入内缩黑键额外加罚
    const whiteToBlackStiff =
      depthDiff < -1.0 && span.stiffWeight >= 2.0 ? (isStretch ? 3.2 : 1.1) : 0;
    const pigPrior = (PIG_SAME_DIR_PRIOR[prevFinger - 1]?.[currFinger - 1] ?? 0) * 1.35;
    const gesture: FingerGesture = isStretch ? 'stretch' : currBlack ? 'black' : 'home';
    return {
      cost: Math.max(0, spanCost + whiteToBlackStiff + pigPrior + blackPenalty + strength),
      gesture,
    };
  }

  // 反向或同指跨音：仅允许拇指 1 与 2/3/4 穿指/跨指，且物理横向距离在手型可及范围内
  const maxCrossCm = 4.2 * WHITE_KEY_WIDTH_CM * HAND_SIZE_SPEC[handSize].scale;
  const validThumbCross =
    ((prevFinger === 1 && currFinger >= 2 && currFinger <= 4) ||
      (currFinger === 1 && prevFinger >= 2 && prevFinger <= 4)) &&
    absDs >= 1 &&
    absDs <= Math.max(5, Math.round(5 * HAND_SIZE_SPEC[handSize].scale)) &&
    horizCm <= maxCrossCm;

  if (!validThumbCross) {
    return { cost: FORBIDDEN_COST, gesture: 'cross' };
  }

  // 拇指落黑键极别扭；尤其重罚 4→1 黑键穿指
  const crossBlackPenalty =
    currFinger === 1 && currBlack
      ? prevFinger === 4
        ? 14.5
        : 10.5
      : prevFinger === 1 && prevBlack
        ? currFinger === 4
          ? 7.2
          : 4.2
        : 0;
  const finger4CrossExtra = prevFinger === 4 || currFinger === 4 ? 1.4 : 0;
  const pigCross = (PIG_CROSS_PRIOR[prevFinger - 1]?.[currFinger - 1] ?? 0) * 1.6;
  const distTerm = (distCm / WHITE_KEY_WIDTH_CM) * 0.65;
  return {
    cost: 6.4 + distTerm + crossBlackPenalty + finger4CrossExtra + pigCross + strength,
    gesture: 'cross',
  };
}

function evaluateTransition(
  hand: Hand,
  prevMidi: number,
  prevFinger: Finger,
  currMidi: number,
  currFinger: Finger,
  prevDurBeats = 1,
  engine: CoreFingeringEngineId = 'classic-v2',
  handSize: HandSize = 'medium',
): TransitionResult {
  if (engine === 'ergonomic-v3') {
    return evaluateErgonomicTransition(
      hand,
      prevMidi,
      prevFinger,
      currMidi,
      currFinger,
      prevDurBeats,
      handSize,
    );
  }
  return evaluateTransitionClassic(hand, prevMidi, prevFinger, currMidi, currFinger, prevDurBeats);
}

/** 二阶三音上下文代价：抑制「刚穿指就折返」、「4-5 弱指高频交替」并奖励「同把位稳态回落」与经典音阶穿指。 */
function trigramPenalty(
  prev2Midi: number,
  prev2Finger: Finger,
  prevMidi: number,
  prevFinger: Finger,
  prevGesture: FingerGesture,
  currMidi: number,
  currFinger: Finger,
  engine: CoreFingeringEngineId = 'classic-v2',
): number {
  let cost = 0;

  // 1) 刚完成穿指/跨指后立刻反方向折返（极其反人体工学）
  if (prevGesture === 'cross') {
    const dir1 = Math.sign(prevMidi - prev2Midi);
    const dir2 = Math.sign(currMidi - prevMidi);
    if (dir1 !== 0 && dir2 === -dir1) {
      cost += 22;
    }
  }

  // 2) 弱指连续高频交替（4-5-4 / 5-4-5 颤音疲劳，3-4-3 轻度惩罚）
  if (
    (prev2Finger === 4 && prevFinger === 5 && currFinger === 4) ||
    (prev2Finger === 5 && prevFinger === 4 && currFinger === 5)
  ) {
    cost += engine === 'ergonomic-v3' ? 5.2 : 3.8;
  } else if (prev2Finger === 3 && prevFinger === 4 && currFinger === 3) {
    cost += engine === 'ergonomic-v3' ? 1.8 : 1.2;
  }

  // 3) 把位锚定粘性：折返到 2 步前相同音高时保持相同手指（如 E-G-E-G 不飘把位）
  if (prev2Midi === currMidi && prevMidi !== currMidi) {
    cost += prev2Finger === currFinger ? -1.4 : 1.6;
  }

  // 4) ergonomic-v3：奖励经典音阶/琶音三连指型（1→2→3→1、3→2→1→3、1→2→3→4→1）
  if (engine === 'ergonomic-v3') {
    const dir1 = Math.sign(prevMidi - prev2Midi);
    const dir2 = Math.sign(currMidi - prevMidi);
    if (dir1 !== 0 && dir1 === dir2) {
      const pat = `${prev2Finger}-${prevFinger}-${currFinger}`;
      if (pat === '2-3-1' || pat === '3-1-2' || pat === '2-1-3' || pat === '1-3-2') {
        cost -= 1.3;
      } else if (pat === '3-4-1' || pat === '4-1-2' || pat === '1-4-3') {
        cost -= 0.7;
      } else if (pat === '1-2-3' || pat === '3-2-1' || pat === '2-3-4' || pat === '4-3-2') {
        cost -= 0.55;
      }
    }
  }

  return cost;
}

export interface FingeringSolveOptions {
  readonly pinnedFingers?: readonly (Finger | undefined)[];
  readonly phraseBreakIndices?: ReadonlySet<number>;
  /** 每个音的时值（八分音符拍数），用于快节奏同音轮指与长音句内自然换把。 */
  readonly durBeats?: readonly number[];
  /** 每个音同时伴随的同手和弦额外音个数，便于提前为和弦手型留出手指。 */
  readonly chordExtraCounts?: readonly number[];
  /** 领域核心指法引擎（默认 `'classic-v2'`）。 */
  readonly engine?: CoreFingeringEngineId;
  /** 演奏者手型尺寸（默认 `'medium'`）。 */
  readonly handSize?: HandSize;
}

/**
 * 为单手旋律分配符合钢琴人体工学的指法序列（v2 二阶 Viterbi 引擎）：
 * - 10 对指间解剖跨度矩阵（严格区分 1-2 虎口与 3-4 / 4-5 弱指跨度）；
 * - 短指（1 / 5）避黑键、长指（2 / 3 / 4）自然走黑键；
 * - 二阶三音上下文（抑制穿指即折返、抑制 4-5 连续交替、奖励同音回落稳把位）；
 * - 结合时值处理快音同音轮指、句内长音呼吸换把与和弦前瞻留指。
 */
export function assignSingleHandFingering(
  hand: Hand,
  midis: readonly number[],
  rootMidi: number,
  fiveFingerFixed: boolean,
  options?: FingeringSolveOptions,
): FingerNoteTarget[] {
  if (midis.length === 0) {
    return [];
  }
  const pinned = options?.pinnedFingers;
  const breaks = options?.phraseBreakIndices;
  const durBeats = options?.durBeats;
  const chordExtras = options?.chordExtraCounts;
  const engine: CoreFingeringEngineId = options?.engine ?? 'classic-v2';
  const handSize: HandSize = options?.handSize ?? 'medium';

  if (fiveFingerFixed) {
    return midis.map((midi, step) => {
      const base = fiveFingerTarget(hand, midi, rootMidi);
      const pin = pinned?.[step];
      return pin === undefined ? base : { ...base, finger: pin };
    });
  }

  const n = midis.length;
  const firstMidi = midis[0] as number;
  const firstIdeal = fiveFingerTarget(hand, firstMidi, rootMidi).finger;
  const firstPin = pinned?.[0];

  const chordReserveCost = (step: number, finger: Finger): number => {
    const extra = chordExtras?.[step] ?? 0;
    if (extra <= 0) return 0;
    return finger <= extra ? 8.5 : 0;
  };

  if (n === 1) {
    let bestF: Finger = firstIdeal;
    let bestC = Infinity;
    for (const f of FINGERS) {
      if (firstPin !== undefined && f !== firstPin) continue;
      const c =
        Math.abs(f - firstIdeal) * 0.6 +
        shortFingerBlackPenalty(f, firstMidi) +
        fingerStrengthCost(f) +
        chordReserveCost(0, f);
      if (c < bestC) {
        bestC = c;
        bestF = f;
      }
    }
    return [
      {
        midi: firstMidi,
        hand,
        finger: bestF,
        gesture: isBlackMidi(firstMidi) ? 'black' : 'home',
      },
    ];
  }

  const initCost: number[] = [0, 0, 0, 0, 0];
  for (let fi = 0; fi < 5; fi += 1) {
    const f = FINGERS[fi] as Finger;
    if (firstPin !== undefined && f !== firstPin) {
      initCost[fi] = FORBIDDEN_COST;
    } else {
      initCost[fi] =
        Math.abs(f - firstIdeal) * 0.6 +
        shortFingerBlackPenalty(f, firstMidi) +
        fingerStrengthCost(f) +
        chordReserveCost(0, f);
    }
  }

  // 二阶 DP：dp[step][prevIdx * 5 + currIdx]（每步仅 25 个状态，全曲求解 < 1ms）
  const dp: number[][] = Array.from({ length: n }, () => new Array<number>(25).fill(Infinity));
  const prevPrevChoice: number[][] = Array.from({ length: n }, () => new Array<number>(25).fill(0));
  const stepGestures: FingerGesture[][] = Array.from({ length: n }, () =>
    new Array<FingerGesture>(25).fill('home'),
  );

  const midi1 = midis[1] as number;
  const pin1 = pinned?.[1];
  const break1 = breaks?.has(1) === true;
  const prevDur0 = durBeats?.[0] ?? 1;
  for (let prevIdx = 0; prevIdx < 5; prevIdx += 1) {
    const prevFinger = FINGERS[prevIdx] as Finger;
    for (let currIdx = 0; currIdx < 5; currIdx += 1) {
      const currFinger = FINGERS[currIdx] as Finger;
      const stateIdx = prevIdx * 5 + currIdx;
      if (pin1 !== undefined && currFinger !== pin1) {
        dp[1]![stateIdx] = FORBIDDEN_COST;
        stepGestures[1]![stateIdx] = isBlackMidi(midi1) ? 'black' : 'home';
        continue;
      }
      const tr = evaluateTransition(hand, firstMidi, prevFinger, midi1, currFinger, prevDur0, engine, handSize);
      let c = tr.cost;
      let g = tr.gesture;
      if ((break1 || prevDur0 >= 2.0) && midi1 !== firstMidi) {
        const cap =
          (break1 ? 4.5 : 5.6) + shortFingerBlackPenalty(currFinger, midi1) + fingerStrengthCost(currFinger);
        if (c > cap) {
          c = cap;
          g = isBlackMidi(midi1) ? 'black' : 'home';
        }
      }
      dp[1]![stateIdx] = (initCost[prevIdx] as number) + c + chordReserveCost(1, currFinger);
      stepGestures[1]![stateIdx] = g;
    }
  }

  for (let step = 2; step < n; step += 1) {
    const prev2Midi = midis[step - 2] as number;
    const prevMidi = midis[step - 1] as number;
    const currMidi = midis[step] as number;
    const currPin = pinned?.[step];
    const isPhraseBreak = breaks?.has(step) === true;
    const prevDur = durBeats?.[step - 1] ?? 1;
    const allowBreathReset = isPhraseBreak || prevDur >= 2.0;

    for (let prevIdx = 0; prevIdx < 5; prevIdx += 1) {
      const prevFinger = FINGERS[prevIdx] as Finger;
      for (let currIdx = 0; currIdx < 5; currIdx += 1) {
        const currFinger = FINGERS[currIdx] as Finger;
        const stateIdx = prevIdx * 5 + currIdx;

        if (currPin !== undefined && currFinger !== currPin) {
          dp[step]![stateIdx] = FORBIDDEN_COST;
          prevPrevChoice[step]![stateIdx] = 0;
          stepGestures[step]![stateIdx] = isBlackMidi(currMidi) ? 'black' : 'home';
          continue;
        }

        const tr = evaluateTransition(hand, prevMidi, prevFinger, currMidi, currFinger, prevDur, engine, handSize);
        let baseCost = tr.cost;
        let baseGesture = tr.gesture;
        if (allowBreathReset && currMidi !== prevMidi) {
          const cap =
            (isPhraseBreak ? 4.5 : 5.6) +
            shortFingerBlackPenalty(currFinger, currMidi) +
            fingerStrengthCost(currFinger);
          if (baseCost > cap) {
            baseCost = cap;
            baseGesture = isBlackMidi(currMidi) ? 'black' : 'home';
          }
        }
        const reserve = chordReserveCost(step, currFinger);

        let bestTotal = Infinity;
        let bestPrev2 = 0;
        for (let prev2Idx = 0; prev2Idx < 5; prev2Idx += 1) {
          const prev2Finger = FINGERS[prev2Idx] as Finger;
          const prevStateIdx = prev2Idx * 5 + prevIdx;
          const prevDp = dp[step - 1]![prevStateIdx] as number;
          const prevGest = stepGestures[step - 1]![prevStateIdx] as FingerGesture;
          const tri = isPhraseBreak
            ? 0
            : trigramPenalty(
                prev2Midi,
                prev2Finger,
                prevMidi,
                prevFinger,
                prevGest,
                currMidi,
                currFinger,
                engine,
              );
          const total = prevDp + baseCost + reserve + tri;
          if (total < bestTotal) {
            bestTotal = total;
            bestPrev2 = prev2Idx;
          }
        }

        dp[step]![stateIdx] = bestTotal;
        prevPrevChoice[step]![stateIdx] = bestPrev2;
        stepGestures[step]![stateIdx] = baseGesture;
      }
    }
  }

  let bestState = 0;
  let bestFinalCost = Infinity;
  const lastRow = dp[n - 1] as number[];
  for (let s = 0; s < 25; s += 1) {
    const c = lastRow[s] as number;
    if (c < bestFinalCost) {
      bestFinalCost = c;
      bestState = s;
    }
  }

  const chosenIndices = new Array<number>(n).fill(0);
  const chosenGestures = new Array<FingerGesture>(n).fill('home');
  let prevIdx = Math.floor(bestState / 5);
  let currIdx = bestState % 5;
  chosenIndices[n - 1] = currIdx;
  chosenGestures[n - 1] = stepGestures[n - 1]![bestState] as FingerGesture;

  for (let step = n - 1; step >= 2; step -= 1) {
    const prev2Idx = prevPrevChoice[step]![prevIdx * 5 + currIdx] as number;
    chosenIndices[step - 1] = prevIdx;
    chosenGestures[step - 1] = stepGestures[step - 1]![prev2Idx * 5 + prevIdx] as FingerGesture;
    currIdx = prevIdx;
    prevIdx = prev2Idx;
  }
  chosenIndices[0] = prevIdx;
  chosenGestures[0] = isBlackMidi(firstMidi) ? 'black' : 'home';

  return midis.map((midi, step) => ({
    midi,
    hand,
    finger: FINGERS[chosenIndices[step] as number] as Finger,
    gesture: chosenGestures[step] as FingerGesture,
  }));
}

/** 每种盲弹模式推荐的手位基准音（保证教学梯度：白键→黑键→扩指→双手）。 */
export function recommendedRootsForMode(mode: BlindPhraseMode): readonly number[] {
  switch (mode) {
    case 'rh-five':
      return [60, 67];
    case 'lh-five':
      return [48, 43, 55];
    case 'rh-black':
      return [62, 69, 64, 65];
    case 'rh-span':
      return [60, 62, 65, 67];
    case 'lh-span':
      return [48, 45, 43, 50];
    case 'both-alt':
    case 'both-dyad':
      return [60, 67];
    case 'both-full':
      return [60, 62, 65, 67, 69];
  }
}

function clampToPianoStage(midi: number): number {
  let value = midi;
  while (value < 36) value += 12;
  while (value > 84) value -= 12;
  return value;
}

function ensureAtLeastOneBlackKey(
  pitches: number[],
  allowed: readonly number[],
  random: RandomSource,
): number[] {
  if (pitches.some(isBlackMidi)) {
    return pitches;
  }
  const blacks = allowed.filter(isBlackMidi);
  if (blacks.length === 0 || pitches.length < 2) {
    return pitches;
  }
  const result = [...pitches];
  const replaceIdx = Math.min(result.length - 1, Math.max(1, Math.floor(random.next() * (result.length - 1)) + 1));
  const current = result[replaceIdx] as number;
  let nearest = blacks[0] as number;
  let bestDist = Infinity;
  for (const candidate of blacks) {
    const dist = Math.abs(candidate - current);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = candidate;
    }
  }
  result[replaceIdx] = nearest;
  return result;
}

function pickConsonantBass(lhRoot: number, rhMidi: number): number {
  const candidates = [lhRoot, lhRoot + 5, lhRoot + 7];
  for (const bass of candidates) {
    if (bass >= rhMidi) continue;
    const diff = (((rhMidi - bass) % 12) + 12) % 12;
    if (CONSONANT_MOD12.has(diff)) {
      return bass;
    }
  }
  return lhRoot;
}

function rangeFromSteps(steps: readonly BlindStep[]): readonly [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const step of steps) {
    for (const note of step.notes) {
      if (note.midi < lo) lo = note.midi;
      if (note.midi > hi) hi = note.midi;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return [60, 72];
  }
  return [lo - 1, hi + 1];
}

/** 规划一条盲听盲弹乐句（含手位锚点、逐音指法、声部键盘范围）。 */
export function planBlindPhrase(options: BlindPhraseOptions, random: RandomSource): BlindPhrasePlan {
  const { keyRoot, mode, length, degrees, chromatic } = options;
  if (length < 1) {
    throw new Error(`盲弹乐句至少要有 1 步，收到 ${length}`);
  }

  if (mode === 'rh-five' || mode === 'lh-five' || mode === 'rh-black') {
    const hand: Hand = mode === 'lh-five' ? 'L' : 'R';
    const plan = planMelody(
      {
        keyRoot,
        degrees,
        length,
        ...(chromatic === undefined ? {} : { chromatic }),
      },
      random,
    );
    const rawPitches =
      mode === 'rh-black'
        ? ensureAtLeastOneBlackKey([...plan.pitches], plan.allowed, random)
        : [...plan.pitches];
    const pitches = rawPitches.map(clampToPianoStage);
    const targets = assignSingleHandFingering(hand, pitches, keyRoot, true);
    const steps: BlindStep[] = targets.map((t) => ({ notes: [t] }));
    const anchors = [buildHandAnchor(hand, keyRoot, 7)];
    return { keyRoot, anchors, steps, keyRange: rangeFromSteps(steps) };
  }

  if (mode === 'rh-span' || mode === 'lh-span') {
    const hand: Hand = mode === 'lh-span' ? 'L' : 'R';
    const plan = planMelody(
      {
        keyRoot,
        degrees,
        length,
        upperDo: true,
        leapy: true,
        ...(chromatic === undefined ? {} : { chromatic }),
      },
      random,
    );
    const pitches = plan.pitches.map(clampToPianoStage);
    const targets = assignSingleHandFingering(hand, pitches, keyRoot, false);
    const steps: BlindStep[] = targets.map((t) => ({ notes: [t] }));
    const anchors = [buildHandAnchor(hand, keyRoot, 12)];
    return { keyRoot, anchors, steps, keyRange: rangeFromSteps(steps) };
  }

  // 双手模式：右手在 keyRoot，左手在其低八度
  const rhRoot = clampToPianoStage(keyRoot);
  const lhRoot = clampToPianoStage(rhRoot - 12);

  if (mode === 'both-alt') {
    const lhCount = Math.max(1, Math.floor(length / 2));
    const rhCount = Math.max(1, length - lhCount);
    const lhPlan = planMelody({ keyRoot: lhRoot, degrees, length: lhCount }, random);
    const rhPlan = planMelody({ keyRoot: rhRoot, degrees, length: rhCount }, random);
    const lhTargets = assignSingleHandFingering('L', lhPlan.pitches, lhRoot, true);
    const rhTargets = assignSingleHandFingering('R', rhPlan.pitches, rhRoot, true);

    const alternate = random.next() < 0.5;
    const steps: BlindStep[] = [];
    if (alternate) {
      let li = 0;
      let ri = 0;
      while (li < lhTargets.length || ri < rhTargets.length) {
        if (li < lhTargets.length) {
          steps.push({ notes: [lhTargets[li] as FingerNoteTarget] });
          li += 1;
        }
        if (ri < rhTargets.length) {
          steps.push({ notes: [rhTargets[ri] as FingerNoteTarget] });
          ri += 1;
        }
      }
    } else {
      for (const target of lhTargets) steps.push({ notes: [target] });
      for (const target of rhTargets) steps.push({ notes: [target] });
    }
    const anchors = [buildHandAnchor('L', lhRoot, 7), buildHandAnchor('R', rhRoot, 7)];
    return { keyRoot: rhRoot, anchors, steps, keyRange: rangeFromSteps(steps) };
  }

  // both-dyad & both-full：左手低音支撑 + 右手旋律齐奏
  const isFull = mode === 'both-full';
  const rhPlan = planMelody(
    {
      keyRoot: rhRoot,
      degrees,
      length,
      ...(isFull ? { upperDo: true, leapy: true } : {}),
      ...(chromatic === undefined ? {} : { chromatic }),
    },
    random,
  );
  const rhTargets = assignSingleHandFingering('R', rhPlan.pitches, rhRoot, !isFull);

  const dyadIndices = new Set<number>([0]);
  if (length >= 3) {
    dyadIndices.add(Math.floor(length / 2));
  }
  if (length >= 5) {
    dyadIndices.add(length - 1);
  }

  const bassPitches: number[] = [];
  const bassStepPositions: number[] = [];
  for (let i = 0; i < rhTargets.length; i += 1) {
    if (dyadIndices.has(i)) {
      const rhMidi = (rhTargets[i] as FingerNoteTarget).midi;
      bassPitches.push(pickConsonantBass(lhRoot, rhMidi));
      bassStepPositions.push(i);
    }
  }
  const lhTargets = assignSingleHandFingering('L', bassPitches, lhRoot, true);
  const lhByStep = new Map<number, FingerNoteTarget>();
  for (let i = 0; i < bassStepPositions.length; i += 1) {
    lhByStep.set(bassStepPositions[i] as number, lhTargets[i] as FingerNoteTarget);
  }

  const steps: BlindStep[] = rhTargets.map((rhTarget, stepIdx) => {
    const lhTarget = lhByStep.get(stepIdx);
    return lhTarget === undefined ? { notes: [rhTarget] } : { notes: [lhTarget, rhTarget] };
  });

  const anchors = [
    buildHandAnchor('L', lhRoot, 7),
    buildHandAnchor('R', rhRoot, isFull ? 12 : 7),
  ];
  return { keyRoot: rhRoot, anchors, steps, keyRange: rangeFromSteps(steps) };
}

export interface SongPhrasePlan extends BlindPhrasePlan {
  readonly pieceId: string;
  readonly songId: string;
  readonly phraseId: string;
  readonly phraseIndex: number;
  readonly totalPhrases: number;
}

export interface FullSongSegment {
  readonly phraseId: string;
  readonly phraseIndex: number;
  readonly startStep: number;
  /** 不包含的结束步索引（half-open [startStep, endStep)）。 */
  readonly endStep: number;
}

export interface FullSongPlan extends BlindPhrasePlan {
  readonly pieceId: string;
  readonly songId: string;
  readonly totalPhrases: number;
  readonly segments: readonly FullSongSegment[];
}

export interface SongPlanOptions {
  /** 整曲移调半音数（如 -5..+6），保证整首八度平移维持声部关系后重新计算黑键指法。 */
  readonly transposeSemitones?: number;
  /** A-B 区间起止句号（包含两端，0-based）。 */
  readonly startPhrase?: number;
  readonly endPhrase?: number;
  /** 指定要串练的句号子集（如错句特训）。 */
  readonly phraseIndices?: readonly number[];
  /** 双手编配的分手练习焦点（both=双手合奏，rh=弹右手+系统代弹左手伴奏，lh=反之）。 */
  readonly handFocus?: BlindHandFocus;
  /** 领域核心指法引擎（默认 `'classic-v2'`）。 */
  readonly fingeringEngine?: CoreFingeringEngineId;
  /** 演奏者手型尺寸（默认 `'medium'`）。 */
  readonly handSize?: HandSize;
}

interface PiecePlanSource {
  readonly id: string;
  readonly songId: string;
  readonly keyRoot: number;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly phrases: readonly SongPhraseContent[];
}

function sourceFromBuiltInPiece(pieceId: string): PiecePlanSource {
  const piece = blindPieceContent(pieceId);
  if (piece.phraseIds.length === 0) {
    throw new Error(`曲目编配 ${pieceId} 没有分句`);
  }
  return {
    id: piece.id,
    songId: piece.songId,
    keyRoot: piece.keyRoot,
    hands: piece.hands,
    phrases: piece.phraseIds.map(songPhraseContent),
  };
}

function sourceFromParsedMidi(piece: ParsedMidiPiece): PiecePlanSource {
  if (piece.phrases.length === 0) {
    throw new Error(`曲目编配 ${piece.id} 没有分句`);
  }
  return {
    id: piece.id,
    songId: piece.id,
    keyRoot: piece.keyRoot,
    hands: piece.hands,
    phrases: piece.phrases,
  };
}

function assignChordExtras(
  hand: Hand,
  primary: FingerNoteTarget,
  extraMidis: readonly number[] | undefined,
): FingerNoteTarget[] {
  if (extraMidis === undefined || extraMidis.length === 0) {
    return [primary];
  }
  const used = new Set<Finger>([primary.finger]);
  const extras: FingerNoteTarget[] = [];
  for (const raw of extraMidis) {
    const midi = clampToPianoStage(raw);
    if (midi === primary.midi || extras.some((e) => e.midi === midi)) continue;
    const free = FINGERS.filter((f) => !used.has(f));
    if (free.length === 0) break;
    const diff = midi - primary.midi;
    const wantHigherFinger = hand === 'R' ? diff > 0 : diff < 0;
    const preferred = free.filter((f) =>
      wantHigherFinger ? f > primary.finger : f < primary.finger,
    );
    const pool = preferred.length > 0 ? preferred : free;
    const chosen = pool[0] as Finger;
    used.add(chosen);
    extras.push({
      midi,
      hand,
      finger: chosen,
      gesture: isBlackMidi(midi) ? 'black' : 'home',
    });
  }
  return [primary, ...extras].sort((a, b) => a.midi - b.midi);
}

/** 对整组乐句整体平移调性与八度归位（绝不破坏 lh < rh 相对音高），并执行跨句全局指法动态规划。 */
function solvePieceSequence(
  source: PiecePlanSource,
  selectedPhraseIndices: readonly number[],
  transposeSemitones = 0,
  handFocus: BlindHandFocus = 'both',
  fingeringEngine: CoreFingeringEngineId = 'classic-v2',
  handSize: HandSize = 'medium',
): FullSongPlan {
  const phrases = source.phrases;
  const indices =
    selectedPhraseIndices.length > 0 ? selectedPhraseIndices : phrases.map((_, i) => i);

  // 先基于整首原始音高范围做整组八度平移，保证移调时不改变任何相对音程关系
  let rawMin = Infinity;
  let rawMax = -Infinity;
  const baseShifted = source.keyRoot + transposeSemitones;
  for (const idx of indices) {
    const phrase = phrases[idx];
    if (phrase === undefined) continue;
    for (const step of phrase.steps) {
      if (step.lh !== undefined) {
        const m = baseShifted + step.lh;
        if (m < rawMin) rawMin = m;
        if (m > rawMax) rawMax = m;
      }
      if (step.rh !== undefined) {
        const m = baseShifted + step.rh;
        if (m < rawMin) rawMin = m;
        if (m > rawMax) rawMax = m;
      }
      for (const ex of step.lhExtra ?? []) {
        const m = baseShifted + ex;
        if (m < rawMin) rawMin = m;
        if (m > rawMax) rawMax = m;
      }
      for (const ex of step.rhExtra ?? []) {
        const m = baseShifted + ex;
        if (m < rawMin) rawMin = m;
        if (m > rawMax) rawMax = m;
      }
    }
  }

  let effectiveKeyRoot = baseShifted;
  if (Number.isFinite(rawMin) && Number.isFinite(rawMax)) {
    while (rawMin < 36 && rawMax + 12 <= 84) {
      effectiveKeyRoot += 12;
      rawMin += 12;
      rawMax += 12;
    }
    while (rawMax > 84 && rawMin - 12 >= 36) {
      effectiveKeyRoot -= 12;
      rawMin -= 12;
      rawMax -= 12;
    }
  }

  const lhMidis: number[] = [];
  const lhPinned: (Finger | undefined)[] = [];
  const lhDurs: number[] = [];
  const lhChordCounts: number[] = [];
  const lhBreaks = new Set<number>();

  const rhMidis: number[] = [];
  const rhPinned: (Finger | undefined)[] = [];
  const rhDurs: number[] = [];
  const rhChordCounts: number[] = [];
  const rhBreaks = new Set<number>();

  interface StepSlotRef {
    readonly lhIdx?: number;
    readonly rhIdx?: number;
    readonly lhExtras?: readonly number[];
    readonly rhExtras?: readonly number[];
    readonly durBeats: number;
  }
  const slotRefs: StepSlotRef[] = [];
  const segments: FullSongSegment[] = [];

  for (let sIdx = 0; sIdx < indices.length; sIdx += 1) {
    const phraseIndex = indices[sIdx] as number;
    const phrase = phrases[phraseIndex];
    if (phrase === undefined) continue;

    const startStep = slotRefs.length;
    const lhPhraseStart = lhMidis.length;
    const rhPhraseStart = rhMidis.length;

    for (const step of phrase.steps) {
      let lhIdx: number | undefined;
      let rhIdx: number | undefined;
      if (step.lh !== undefined) {
        lhIdx = lhMidis.length;
        lhMidis.push(clampToPianoStage(effectiveKeyRoot + step.lh));
        lhPinned.push(step.lhFinger);
        lhDurs.push(step.durBeats);
        lhChordCounts.push(step.lhExtra?.length ?? 0);
      }
      if (step.rh !== undefined) {
        rhIdx = rhMidis.length;
        rhMidis.push(clampToPianoStage(effectiveKeyRoot + step.rh));
        rhPinned.push(step.rhFinger);
        rhDurs.push(step.durBeats);
        rhChordCounts.push(step.rhExtra?.length ?? 0);
      }
      slotRefs.push({
        ...(lhIdx === undefined ? {} : { lhIdx }),
        ...(rhIdx === undefined ? {} : { rhIdx }),
        ...(step.lhExtra === undefined
          ? {}
          : { lhExtras: step.lhExtra.map((x) => effectiveKeyRoot + x) }),
        ...(step.rhExtra === undefined
          ? {}
          : { rhExtras: step.rhExtra.map((x) => effectiveKeyRoot + x) }),
        durBeats: step.durBeats,
      });
    }

    if (sIdx > 0) {
      if (lhMidis.length > lhPhraseStart && lhPhraseStart > 0) {
        lhBreaks.add(lhPhraseStart);
      }
      if (rhMidis.length > rhPhraseStart && rhPhraseStart > 0) {
        rhBreaks.add(rhPhraseStart);
      }
    }

    segments.push({
      phraseId: phrase.id,
      phraseIndex,
      startStep,
      endStep: slotRefs.length,
    });
  }

  const lhRoot =
    lhMidis.length > 0 ? Math.min(...lhMidis) : clampToPianoStage(effectiveKeyRoot - 12);
  const rhRoot = rhMidis.length > 0 ? Math.min(...rhMidis) : clampToPianoStage(effectiveKeyRoot);

  const lhTargets = assignSingleHandFingering('L', lhMidis, lhRoot, false, {
    pinnedFingers: lhPinned,
    phraseBreakIndices: lhBreaks,
    durBeats: lhDurs,
    chordExtraCounts: lhChordCounts,
    engine: fingeringEngine,
    handSize,
  });
  const rhTargets = assignSingleHandFingering('R', rhMidis, rhRoot, false, {
    pinnedFingers: rhPinned,
    phraseBreakIndices: rhBreaks,
    durBeats: rhDurs,
    chordExtraCounts: rhChordCounts,
    engine: fingeringEngine,
    handSize,
  });

  const baseSteps: BlindStep[] = slotRefs.map((ref) => {
    const notes: FingerNoteTarget[] = [];
    if (ref.lhIdx !== undefined) {
      notes.push(...assignChordExtras('L', lhTargets[ref.lhIdx] as FingerNoteTarget, ref.lhExtras));
    }
    if (ref.rhIdx !== undefined) {
      notes.push(...assignChordExtras('R', rhTargets[ref.rhIdx] as FingerNoteTarget, ref.rhExtras));
    }
    return { notes, durBeats: ref.durBeats };
  });

  const anchors: HandAnchor[] = [];
  if (source.hands === 'lh' || source.hands === 'both') {
    const lhSpan = lhMidis.length > 0 ? Math.max(7, Math.max(...lhMidis) - lhRoot) : 7;
    anchors.push(buildHandAnchor('L', lhRoot, lhSpan));
  }
  if (source.hands === 'rh' || source.hands === 'both') {
    const rhSpan = rhMidis.length > 0 ? Math.max(7, Math.max(...rhMidis) - rhRoot) : 7;
    anchors.push(buildHandAnchor('R', rhRoot, rhSpan));
  }

  const [rawLo, rawHi] = rangeFromSteps(baseSteps);
  const lo = Math.max(36, rawLo - 1);
  const hi = Math.min(84, Math.max(rawHi + 1, lo + 14));

  // 双手编配支持「先分手、再合手」：保持同一套指法规划，另一手折叠为实时跟弹伴奏
  if (source.hands === 'both' && handFocus !== 'both') {
    const wantHand: Hand = handFocus === 'rh' ? 'R' : 'L';
    interface MutableFocusedStep {
      readonly notes: FingerNoteTarget[];
      durBeats: number;
      readonly accompany: AccompanyNoteEvent[];
    }
    const focusedSteps: MutableFocusedStep[] = [];
    const leadInAccompany: AccompanyNoteEvent[] = [];
    let leadOffset = 0;
    const focusedSegments: FullSongSegment[] = [];

    for (const seg of segments) {
      const segStart = focusedSteps.length;
      for (let i = seg.startStep; i < seg.endStep; i += 1) {
        const s = baseSteps[i]!;
        const dur = s.durBeats ?? 1;
        const mine = s.notes.filter((n) => n.hand === wantHand);
        const other = s.notes.filter((n) => n.hand !== wantHand);
        if (mine.length > 0) {
          focusedSteps.push({
            notes: mine,
            durBeats: dur,
            accompany: other.map((target) => ({
              target,
              offsetBeats: 0,
              durBeats: dur,
            })),
          });
        } else if (other.length > 0) {
          if (focusedSteps.length === 0) {
            for (const target of other) {
              leadInAccompany.push({
                target,
                offsetBeats: leadOffset,
                durBeats: dur,
              });
            }
            leadOffset += dur;
          } else {
            const prev = focusedSteps[focusedSteps.length - 1]!;
            const offset = prev.durBeats;
            for (const target of other) {
              prev.accompany.push({
                target,
                offsetBeats: offset,
                durBeats: dur,
              });
            }
            prev.durBeats += dur;
          }
        }
      }
      if (focusedSteps.length > segStart) {
        focusedSegments.push({
          phraseId: seg.phraseId,
          phraseIndex: seg.phraseIndex,
          startStep: segStart,
          endStep: focusedSteps.length,
        });
      }
    }

    if (focusedSteps.length > 0 && focusedSegments.length > 0) {
      const focusedAnchors = anchors.filter((a) => a.hand === wantHand);
      return {
        pieceId: source.id,
        songId: source.songId,
        totalPhrases: source.phrases.length,
        segments: focusedSegments,
        keyRoot: effectiveKeyRoot,
        anchors: focusedAnchors.length > 0 ? focusedAnchors : anchors,
        steps: focusedSteps,
        keyRange: [lo, hi],
        ...(leadInAccompany.length > 0 ? { leadInAccompany } : {}),
        pieceHands: source.hands,
      };
    }
  }

  return {
    pieceId: source.id,
    songId: source.songId,
    totalPhrases: source.phrases.length,
    segments,
    keyRoot: effectiveKeyRoot,
    anchors,
    steps: baseSteps,
    keyRange: [lo, hi],
    pieceHands: source.hands,
  };
}

function resolveSelectedIndices(total: number, options?: SongPlanOptions): number[] {
  if (options?.phraseIndices !== undefined && options.phraseIndices.length > 0) {
    const valid = options.phraseIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < total);
    if (valid.length > 0) return valid;
  }
  const start = Math.max(0, Math.min(total - 1, options?.startPhrase ?? 0));
  const end = Math.max(start, Math.min(total - 1, options?.endPhrase ?? total - 1));
  const list: number[] = [];
  for (let i = start; i <= end; i += 1) {
    list.push(i);
  }
  return list;
}

/** 按真实钢琴曲谱编配与分句索引规划指法、手位与演奏节拍（支持 12 调移调与分手伴奏）。 */
export function planSongPhrase(
  pieceId: string,
  phraseIndex: number,
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus' | 'fingeringEngine' | 'handSize'>,
): SongPhrasePlan {
  const source = sourceFromBuiltInPiece(pieceId);
  return planSourcePhrase(source, phraseIndex, options);
}

/** 按完整曲目编配或 A-B 区间把乐句串联成连续全曲流，跨句边界采用全局人体工学动态规划。 */
export function planFullSong(pieceId: string, options?: SongPlanOptions): FullSongPlan {
  const source = sourceFromBuiltInPiece(pieceId);
  const indices = resolveSelectedIndices(source.phrases.length, options);
  return solvePieceSequence(
    source,
    indices,
    options?.transposeSemitones ?? 0,
    options?.handFocus ?? 'both',
    options?.fingeringEngine ?? 'classic-v2',
    options?.handSize ?? 'medium',
  );
}

/** 为导入的外部 `.mid` 曲目规划单句练习。 */
export function planParsedPiecePhrase(
  piece: ParsedMidiPiece,
  phraseIndex: number,
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus' | 'fingeringEngine' | 'handSize'>,
): SongPhrasePlan {
  const source = sourceFromParsedMidi(piece);
  return planSourcePhrase(source, phraseIndex, options);
}

/** 为导入的外部 `.mid` 曲目规划全曲或区间连弹。 */
export function planParsedPieceFull(
  piece: ParsedMidiPiece,
  options?: SongPlanOptions,
): FullSongPlan {
  const source = sourceFromParsedMidi(piece);
  const indices = resolveSelectedIndices(source.phrases.length, options);
  return solvePieceSequence(
    source,
    indices,
    options?.transposeSemitones ?? 0,
    options?.handFocus ?? 'both',
    options?.fingeringEngine ?? 'classic-v2',
    options?.handSize ?? 'medium',
  );
}

function planSourcePhrase(
  source: PiecePlanSource,
  phraseIndex: number,
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus' | 'fingeringEngine' | 'handSize'>,
): SongPhrasePlan {
  const totalPhrases = source.phrases.length;
  const safeIdx = ((phraseIndex % totalPhrases) + totalPhrases) % totalPhrases;
  const solved = solvePieceSequence(
    source,
    [safeIdx],
    options?.transposeSemitones ?? 0,
    options?.handFocus ?? 'both',
    options?.fingeringEngine ?? 'classic-v2',
    options?.handSize ?? 'medium',
  );
  const phrase = source.phrases[safeIdx]!;
  return {
    pieceId: solved.pieceId,
    songId: solved.songId,
    phraseId: phrase.id,
    phraseIndex: safeIdx,
    totalPhrases,
    keyRoot: solved.keyRoot,
    anchors: solved.anchors,
    steps: solved.steps,
    keyRange: solved.keyRange,
    ...(solved.leadInAccompany === undefined ? {} : { leadInAccompany: solved.leadInAccompany }),
    ...(solved.pieceHands === undefined ? {} : { pieceHands: solved.pieceHands }),
  };
}

// ============================================================================
// 解剖学多指和弦候选、指法重标（retag）修复与人体工学评估指标
// ============================================================================

interface ChordPairSpanRule {
  readonly minComf: number;
  readonly ideal: number;
  readonly maxComf: number;
  readonly maxSpan: number;
  readonly stiff: number;
}

const CHORD_PAIR_SPAN: Readonly<Record<string, ChordPairSpanRule>> = {
  '1-2': { minComf: 1, ideal: 2.5, maxComf: 5, maxSpan: 7, stiff: 0.7 },
  '1-3': { minComf: 2, ideal: 4, maxComf: 7, maxSpan: 9, stiff: 0.8 },
  '1-4': { minComf: 3, ideal: 5.5, maxComf: 8, maxSpan: 10, stiff: 0.9 },
  '1-5': { minComf: 5, ideal: 8, maxComf: 10, maxSpan: 12, stiff: 0.85 },
  '2-3': { minComf: 1, ideal: 2, maxComf: 3, maxSpan: 5, stiff: 1.0 },
  '2-4': { minComf: 2, ideal: 3.5, maxComf: 5, maxSpan: 7, stiff: 1.1 },
  '2-5': { minComf: 4, ideal: 5.5, maxComf: 7, maxSpan: 9, stiff: 1.05 },
  '3-4': { minComf: 1, ideal: 1.5, maxComf: 2, maxSpan: 4, stiff: 2.2 },
  '3-5': { minComf: 2, ideal: 3.5, maxComf: 5, maxSpan: 6, stiff: 1.4 },
  '4-5': { minComf: 1, ideal: 2, maxComf: 3, maxSpan: 4, stiff: 1.9 },
};

const RH_CHORD_COMBOS: Readonly<Record<number, readonly (readonly Finger[])[]>> = {
  2: [
    [1, 2],
    [1, 3],
    [1, 4],
    [1, 5],
    [2, 3],
    [2, 4],
    [2, 5],
    [3, 4],
    [3, 5],
    [4, 5],
  ],
  3: [
    [1, 2, 3],
    [1, 2, 4],
    [1, 2, 5],
    [1, 3, 4],
    [1, 3, 5],
    [1, 4, 5],
    [2, 3, 4],
    [2, 3, 5],
    [2, 4, 5],
    [3, 4, 5],
  ],
  4: [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 4, 5],
    [1, 3, 4, 5],
    [2, 3, 4, 5],
  ],
  5: [[1, 2, 3, 4, 5]],
};

const LH_CHORD_COMBOS: Readonly<Record<number, readonly (readonly Finger[])[]>> = {
  2: [
    [5, 4],
    [5, 3],
    [5, 2],
    [5, 1],
    [4, 3],
    [4, 2],
    [4, 1],
    [3, 2],
    [3, 1],
    [2, 1],
  ],
  3: [
    [5, 4, 3],
    [5, 4, 2],
    [5, 4, 1],
    [5, 3, 2],
    [5, 3, 1],
    [5, 2, 1],
    [4, 3, 2],
    [4, 3, 1],
    [4, 2, 1],
    [3, 2, 1],
  ],
  4: [
    [5, 4, 3, 2],
    [5, 4, 3, 1],
    [5, 4, 2, 1],
    [5, 3, 2, 1],
    [4, 3, 2, 1],
  ],
  5: [[5, 4, 3, 2, 1]],
};

function scaledChordPairRule(a: Finger, b: Finger, handSize: HandSize): ChordPairSpanRule {
  if (a === b) {
    return { minComf: 0, ideal: 0, maxComf: 0, maxSpan: 0, stiff: 1 };
  }
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const base = CHORD_PAIR_SPAN[`${lo}-${hi}`]!;
  if (handSize === 'medium') return base;
  const { scale } = HAND_SIZE_SPEC[handSize];
  const maxComf = Math.max(base.minComf, Math.round(base.maxComf * scale));
  let maxSpan = Math.max(maxComf, Math.round(base.maxSpan * scale));
  if (lo === 1 && hi === 5) {
    maxSpan = handSize === 'small' ? Math.max(12, maxSpan) : Math.max(14, maxSpan);
  }
  return {
    minComf: base.minComf,
    ideal: Math.max(1, Math.round(base.ideal * (handSize === 'small' ? 0.92 : 1.08) * 2) / 2),
    maxComf,
    maxSpan,
    stiff: base.stiff,
  };
}

/** 检验单手同时多音和弦是否满足指号严格单调与手型尺寸下的解剖极限跨度。 */
export function isChordComboAnatomicallyValid(
  pitches: readonly number[],
  combo: readonly Finger[],
  handSize: HandSize = 'medium',
  hand?: Hand,
): boolean {
  const m = pitches.length;
  if (combo.length !== m) return false;
  for (let i = 0; i < m; i += 1) {
    for (let j = i + 1; j < m; j += 1) {
      if (combo[i] === combo[j]) return false;
      if (hand === 'R' && combo[i]! >= combo[j]!) return false;
      if (hand === 'L' && combo[i]! <= combo[j]!) return false;
      const dp = Math.abs(pitches[j]! - pitches[i]!);
      const rule = scaledChordPairRule(combo[i]!, combo[j]!, handSize);
      if (dp > rule.maxSpan) return false;
    }
  }
  return true;
}

export interface ChordFingeringCandidate {
  readonly targets: readonly FingerNoteTarget[];
  readonly cost: number;
}

/** 枚举给定音高集合在单手上的全部合法解剖学指法候选（按物理舒适度升序排序并截断到 topK）。 */
export function enumerateChordFingeringCandidates(
  hand: Hand,
  ascendingPitches: readonly number[],
  handSize: HandSize = 'medium',
  usePhysicalCm = true,
  topK = 16,
  prevLead?: { readonly midi: number; readonly finger: Finger },
): ChordFingeringCandidate[] {
  const m = ascendingPitches.length;
  if (m === 0) return [];
  if (m === 1) {
    const midi = ascendingPitches[0]!;
    return FINGERS.map((f): ChordFingeringCandidate => ({
      targets: [{ midi, hand, finger: f, gesture: isBlackMidi(midi) ? 'black' : 'home' }],
      cost: shortFingerBlackPenalty(f, midi) + fingerStrengthCost(f),
    }))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, topK);
  }

  const combos = (hand === 'R' ? RH_CHORD_COMBOS[m] : LH_CHORD_COMBOS[m]) ?? [];
  const allBlack = ascendingPitches.every(isBlackMidi);
  const totalSpan = ascendingPitches[m - 1]! - ascendingPitches[0]!;
  const candidates: ChordFingeringCandidate[] = [];

  for (const combo of combos) {
    if (!isChordComboAnatomicallyValid(ascendingPitches, combo, handSize, hand)) {
      continue;
    }

    let cost = 0;
    let stretched = false;

    for (let i = 0; i < m - 1; i += 1) {
      const dp = ascendingPitches[i + 1]! - ascendingPitches[i]!;
      const rule = scaledChordPairRule(combo[i]!, combo[i + 1]!, handSize);
      if (usePhysicalCm) {
        const horizCm = Math.abs(
          keyPhysicalPosCm(ascendingPitches[i + 1]!).xCm - keyPhysicalPosCm(ascendingPitches[i]!).xCm,
        );
        const depthDiff = Math.abs(
          keyPhysicalPosCm(ascendingPitches[i + 1]!).yCm - keyPhysicalPosCm(ascendingPitches[i]!).yCm,
        );
        const cmLim = pairCmLimits(combo[i]!, combo[i + 1]!, handSize);
        if (dp > rule.maxComf || horizCm > cmLim.comfCm) {
          const over = Math.max(dp - rule.maxComf, (horizCm - cmLim.comfCm) / WHITE_KEY_WIDTH_CM);
          cost += 2.2 + over * over * 2.0 * rule.stiff;
          stretched = true;
        } else if (dp < rule.minComf) {
          const under = rule.minComf - dp;
          cost += 1.3 + under * under * 1.2 * rule.stiff;
        } else {
          const idealCm = (rule.ideal / 2) * WHITE_KEY_WIDTH_CM;
          const dev = (horizCm + depthDiff * 0.18 - idealCm) / WHITE_KEY_WIDTH_CM;
          cost += dev * dev * 0.38 * rule.stiff;
        }
        if (depthDiff > 1.0 && rule.stiff >= 1.9 && stretched) {
          cost += 1.4;
        }
      } else {
        if (dp > rule.maxComf) {
          const over = dp - rule.maxComf;
          cost += 2.4 + over * over * 2.1 * rule.stiff;
          stretched = true;
        } else if (dp < rule.minComf) {
          const under = rule.minComf - dp;
          cost += 1.4 + under * under * 1.3 * rule.stiff;
        } else {
          const dev = dp - rule.ideal;
          cost += dev * dev * 0.38 * rule.stiff;
        }
      }
    }

    if (m >= 3) {
      const outerRule = scaledChordPairRule(combo[0]!, combo[m - 1]!, handSize);
      if (totalSpan > outerRule.maxComf) {
        const over = totalSpan - outerRule.maxComf;
        cost += 1.8 + over * over * 1.4 * outerRule.stiff;
        stretched = true;
      }
    }

    if (!allBlack) {
      for (let i = 0; i < m; i += 1) {
        const f = combo[i]!;
        const p = ascendingPitches[i]!;
        if (isBlackMidi(p)) {
          if (f === 1) cost += 4.2;
          else if (f === 5) cost += 2.1;
        }
      }
    }

    const tag = combo.join('-');
    if (m === 2) {
      if (totalSpan >= 7) {
        if (tag === '1-5' || tag === '5-1') cost -= 2.4;
        else if (totalSpan <= 9 && (tag === '1-4' || tag === '5-2')) cost -= 1.2;
      } else if (totalSpan >= 4) {
        if (
          tag === '1-3' ||
          tag === '2-4' ||
          tag === '1-4' ||
          tag === '5-3' ||
          tag === '5-2' ||
          tag === '4-2' ||
          tag === '3-1'
        ) {
          cost -= 1.5;
        }
      } else if (Math.abs(combo[1]! - combo[0]!) === 1) {
        cost -= 1.5;
      }
    } else if (m === 3) {
      const d1 = ascendingPitches[1]! - ascendingPitches[0]!;
      const d2 = ascendingPitches[2]! - ascendingPitches[1]!;
      if (hand === 'R') {
        if (d1 <= 4 && d2 >= 5 && (tag === '1-2-5' || tag === '1-2-4' || tag === '1-3-5')) {
          cost -= 2.4;
        } else if (d1 >= 5 && d2 <= 4 && (tag === '1-3-5' || tag === '1-4-5' || tag === '1-2-5')) {
          cost -= 2.3;
        } else if (tag === '1-3-5' || tag === '1-2-4') {
          cost -= 2.1;
        }
      } else {
        if (d1 >= 5 && d2 <= 4 && (tag === '5-2-1' || tag === '5-3-1')) cost -= 2.4;
        else if (d1 <= 4 && d2 >= 5 && tag === '5-3-1') cost -= 2.3;
        else if (tag === '5-3-1' || tag === '4-2-1') cost -= 2.1;
      }
    } else if (m === 4) {
      if (tag === '1-2-3-5' || tag === '1-2-4-5' || tag === '5-3-2-1' || tag === '5-4-2-1') {
        cost -= 2.2;
      }
    }

    if (prevLead !== undefined) {
      const leadIdx = hand === 'R' ? m - 1 : 0;
      const leadMidi = ascendingPitches[leadIdx]!;
      const leadFinger = combo[leadIdx]!;
      const dm = leadMidi - prevLead.midi;
      const df = hand === 'R' ? leadFinger - prevLead.finger : prevLead.finger - leadFinger;
      if (dm === 0) {
        cost += df === 0 ? -0.8 : 1.0;
      } else if ((dm > 0 && df < 0) || (dm < 0 && df > 0)) {
        cost += 1.4;
      }
    }

    const targets: FingerNoteTarget[] = ascendingPitches.map((midi, idx) => {
      const gesture: FingerGesture = isBlackMidi(midi)
        ? 'black'
        : stretched && (idx === 0 || idx === m - 1) && totalSpan >= 9
          ? 'stretch'
          : 'home';
      return { midi, hand, finger: combo[idx]!, gesture };
    });

    candidates.push({ targets, cost });
  }

  candidates.sort((a, b) => a.cost - b.cost);
  return candidates.slice(0, topK);
}

function enumerateAnchoredSubsets(
  pitches: readonly number[],
  targetSize: number,
  keepLast: boolean,
): (readonly number[])[] {
  const n = pitches.length;
  if (targetSize >= n) return [pitches];
  const anchor = keepLast ? pitches[n - 1]! : pitches[0]!;
  const pool = keepLast ? pitches.slice(0, n - 1) : pitches.slice(1);
  const need = targetSize - 1;
  const results: (readonly number[])[] = [];
  const pick = (startIdx: number, acc: number[]): void => {
    if (acc.length === need) {
      results.push(keepLast ? [...acc, anchor] : [anchor, ...acc]);
      return;
    }
    for (let i = startIdx; i <= pool.length - (need - acc.length); i += 1) {
      acc.push(pool[i]!);
      pick(i + 1, acc);
      acc.pop();
    }
  };
  pick(0, []);
  return results;
}

/** 将单手同时音簇修剪到给定手型可按跨度与最多 5 指内。 */
export function trimHandChordPitchesForSize(
  hand: Hand,
  rawMidis: readonly number[],
  handSize: HandSize = 'medium',
): number[] {
  if (rawMidis.length === 0) return [];
  const unique = [...new Set(rawMidis)].sort((a, b) => a - b);
  if (unique.length === 1) return unique;

  const spanLimit = handSpanSemitoneLimit(handSize);
  let withinSpan: number[];
  if (hand === 'R') {
    const top = unique[unique.length - 1]!;
    withinSpan = unique.filter((m) => top - m <= spanLimit);
  } else {
    const bottom = unique[0]!;
    withinSpan = unique.filter((m) => m - bottom <= spanLimit);
  }
  if (withinSpan.length <= 5) return withinSpan;

  const first = withinSpan[0]!;
  const last = withinSpan[withinSpan.length - 1]!;
  const picked = [first];
  for (let slot = 1; slot <= 3; slot += 1) {
    const idx = Math.round((slot * (withinSpan.length - 1)) / 4);
    const candidate = withinSpan[idx]!;
    if (!picked.includes(candidate) && candidate !== last) {
      picked.push(candidate);
    }
  }
  picked.push(last);
  return picked.sort((a, b) => a - b).slice(0, 5);
}

/** 核心解剖学和弦求解器（供 `retagBlindStepsWithFingers` 与 `open-repertoire.ts` 共用，无循环依赖）。 */
export function solveAnatomicalChordCore(
  hand: Hand,
  ascendingPitches: readonly number[],
  prevLead?: { readonly midi: number; readonly finger: Finger },
  handSize: HandSize = 'medium',
  usePhysicalCm = false,
): FingerNoteTarget[] {
  const initial = trimHandChordPitchesForSize(hand, ascendingPitches, handSize);
  if (initial.length === 0) return [];
  if (initial.length === 1) {
    return assignSingleHandFingering(hand, initial, initial[0]!, false, {
      engine: usePhysicalCm ? 'ergonomic-v3' : 'classic-v2',
      handSize,
    });
  }

  const keepLast = hand === 'R';
  const fullOuterLow = initial[0]!;
  const fullOuterHigh = initial[initial.length - 1]!;

  for (let sz = initial.length; sz >= 2; sz -= 1) {
    const subsets = enumerateAnchoredSubsets(initial, sz, keepLast);
    let bestTargets: readonly FingerNoteTarget[] | null = null;
    let bestScore = Infinity;

    for (const sub of subsets) {
      const cands = enumerateChordFingeringCandidates(hand, sub, handSize, usePhysicalCm, 1, prevLead);
      if (cands.length === 0) continue;
      const top = cands[0]!;
      const preservesOuter =
        sub[0] === fullOuterLow && sub[sub.length - 1] === fullOuterHigh ? -1.2 : 0;
      const total = top.cost + preservesOuter;
      if (total < bestScore) {
        bestScore = total;
        bestTargets = top.targets;
      }
    }

    if (bestTargets !== null) {
      return [...bestTargets];
    }
  }

  const fallbackSingle = keepLast ? initial[initial.length - 1]! : initial[0]!;
  return assignSingleHandFingering(hand, [fallbackSingle], fallbackSingle, false, {
    engine: usePhysicalCm ? 'ergonomic-v3' : 'classic-v2',
    handSize,
  });
}

function classifyGestureFromPrev(
  hand: Hand,
  prev: FingerNoteTarget | undefined,
  midi: number,
  finger: Finger,
  handSize: HandSize,
): FingerGesture {
  if (prev !== undefined) {
    const ds = midi - prev.midi;
    const df = hand === 'R' ? finger - prev.finger : prev.finger - finger;
    if (ds !== 0 && ((ds > 0 && df < 0) || (ds < 0 && df > 0))) {
      return 'cross';
    }
    if (ds !== 0 && Math.abs(ds) <= 16) {
      if (prev.finger === finger) {
        return 'stretch';
      }
      const span = getScaledPairSpan(prev.finger, finger, handSize);
      if (Math.abs(ds) > span.maxComf) {
        return 'stretch';
      }
    }
  }
  return isBlackMidi(midi) ? 'black' : 'home';
}

/**
 * 将外部指法引擎（如 ac-kit / Lumikey AI / 手动标注）输出的 `(stepIndex, hand, midi) -> finger`
 * 覆写到 `baseSteps` 上，同时执行：
 * 1. 每步同手多音和弦严格单调性与解剖极限跨度校验，违例自动调用解剖学和弦求解器修复并计入 `repairedCount`；
 * 2. 基于同手前一步重算每个音的 `FingerGesture`（`home` / `black` / `stretch` / `cross`）。
 */
export function retagBlindStepsWithFingers(
  baseSteps: readonly BlindStep[],
  overrides: readonly FingerOverrideInput[],
  handSize: HandSize = 'medium',
): RetagFingeringResult {
  const overrideMap = new Map<string, Finger>();
  for (const ov of overrides) {
    overrideMap.set(`${ov.stepIndex}:${ov.hand}:${ov.midi}`, ov.finger);
  }

  let repairedCount = 0;
  const prevByHand: Record<Hand, FingerNoteTarget | undefined> = { L: undefined, R: undefined };

  const steps: BlindStep[] = baseSteps.map((step, stepIndex) => {
    const outNotes: FingerNoteTarget[] = [];

    for (const hand of ['L', 'R'] as const) {
      const handNotes = step.notes
        .filter((n) => n.hand === hand)
        .sort((a, b) => a.midi - b.midi);
      if (handNotes.length === 0) continue;

      const applied = handNotes.map((n) => {
        const ov = overrideMap.get(`${stepIndex}:${hand}:${n.midi}`);
        return {
          midi: n.midi,
          hand,
          finger: ov ?? n.finger,
          gesture: n.gesture,
        };
      });

      const prevLead = prevByHand[hand];
      let resolved: FingerNoteTarget[];

      if (applied.length >= 2) {
        const pitches = applied.map((n) => n.midi);
        const combo = applied.map((n) => n.finger);
        const valid =
          applied.every((n, i) => i === 0 || n.midi > applied[i - 1]!.midi) &&
          isChordComboAnatomicallyValid(pitches, combo, handSize, hand);

        if (!valid) {
          repairedCount += 1;
          resolved = solveAnatomicalChordCore(
            hand,
            pitches,
            prevLead === undefined ? undefined : { midi: prevLead.midi, finger: prevLead.finger },
            handSize,
            true,
          );
        } else {
          resolved = applied;
        }

        const leadIdx = hand === 'R' ? resolved.length - 1 : 0;
        const outerSpan = resolved[resolved.length - 1]!.midi - resolved[0]!.midi;
        const outerRule =
          resolved.length >= 2 && resolved[0]!.finger !== resolved[resolved.length - 1]!.finger
            ? scaledChordPairRule(
                resolved[0]!.finger,
                resolved[resolved.length - 1]!.finger,
                handSize,
              )
            : null;
        const chordStretched = outerRule !== null && outerSpan > outerRule.maxComf;
        resolved = resolved.map((n, idx) => {
          const g =
            idx === leadIdx
              ? classifyGestureFromPrev(hand, prevLead, n.midi, n.finger, handSize)
              : isBlackMidi(n.midi)
                ? 'black'
                : chordStretched && (idx === 0 || idx === resolved.length - 1)
                  ? 'stretch'
                  : 'home';
          return { ...n, gesture: g };
        });
        prevByHand[hand] = resolved[leadIdx];
      } else {
        const only = applied[0]!;
        const g = classifyGestureFromPrev(hand, prevLead, only.midi, only.finger, handSize);
        resolved = [{ ...only, gesture: g }];
        prevByHand[hand] = resolved[0];
      }

      outNotes.push(...resolved);
    }

    return {
      ...step,
      notes: outNotes,
    };
  });

  return { steps, repairedCount };
}

/** 对一段指法序列计算客观人体工学指标与 `0..100` 综合流畅度得分（分数越高越顺手）。 */
export function evaluateFingeringMetrics(
  steps: readonly BlindStep[],
  handSize: HandSize = 'medium',
): FingeringMetrics {
  let totalNotes = 0;
  let crossings = 0;
  let stretches = 0;
  let blackShortFingers = 0;
  let weakFingerAlternations = 0;
  let maxSpanCm = 0;
  let sumSpanCm = 0;
  let spanSamples = 0;
  let handShifts = 0;
  let anatomicalViolations = 0;

  const prevLeadByHand: Record<Hand, FingerNoteTarget | undefined> = { L: undefined, R: undefined };
  const prevDurByHand: Record<Hand, number> = { L: 1, R: 1 };
  const prevCenterXByHand: Record<Hand, number | undefined> = { L: undefined, R: undefined };
  const recentFingersByHand: Record<Hand, Finger[]> = { L: [], R: [] };

  const recordSpan = (cm: number): void => {
    if (cm > maxSpanCm) maxSpanCm = cm;
    sumSpanCm += cm;
    spanSamples += 1;
  };

  for (const step of steps) {
    for (const hand of ['L', 'R'] as const) {
      const handNotes = step.notes
        .filter((n) => n.hand === hand)
        .sort((a, b) => a.midi - b.midi);
      if (handNotes.length === 0) continue;

      totalNotes += handNotes.length;
      for (const n of handNotes) {
        if (isBlackMidi(n.midi) && (n.finger === 1 || n.finger === 5)) {
          blackShortFingers += 1;
        }
      }

      if (handNotes.length >= 2) {
        for (let i = 0; i < handNotes.length; i += 1) {
          for (let j = i + 1; j < handNotes.length; j += 1) {
            const a = handNotes[i]!;
            const b = handNotes[j]!;
            const monotonicOk =
              b.midi > a.midi && (hand === 'R' ? b.finger > a.finger : b.finger < a.finger);
            if (!monotonicOk) {
              anatomicalViolations += 1;
            } else {
              const dp = b.midi - a.midi;
              const rule = scaledChordPairRule(a.finger, b.finger, handSize);
              if (dp > rule.maxSpan) {
                anatomicalViolations += 1;
              } else if (dp > rule.maxComf) {
                stretches += 1;
              }
            }
          }
        }
        recordSpan(
          physicalKeyDistanceCm(handNotes[0]!.midi, handNotes[handNotes.length - 1]!.midi),
        );
      }

      const lead = hand === 'R' ? handNotes[handNotes.length - 1]! : handNotes[0]!;
      const prevLead = prevLeadByHand[hand];
      const currCenterX =
        handNotes.reduce((acc, n) => acc + estimatedHandCenterXCm(hand, n.midi, n.finger), 0) /
        handNotes.length;
      const prevCenterX = prevCenterXByHand[hand];

      if (prevLead !== undefined) {
        const distCm = physicalKeyDistanceCm(prevLead.midi, lead.midi);
        if (handNotes.length === 1) {
          recordSpan(distCm);
        }

        const ds = lead.midi - prevLead.midi;
        const df = hand === 'R' ? lead.finger - prevLead.finger : prevLead.finger - lead.finger;
        if (ds !== 0 && ((ds > 0 && df < 0) || (ds < 0 && df > 0))) {
          crossings += 1;
          if (prevLead.finger !== 1 && lead.finger !== 1 && prevDurByHand[hand] < 2.0) {
            anatomicalViolations += 1;
          }
        } else if (ds !== 0 && Math.abs(ds) <= 12) {
          if (prevLead.finger === lead.finger) {
            stretches += 1;
          } else {
            const span = getScaledPairSpan(prevLead.finger, lead.finger, handSize);
            if (Math.abs(ds) > span.maxComf) {
              stretches += 1;
            }
          }
        }
      }

      if (prevCenterX !== undefined && Math.abs(currCenterX - prevCenterX) >= 2.0 * WHITE_KEY_WIDTH_CM) {
        handShifts += 1;
      }

      const hist = recentFingersByHand[hand];
      hist.push(lead.finger);
      if (hist.length > 3) hist.shift();
      if (hist.length === 3) {
        const [f0, f1, f2] = hist;
        if ((f0 === 4 && f1 === 5 && f2 === 4) || (f0 === 5 && f1 === 4 && f2 === 5)) {
          weakFingerAlternations += 1;
        }
      }

      prevLeadByHand[hand] = lead;
      prevDurByHand[hand] = step.durBeats ?? 1;
      prevCenterXByHand[hand] = currCenterX;
    }
  }

  if (totalNotes === 0) {
    return {
      totalNotes: 0,
      crossings: 0,
      stretches: 0,
      blackShortFingers: 0,
      weakFingerAlternations: 0,
      maxSpanCm: 0,
      avgSpanCm: 0,
      handShifts: 0,
      anatomicalViolations: 0,
      ergonomicScore: 100,
    };
  }

  const penaltyPerNote =
    (anatomicalViolations * 18 +
      stretches * 4.5 +
      blackShortFingers * 3.0 +
      weakFingerAlternations * 5.0 +
      crossings * 1.4 +
      handShifts * 2.2) /
    totalNotes;
  const ergonomicScore = Math.max(0, Math.min(100, Math.round((100 - penaltyPerNote * 12) * 10) / 10));

  return {
    totalNotes,
    crossings,
    stretches,
    blackShortFingers,
    weakFingerAlternations,
    maxSpanCm: Math.round(maxSpanCm * 100) / 100,
    avgSpanCm: spanSamples === 0 ? 0 : Math.round((sumSpanCm / spanSamples) * 100) / 100,
    handShifts,
    anatomicalViolations,
    ergonomicScore,
  };
}

/** 逐音对比两套指法方案在相同 `(stepIndex, hand, midi)` 上的差异率与变化步号列表。 */
export function compareFingeringSteps(
  baseSteps: readonly BlindStep[],
  altSteps: readonly BlindStep[],
): FingeringDiffSummary {
  const stepCount = Math.min(baseSteps.length, altSteps.length);
  let totalComparedNotes = 0;
  let changedNotes = 0;
  const diffStepIndices: number[] = [];

  for (let s = 0; s < stepCount; s += 1) {
    const baseStep = baseSteps[s]!;
    const altStep = altSteps[s]!;
    const altBuckets = new Map<string, Finger[]>();
    for (const n of altStep.notes) {
      const k = `${n.hand}:${n.midi}`;
      let list = altBuckets.get(k);
      if (list === undefined) {
        list = [];
        altBuckets.set(k, list);
      }
      list.push(n.finger);
    }

    let stepHasDiff = false;
    for (const n of baseStep.notes) {
      const k = `${n.hand}:${n.midi}`;
      const list = altBuckets.get(k);
      if (list === undefined || list.length === 0) continue;
      const altFinger = list.shift()!;
      totalComparedNotes += 1;
      if (altFinger !== n.finger) {
        changedNotes += 1;
        stepHasDiff = true;
      }
    }
    if (stepHasDiff) {
      diffStepIndices.push(s);
    }
  }

  const agreementPct =
    totalComparedNotes === 0
      ? 100
      : Math.round(((totalComparedNotes - changedNotes) / totalComparedNotes) * 1000) / 10;

  return {
    totalComparedNotes,
    changedNotes,
    agreementPct,
    diffStepIndices,
  };
}
