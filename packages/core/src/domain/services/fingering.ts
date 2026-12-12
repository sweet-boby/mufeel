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

function evaluateTransition(
  hand: Hand,
  prevMidi: number,
  prevFinger: Finger,
  currMidi: number,
  currFinger: Finger,
): TransitionResult {
  const ds = currMidi - prevMidi;
  const df = hand === 'R' ? currFinger - prevFinger : prevFinger - currFinger;
  const blackPenalty = currFinger === 1 && isBlackMidi(currMidi) ? 6 : 0;

  if (ds === 0) {
    return {
      cost: (df === 0 ? 0 : 3) + blackPenalty,
      gesture: isBlackMidi(currMidi) ? 'black' : 'home',
    };
  }

  const absDs = Math.abs(ds);
  const absDf = Math.abs(df);
  const sameDir = (ds > 0 && df > 0) || (ds < 0 && df < 0);

  if (absDs > 12) {
    return { cost: 18 + absDs + blackPenalty, gesture: 'stretch' };
  }

  if (sameDir) {
    const involvesThumb = prevFinger === 1 || currFinger === 1;
    const maxReach = involvesThumb ? Math.min(12, 4 * absDf + 5) : 3 * absDf + 2;
    if (absDs > maxReach) {
      return { cost: FORBIDDEN_COST, gesture: 'stretch' };
    }
    const ideal = 2 * absDf;
    const dev = absDs - ideal;
    const isStretch = absDs > ideal + 1;
    const gesture: FingerGesture = isStretch ? 'stretch' : isBlackMidi(currMidi) ? 'black' : 'home';
    return {
      cost: dev * dev + (isStretch ? 1.5 : 0) + blackPenalty,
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

  const crossBlackPenalty = currFinger === 1 && isBlackMidi(currMidi) ? 8 : 0;
  return {
    cost: 8 + absDs + crossBlackPenalty,
    gesture: 'cross',
  };
}

export interface FingeringSolveOptions {
  readonly pinnedFingers?: readonly (Finger | undefined)[];
  readonly phraseBreakIndices?: ReadonlySet<number>;
}

/** 为单手旋律分配符合钢琴人体工学的指法序列（支持人工锁定指法与跨句自然呼吸衔接）。 */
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

  if (fiveFingerFixed) {
    return midis.map((midi, step) => {
      const base = fiveFingerTarget(hand, midi, rootMidi);
      const pin = pinned?.[step];
      return pin === undefined ? base : { ...base, finger: pin };
    });
  }

  const n = midis.length;
  // dp[step][fingerIndex]
  const dp: number[][] = Array.from({ length: n }, () => [0, 0, 0, 0, 0]);
  const prevChoice: number[][] = Array.from({ length: n }, () => [-1, -1, -1, -1, -1]);
  const gestures: FingerGesture[][] = Array.from({ length: n }, () => [
    'home',
    'home',
    'home',
    'home',
    'home',
  ]);

  const firstMidi = midis[0] as number;
  const firstIdeal = fiveFingerTarget(hand, firstMidi, rootMidi).finger;
  const firstPin = pinned?.[0];
  for (let fi = 0; fi < 5; fi += 1) {
    const finger = FINGERS[fi] as Finger;
    if (firstPin !== undefined && finger !== firstPin) {
      (dp[0] as number[])[fi] = FORBIDDEN_COST;
    } else {
      const thumbOnBlack = finger === 1 && isBlackMidi(firstMidi) ? 5 : 0;
      (dp[0] as number[])[fi] = Math.abs(finger - firstIdeal) * 0.6 + thumbOnBlack;
    }
    (gestures[0] as FingerGesture[])[fi] = isBlackMidi(firstMidi) ? 'black' : 'home';
  }

  for (let step = 1; step < n; step += 1) {
    const prevMidi = midis[step - 1] as number;
    const currMidi = midis[step] as number;
    const currPin = pinned?.[step];
    const isPhraseBreak = breaks?.has(step) === true;
    const blackPenalty = isBlackMidi(currMidi) ? 6 : 0;

    for (let currIdx = 0; currIdx < 5; currIdx += 1) {
      const currFinger = FINGERS[currIdx] as Finger;
      if (currPin !== undefined && currFinger !== currPin) {
        (dp[step] as number[])[currIdx] = FORBIDDEN_COST;
        (prevChoice[step] as number[])[currIdx] = 0;
        (gestures[step] as FingerGesture[])[currIdx] = isBlackMidi(currMidi) ? 'black' : 'home';
        continue;
      }

      let bestCost = Infinity;
      let bestPrev = 0;
      let bestGesture: FingerGesture = 'home';
      for (let prevIdx = 0; prevIdx < 5; prevIdx += 1) {
        const prevFinger = FINGERS[prevIdx] as Finger;
        const tr = evaluateTransition(hand, prevMidi, prevFinger, currMidi, currFinger);
        let stepCost = tr.cost;
        let stepGesture = tr.gesture;
        // 乐句换气边界：同音保持同指维持最低代价 0，跳跃重摆手位封顶代价值以便自然呼吸换把
        if (isPhraseBreak && currMidi !== prevMidi) {
          const resetCap = 4.5 + (currFinger === 1 ? blackPenalty : 0);
          if (stepCost > resetCap) {
            stepCost = resetCap;
            stepGesture = isBlackMidi(currMidi) ? 'black' : 'home';
          }
        }
        const total = ((dp[step - 1] as number[])[prevIdx] as number) + stepCost;
        if (total < bestCost) {
          bestCost = total;
          bestPrev = prevIdx;
          bestGesture = stepGesture;
        }
      }
      (dp[step] as number[])[currIdx] = bestCost;
      (prevChoice[step] as number[])[currIdx] = bestPrev;
      (gestures[step] as FingerGesture[])[currIdx] = bestGesture;
    }
  }

  let bestFinalIdx = 0;
  let bestFinalCost = Infinity;
  const lastRow = dp[n - 1] as number[];
  for (let fi = 0; fi < 5; fi += 1) {
    const cost = lastRow[fi] as number;
    if (cost < bestFinalCost) {
      bestFinalCost = cost;
      bestFinalIdx = fi;
    }
  }

  const chosenIndices = new Array<number>(n).fill(0);
  let cursorIdx = bestFinalIdx;
  for (let step = n - 1; step >= 0; step -= 1) {
    chosenIndices[step] = cursorIdx;
    cursorIdx = (prevChoice[step] as number[])[cursorIdx] ?? 0;
  }

  return midis.map((midi, step) => {
    const fi = chosenIndices[step] as number;
    return {
      midi,
      hand,
      finger: FINGERS[fi] as Finger,
      gesture: (gestures[step] as FingerGesture[])[fi] as FingerGesture,
    };
  });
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
  const lhBreaks = new Set<number>();

  const rhMidis: number[] = [];
  const rhPinned: (Finger | undefined)[] = [];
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
      }
      if (step.rh !== undefined) {
        rhIdx = rhMidis.length;
        rhMidis.push(clampToPianoStage(effectiveKeyRoot + step.rh));
        rhPinned.push(step.rhFinger);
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
  });
  const rhTargets = assignSingleHandFingering('R', rhMidis, rhRoot, false, {
    pinnedFingers: rhPinned,
    phraseBreakIndices: rhBreaks,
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
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus'>,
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
  );
}

/** 为导入的外部 `.mid` 曲目规划单句练习。 */
export function planParsedPiecePhrase(
  piece: ParsedMidiPiece,
  phraseIndex: number,
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus'>,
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
  );
}

function planSourcePhrase(
  source: PiecePlanSource,
  phraseIndex: number,
  options?: Pick<SongPlanOptions, 'transposeSemitones' | 'handFocus'>,
): SongPhrasePlan {
  const totalPhrases = source.phrases.length;
  const safeIdx = ((phraseIndex % totalPhrases) + totalPhrases) % totalPhrases;
  const solved = solvePieceSequence(
    source,
    [safeIdx],
    options?.transposeSemitones ?? 0,
    options?.handFocus ?? 'both',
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
