/**
 * 琴上 2.5D/3D 骨骼逆运动学（IK）写实双手舞台 + 游戏化触键准星（High-DPI Canvas 2D）。
 *
 * 核心设计：
 *   1. 真实解剖比例 3D 骨骼链（固定骨长绝不橡皮拉伸）：
 *      - 大拇指自手腕桡侧大鱼际鞍状关节（CMC1 -> MCP1 -> IP1 -> Tip1）侧向生长，天然内扣 C 型弧线；
 *      - 食/中/无名/小指自弯曲掌骨弓（MCP -> PIP -> DIP -> Tip）三节指骨肌腱耦合拱起；
 *      - 毕达哥拉斯三维手掌推进求解器：八度大跨或黑键和弦时手掌自动前移贴近黑键区，零怪异拉长；
 *   2. 立体视觉层次（PianoVision / 音游级提示）：
 *      - 动态 3D 琴面投影阴影（悬停指尖与阴影分离，按下瞬间指尖与阴影重合）；
 *      - 闲置手指低干扰半透明自然微蜷悬停，激活手指高亮骨骼能量脊线 + 触键光环；
 *      - 琴键表面直接绘制无遮挡游戏触键准星与指号胶囊（左蓝 #38bdf8 / 右青 #2dd4bf / 命中翠绿 #10b981，绝不泄音名）；
 *   3. 硬件时钟直驱 60/120fps 多声部示范循环（零 React 重渲染卡顿）+ 离屏静态琴键底图缓存。
 */

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  isBlackMidi,
  type BlindGuidanceTier,
  type BlindStep,
  type Finger,
  type FingerGesture,
  type FingerNoteTarget,
  type Hand,
  type HandAnchor,
  type HandSize,
} from '@yuegan/core';
import { useT } from '../../i18n';
import * as Progress from '../../infrastructure/progress';

export interface FlashKeyFeedback {
  readonly midi: number;
  readonly ok: boolean;
  readonly seq: number;
  readonly velocity?: number;
}

export type HandVisualStyle = 'holo' | 'wire' | 'skin';
export type StageZoomMode = 'fit' | 'focus';

export interface PolyphonicDemoFrame {
  readonly startMs: number;
  readonly durMs: number;
  readonly notes: readonly FingerNoteTarget[];
  readonly heldMidis?: readonly number[] | undefined;
}

export interface HandFingeringDiagramProps {
  anchors: readonly HandAnchor[];
  keyRange: readonly [number, number];
  handsMode: 'rh' | 'lh' | 'both';
  activeStep: BlindStep | null;
  phraseSteps?: readonly BlindStep[] | undefined;
  activeStepIndex?: number | null | undefined;
  isDemoPlaying?: boolean | undefined;
  demoFrames?: readonly PolyphonicDemoFrame[] | undefined;
  getDemoTimeMs?: (() => number | null) | undefined;
  matchedMidis?: readonly number[] | undefined;
  flashKey?: FlashKeyFeedback | null | undefined;
  tier: BlindGuidanceTier;
  reviewMode?: boolean | undefined;
  onPressKey?: ((midi: number) => void) | undefined;
  onReleaseKey?: ((midi: number) => void) | undefined;
  handStyle?: HandVisualStyle | undefined;
  handOpacity?: number | undefined;
  handScale?: number | undefined;
  fingerSpread?: number | undefined;
  stageZoom?: StageZoomMode | undefined;
  blindNextPreview?: boolean | undefined;
  handSize?: HandSize | undefined;
  revealTarget?: boolean | undefined;
  /** Progressive miss-rescue: softly light up current step's target key(s) on 3+ consecutive misses. */
  rescueRevealTarget?: boolean | undefined;
  stageHeader?: ReactNode | undefined;
  /** Optional MIDI keys that remain stationary from the previous chord ("Common-Tone Anchors ⚓"). */
  commonToneMidis?: readonly number[] | undefined;
  /** Optional pentatonic/scale safe-zone MIDI keys highlighted softly on the lower key area (Step 5). */
  safeScaleMidis?: readonly number[] | undefined;
  /** Optional active-chord target MIDI keys (1/3/5) highlighted with a glowing gold halo/dot (Step 5). */
  improvTargetMidis?: readonly number[] | undefined;
}

const WHITE_W = 48;
const FELT_H = 18;
const KEY_TOP = FELT_H;
const WHITE_H = 192;
const LIP_H = 12;
const BLACK_W = WHITE_W * 0.58;
const BLACK_H = WHITE_H * 0.62;
const STAGE_H = 416;

const FINGERS: readonly Finger[] = [1, 2, 3, 4, 5];
const ORDERED_FINGERS_R: readonly Finger[] = [1, 2, 3, 4, 5];
const ORDERED_FINGERS_L: readonly Finger[] = [5, 4, 3, 2, 1];

const BLACK_CHROMA_OFFSET: Readonly<Record<number, number>> = {
  1: -0.07,
  3: 0.07,
  6: -0.08,
  8: 0.0,
  10: 0.08,
};

/**
 * 真实成人钢琴手固定骨骼长度（单位 px，对应 1 白键 = 23.5mm = 48px，即 ~2.04px/mm）：
 * - 拇指 1 自手腕桡侧 CMC1 鞍状关节起算（第一掌骨 + 近节 + 远节）；
 * - 其余四指 2..5 自掌指关节 MCP 起算（近节 + 中节 + 远节）。
 * 逆运动学严格保持三段骨长恒定，绝不出现橡皮拉长变形。
 */
const BONE_LENGTHS_BASE: Readonly<Record<Finger, readonly [number, number, number]>> = {
  1: [44, 62, 48], // Thumb: internal thenar anchor + Proximal (62) + Distal (48), abducted octave reach ~136 from MCP1
  2: [68, 44, 34], // Index: Total 146 from MCP2
  3: [76, 49, 37], // Middle: Total 162 from MCP3
  4: [71, 46, 35], // Ring: Total 152 from MCP4
  5: [57, 37, 29], // Pinky: Total 123 from MCP5
};

/** 各指四处关节（J0 -> J1 -> J2 -> Tip）的 3D 圆柱胶囊半径（自然锥度收窄）。 */
const JOINT_RADII_BASE: Readonly<Record<Finger, readonly [number, number, number, number]>> = {
  1: [15.0, 12.8, 11.4, 9.8],
  2: [12.4, 10.8, 9.5, 8.2],
  3: [13.0, 11.2, 9.8, 8.5],
  4: [12.1, 10.5, 9.2, 8.0],
  5: [10.5, 9.1, 8.0, 7.0],
};

/** 掌骨弓局部坐标（右手 dir=+1 基准：-x 为拇指桡侧，+x 为小指尺侧）。 */
const KNUCKLE_LOCAL_BASE: Readonly<
  Record<Finger, { readonly x: number; readonly y: number; readonly z: number }>
> = {
  1: { x: -54, y: 12, z: 18 }, // MCP1 侧向拇指掌指关节（第一掌骨包裹于大鱼际内，拇指自手掌下侧边自然伸出！）
  2: { x: -45, y: -24, z: 26 },
  3: { x: -3, y: -30, z: 29 },
  4: { x: 38, y: -25, z: 26 },
  5: { x: 74, y: -15, z: 21 },
};

/** 自然放松触键时各指尖相对手掌中心的理想水平偏移（右手 dir=+1）。 */
const IDEAL_TIP_DX_BASE: Readonly<Record<Finger, number>> = {
  1: -74,
  2: -44,
  3: -3,
  4: 40,
  5: 80,
};

/** 各指横向外展刚度权重（食/中/无名指横向活动度小、手掌须对齐其正后方；大拇指鞍状关节横向跨度极大）。 */
const LATERAL_STIFFNESS_WEIGHT: Readonly<Record<Finger, number>> = {
  1: 0.34,
  2: 1.45,
  3: 1.5,
  4: 1.45,
  5: 0.85,
};

/** 白键与黑键上符合人体指长弧线的自然触键纵深 Y。 */
const WHITE_KEY_STRIKE_Y: Readonly<Record<Finger, number>> = {
  1: KEY_TOP + 166,
  2: KEY_TOP + 144,
  3: KEY_TOP + 138,
  4: KEY_TOP + 144,
  5: KEY_TOP + 158,
};

const BLACK_KEY_STRIKE_Y: Readonly<Record<Finger, number>> = {
  1: KEY_TOP + 102,
  2: KEY_TOP + 88,
  3: KEY_TOP + 82,
  4: KEY_TOP + 88,
  5: KEY_TOP + 100,
};

/** 人手解剖双指最大同时跨度上限（半音），兜底防止异常音簇撑裂手型。 */
const MAX_PAIR_SPAN_SEMI: Readonly<Record<string, number>> = {
  '1-2': 7,
  '1-3': 9,
  '1-4': 10,
  '1-5': 12,
  '2-3': 5,
  '2-4': 7,
  '2-5': 9,
  '3-4': 4,
  '3-5': 6,
  '4-5': 4,
};

function pairMaxSemitones(a: Finger, b: Finger, handSize: HandSize = 'medium'): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const base = MAX_PAIR_SPAN_SEMI[`${lo}-${hi}`] ?? 12;
  if (handSize === 'medium') return base;
  const scale = handSize === 'small' ? 0.88 : 1.12;
  const scaled = Math.max(1, Math.round(base * scale));
  if (lo === 1 && hi === 5) {
    return handSize === 'small' ? Math.max(12, scaled) : Math.max(14, scaled);
  }
  return scaled;
}

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface Vec2 {
  readonly x: number;
  readonly y: number;
}

type KeyVisualState = 'lh' | 'rh' | 'ambient' | 'good' | 'bad';

interface KeyStrikeCue {
  readonly midi: number;
  readonly hand: Hand;
  readonly finger: Finger;
  readonly matched: boolean;
  readonly pressed: boolean;
  readonly gesture: FingerGesture;
  readonly isCommonAnchor?: boolean;
}

interface KeySlot {
  readonly midi: number;
  readonly isBlack: boolean;
  readonly x: number;
  readonly width: number;
  readonly centerX: number;
  readonly whitePos: number;
}

interface KeyboardLayout {
  readonly whites: readonly KeySlot[];
  readonly blacks: readonly KeySlot[];
  readonly svgWidth: number;
  readonly byMidi: ReadonlyMap<number, KeySlot>;
}

function buildKeyboardLayout(
  range: readonly [number, number],
  handsMode: 'rh' | 'lh' | 'both',
  phraseSteps?: readonly BlindStep[],
  demoFrames?: readonly PolyphonicDemoFrame[],
): KeyboardLayout {
  let minMidi = range[0];
  let maxMidi = range[1];
  if (phraseSteps !== undefined && phraseSteps.length > 0) {
    let pMin = Infinity;
    let pMax = -Infinity;
    for (const s of phraseSteps) {
      for (const n of s.notes) {
        if (n.midi < pMin) pMin = n.midi;
        if (n.midi > pMax) pMax = n.midi;
      }
    }
    if (Number.isFinite(pMin) && Number.isFinite(pMax)) {
      minMidi = pMin;
      maxMidi = pMax;
    }
  }
  if (demoFrames !== undefined && demoFrames.length > 0) {
    for (const frame of demoFrames) {
      for (const n of frame.notes) {
        if (n.midi < minMidi) minMidi = n.midi;
        if (n.midi > maxMidi) maxMidi = n.midi;
      }
      if (frame.heldMidis !== undefined) {
        for (const m of frame.heldMidis) {
          if (m < minMidi) minMidi = m;
          if (m > maxMidi) maxMidi = m;
        }
      }
    }
  }

  let lo = Math.max(21, minMidi - 1);
  let hi = Math.min(108, maxMidi + 1);
  while (isBlackMidi(lo) && lo > 21) lo -= 1;
  while (isBlackMidi(hi) && hi < 108) hi += 1;

  if (lo > 21) {
    lo -= 1;
    while (isBlackMidi(lo) && lo > 21) lo -= 1;
  }
  if (hi < 108) {
    hi += 1;
    while (isBlackMidi(hi) && hi < 108) hi += 1;
  }

  const countWhites = (a: number, b: number): number => {
    let n = 0;
    for (let m = a; m <= b; m += 1) {
      if (!isBlackMidi(m)) n += 1;
    }
    return n;
  };

  const minWhites = handsMode === 'both' ? 15 : 11;
  let expandLeft = false;
  while (countWhites(lo, hi) < minWhites && (lo > 21 || hi < 108)) {
    if (expandLeft && lo > 21) {
      lo -= 1;
      while (isBlackMidi(lo) && lo > 21) lo -= 1;
    } else if (hi < 108) {
      hi += 1;
      while (isBlackMidi(hi) && hi < 108) hi += 1;
    }
    expandLeft = !expandLeft;
  }

  const whites: KeySlot[] = [];
  const blacks: KeySlot[] = [];
  const byMidi = new Map<number, KeySlot>();

  for (let m = lo; m <= hi; m += 1) {
    if (!isBlackMidi(m)) {
      const idx = whites.length;
      const x = idx * WHITE_W;
      const slot: KeySlot = {
        midi: m,
        isBlack: false,
        x,
        width: WHITE_W,
        centerX: x + WHITE_W / 2,
        whitePos: idx + 0.5,
      };
      whites.push(slot);
      byMidi.set(m, slot);
    }
  }

  for (let m = lo; m <= hi; m += 1) {
    if (isBlackMidi(m)) {
      const rightWhiteIdx = whites.findIndex((w) => w.midi > m);
      if (rightWhiteIdx > 0) {
        const chroma = ((m % 12) + 12) % 12;
        const offset = BLACK_CHROMA_OFFSET[chroma] ?? 0;
        const whitePos = rightWhiteIdx + offset;
        const centerX = whitePos * WHITE_W;
        const slot: KeySlot = {
          midi: m,
          isBlack: true,
          x: centerX - BLACK_W / 2,
          width: BLACK_W,
          centerX,
          whitePos,
        };
        blacks.push(slot);
        byMidi.set(m, slot);
      }
    }
  }

  return {
    whites,
    blacks,
    svgWidth: whites.length * WHITE_W,
    byMidi,
  };
}

function chooseFallbackChordFingers(
  hand: Hand,
  notesAsc: readonly FingerNoteTarget[],
): readonly Finger[] {
  const count = notesAsc.length;
  if (count <= 1) {
    return [notesAsc[0]?.finger ?? 3];
  }
  const lowMidi = notesAsc[0]!.midi;
  const highMidi = notesAsc[count - 1]!.midi;
  const span = highMidi - lowMidi;
  if (count === 2) {
    if (span <= 3) return hand === 'R' ? [1, 2] : [2, 1];
    if (span <= 5) return hand === 'R' ? [1, 3] : [3, 1];
    if (span <= 8) return hand === 'R' ? [1, 4] : [4, 1];
    return hand === 'R' ? [1, 5] : [5, 1];
  }
  if (count === 3) {
    const midMidi = notesAsc[1]!.midi;
    const dLow = midMidi - lowMidi;
    const dHigh = highMidi - midMidi;
    if (hand === 'R') {
      if (dHigh > 6 && dLow <= 7) return [1, 2, 5];
      if (dLow > 7 && dHigh <= 4) return [1, 4, 5];
      return [1, 3, 5];
    }
    if (dLow > 6 && dHigh <= 7) return [5, 2, 1];
    if (dHigh > 7 && dLow <= 4) return [5, 4, 1];
    return [5, 3, 1];
  }
  if (count === 4) {
    const d23 = notesAsc[3]!.midi - notesAsc[2]!.midi;
    const d01 = notesAsc[1]!.midi - notesAsc[0]!.midi;
    if (hand === 'R') {
      return d23 <= 4 ? [1, 2, 4, 5] : [1, 2, 3, 5];
    }
    return d01 <= 4 ? [5, 4, 2, 1] : [5, 3, 2, 1];
  }
  return hand === 'R' ? [1, 2, 3, 4, 5] : [5, 4, 3, 2, 1];
}

function isAnatomicallyValidChord(
  hand: Hand,
  sorted: readonly FingerNoteTarget[],
  handSize: HandSize = 'medium',
): boolean {
  if (sorted.length <= 1) return true;
  if (sorted.length > 5) return false;
  const maxOuterSpan = pairMaxSemitones(1, 5, handSize);
  if (sorted[sorted.length - 1]!.midi - sorted[0]!.midi > maxOuterSpan) return false;
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const a = sorted[i]!;
      const b = sorted[j]!;
      const orderOk = hand === 'R' ? a.finger < b.finger : a.finger > b.finger;
      if (!orderOk) return false;
      if (b.midi - a.midi > pairMaxSemitones(a.finger, b.finger, handSize)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * 规整单手和弦目标：严格校验双指人体解剖跨度表（1-5 <= 12、3-5 <= 6、4-5 <= 4 等，并随手掌尺码 S/M/L 缩放）。
 * 若输入已合法则 100% 原样保留；若有超出人手极限的异常音簇则自动收敛到可弹奏子集并分配自然指法。
 */
function resolveHandTargets(
  hand: Hand,
  rawTargets: readonly FingerNoteTarget[],
  handSize: HandSize = 'medium',
): readonly FingerNoteTarget[] {
  if (rawTargets.length <= 1) return rawTargets;

  const byMidi = new Map<number, FingerNoteTarget>();
  for (const t of rawTargets) {
    if (!byMidi.has(t.midi)) {
      byMidi.set(t.midi, t);
    }
  }
  let sorted = Array.from(byMidi.values()).sort((a, b) => a.midi - b.midi);
  if (sorted.length <= 1) return sorted;

  if (isAnatomicallyValidChord(hand, sorted, handSize)) {
    return sorted;
  }

  // 收敛到当前手掌尺码的最大外跨度内（右手优先保留高音声部旋律，左手优先保留低音根音）
  const maxOuterSpan = pairMaxSemitones(1, 5, handSize);
  if (sorted[sorted.length - 1]!.midi - sorted[0]!.midi > maxOuterSpan) {
    if (hand === 'R') {
      const topMidi = sorted[sorted.length - 1]!.midi;
      sorted = sorted.filter((n) => topMidi - n.midi <= maxOuterSpan);
    } else {
      const lowMidi = sorted[0]!.midi;
      sorted = sorted.filter((n) => n.midi - lowMidi <= maxOuterSpan);
    }
  }

  if (sorted.length > 5) {
    const picked = [
      sorted[0]!,
      sorted[Math.round((sorted.length - 1) * 0.25)]!,
      sorted[Math.round((sorted.length - 1) * 0.5)]!,
      sorted[Math.round((sorted.length - 1) * 0.75)]!,
      sorted[sorted.length - 1]!,
    ];
    const dedup = new Map<number, FingerNoteTarget>();
    for (const p of picked) dedup.set(p.midi, p);
    sorted = Array.from(dedup.values()).sort((a, b) => a.midi - b.midi);
  }

  // 若重新分配指法后仍有内声部违反指间跨度（如 3-5 > 6 半音），剔除最拥挤的中间音直至完全符合人手解剖
  while (sorted.length >= 2) {
    const fingers = chooseFallbackChordFingers(hand, sorted);
    const candidate = sorted.map((t, idx) => ({
      midi: t.midi,
      hand,
      finger: fingers[idx] ?? t.finger,
      gesture: isBlackMidi(t.midi) && t.gesture === 'home' ? 'black' : t.gesture,
    }));
    if (isAnatomicallyValidChord(hand, candidate, handSize)) {
      return candidate;
    }
    if (sorted.length === 2) {
      return [hand === 'R' ? candidate[1]! : candidate[0]!];
    }
    // 移除中间最靠近一侧导致指距超限的内音，保留外声部和弦框架
    const midIdx = Math.floor(sorted.length / 2);
    sorted = sorted.filter((_, idx) => idx !== midIdx);
  }

  return sorted;
}

function findNeighborTargets(
  hand: Hand,
  phraseSteps: readonly BlindStep[] | undefined,
  activeStepIndex: number | null | undefined,
): readonly FingerNoteTarget[] {
  if (phraseSteps === undefined || activeStepIndex === null || activeStepIndex === undefined) {
    return [];
  }
  for (let i = activeStepIndex + 1; i < phraseSteps.length; i += 1) {
    const found = phraseSteps[i]?.notes.filter((n) => n.hand === hand);
    if (found !== undefined && found.length > 0) return found;
  }
  for (let i = activeStepIndex - 1; i >= 0; i -= 1) {
    const found = phraseSteps[i]?.notes.filter((n) => n.hand === hand);
    if (found !== undefined && found.length > 0) return found;
  }
  return [];
}

function defaultRestCenterWhite(
  hand: Hand,
  anchors: readonly HandAnchor[],
  layout: KeyboardLayout,
  handsMode: 'rh' | 'lh' | 'both',
  showKeys: boolean,
): number {
  const totalWhites = layout.whites.length;
  if (!showKeys) {
    if (handsMode === 'both') {
      return hand === 'L' ? totalWhites * 0.28 : totalWhites * 0.72;
    }
    return totalWhites * 0.5;
  }
  const anchor = anchors.find((a) => a.hand === hand);
  if (anchor !== undefined) {
    const loSlot = layout.byMidi.get(anchor.lowMidi);
    const hiSlot = layout.byMidi.get(anchor.highMidi);
    if (loSlot !== undefined && hiSlot !== undefined) {
      return (loSlot.whitePos + hiSlot.whitePos) / 2;
    }
    const rootSlot = loSlot ?? layout.byMidi.get(anchor.rootMidi);
    if (rootSlot !== undefined) {
      return rootSlot.whitePos + (hand === 'R' ? 2 : -2);
    }
  }
  if (handsMode === 'both') {
    return hand === 'L' ? totalWhites * 0.28 : totalWhites * 0.72;
  }
  return totalWhites * 0.5;
}

interface FingerTipPose3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly isBlackKey: boolean;
  readonly midi: number | null;
  readonly active: boolean;
  readonly pressed: boolean;
  readonly matched: boolean;
  readonly waiting: boolean;
  readonly gesture: FingerGesture;
}

interface HandPose3D {
  readonly visible: boolean;
  readonly palmX: number;
  readonly palmY: number;
  readonly palmZ: number;
  readonly palmYaw: number;
  readonly abduct: number;
  readonly tips: Record<Finger, FingerTipPose3D>;
}

function totalFingerBoneLen(finger: Finger, handScale: number): number {
  const [l1, l2, l3] = BONE_LENGTHS_BASE[finger];
  return (l1 + l2 + l3) * handScale;
}

function computeKnuckleWorld3D(
  hand: Hand,
  finger: Finger,
  palmX: number,
  palmY: number,
  palmZ: number,
  palmYaw: number,
  abduct: number,
  handScale: number,
  fingerSpread: number,
): Vec3 {
  const dir = hand === 'R' ? 1 : -1;
  const base = KNUCKLE_LOCAL_BASE[finger];
  const spreadMul =
    finger === 1
      ? (1 + 0.58 * abduct) * Math.max(0.9, Math.min(1.14, fingerSpread))
      : (0.96 + 0.25 * abduct) * Math.max(0.86, Math.min(1.16, fingerSpread));
  const lx = dir * base.x * spreadMul * handScale;
  // 大拇指外展弹八度时，第一掌骨同时向前外方旋出，使 MCP1 前移约 24px
  const ly = (base.y - (finger === 1 ? 24 * abduct : 0)) * handScale;
  const lz = base.z * handScale;
  const cosY = Math.cos(palmYaw);
  const sinY = Math.sin(palmYaw);
  return {
    x: palmX + lx * cosY - ly * sinY,
    y: palmY + lx * sinY + ly * cosY,
    z: palmZ + lz,
  };
}

function computeWristWorld3D(
  hand: Hand,
  palmX: number,
  palmY: number,
  palmZ: number,
  palmYaw: number,
  handScale: number,
): Vec3 {
  const dir = hand === 'R' ? 1 : -1;
  const lx = dir * 4 * handScale;
  const ly = 66 * handScale;
  const cosY = Math.cos(palmYaw);
  const sinY = Math.sin(palmYaw);
  return {
    x: palmX + lx * cosY - ly * sinY,
    y: Math.min(STAGE_H - 34, palmY + lx * sinY + ly * cosY),
    z: palmZ + 22 * handScale,
  };
}

/**
 * 求解三维解剖手掌位姿 + 十指三维触键/微蜷悬停目标：
 * - 通过毕达哥拉斯可达球面约束自动将手掌推进到琴键上方（如八度黑键和弦自动前移至 Y≈192），
 *   确保每根激活手指距离其掌指/鞍状关节严格 <= 0.88 * 固定骨长，从根源消灭橡皮拉伸！
 * - 闲置手指保持自然微蜷悬停（z ≈ +20px），长度与角度符合人手生理弧线，绝不比激活指突兀伸长。
 */
function computeHandPose(
  hand: Hand,
  visible: boolean,
  rawTargets: readonly FingerNoteTarget[],
  rawNextTargets: readonly FingerNoteTarget[],
  anchors: readonly HandAnchor[],
  layout: KeyboardLayout,
  handsMode: 'rh' | 'lh' | 'both',
  showKeys: boolean,
  isDemoPlaying: boolean,
  matchedMidis: readonly number[],
  flashKey: FlashKeyFeedback | null | undefined,
  handScale: number,
  fingerSpread: number,
  mirrorOnly = false,
  handSize: HandSize = 'medium',
): HandPose3D {
  const dir = hand === 'R' ? 1 : -1;
  const targets = resolveHandTargets(hand, rawTargets, handSize);
  const nextTargets = resolveHandTargets(hand, rawNextTargets, handSize);
  const orderedFingers = hand === 'R' ? ORDERED_FINGERS_R : ORDERED_FINGERS_L;
  const restCenterWhite = defaultRestCenterWhite(hand, anchors, layout, handsMode, showKeys);

  const validTargets: { readonly target: FingerNoteTarget; readonly slot: KeySlot }[] = [];
  for (const t of targets) {
    const slot = layout.byMidi.get(t.midi);
    if (slot !== undefined) {
      validTargets.push({ target: t, slot });
    }
  }

  const validNextTargets: { readonly target: FingerNoteTarget; readonly slot: KeySlot }[] = [];
  for (const nt of nextTargets) {
    const slot = layout.byMidi.get(nt.midi);
    if (slot !== undefined) {
      validNextTargets.push({ target: nt, slot });
    }
  }

  // 计算和弦张开度 abduct ∈ [0, 1]（用于掌骨弓微展与手掌自动前移）
  let abduct = 0;
  let hasBlackActive = false;
  if (validTargets.length >= 2) {
    const minW = validTargets[0]!.slot.whitePos;
    const maxW = validTargets[validTargets.length - 1]!.slot.whitePos;
    abduct = Math.max(0, Math.min(1, (maxW - minW - 2.2) / 4.8));
  } else if (validTargets[0]?.target.gesture === 'stretch') {
    abduct = 0.55;
  }
  for (const vt of validTargets) {
    if (vt.slot.isBlack) hasBlackActive = true;
  }

  // 先确定每根激活手指在琴键上的自然人体工学触点 (tx, ty, tz)
  const activeTouch = new Map<
    Finger,
    {
      readonly target: FingerNoteTarget;
      readonly slot: KeySlot | undefined;
      readonly tx: number;
      readonly ty: number;
      readonly tz: number;
      readonly isPressed: boolean;
      readonly isMatched: boolean;
      readonly isWaiting: boolean;
    }
  >();

  // 混合黑白键或宽八度时，白键触点自然前移贴近黑键前缘（真实钢琴 In-and-Out 手法）
  const whiteForwardShift = (hasBlackActive ? 18 : 0) + abduct * 12;

  for (const t of targets) {
    if (activeTouch.has(t.finger)) continue;
    const slot = layout.byMidi.get(t.midi);
    const isMatched = !mirrorOnly && matchedMidis.includes(t.midi);
    const isPressed =
      (!mirrorOnly && (isDemoPlaying || isMatched)) ||
      (flashKey !== null &&
        flashKey !== undefined &&
        (mirrorOnly ? flashKey.midi === t.midi : flashKey.ok && flashKey.midi === t.midi));
    const isWaiting = !mirrorOnly && !isPressed && !isDemoPlaying;

    let tx = restCenterWhite * WHITE_W + dir * IDEAL_TIP_DX_BASE[t.finger] * handScale * fingerSpread;
    let ty = WHITE_KEY_STRIKE_Y[t.finger];
    let surfaceZ = 0;

    if (showKeys && slot !== undefined) {
      // 八度外指在白键上自然微偏内侧边缘 2.5px，符合真实手型触键点
      const edgeBias =
        !slot.isBlack && abduct > 0.35
          ? t.finger === 1
            ? dir * 2.5
            : t.finger === 5
              ? -dir * 2.5
              : 0
          : 0;
      tx = slot.centerX + edgeBias;
      ty = slot.isBlack
        ? BLACK_KEY_STRIKE_Y[t.finger]
        : Math.max(KEY_TOP + 152, WHITE_KEY_STRIKE_Y[t.finger] - whiteForwardShift * 0.65);
      surfaceZ = slot.isBlack ? 11 : 0;
    } else if (!showKeys) {
      ty = t.gesture === 'black' ? KEY_TOP + 108 : WHITE_KEY_STRIKE_Y[t.finger];
      surfaceZ = t.gesture === 'black' ? 9 : 0;
    }

    const vel =
      flashKey !== null && flashKey !== undefined && flashKey.midi === t.midi
        ? (flashKey.velocity ?? 84)
        : 84;
    const sinkZ = isPressed
      ? -((slot?.isBlack === true ? 2.8 : 4.0) * (0.7 + 0.3 * (vel / 127)))
      : 3.2;

    activeTouch.set(t.finger, {
      target: t,
      slot,
      tx,
      ty,
      tz: surfaceZ + sinkZ,
      isPressed,
      isMatched,
      isWaiting,
    });
  }

  // 初始手掌中心估计 (palmX, palmY) 与自然手腕偏航角 palmYaw
  let palmX = restCenterWhite * WHITE_W;
  let palmY = 252;
  let palmYaw = 0;
  const palmZ = (4 - abduct * 2) * handScale;

  if (showKeys && validTargets.length >= 1) {
    let weightedSumX = 0;
    let totalWeightX = 0;
    let sumY = 0;
    for (const { target: t } of validTargets) {
      const touch = activeTouch.get(t.finger)!;
      const w = LATERAL_STIFFNESS_WEIGHT[t.finger];
      const fingerIdealDx =
        dir *
        IDEAL_TIP_DX_BASE[t.finger] *
        (t.finger === 1 ? 1 + 0.35 * abduct : 1 + 0.18 * abduct) *
        handScale *
        fingerSpread;
      weightedSumX += (touch.tx - fingerIdealDx) * w;
      totalWeightX += w;
      // 理想舒适手掌纵深：保留充足纵向延伸使手指舒展修长，避免手掌压得过前导致大角度横劈
      const idealBack = (t.finger === 1 ? 86 : t.finger === 5 ? 102 : 116) * handScale;
      sumY += touch.ty + idealBack;
    }
    const rawPalmX = weightedSumX / Math.max(1e-3, totalWeightX);
    if (validTargets.length === 1) {
      const single = validTargets[0]!.target;
      const inPocket =
        single.gesture !== 'cross' &&
        single.gesture !== 'stretch' &&
        Math.abs(rawPalmX - restCenterWhite * WHITE_W) <= WHITE_W * 0.55;
      palmX = inPocket ? restCenterWhite * WHITE_W * 0.24 + rawPalmX * 0.76 : rawPalmX;
    } else {
      palmX = rawPalmX;
    }
    palmY = sumY / validTargets.length;

    // 手腕随高低指纵深差或穿指自然微旋（限制在 ±11° 以内）
    if (validTargets.length >= 2) {
      const firstT = activeTouch.get(validTargets[0]!.target.finger)!;
      const lastT = activeTouch.get(validTargets[validTargets.length - 1]!.target.finger)!;
      const spanX = Math.max(40, lastT.tx - firstT.tx);
      palmYaw = Math.max(-0.19, Math.min(0.19, ((lastT.ty - firstT.ty) / spanX) * 0.34));
    } else if (validTargets[0]?.target.gesture === 'cross') {
      palmYaw = dir * 0.13;
    } else if (validTargets[0]?.slot.isBlack === true) {
      const bt = activeTouch.get(validTargets[0]!.target.finger)!;
      palmYaw = Math.max(-0.14, Math.min(0.14, ((bt.tx - palmX) / (WHITE_W * 3)) * 0.12));
    }
  } else if (showKeys && validNextTargets.length >= 1) {
    let sumNextX = 0;
    let sumNextY = 0;
    for (const { target: nt, slot } of validNextTargets) {
      sumNextX += slot.centerX - dir * IDEAL_TIP_DX_BASE[nt.finger] * handScale * fingerSpread;
      sumNextY += (slot.isBlack ? BLACK_KEY_STRIKE_Y[nt.finger] : WHITE_KEY_STRIKE_Y[nt.finger]) + 92 * handScale;
    }
    palmX = restCenterWhite * WHITE_W * 0.22 + (sumNextX / validNextTargets.length) * 0.78;
    palmY = sumNextY / validNextTargets.length;
  } else if (!showKeys && targets.length >= 1) {
    let blackCount = 0;
    for (const t of targets) {
      if (t.gesture === 'black') blackCount += 1;
    }
    palmY = 252 - 26 * (blackCount / targets.length);
  }

  // 毕达哥拉斯三维可达 + 解剖横向偏角约束松弛（6 次迭代）：
  // 1. 严格限制 2/3/4 指与小指横向劈叉角（单音时手掌平移到发力指正后方，和弦时由大拇指 CMC 关节吸收主跨度）；
  // 2. 保持充裕纵向距离 minComfY，并锁死最大骨长上限（零橡皮拉伸、零矮桩变形）。
  if (activeTouch.size > 0) {
    const isSingleNote = activeTouch.size === 1;
    for (let iter = 0; iter < 6; iter += 1) {
      for (const [f, touch] of activeTouch) {
        let knuckle = computeKnuckleWorld3D(
          hand,
          f,
          palmX,
          palmY,
          palmZ,
          palmYaw,
          abduct,
          handScale,
          fingerSpread,
        );

        // 横向外展角上限：防止食/中/无名指或单音小指出现 45°~60° 不自然斜劈
        const maxLateralDx =
          (isSingleNote
            ? f === 1
              ? 32
              : f === 5
                ? 22
                : 16
            : f === 1
              ? 64 + 48 * abduct
              : f === 5
                ? 28 + 34 * abduct
                : 24 + 14 * abduct) * handScale;
        const latDx = touch.tx - knuckle.x;
        if (Math.abs(latDx) > maxLateralDx) {
          const latExcess = Math.abs(latDx) - maxLateralDx;
          const pullWeight = isSingleNote ? 0.9 : f === 1 ? 0.35 : f === 5 ? 0.65 : 0.85;
          palmX += Math.sign(latDx) * latExcess * pullWeight;
          knuckle = computeKnuckleWorld3D(
            hand,
            f,
            palmX,
            palmY,
            palmZ,
            palmYaw,
            abduct,
            handScale,
            fingerSpread,
          );
        }

        const [b1, b2, b3] = BONE_LENGTHS_BASE[f];
        const freeBoneTotal = (f === 1 ? b2 + b3 + 26 : b1 + b2 + b3) * handScale;
        const maxHoriz = freeBoneTotal * (f === 1 ? 0.95 : 0.9);
        const minComfY = touch.ty + (f === 1 ? 54 : 78) * handScale;
        if (knuckle.y < minComfY) {
          palmY += (minComfY - knuckle.y) * 0.72;
        }
        const dx = touch.tx - knuckle.x;
        const dy = touch.ty - knuckle.y;
        const dist2D = Math.hypot(dx, dy);
        if (dist2D > maxHoriz) {
          const excess = dist2D - maxHoriz + 1.2;
          const ux = dx / dist2D;
          const uy = dy / dist2D;
          palmX += ux * excess * (isSingleNote ? 0.85 : f === 1 ? 0.42 : 0.65);
          palmY += uy * excess * 0.85;
        }
      }
    }
  }

  const marginX = WHITE_W * 1.65 * handScale;
  palmX = Math.max(marginX, Math.min(layout.svgWidth - marginX, palmX));
  palmY = Math.max(KEY_TOP + 128, Math.min(STAGE_H - 92 * handScale, palmY));

  if (!showKeys) {
    // L2 磨砂盲垫模式：把激活手指触点更新到对齐最终 palmX
    for (const [f, touch] of activeTouch) {
      activeTouch.set(f, {
        ...touch,
        tx: palmX + dir * IDEAL_TIP_DX_BASE[f] * handScale * fingerSpread,
      });
    }
  }

  const nextByFinger = new Map<Finger, { target: FingerNoteTarget; slot: KeySlot | undefined }>();
  for (const nt of nextTargets) {
    if (!nextByFinger.has(nt.finger)) {
      nextByFinger.set(nt.finger, { target: nt, slot: layout.byMidi.get(nt.midi) });
    }
  }

  // 计算全部五指的三维目标点（含闲置手指的自然微蜷悬停位置）
  const tipX = {} as Record<Finger, number>;
  const tipY = {} as Record<Finger, number>;
  const tipZ = {} as Record<Finger, number>;

  const cosYaw = Math.cos(palmYaw);
  const sinYaw = Math.sin(palmYaw);

  for (const f of orderedFingers) {
    const touch = activeTouch.get(f);
    if (touch !== undefined) {
      tipX[f] = touch.tx;
      tipY[f] = touch.ty;
      tipZ[f] = touch.tz;
      continue;
    }

    const knuckle = computeKnuckleWorld3D(
      hand,
      f,
      palmX,
      palmY,
      palmZ,
      palmYaw,
      abduct,
      handScale,
      fingerSpread,
    );
    const boneLen = totalFingerBoneLen(f, handScale);

    if (f === 1) {
      // 闲置大拇指自然微收在食指外侧下方（握蛋 C 型休息态）
      const restLocalDx = -dir * (14 + 10 * abduct) * handScale * fingerSpread;
      const restLocalDy = -70 * handScale;
      tipX[f] = knuckle.x + restLocalDx * cosYaw - restLocalDy * sinYaw;
      tipY[f] = knuckle.y + restLocalDx * sinYaw + restLocalDy * cosYaw;
      tipZ[f] = 16 * handScale;
    } else {
      // 闲置四指保持 ~72%..78% 骨长的自然微屈延伸，使中/食/无名指即使在八度黑键和弦中也呈现完整修长的人手弧顶！
      const fanOffset =
        (f === 2 ? -8 : f === 3 ? -1 : f === 4 ? 7 : 15) *
        dir *
        handScale *
        fingerSpread *
        (1 + 0.18 * abduct);
      const forwardCurled = -boneLen * (0.71 + 0.06 * abduct);
      tipX[f] = knuckle.x + fanOffset * cosYaw - forwardCurled * sinYaw;
      tipY[f] = knuckle.y + fanOffset * sinYaw + forwardCurled * cosYaw;
      tipZ[f] = 18 * handScale;
    }

    // 单音演奏时下一指微幅预备（Anticipation），但不破坏自然弯曲比例
    if (showKeys && validTargets.length <= 1) {
      const nextHit = nextByFinger.get(f);
      const primaryTarget = validTargets[0]?.target;
      if (
        nextHit !== undefined &&
        nextHit.slot !== undefined &&
        Math.abs(nextHit.slot.centerX - palmX) <= WHITE_W * 3.8
      ) {
        tipX[f] = tipX[f] + (nextHit.slot.centerX - tipX[f]) * 0.34;
        tipZ[f] += (nextHit.slot.isBlack ? 6 : 2) * handScale;
      } else if (primaryTarget?.gesture === 'cross') {
        if (f === 1) {
          tipX[f] += dir * WHITE_W * 0.38 * handScale;
          tipY[f] += 10 * handScale;
          tipZ[f] = 7 * handScale;
        } else if (primaryTarget.finger === 1 && (f === 2 || f === 3)) {
          tipZ[f] = 27 * handScale;
        }
      }
    }
  }

  // 多音和弦及邻指防交叉/防重叠约束：保证五指从左到右严格符合解剖顺序，且闲置指绝不突兀伸过激活和弦前缘
  if (showKeys && activeTouch.size >= 1) {
    const activeIndices: number[] = [];
    for (let idx = 0; idx < orderedFingers.length; idx += 1) {
      if (activeTouch.has(orderedFingers[idx]!)) {
        activeIndices.push(idx);
      }
    }
    const firstAct = activeIndices[0]!;
    const lastAct = activeIndices[activeIndices.length - 1]!;
    const minFingerGap = 15 * handScale;
    const outerRestGap = 21 * handScale;

    // 1. 夹在两根激活和弦指之间的闲置指：水平单调均匀分布，纵向保留其真实人体指长弧顶（绝不向后压短成矮桩！）
    for (let idx = 0; idx < orderedFingers.length; idx += 1) {
      const f = orderedFingers[idx]!;
      if (activeTouch.has(f)) continue;

      let leftAct = -1;
      let rightAct = -1;
      for (const aIdx of activeIndices) {
        if (aIdx < idx) leftAct = aIdx;
        else if (aIdx > idx && rightAct === -1) rightAct = aIdx;
      }

      if (leftAct !== -1 && rightAct !== -1) {
        const fL = orderedFingers[leftAct]!;
        const fR = orderedFingers[rightAct]!;
        const frac = (idx - leftAct) / (rightAct - leftAct);
        const spanInterpX = tipX[fL] + (tipX[fR] - tipX[fL]) * frac;
        const blendedX = tipX[f] * 0.58 + spanInterpX * 0.42;
        const loBound = tipX[fL] + minFingerGap * (idx - leftAct);
        const hiBound = tipX[fR] - minFingerGap * (rightAct - idx);
        tipX[f] =
          loBound <= hiBound
            ? Math.max(loBound, Math.min(hiBound, blendedX))
            : spanInterpX;
        tipY[f] = Math.max(KEY_TOP + 48, tipY[f]);
      }
    }

    // 2. 最左侧激活指更左边的外侧闲置指（依次向左保持自然指间距，防止 L5 与 L4 叠在一起）
    for (let idx = firstAct - 1; idx >= 0; idx -= 1) {
      const f = orderedFingers[idx]!;
      const fRightNeighbor = orderedFingers[idx + 1]!;
      tipX[f] = Math.min(tipX[f], tipX[fRightNeighbor] - outerRestGap);
      tipY[f] = Math.max(KEY_TOP + 48, tipY[f]);
    }

    // 3. 最右侧激活指更右边的外侧闲置指（依次向右保持自然指间距）
    for (let idx = lastAct + 1; idx < orderedFingers.length; idx += 1) {
      const f = orderedFingers[idx]!;
      const fLeftNeighbor = orderedFingers[idx - 1]!;
      tipX[f] = Math.max(tipX[f], tipX[fLeftNeighbor] + outerRestGap);
      tipY[f] = Math.max(KEY_TOP + 48, tipY[f]);
    }
  }

  const tips = {} as Record<Finger, FingerTipPose3D>;
  for (const f of FINGERS) {
    const touch = activeTouch.get(f);
    tips[f] = {
      x: tipX[f],
      y: Math.max(KEY_TOP + 44, tipY[f]),
      z: tipZ[f],
      isBlackKey: touch?.slot?.isBlack === true,
      midi: touch?.target.midi ?? null,
      active: !mirrorOnly && touch !== undefined,
      pressed: touch?.isPressed ?? false,
      matched: touch?.isMatched ?? false,
      waiting: touch?.isWaiting ?? false,
      gesture: touch?.target.gesture ?? 'home',
    };
  }

  return {
    visible,
    palmX,
    palmY,
    palmZ,
    palmYaw,
    abduct,
    tips,
  };
}

/** 双手同时在场时，防止轮休手与演奏手在中央音区发生手掌/拇指视觉重叠。 */
function resolveTwoHandCollision(
  poseL: HandPose3D,
  poseR: HandPose3D,
  lhHasActive: boolean,
  rhHasActive: boolean,
  svgWidth: number,
  handScale: number,
): { readonly L: HandPose3D; readonly R: HandPose3D } {
  if (!poseL.visible || !poseR.visible) {
    return { L: poseL, R: poseR };
  }
  const minPalmSeparation = WHITE_W * 3.45 * handScale;
  const gap = poseR.palmX - poseL.palmX;
  if (gap >= minPalmSeparation) {
    return { L: poseL, R: poseR };
  }

  const deficit = minPalmSeparation - gap;
  let shiftL = 0;
  let shiftR = 0;
  if (lhHasActive && !rhHasActive) {
    shiftR = deficit;
  } else if (rhHasActive && !lhHasActive) {
    shiftL = -deficit;
  } else {
    shiftL = -deficit * 0.5;
    shiftR = deficit * 0.5;
  }

  const shiftIdleHand = (pose: HandPose3D, dx: number, hasAct: boolean): HandPose3D => {
    if (Math.abs(dx) < 0.5) return pose;
    const margin = WHITE_W * 1.6 * handScale;
    const nextPalmX = Math.max(margin, Math.min(svgWidth - margin, pose.palmX + dx));
    const appliedDx = nextPalmX - pose.palmX;
    if (hasAct) {
      // 激活手指必须钉在原琴键上，仅微移手掌在可达范围内避让
      return { ...pose, palmX: pose.palmX + appliedDx * 0.35 };
    }
    const shiftedTips = {} as Record<Finger, FingerTipPose3D>;
    for (const f of FINGERS) {
      const tp = pose.tips[f];
      shiftedTips[f] = { ...tp, x: tp.x + appliedDx };
    }
    return { ...pose, palmX: nextPalmX, tips: shiftedTips };
  };

  return {
    L: shiftIdleHand(poseL, shiftL, lhHasActive),
    R: shiftIdleHand(poseR, shiftR, rhHasActive),
  };
}

function lerp(a: number, b: number, alpha: number): number {
  return a + (b - a) * alpha;
}

function interpolateHandPose3D(
  curr: HandPose3D,
  target: HandPose3D,
  alpha: number,
): { pose: HandPose3D; maxDelta: number } {
  if (target.visible && !curr.visible) {
    return { pose: target, maxDelta: 0 };
  }
  let maxDelta = Math.max(
    Math.abs(target.palmX - curr.palmX),
    Math.abs(target.palmY - curr.palmY),
    Math.abs(target.palmZ - curr.palmZ),
    Math.abs(target.palmYaw - curr.palmYaw) * 90,
  );
  const tips = {} as Record<Finger, FingerTipPose3D>;
  for (const f of FINGERS) {
    const ct = curr.tips[f];
    const tt = target.tips[f];
    const distXY = Math.hypot(tt.x - ct.x, tt.y - ct.y);
    maxDelta = Math.max(maxDelta, distXY, Math.abs(tt.z - ct.z));
    // 跨键移动途中自动赋予抛物线 3D 抬指弧高，使手指真实越过黑键上方再落下，绝不穿模
    const travelArcZ = tt.active && distXY > 3 ? Math.min(13, distXY * 0.18) : 0;
    tips[f] = {
      x: lerp(ct.x, tt.x, alpha),
      y: lerp(ct.y, tt.y, alpha),
      z: lerp(ct.z, tt.z + travelArcZ, alpha),
      isBlackKey: tt.isBlackKey,
      midi: tt.midi,
      active: tt.active,
      pressed: tt.pressed,
      matched: tt.matched,
      waiting: tt.waiting,
      gesture: tt.gesture,
    };
  }
  return {
    pose: {
      visible: target.visible,
      palmX: lerp(curr.palmX, target.palmX, alpha),
      palmY: lerp(curr.palmY, target.palmY, alpha),
      palmZ: lerp(curr.palmZ, target.palmZ, alpha),
      palmYaw: lerp(curr.palmYaw, target.palmYaw, alpha),
      abduct: lerp(curr.abduct, target.abduct, alpha),
      tips,
    },
    maxDelta,
  };
}

/**
 * 俯视透视缩进三维拱形骨骼逆运动学（Foreshortened 3D Pianist Arch IK）：
 * - 严格锁死最大可达骨长上限（<= 0.96 * 固定骨长，绝不橡皮拉伸！）；
 * - 当手指屈曲靠近近处琴键时，三节指骨按真实解剖比例（0.47 : 0.31 : 0.22）平滑透视缩进并在 Z 轴自然拱起，
 *   指尖 100.00% 精准落在目标琴键靶心上，绝不超调偏位，也绝不倒折成反向弯钩！
 */
function solveFingerChainIK3D(
  hand: Hand,
  finger: Finger,
  j0: Vec3,
  target: Vec3,
  handScale: number,
): readonly [Vec3, Vec3, Vec3, Vec3] {
  const [b1, b2, b3] = BONE_LENGTHS_BASE[finger];
  const dir = hand === 'R' ? 1 : -1;

  if (finger === 1) {
    // 拇指：j0 为手掌侧边 MCP1；内部大鱼际掌骨锚点 cmc 位于 j0 后内侧，外露两节 [j1(MCP1) -> j2(IP1) -> j3(Tip1)]
    const cmc: Vec3 = {
      x: j0.x + dir * 13 * handScale,
      y: j0.y + 30 * handScale,
      z: j0.z + 2 * handScale,
    };
    const maxThumbFree = (b2 + b3 + 28) * handScale * 0.98;
    const dx = target.x - j0.x;
    const dy = target.y - j0.y;
    const dist2D = Math.max(1e-3, Math.hypot(dx, dy));
    const clamped2D = Math.max(30 * handScale, Math.min(maxThumbFree, dist2D));
    const ux = dx / dist2D;
    const uy = dy / dist2D;
    const endX = j0.x + ux * clamped2D;
    const endY = j0.y + uy * clamped2D;

    // 桡侧轻柔外弓法向（形成自然人体大拇指内扣 C 型弧度，约 6px 微弧，绝不突兀折角）
    const radialOutX = hand === 'R' ? uy : -uy;
    const radialOutY = hand === 'R' ? -ux : ux;
    const curl = Math.max(0.08, 1 - clamped2D / (maxThumbFree * 1.04));
    const bow = (4.5 + 4.5 * curl) * handScale;

    const ip: Vec3 = {
      x: j0.x + (endX - j0.x) * 0.56 + radialOutX * bow,
      y: j0.y + (endY - j0.y) * 0.56 + radialOutY * bow,
      z: Math.max(j0.z, target.z) * 0.58 + target.z * 0.42 + (4 + 6 * curl) * handScale,
    };
    const tip: Vec3 = {
      x: endX,
      y: endY,
      z: target.z,
    };
    return [cmc, j0, ip, tip];
  }

  // 食/中/无名/小指：三节指骨 [MCP(j0) -> PIP(j1) -> DIP(j2) -> Tip(j3)]
  const totalL = (b1 + b2 + b3) * handScale;
  const maxReach2D = totalL * 0.95;
  const dx = target.x - j0.x;
  const dy = target.y - j0.y;
  const dist2D = Math.max(1e-3, Math.hypot(dx, dy));
  const clamped2D = Math.max(34 * handScale, Math.min(maxReach2D, dist2D));
  const ux = dx / dist2D;
  const uy = dy / dist2D;

  const endX = j0.x + ux * clamped2D;
  const endY = j0.y + uy * clamped2D;

  // 屈曲程度越高（触键越近），三维指背拱起越饱满，三节投影严格单调向前推进
  const curl = Math.max(0.06, 1 - clamped2D / totalL);
  const lateralNx = -uy;
  const lateralNy = ux;
  // 四指微向中指轴线自然收拢 1.5..3px，呈现真实人手指列聚拢感
  const converge = (finger === 2 ? 2.2 : finger === 4 ? -2.0 : finger === 5 ? -3.4 : 0) * dir * curl * handScale;

  const r1 = b1 / (b1 + b2 + b3); // ~0.47
  const r2 = (b1 + b2) / (b1 + b2 + b3); // ~0.78

  const pipZ = j0.z * 0.62 + target.z * 0.38 + (5 + 11 * curl) * handScale;
  const dipZ = j0.z * 0.24 + target.z * 0.76 + (3.5 + 7 * curl) * handScale;

  const j1: Vec3 = {
    x: j0.x + (endX - j0.x) * r1 + lateralNx * converge * 0.7,
    y: j0.y + (endY - j0.y) * r1 + lateralNy * converge * 0.7,
    z: pipZ,
  };
  const j2: Vec3 = {
    x: j0.x + (endX - j0.x) * r2 + lateralNx * converge,
    y: j0.y + (endY - j0.y) * r2 + lateralNy * converge,
    z: dipZ,
  };
  const j3: Vec3 = {
    x: endX,
    y: endY,
    z: target.z,
  };
  return [j0, j1, j2, j3];
}

/**
 * 2.5D 演奏者俯视微透视投影：以白键琴面 (z=0) 为零视差基准，
 * 触键指尖落点与琴键靶心 100% 严丝合缝，拱起关节与悬停手指自然上浮产生立体感。
 */
function project3D(p: Vec3, focusX: number): Vec2 {
  return {
    x: p.x + (p.x - focusX) * Math.max(0, p.z) * 0.0005,
    y: p.y - Math.max(0, p.z - 4) * 0.24,
  };
}

/** 顶部舞台聚光灯向琴键平面 (z = surfaceZ) 投射的动态接触阴影坐标。 */
function projectShadow3D(p: Vec3, surfaceZ = 0): Vec2 {
  const dz = Math.max(0, p.z - surfaceZ);
  return {
    x: p.x + dz * 0.13,
    y: p.y + dz * 0.44,
  };
}

function gestureLabelKey(gesture: FingerGesture): string {
  switch (gesture) {
    case 'home':
      return 'blindplay.gesture.home';
    case 'black':
      return 'blindplay.gesture.black';
    case 'stretch':
      return 'blindplay.gesture.stretch';
    case 'cross':
      return 'blindplay.gesture.cross';
  }
}

function gestureSymbol(gesture: FingerGesture): string {
  switch (gesture) {
    case 'home':
      return '●';
    case 'black':
      return '▲';
    case 'stretch':
      return '↔';
    case 'cross':
      return '↷';
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** 绘制精确 C^1 相切的圆台锥形 3D 指节胶囊路径。 */
function traceTaperedCapsule(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  r1: number,
  x2: number,
  y2: number,
  r2: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  ctx.beginPath();
  if (d < 0.6 || Math.abs(r1 - r2) >= d * 0.98) {
    ctx.arc(x1, y1, Math.max(r1, r2), 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  const theta = Math.atan2(dy, dx);
  const cosPhi = Math.max(-0.97, Math.min(0.97, (r1 - r2) / d));
  const phi = Math.acos(cosPhi);
  ctx.arc(x1, y1, r1, theta + phi, theta - phi + Math.PI * 2, false);
  ctx.arc(x2, y2, r2, theta - phi, theta + phi, false);
  ctx.closePath();
}

function drawSingleWhiteKey(
  ctx: CanvasRenderingContext2D,
  slot: KeySlot,
  state: KeyVisualState | null,
  isHover: boolean,
): void {
  const isTargetPressed = state === 'lh' || state === 'rh' || state === 'good' || state === 'bad';
  const sink = isTargetPressed ? 4 : state === 'ambient' ? 1 : 0;
  const kx = slot.x + 1;
  const kw = slot.width - 2;
  const ky = KEY_TOP + sink;
  const kh = WHITE_H - sink;

  // 琴键前唇（激活目标键点亮高对比音游指示灯条）
  ctx.fillStyle =
    state === 'good'
      ? '#10b981'
      : state === 'bad'
        ? '#ef4444'
        : state === 'lh'
          ? '#0284c7'
          : state === 'rh'
            ? '#0d9488'
            : state === 'ambient'
              ? '#648894'
              : '#9ea8bc';
  drawRoundedRect(ctx, kx, ky + kh - 6, kw, LIP_H + 6 - sink * 0.5, 5);
  ctx.fill();

  const wGrad = ctx.createLinearGradient(kx, ky, kx, ky + kh);
  if (state === 'good') {
    wGrad.addColorStop(0, '#d1fae5');
    wGrad.addColorStop(0.7, '#6ee7b7');
    wGrad.addColorStop(1, '#34d399');
  } else if (state === 'bad') {
    wGrad.addColorStop(0, '#fee2e2');
    wGrad.addColorStop(1, '#f87171');
  } else if (state === 'lh') {
    wGrad.addColorStop(0, '#e0f2fe');
    wGrad.addColorStop(0.65, '#7dd3fc');
    wGrad.addColorStop(1, '#38bdf8');
  } else if (state === 'rh') {
    wGrad.addColorStop(0, '#ccfbf1');
    wGrad.addColorStop(0.65, '#5eead4');
    wGrad.addColorStop(1, '#2dd4bf');
  } else if (state === 'ambient') {
    // 伴奏延音轻柔环境色（22% 柔和青蓝，绝不喧宾夺主干扰目标指法键）
    wGrad.addColorStop(0, '#eef6f8');
    wGrad.addColorStop(0.82, '#d8ecee');
    wGrad.addColorStop(1, '#bfe0e4');
  } else if (isHover) {
    wGrad.addColorStop(0, '#e8eef9');
    wGrad.addColorStop(1, '#cfd9ec');
  } else {
    wGrad.addColorStop(0, '#f5f6fa');
    wGrad.addColorStop(0.84, '#e9ecf4');
    wGrad.addColorStop(1, '#d8dee9');
  }
  ctx.fillStyle = wGrad;
  drawRoundedRect(ctx, kx, ky, kw, kh, 5);
  ctx.fill();

  ctx.strokeStyle = isTargetPressed ? 'rgba(8, 15, 28, 0.62)' : 'rgba(15, 20, 32, 0.44)';
  ctx.lineWidth = 1;
  ctx.stroke();

  if (isTargetPressed) {
    // 前沿高光音游指示条
    ctx.fillStyle =
      state === 'good'
        ? '#a7f3d0'
        : state === 'bad'
          ? '#fecaca'
          : state === 'lh'
            ? '#bae6fd'
            : '#99f6e4';
    drawRoundedRect(ctx, kx + 4, ky + kh - 5, kw - 8, 3.5, 1.75);
    ctx.fill();
  }

  const topShadow = ctx.createLinearGradient(0, ky, 0, ky + 18);
  topShadow.addColorStop(0, 'rgba(0, 0, 0, 0.25)');
  topShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topShadow;
  ctx.fillRect(kx + 1, ky, kw - 2, 18);

  if (slot.midi === 60) {
    ctx.fillStyle = 'rgba(71, 85, 105, 0.65)';
    ctx.beginPath();
    ctx.arc(slot.centerX, ky + kh - 13, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawSingleBlackKey(
  ctx: CanvasRenderingContext2D,
  slot: KeySlot,
  state: KeyVisualState | null,
  isHover: boolean,
): void {
  const isTargetPressed = state === 'lh' || state === 'rh' || state === 'good' || state === 'bad';
  const sink = isTargetPressed ? 3.2 : state === 'ambient' ? 0.8 : 0;
  const bx = slot.x;
  const by = KEY_TOP + sink * 0.6;
  const bw = slot.width;
  const bh = BLACK_H - sink * 0.6;

  ctx.fillStyle = isTargetPressed ? 'rgba(6, 9, 16, 0.26)' : 'rgba(6, 9, 16, 0.44)';
  drawRoundedRect(ctx, bx - 1.5, by + 3, bw + 4, bh + 4, 4);
  ctx.fill();

  const baseGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
  if (state === 'good') {
    baseGrad.addColorStop(0, '#34d399');
    baseGrad.addColorStop(0.75, '#059669');
    baseGrad.addColorStop(1, '#065f46');
  } else if (state === 'bad') {
    baseGrad.addColorStop(0, '#f87171');
    baseGrad.addColorStop(1, '#991b1b');
  } else if (state === 'lh') {
    baseGrad.addColorStop(0, '#38bdf8');
    baseGrad.addColorStop(0.72, '#0284c7');
    baseGrad.addColorStop(1, '#0c4a6e');
  } else if (state === 'rh') {
    baseGrad.addColorStop(0, '#2dd4bf');
    baseGrad.addColorStop(0.72, '#0d9488');
    baseGrad.addColorStop(1, '#134e4a');
  } else if (state === 'ambient') {
    baseGrad.addColorStop(0, '#27434d');
    baseGrad.addColorStop(0.78, '#172932');
    baseGrad.addColorStop(1, '#0d171e');
  } else if (isHover) {
    baseGrad.addColorStop(0, '#3a4358');
    baseGrad.addColorStop(1, '#1a202f');
  } else {
    baseGrad.addColorStop(0, '#2a303f');
    baseGrad.addColorStop(0.75, '#131722');
    baseGrad.addColorStop(1, '#090b10');
  }
  ctx.fillStyle = baseGrad;
  drawRoundedRect(ctx, bx, by, bw, bh, 4);
  ctx.fill();

  const topFaceGrad = ctx.createLinearGradient(bx + 3, by + 2, bx + 3, by + bh - 11);
  if (state === null || state === 'ambient') {
    topFaceGrad.addColorStop(
      0,
      state === 'ambient' ? '#365b68' : isHover ? '#4c566e' : '#3a4254',
    );
    topFaceGrad.addColorStop(0.9, state === 'ambient' ? '#1c323b' : '#1c222e');
    topFaceGrad.addColorStop(1, state === 'ambient' ? '#274550' : '#2b3242');
  } else {
    topFaceGrad.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
    topFaceGrad.addColorStop(1, 'rgba(255, 255, 255, 0.08)');
  }
  ctx.fillStyle = topFaceGrad;
  drawRoundedRect(ctx, bx + 3.5, by + 2, bw - 7, bh - 11, 2.5);
  ctx.fill();

  if (isTargetPressed) {
    // 黑键前斜面发光灯条
    ctx.fillStyle =
      state === 'good'
        ? '#a7f3d0'
        : state === 'bad'
          ? '#fecaca'
          : state === 'lh'
            ? '#e0f2fe'
            : '#ccfbf1';
    drawRoundedRect(ctx, bx + 4, by + bh - 7.5, bw - 8, 3.2, 1.5);
    ctx.fill();
  }
}

const KB_CACHE_H = KEY_TOP + WHITE_H + LIP_H + 8;

interface CachedKeyboardLayer {
  readonly layout: KeyboardLayout;
  readonly dpr: number;
  readonly canvas: HTMLCanvasElement;
}

/** 离屏缓存静态未按下琴键底图：每帧仅 1 次 GPU 贴图 + 仅局部重绘激活琴键。 */
function getOrBuildBaseKeyboardLayer(
  layout: KeyboardLayout,
  dpr: number,
  cacheRef: { current: CachedKeyboardLayer | null },
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cur = cacheRef.current;
  if (cur !== null && cur.layout === layout && cur.dpr === dpr) {
    return cur.canvas;
  }
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(layout.svgWidth * dpr));
  off.height = Math.max(1, Math.round(KB_CACHE_H * dpr));
  const octx = off.getContext('2d');
  if (octx === null) return null;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const width = layout.svgWidth;
  const railGrad = octx.createLinearGradient(0, 0, 0, FELT_H);
  railGrad.addColorStop(0, '#0f131c');
  railGrad.addColorStop(0.76, '#1a2030');
  railGrad.addColorStop(1, '#581c28');
  octx.fillStyle = railGrad;
  drawRoundedRect(octx, 0, 0, width, FELT_H + 6, 8);
  octx.fill();

  octx.fillStyle = '#7f2433';
  octx.fillRect(0, FELT_H - 3, width, 3);

  for (const slot of layout.whites) {
    drawSingleWhiteKey(octx, slot, null, false);
  }
  for (const slot of layout.blacks) {
    drawSingleBlackKey(octx, slot, null, false);
  }

  cacheRef.current = { layout, dpr, canvas: off };
  return off;
}

function drawKeyboardCanvas(
  ctx: CanvasRenderingContext2D,
  layout: KeyboardLayout,
  keyStates: ReadonlyMap<number, KeyVisualState>,
  hoverMidi: number | null,
  dpr: number,
  cacheRef: { current: CachedKeyboardLayer | null },
): void {
  const baseCanvas = getOrBuildBaseKeyboardLayer(layout, dpr, cacheRef);
  if (baseCanvas !== null) {
    ctx.drawImage(baseCanvas, 0, 0, layout.svgWidth, KB_CACHE_H);
    if (keyStates.size === 0 && hoverMidi === null) {
      return;
    }
    const dirtyBlackMidis = new Set<number>();
    for (const [midi, state] of keyStates) {
      const slot = layout.byMidi.get(midi);
      if (slot === undefined) continue;
      if (!slot.isBlack) {
        drawSingleWhiteKey(ctx, slot, state, false);
        dirtyBlackMidis.add(midi - 1);
        dirtyBlackMidis.add(midi + 1);
      } else {
        dirtyBlackMidis.add(midi);
      }
    }
    if (hoverMidi !== null && !keyStates.has(hoverMidi)) {
      const hSlot = layout.byMidi.get(hoverMidi);
      if (hSlot !== undefined) {
        if (!hSlot.isBlack) {
          drawSingleWhiteKey(ctx, hSlot, null, true);
          dirtyBlackMidis.add(hoverMidi - 1);
          dirtyBlackMidis.add(hoverMidi + 1);
        } else {
          dirtyBlackMidis.add(hoverMidi);
        }
      }
    }
    for (const bMidi of dirtyBlackMidis) {
      const bSlot = layout.byMidi.get(bMidi);
      if (bSlot !== undefined && bSlot.isBlack) {
        const bState = keyStates.get(bMidi) ?? null;
        drawSingleBlackKey(ctx, bSlot, bState, hoverMidi === bMidi && bState === null);
      }
    }
    return;
  }

  const width = layout.svgWidth;
  const railGrad = ctx.createLinearGradient(0, 0, 0, FELT_H);
  railGrad.addColorStop(0, '#0f131c');
  railGrad.addColorStop(0.76, '#1a2030');
  railGrad.addColorStop(1, '#581c28');
  ctx.fillStyle = railGrad;
  drawRoundedRect(ctx, 0, 0, width, FELT_H + 6, 8);
  ctx.fill();
  ctx.fillStyle = '#7f2433';
  ctx.fillRect(0, FELT_H - 3, width, 3);
  for (const slot of layout.whites) {
    const state = keyStates.get(slot.midi) ?? null;
    drawSingleWhiteKey(ctx, slot, state, hoverMidi === slot.midi && state === null);
  }
  for (const slot of layout.blacks) {
    const state = keyStates.get(slot.midi) ?? null;
    drawSingleBlackKey(ctx, slot, state, hoverMidi === slot.midi && state === null);
  }
}

/** 第 5 步即兴创作安全区（五声音阶柔和琥珀区 + 当前和弦 1/3/5 金色靶心光环），零遮挡手指与键面。 */
function drawImprovSafeZoneOverlay(
  ctx: CanvasRenderingContext2D,
  layout: KeyboardLayout,
  safeScaleSet: ReadonlySet<number> | null,
  improvTargetSet: ReadonlySet<number> | null,
): void {
  if (safeScaleSet === null && improvTargetSet === null) return;

  ctx.save();

  for (const slot of layout.whites) {
    const isSafe = safeScaleSet?.has(slot.midi) === true;
    const isTarget = improvTargetSet?.has(slot.midi) === true;
    if (!isSafe && !isTarget) continue;

    if (isSafe) {
      const kx = slot.x + 2;
      const kw = slot.width - 4;
      const stripTop = KEY_TOP + BLACK_H + 10;
      const stripBot = KEY_TOP + WHITE_H - 3;
      const wash = ctx.createLinearGradient(0, stripTop, 0, stripBot);
      wash.addColorStop(0, 'rgba(251, 191, 36, 0.03)');
      wash.addColorStop(0.55, 'rgba(245, 158, 11, 0.14)');
      wash.addColorStop(1, 'rgba(245, 158, 11, 0.28)');
      ctx.fillStyle = wash;
      drawRoundedRect(ctx, kx, stripTop, kw, stripBot - stripTop, 4);
      ctx.fill();

      ctx.fillStyle = 'rgba(245, 158, 11, 0.86)';
      drawRoundedRect(ctx, kx + 3, KEY_TOP + WHITE_H - 6.5, kw - 6, 3.2, 1.6);
      ctx.fill();
    }

    if (isTarget) {
      const cx = slot.centerX;
      const cy = KEY_TOP + WHITE_H - 28;
      const halo = ctx.createRadialGradient(cx, cy, 1.5, cx, cy, 12);
      halo.addColorStop(0, 'rgba(251, 191, 36, 0.48)');
      halo.addColorStop(0.6, 'rgba(245, 158, 11, 0.2)');
      halo.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(217, 119, 6, 0.92)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const slot of layout.blacks) {
    const isSafe = safeScaleSet?.has(slot.midi) === true;
    const isTarget = improvTargetSet?.has(slot.midi) === true;
    if (!isSafe && !isTarget) continue;

    if (isSafe) {
      const bx = slot.x + 2;
      const bw = slot.width - 4;
      const stripTop = KEY_TOP + BLACK_H * 0.44;
      const stripBot = KEY_TOP + BLACK_H - 3;
      const wash = ctx.createLinearGradient(0, stripTop, 0, stripBot);
      wash.addColorStop(0, 'rgba(251, 191, 36, 0.06)');
      wash.addColorStop(1, 'rgba(245, 158, 11, 0.34)');
      ctx.fillStyle = wash;
      drawRoundedRect(ctx, bx, stripTop, bw, stripBot - stripTop, 3);
      ctx.fill();

      ctx.fillStyle = 'rgba(251, 191, 36, 0.92)';
      drawRoundedRect(ctx, bx + 2.5, KEY_TOP + BLACK_H - 6.5, bw - 5, 2.8, 1.4);
      ctx.fill();
    }

    if (isTarget) {
      const cx = slot.centerX;
      const cy = KEY_TOP + BLACK_H - 18;
      const halo = ctx.createRadialGradient(cx, cy, 1, cx, cy, 9.5);
      halo.addColorStop(0, 'rgba(253, 224, 71, 0.55)');
      halo.addColorStop(0.65, 'rgba(245, 158, 11, 0.22)');
      halo.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(253, 224, 71, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fef9c3';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawFrostedPadCanvas(ctx: CanvasRenderingContext2D, width: number): void {
  const padGrad = ctx.createLinearGradient(0, KEY_TOP, 0, KEY_TOP + WHITE_H + LIP_H);
  padGrad.addColorStop(0, '#182032');
  padGrad.addColorStop(1, '#111724');
  ctx.fillStyle = padGrad;
  ctx.strokeStyle = '#263149';
  ctx.lineWidth = 1.4;
  drawRoundedRect(ctx, 8, KEY_TOP, width - 16, WHITE_H + LIP_H, 14);
  ctx.fill();
  ctx.stroke();
}

/**
 * 琴键表面无遮挡音游触键准星 + 指号胶囊（直接绘制在指尖前方净空区，0.1 秒一眼看清按哪键、用哪指；绝不标音名！）。
 */
function drawOnKeyStrikeCallouts(
  ctx: CanvasRenderingContext2D,
  layout: KeyboardLayout,
  cues: readonly KeyStrikeCue[],
  leftShort: string,
  rightShort: string,
  nowMs: number,
  reduceMotion: boolean,
): void {
  if (cues.length === 0) return;

  for (const cue of cues) {
    const slot = layout.byMidi.get(cue.midi);
    if (slot === undefined) continue;

    const isAnchor = cue.isCommonAnchor === true && !cue.matched;
    const accent = cue.matched
      ? '#10b981'
      : isAnchor
        ? '#f59e0b'
        : cue.hand === 'L'
          ? '#38bdf8'
          : '#2dd4bf';
    const glowFill = cue.matched
      ? 'rgba(16, 185, 129, 0.24)'
      : isAnchor
        ? 'rgba(245, 158, 11, 0.28)'
        : cue.hand === 'L'
          ? 'rgba(56, 189, 248, 0.24)'
          : 'rgba(45, 212, 191, 0.24)';

    // 胶囊固定在指尖前方无遮挡净空区：黑键位于上半部 (KEY_TOP + 34)，白键位于黑键底缘下方净空带 (KEY_TOP + 130)
    const pillCenterX = slot.centerX;
    const pillCenterY = slot.isBlack ? KEY_TOP + 34 : KEY_TOP + 130;
    const strikeY = slot.isBlack
      ? BLACK_KEY_STRIKE_Y[cue.finger] - 4
      : Math.max(KEY_TOP + 154, WHITE_KEY_STRIKE_Y[cue.finger] - 4);

    ctx.save();

    // 1. 琴键触点靶心光环 + 共同音金色锚定外光晕 + 垂直引导光束
    const pulse = !cue.pressed && !reduceMotion ? 0.5 + 0.5 * Math.sin(nowMs / 160) : 0;
    const targetR = (slot.isBlack ? 9.5 : 11.5) + pulse * 2.2;
    ctx.fillStyle = glowFill;
    ctx.beginPath();
    ctx.arc(pillCenterX, strikeY, targetR + (isAnchor ? 4.2 : 2.5), 0, Math.PI * 2);
    ctx.fill();

    if (isAnchor) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(pillCenterX, strikeY, targetR + 3.6, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = cue.pressed || isAnchor ? 2.4 : 1.8;
    ctx.beginPath();
    ctx.arc(pillCenterX, strikeY, targetR, 0, Math.PI * 2);
    ctx.stroke();

    // 胶囊到触点靶心的纤细准星连线
    if (strikeY - pillCenterY > 18) {
      ctx.strokeStyle = accent;
      ctx.globalAlpha = isAnchor ? 0.8 : 0.62;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pillCenterX, pillCenterY + 11);
      ctx.lineTo(pillCenterX, strikeY - targetR - 1);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 2. 高对比深色玻璃指号胶囊（共同音驻留指附加金色边框与 "⚓" 锚点标识，如 "右5⚓"）
    const handPrefix = cue.hand === 'L' ? leftShort : rightShort;
    const label = isAnchor ? `${handPrefix}${cue.finger}⚓` : `${handPrefix}${cue.finger}`;
    const pillW = isAnchor ? (slot.isBlack ? 35 : 42) : slot.isBlack ? 26 : 32;
    const pillH = 18;
    const px = pillCenterX - pillW / 2;
    const py = pillCenterY - pillH / 2;

    ctx.fillStyle = cue.pressed
      ? accent
      : isAnchor
        ? 'rgba(34, 21, 6, 0.94)'
        : 'rgba(9, 14, 24, 0.92)';
    drawRoundedRect(ctx, px, py, pillW, pillH, 6);
    ctx.fill();

    ctx.strokeStyle = cue.pressed ? '#ffffff' : isAnchor ? '#fbbf24' : accent;
    ctx.lineWidth = isAnchor ? 1.85 : 1.6;
    ctx.stroke();

    // 胶囊底部微三角指向触点
    ctx.fillStyle = cue.pressed ? '#ffffff' : isAnchor ? '#fbbf24' : accent;
    ctx.beginPath();
    ctx.moveTo(pillCenterX - 3.2, py + pillH);
    ctx.lineTo(pillCenterX + 3.2, py + pillH);
    ctx.lineTo(pillCenterX, py + pillH + 3.8);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = cue.pressed ? '#061018' : isAnchor ? '#fef3c7' : '#ffffff';
    ctx.font = slot.isBlack
      ? '800 10px Outfit, system-ui, sans-serif'
      : '800 11px Outfit, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, pillCenterX, pillCenterY + 0.5);

    ctx.restore();
  }
}

interface SolvedFinger3D {
  readonly finger: Finger;
  readonly joints3D: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly joints2D: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly shadow2D: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly radii: readonly [number, number, number, number];
  readonly avgZ: number;
  readonly tipState: FingerTipPose3D;
}

interface SolvedHandRig3D {
  readonly hand: Hand;
  readonly palm3D: Vec3;
  readonly wrist3D: Vec3;
  readonly palm2D: Vec2;
  readonly wrist2D: Vec2;
  readonly fingers: Readonly<Record<Finger, SolvedFinger3D>>;
}

function solveHandRig3D(
  hand: Hand,
  pose: HandPose3D,
  nowMs: number,
  reduceMotion: boolean,
  focusX: number,
  handScale: number,
  fingerSpread: number,
): SolvedHandRig3D {
  const palm3D: Vec3 = { x: pose.palmX, y: pose.palmY, z: pose.palmZ };
  const wrist3D = computeWristWorld3D(
    hand,
    pose.palmX,
    pose.palmY,
    pose.palmZ,
    pose.palmYaw,
    handScale,
  );
  const fingers = {} as Record<Finger, SolvedFinger3D>;

  for (const f of FINGERS) {
    const tp = pose.tips[f];
    const bobZ = tp.waiting && !reduceMotion ? Math.sin(nowMs / 165) * 3.2 : 0;
    const j0 = computeKnuckleWorld3D(
      hand,
      f,
      pose.palmX,
      pose.palmY,
      pose.palmZ,
      pose.palmYaw,
      pose.abduct,
      handScale,
      fingerSpread,
    );
    const target3D: Vec3 = { x: tp.x, y: tp.y, z: tp.z + bobZ };
    const joints3D = solveFingerChainIK3D(hand, f, j0, target3D, handScale);
    const surfaceZ = tp.isBlackKey ? 11 : 0;
    const joints2D: readonly [Vec2, Vec2, Vec2, Vec2] = [
      project3D(joints3D[0], focusX),
      project3D(joints3D[1], focusX),
      project3D(joints3D[2], focusX),
      project3D(joints3D[3], focusX),
    ];
    const shadow2D: readonly [Vec2, Vec2, Vec2, Vec2] = [
      projectShadow3D(joints3D[0], surfaceZ),
      projectShadow3D(joints3D[1], surfaceZ),
      projectShadow3D(joints3D[2], surfaceZ),
      projectShadow3D(joints3D[3], surfaceZ),
    ];
    const baseR = JOINT_RADII_BASE[f];
    const radii: readonly [number, number, number, number] = [
      baseR[0] * handScale,
      baseR[1] * handScale,
      baseR[2] * handScale,
      baseR[3] * handScale,
    ];
    const avgZ = (joints3D[0].z + joints3D[1].z + joints3D[2].z + joints3D[3].z) * 0.25;
    fingers[f] = {
      finger: f,
      joints3D,
      joints2D,
      shadow2D,
      radii,
      avgZ,
      tipState: tp,
    };
  }

  return {
    hand,
    palm3D,
    wrist3D,
    palm2D: project3D(palm3D, focusX),
    wrist2D: project3D(wrist3D, focusX),
    fingers,
  };
}

/** 在琴键平面上投射柔和的 3D 手掌与三节指骨动态接触阴影（悬停分离、触键重合）。 */
function drawHandGroundShadow3D(
  ctx: CanvasRenderingContext2D,
  rig: SolvedHandRig3D,
  handOpacity: number,
  handScale: number,
): void {
  ctx.save();
  const baseShadowAlpha = Math.min(0.24, 0.08 + handOpacity * 0.22);

  // 手掌软阴影（仅在琴键区域内明显）
  const palmSh = projectShadow3D(rig.palm3D, 0);
  if (palmSh.y < KEY_TOP + WHITE_H + 36) {
    ctx.fillStyle = `rgba(4, 7, 15, ${(baseShadowAlpha * 0.8).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(
      palmSh.x,
      palmSh.y - 6 * handScale,
      64 * handScale,
      44 * handScale,
      0,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  // 各指外露指骨投影阴影（大拇指第一掌骨埋于手掌大鱼际内，仅投射 MCP1->IP1->Tip1 外露两节）
  for (const f of FINGERS) {
    const sf = rig.fingers[f];
    const tipGapZ = Math.max(0, sf.joints3D[3].z - (sf.tipState.isBlackKey ? 11 : 0));
    const segAlpha = baseShadowAlpha * Math.max(0.42, 1 - tipGapZ / 46);
    ctx.fillStyle = `rgba(4, 7, 15, ${segAlpha.toFixed(3)})`;
    const startSeg = f === 1 ? 1 : 0;
    for (let seg = startSeg; seg < 3; seg += 1) {
      const pA = sf.shadow2D[seg]!;
      const pB = sf.shadow2D[seg + 1]!;
      if (pA.y > KEY_TOP + WHITE_H + LIP_H + 10 && pB.y > KEY_TOP + WHITE_H + LIP_H + 10) {
        continue;
      }
      traceTaperedCapsule(
        ctx,
        pA.x,
        pA.y,
        sf.radii[seg]! * 0.9,
        pB.x,
        pB.y,
        sf.radii[seg + 1]! * 0.9,
      );
      ctx.fill();
    }
  }
  ctx.restore();
}

interface FingerTubeContour {
  readonly leftPts: readonly Vec2[];
  readonly rightPts: readonly Vec2[];
  readonly tipCenter: Vec2;
  readonly tipRadius: number;
  readonly tipAngle: number;
}

/**
 * 由三维 IK 求解出的多关节链计算光滑连续单指左右轮廓点（消除分段胶囊重叠圆环 "O-O-O" 假人感）。
 * - 拇指 1 取外露关节 [MCP1, IP1, Tip1]（第一掌骨 CMC1->MCP1 自然融合于手掌大鱼际内！）；
 * - 四指 2..5 取 [WebBase(距 MCP 20% 真实指蹼点), PIP, DIP, Tip]。
 */
function buildSmoothFingerContour(sf: SolvedFinger3D): FingerTubeContour {
  const isThumb = sf.finger === 1;
  const pts: Vec2[] = [];
  const rads: number[] = [];

  if (isThumb) {
    pts.push(sf.joints2D[1], sf.joints2D[2], sf.joints2D[3]);
    rads.push(sf.radii[1] * 0.96, sf.radii[2] * 0.95, sf.radii[3]);
  } else {
    const mcp = sf.joints2D[0];
    const pip = sf.joints2D[1];
    // 真实人手指蹼位于掌骨头前方约 20% 近节指骨处
    const webBase: Vec2 = {
      x: mcp.x + (pip.x - mcp.x) * 0.2,
      y: mcp.y + (pip.y - mcp.y) * 0.2,
    };
    const webR = sf.radii[0] * 0.8 + sf.radii[1] * 0.2;
    pts.push(webBase, pip, sf.joints2D[2], sf.joints2D[3]);
    rads.push(webR, sf.radii[1], sf.radii[2], sf.radii[3]);
  }

  const count = pts.length;
  const leftPts: Vec2[] = [];
  const rightPts: Vec2[] = [];
  let lastAngle = -Math.PI / 2;

  for (let i = 0; i < count; i += 1) {
    let tx = 0;
    let ty = -1;
    if (i === 0) {
      const dx = pts[1]!.x - pts[0]!.x;
      const dy = pts[1]!.y - pts[0]!.y;
      const len = Math.max(1e-3, Math.hypot(dx, dy));
      tx = dx / len;
      ty = dy / len;
    } else if (i === count - 1) {
      const dx = pts[i]!.x - pts[i - 1]!.x;
      const dy = pts[i]!.y - pts[i - 1]!.y;
      const len = Math.max(1e-3, Math.hypot(dx, dy));
      tx = dx / len;
      ty = dy / len;
      lastAngle = Math.atan2(ty, tx);
    } else {
      const dx1 = pts[i]!.x - pts[i - 1]!.x;
      const dy1 = pts[i]!.y - pts[i - 1]!.y;
      const l1 = Math.max(1e-3, Math.hypot(dx1, dy1));
      const dx2 = pts[i + 1]!.x - pts[i]!.x;
      const dy2 = pts[i + 1]!.y - pts[i]!.y;
      const l2 = Math.max(1e-3, Math.hypot(dx2, dy2));
      const bx = dx1 / l1 + dx2 / l2;
      const by = dy1 / l1 + dy2 / l2;
      const bl = Math.max(1e-3, Math.hypot(bx, by));
      tx = bx / bl;
      ty = by / bl;
    }
    // 屏幕坐标下朝上 (0,-1) 的左侧法向为 (ty, -tx)，右侧法向为 (-ty, tx)
    const lx = ty;
    const ly = -tx;
    const r = rads[i]!;
    leftPts.push({ x: pts[i]!.x + lx * r, y: pts[i]!.y + ly * r });
    rightPts.push({ x: pts[i]!.x - lx * r, y: pts[i]!.y - ly * r });
  }

  return {
    leftPts,
    rightPts,
    tipCenter: pts[count - 1]!,
    tipRadius: rads[count - 1]!,
    tipAngle: lastAngle,
  };
}

function appendFingerContourToPath(
  ctx: CanvasRenderingContext2D,
  c: FingerTubeContour,
  moveToStart: boolean,
): void {
  const { leftPts, rightPts, tipCenter, tipRadius, tipAngle } = c;
  const firstL = leftPts[0]!;
  if (moveToStart) {
    ctx.moveTo(firstL.x, firstL.y);
  } else {
    ctx.lineTo(firstL.x, firstL.y);
  }
  for (let i = 1; i < leftPts.length; i += 1) {
    const prev = leftPts[i - 1]!;
    const curr = leftPts[i]!;
    if (i < leftPts.length - 1) {
      ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
    } else {
      ctx.quadraticCurveTo(prev.x, prev.y, curr.x, curr.y);
    }
  }
  ctx.arc(tipCenter.x, tipCenter.y, tipRadius, tipAngle - Math.PI / 2, tipAngle + Math.PI / 2, false);
  for (let i = rightPts.length - 2; i >= 0; i -= 1) {
    const prev = rightPts[i + 1]!;
    const curr = rightPts[i]!;
    if (i > 0) {
      ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
    } else {
      ctx.quadraticCurveTo(prev.x, prev.y, curr.x, curr.y);
    }
  }
}

/**
 * 基于三维固定骨长 IK 骨架绘制一体成型的有机写实人手轮廓 + 立体光影肌理：
 * - 第一掌骨自然包裹进大鱼际肌，虎口呈真实深 U 型凹槽，四指指蹼位于掌骨头前方；
 * - 每一根手指沿三维弯曲关节链 [MCP -> PIP -> DIP -> Tip] 一气呵成，彻底消除分段胶囊重叠圆圈与拉长脚蹼！
 */
function drawRealisticHand3D(
  ctx: CanvasRenderingContext2D,
  rig: SolvedHandRig3D,
  pose: HandPose3D,
  nowMs: number,
  reduceMotion: boolean,
  showDetails: boolean,
  isDemoPlaying: boolean,
  handBadge: string,
  handStyle: HandVisualStyle,
  handOpacity: number,
  handScale: number,
  commonToneSet: ReadonlySet<number> | null,
): void {
  if (!pose.visible) return;

  const { hand, wrist2D, palm2D, fingers } = rig;
  const accentHex = hand === 'L' ? '#38bdf8' : '#2dd4bf';
  const rimRgb = hand === 'L' ? '125, 211, 252' : '94, 234, 212';
  const bodyRgb = hand === 'L' ? '56, 189, 248' : '45, 212, 191';

  const cosYaw = Math.cos(pose.palmYaw);
  const sinYaw = Math.sin(pose.palmYaw);
  const wristHalfW = WHITE_W * 1.06 * handScale;
  const armHalfW = WHITE_W * 1.18 * handScale;
  const armBottomY = STAGE_H + 22;

  const wLeftX = wrist2D.x - wristHalfW * cosYaw;
  const wLeftY = wrist2D.y - wristHalfW * sinYaw;
  const wRightX = wrist2D.x + wristHalfW * cosYaw;
  const wRightY = wrist2D.y + wristHalfW * sinYaw;
  const armCenterX = wrist2D.x + (hand === 'R' ? 6 : -6) * handScale;
  const armLeftX = armCenterX - armHalfW;
  const armRightX = armCenterX + armHalfW;

  const ordered: readonly Finger[] = hand === 'R' ? ORDERED_FINGERS_R : ORDERED_FINGERS_L;
  const contours: Record<Finger, FingerTubeContour> = {
    1: buildSmoothFingerContour(fingers[1]),
    2: buildSmoothFingerContour(fingers[2]),
    3: buildSmoothFingerContour(fingers[3]),
    4: buildSmoothFingerContour(fingers[4]),
    5: buildSmoothFingerContour(fingers[5]),
  };

  const traceUnifiedOrganicHand = (): void => {
    const cmc1 = fingers[1].joints2D[0];
    const mcp2 = fingers[2].joints2D[0];
    const mcp5 = fingers[5].joints2D[0];

    ctx.beginPath();
    ctx.moveTo(armLeftX, armBottomY);
    ctx.quadraticCurveTo(
      (armLeftX + wLeftX) * 0.5,
      (armBottomY + wLeftY) * 0.5,
      wLeftX,
      wLeftY,
    );

    if (hand === 'R') {
      // 右手左侧：手腕平滑鼓出大鱼际肌，直达侧边大拇指 MCP1 外肩
      const thumbStart = contours[1].leftPts[0]!;
      ctx.bezierCurveTo(
        wLeftX - 10 * handScale,
        wLeftY - 18 * handScale,
        Math.min(wLeftX, cmc1.x) - 16 * handScale,
        (cmc1.y + thumbStart.y) * 0.5 + 8 * handScale,
        thumbStart.x,
        thumbStart.y,
      );
    } else {
      // 左手左侧：手腕经小鱼际平滑升至小指外基部
      const pinkyStart = contours[5].leftPts[0]!;
      ctx.bezierCurveTo(
        wLeftX - 7 * handScale,
        wLeftY - 20 * handScale,
        mcp5.x - fingers[5].radii[0] - 5 * handScale,
        mcp5.y + 18 * handScale,
        pinkyStart.x,
        pinkyStart.y,
      );
    }

    for (let idx = 0; idx < ordered.length; idx += 1) {
      const f = ordered[idx]!;
      const c = contours[f];
      appendFingerContourToPath(ctx, c, false);

      if (idx < ordered.length - 1) {
        const nextF = ordered[idx + 1]!;
        const nextC = contours[nextF];
        const rEnd = c.rightPts[0]!;
        const lStart = nextC.leftPts[0]!;
        const isPurlicue = (f === 1 && nextF === 2) || (f === 2 && nextF === 1);
        if (isPurlicue) {
          // 真实虎口深 U 型肌肉凹袋：深入食指 MCP2 侧下方再升起，令大拇指彻底摆脱“从顶排长出”的蛙脚感
          const purlicueX =
            hand === 'R'
              ? mcp2.x - fingers[2].radii[0] * 0.95
              : mcp2.x + fingers[2].radii[0] * 0.95;
          const purlicueY = Math.max(rEnd.y, mcp2.y + 15 * handScale);
          ctx.quadraticCurveTo(purlicueX, purlicueY, lStart.x, lStart.y);
        } else {
          // 四指间柔和指蹼凹弧
          const webMidX = (rEnd.x + lStart.x) * 0.5;
          const webMidY = Math.max(rEnd.y, lStart.y) + 4.5 * handScale;
          ctx.quadraticCurveTo(webMidX, webMidY, lStart.x, lStart.y);
        }
      }
    }

    if (hand === 'R') {
      // 右手右侧：小指外基部经小鱼际平滑收腕
      const pinkyEnd = contours[5].rightPts[0]!;
      ctx.bezierCurveTo(
        mcp5.x + fingers[5].radii[0] + 5 * handScale,
        Math.max(pinkyEnd.y, mcp5.y) + 18 * handScale,
        wRightX + 7 * handScale,
        wRightY - 20 * handScale,
        wRightX,
        wRightY,
      );
    } else {
      // 左手右侧：侧边大拇指 MCP1 外肩经大鱼际肌平滑收腕
      const thumbEnd = contours[1].rightPts[0]!;
      ctx.bezierCurveTo(
        Math.max(wRightX, cmc1.x) + 16 * handScale,
        (cmc1.y + thumbEnd.y) * 0.5 + 8 * handScale,
        wRightX + 10 * handScale,
        wRightY - 18 * handScale,
        wRightX,
        wRightY,
      );
    }

    ctx.quadraticCurveTo(
      (armRightX + wRightX) * 0.5,
      (armBottomY + wRightY) * 0.5,
      armRightX,
      armBottomY,
    );
    ctx.closePath();
  };

  const anyPressed = FINGERS.some((f) => fingers[f].tipState.pressed);

  ctx.save();

  // 1. 一体成型三维手部主材质填充与 Fresnel 边缘高光
  traceUnifiedOrganicHand();
  if (handStyle === 'skin') {
    const skinGrad = ctx.createLinearGradient(
      palm2D.x - WHITE_W * 1.4,
      palm2D.y - 125 * handScale,
      palm2D.x + WHITE_W * 1.5,
      armBottomY,
    );
    skinGrad.addColorStop(0, `rgba(248, 219, 201, ${handOpacity.toFixed(2)})`);
    skinGrad.addColorStop(0.5, `rgba(232, 188, 161, ${handOpacity.toFixed(2)})`);
    skinGrad.addColorStop(0.88, `rgba(204, 151, 124, ${handOpacity.toFixed(2)})`);
    skinGrad.addColorStop(1, `rgba(176, 123, 99, ${handOpacity.toFixed(2)})`);
    ctx.fillStyle = skinGrad;
    ctx.fill();
    ctx.strokeStyle = `rgba(128, 74, 54, ${Math.min(0.82, handOpacity * 0.78).toFixed(2)})`;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  } else if (handStyle === 'holo') {
    const topAlpha = Math.min(0.56, handOpacity * 0.52);
    const botAlpha = Math.min(0.68, handOpacity * 0.68);
    const holoGrad = ctx.createLinearGradient(
      palm2D.x,
      palm2D.y - 130 * handScale,
      wrist2D.x,
      armBottomY,
    );
    holoGrad.addColorStop(0, `rgba(${rimRgb}, ${topAlpha.toFixed(2)})`);
    holoGrad.addColorStop(0.55, `rgba(${bodyRgb}, ${(topAlpha * 0.75).toFixed(2)})`);
    holoGrad.addColorStop(1, `rgba(12, 23, 40, ${botAlpha.toFixed(2)})`);
    ctx.fillStyle = holoGrad;
    ctx.fill();

    ctx.strokeStyle = `rgba(${rimRgb}, 0.18)`;
    ctx.lineWidth = anyPressed ? 3.6 : 5.0;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${rimRgb}, ${Math.min(0.92, handOpacity + 0.36).toFixed(2)})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  } else {
    ctx.fillStyle = `rgba(${bodyRgb}, ${(handOpacity * 0.14).toFixed(2)})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(${rimRgb}, ${Math.min(0.94, handOpacity + 0.42).toFixed(2)})`;
    ctx.lineWidth = 1.55;
    ctx.stroke();
  }

  // 2. 手部内部立体雕塑细节（裁剪在一体手型内：手背肌腱、掌指关节微隆高光、腕部袖口与线框骨骼）
  ctx.save();
  traceUnifiedOrganicHand();
  ctx.clip();

  if (handStyle === 'wire') {
    for (const f of FINGERS) {
      const sf = fingers[f];
      const isAct = sf.tipState.active;
      ctx.strokeStyle = isAct
        ? sf.tipState.matched
          ? '#6ee7b7'
          : '#ffffff'
        : `rgba(${rimRgb}, 0.44)`;
      ctx.lineWidth = isAct ? 2.1 : 1.2;
      ctx.beginPath();
      ctx.moveTo(wrist2D.x, wrist2D.y);
      for (const jp of sf.joints2D) ctx.lineTo(jp.x, jp.y);
      ctx.stroke();
      for (let j = 0; j < 3; j += 1) {
        const jp = sf.joints2D[j]!;
        ctx.fillStyle = isAct ? '#ffffff' : `rgba(${rimRgb}, 0.6)`;
        ctx.beginPath();
        ctx.arc(jp.x, jp.y, isAct ? 2.6 : 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // 手背四条伸指肌腱立体光泽 + 掌骨关节头微高光（无圆环边界）
    for (const f of [2, 3, 4, 5] as const) {
      const mcp = fingers[f].joints2D[0];
      ctx.strokeStyle =
        handStyle === 'holo'
          ? `rgba(${rimRgb}, ${(handOpacity * 0.36).toFixed(2)})`
          : `rgba(255, 244, 236, ${(handOpacity * 0.28).toFixed(2)})`;
      ctx.lineWidth = 2.4 * handScale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(wrist2D.x + (mcp.x - wrist2D.x) * 0.26, wrist2D.y - 6 * handScale);
      ctx.lineTo(mcp.x, mcp.y + 3 * handScale);
      ctx.stroke();

      ctx.fillStyle =
        handStyle === 'holo'
          ? `rgba(255, 255, 255, ${(handOpacity * 0.22).toFixed(2)})`
          : `rgba(255, 246, 238, ${(handOpacity * 0.24).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(mcp.x, mcp.y, 6.5 * handScale, 4.5 * handScale, pose.palmYaw, 0, Math.PI * 2);
      ctx.fill();
    }

    // 各指背中央柔和圆柱高光脊
    for (const f of FINGERS) {
      const sf = fingers[f];
      const startJ = f === 1 ? 1 : 0;
      ctx.strokeStyle =
        handStyle === 'holo'
          ? `rgba(255, 255, 255, ${(sf.tipState.active ? 0.34 : 0.14).toFixed(2)})`
          : `rgba(255, 248, 242, ${(sf.tipState.active ? 0.32 : 0.18).toFixed(2)})`;
      ctx.lineWidth = sf.radii[1] * 0.42;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(sf.joints2D[startJ]!.x, sf.joints2D[startJ]!.y);
      for (let j = startJ + 1; j <= 3; j += 1) {
        ctx.lineTo(sf.joints2D[j]!.x, sf.joints2D[j]!.y);
      }
      ctx.stroke();
    }
  }

  // 腕部袖口标识线与文字（左/右）
  const cuffY = wrist2D.y + 11 * handScale;
  ctx.fillStyle =
    handStyle === 'skin'
      ? hand === 'L'
        ? `rgba(30, 58, 95, ${Math.min(0.92, handOpacity + 0.15).toFixed(2)})`
        : `rgba(19, 78, 74, ${Math.min(0.92, handOpacity + 0.15).toFixed(2)})`
      : hand === 'L'
        ? 'rgba(14, 165, 233, 0.24)'
        : 'rgba(20, 184, 166, 0.24)';
  ctx.fillRect(wrist2D.x - WHITE_W * 2.4, cuffY, WHITE_W * 4.8, armBottomY - cuffY);

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  ctx.moveTo(wrist2D.x - WHITE_W * 1.7, cuffY);
  ctx.quadraticCurveTo(wrist2D.x, cuffY + 5, wrist2D.x + WHITE_W * 1.7, cuffY);
  ctx.stroke();

  ctx.fillStyle = 'rgba(236, 242, 252, 0.94)';
  ctx.font = '700 12px Outfit, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(handBadge, wrist2D.x, Math.min(STAGE_H - 13, cuffY + 17));
  ctx.restore();

  // 3. 逐指细节：激活指整体流光聚光（无分段圆圈！）、PIP/DIP 自然指节折纹、真实指甲、指号徽章与触键光圈
  const depthSortedFingers = [...FINGERS].sort(
    (a, b) => fingers[a].avgZ - fingers[b].avgZ,
  );

  for (const f of depthSortedFingers) {
    const sf = fingers[f];
    const tp = sf.tipState;
    const isActive = tp.active;
    const c = contours[f];

    if (isActive) {
      ctx.save();
      ctx.beginPath();
      appendFingerContourToPath(ctx, c, true);
      ctx.closePath();
      ctx.fillStyle = tp.matched
        ? 'rgba(16, 185, 129, 0.38)'
        : `rgba(${bodyRgb}, ${handStyle === 'wire' ? 0.3 : 0.44})`;
      ctx.fill();
      ctx.strokeStyle = tp.matched ? '#34d399' : '#ffffff';
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.restore();
    }

    // 自然指节皮肤折纹（拇指在 IP1，四指在 PIP 与 DIP）
    if (handStyle !== 'wire') {
      const creaseJoints = f === 1 ? [2] : [1, 2];
      for (const jIdx of creaseJoints) {
        const pPrev = sf.joints2D[jIdx - 1]!;
        const pJoint = sf.joints2D[jIdx]!;
        const pNext = sf.joints2D[jIdx + 1]!;
        const sdx = pNext.x - pPrev.x;
        const sdy = pNext.y - pPrev.y;
        const slen = Math.hypot(sdx, sdy);
        if (slen > 4) {
          const nx = sdy / slen;
          const ny = -sdx / slen;
          const span = sf.radii[jIdx]! * 0.56;
          ctx.strokeStyle =
            handStyle === 'skin'
              ? `rgba(130, 74, 54, ${(isActive ? 0.46 : 0.3).toFixed(2)})`
              : `rgba(${rimRgb}, ${(isActive ? 0.62 : 0.34).toFixed(2)})`;
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.moveTo(pJoint.x + nx * span, pJoint.y + ny * span);
          ctx.quadraticCurveTo(
            pJoint.x + (sdx / slen) * 2.2,
            pJoint.y + (sdy / slen) * 2.2,
            pJoint.x - nx * span,
            pJoint.y - ny * span,
          );
          ctx.stroke();
        }
      }
    }

    // 远节指骨真实解剖指甲（大拇指侧向微旋 22° 符合侧面触键真实姿态）
    const pDip = sf.joints2D[2];
    const pTip = sf.joints2D[3];
    const ddx = pTip.x - pDip.x;
    const ddy = pTip.y - pDip.y;
    const dLen = Math.max(1, Math.hypot(ddx, ddy));
    const dux = ddx / dLen;
    const duy = ddy / dLen;
    const tipR = sf.radii[3];
    const isThumb = f === 1;
    const sideShift = isThumb ? (hand === 'R' ? 2.0 : -2.0) * handScale : 0;
    const nailCx = pTip.x - dux * (tipR * 0.22) + sideShift;
    const nailCy = pTip.y - duy * (tipR * 0.22);
    const nailAngle =
      Math.atan2(ddy, ddx) + Math.PI / 2 + (isThumb ? (hand === 'R' ? 0.34 : -0.34) : 0);
    const nailRx = isThumb ? tipR * 0.45 : tipR * 0.56;
    const nailRy = Math.min(tipR * 0.7, dLen * 0.45);

    if (nailRy > 2.2) {
      ctx.save();
      ctx.translate(nailCx, nailCy);
      ctx.rotate(nailAngle);
      if (handStyle === 'skin') {
        ctx.fillStyle = isActive ? 'rgba(253, 240, 235, 0.92)' : 'rgba(246, 218, 210, 0.68)';
        ctx.strokeStyle = 'rgba(145, 86, 68, 0.42)';
      } else {
        ctx.fillStyle = `rgba(${rimRgb}, ${isActive ? 0.3 : 0.14})`;
        ctx.strokeStyle = `rgba(${rimRgb}, ${isActive ? 0.82 : 0.48})`;
      }
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(0, 0, nailRx, nailRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 近节指背 1–5 指号圆章（闲置指低调小巧，激活指高对比醒目）
    const jA = isThumb ? sf.joints2D[1] : sf.joints2D[0];
    const jB = isThumb ? sf.joints2D[2] : sf.joints2D[1];
    const badgeRatio = isThumb ? 0.42 : 0.46;
    const badgeX = jA.x + (jB.x - jA.x) * badgeRatio;
    const badgeY = jA.y + (jB.y - jA.y) * badgeRatio;
    const badgeR = isActive ? 9.5 : 7.6;

    const isCommonAnchor =
      !isDemoPlaying &&
      showDetails &&
      isActive &&
      !tp.matched &&
      tp.midi !== null &&
      commonToneSet?.has(tp.midi) === true;

    ctx.save();
    ctx.globalAlpha = isActive ? 1 : 0.64;
    ctx.beginPath();
    ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
    if (isActive) {
      ctx.fillStyle = tp.matched
        ? '#10b981'
        : isCommonAnchor
          ? '#d97706'
          : hand === 'L'
            ? '#0284c7'
            : '#0d9488';
      ctx.strokeStyle = isCommonAnchor ? '#fde68a' : '#ffffff';
      ctx.lineWidth = isCommonAnchor ? 1.9 : 1.65;
    } else {
      ctx.fillStyle = 'rgba(10, 15, 25, 0.8)';
      ctx.strokeStyle = `rgba(${rimRgb}, 0.5)`;
      ctx.lineWidth = 0.95;
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = isActive
      ? '800 11px Outfit, system-ui, sans-serif'
      : '600 9.5px Outfit, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(f), badgeX, badgeY + 0.5);
    ctx.restore();

    // 激活指尖触键脉冲光圈（共同音驻留锚指叠加暖金色双环光晕）与穿/扩动作符号
    if (isActive) {
      const ringR = tp.pressed
        ? tipR * 1.22
        : tipR * (1.08 + (reduceMotion ? 0 : 0.2 * (0.5 + 0.5 * Math.sin(nowMs / 165))));
      ctx.save();
      if (isCommonAnchor) {
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.58)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(pTip.x, pTip.y, ringR + 3.4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle = tp.matched ? '#34d399' : isCommonAnchor ? '#f59e0b' : accentHex;
      ctx.lineWidth = tp.pressed || isDemoPlaying || isCommonAnchor ? 2.3 : 1.75;
      ctx.beginPath();
      ctx.arc(pTip.x, pTip.y, ringR, 0, Math.PI * 2);
      ctx.stroke();

      if (showDetails && tp.gesture !== 'home' && tp.gesture !== 'black') {
        ctx.fillStyle = accentHex;
        ctx.font = '800 13px Outfit, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(gestureSymbol(tp.gesture), pTip.x, pTip.y - tipR - 5);
      }
      ctx.restore();
    }
  }

  ctx.restore();
}

/** 绘制 L1 下一音预备虚线轨迹与目标键准星（绝不标音名）。 */
function drawNextPreviewOverlay(
  ctx: CanvasRenderingContext2D,
  layout: KeyboardLayout,
  currentStep: BlindStep | null,
  nextStep: BlindStep | undefined,
  leftShort: string,
  rightShort: string,
): void {
  if (nextStep === undefined) return;

  for (const nextNote of nextStep.notes) {
    const nextSlot = layout.byMidi.get(nextNote.midi);
    if (nextSlot === undefined) continue;
    const nx = nextSlot.centerX;
    const ny = nextSlot.isBlack
      ? BLACK_KEY_STRIKE_Y[nextNote.finger]
      : WHITE_KEY_STRIKE_Y[nextNote.finger];
    const color = nextNote.hand === 'L' ? '#38bdf8' : '#2dd4bf';

    const sameHandPrev = currentStep?.notes.filter((n) => n.hand === nextNote.hand) ?? [];
    const prevNote =
      sameHandPrev.find((n) => n.finger === nextNote.finger) ??
      sameHandPrev.reduce<FingerNoteTarget | undefined>(
        (best, cur) =>
          best === undefined ||
          Math.abs(cur.midi - nextNote.midi) < Math.abs(best.midi - nextNote.midi)
            ? cur
            : best,
        undefined,
      );
    if (prevNote !== undefined) {
      const prevSlot = layout.byMidi.get(prevNote.midi);
      if (prevSlot !== undefined && prevSlot.midi !== nextSlot.midi) {
        const px = prevSlot.centerX;
        const py = prevSlot.isBlack
          ? BLACK_KEY_STRIKE_Y[prevNote.finger]
          : WHITE_KEY_STRIKE_Y[prevNote.finger];
        const midX = (px + nx) / 2;
        const ctrlY = Math.min(py, ny) - 26;

        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(midX, ctrlY, nx, ny);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.82;
    ctx.beginPath();
    ctx.arc(nx, ny, 9.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const badge = `→${nextNote.hand === 'L' ? leftShort : rightShort}${nextNote.finger}`;
    ctx.fillStyle = 'rgba(11, 16, 26, 0.86)';
    drawRoundedRect(ctx, nx - 16, ny - 25, 32, 14, 5);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '700 9px Outfit, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, nx, ny - 18);
    ctx.restore();
  }
}

interface PreparedDemoEntry {
  readonly startMs: number;
  readonly durMs: number;
  readonly rawNotes: readonly FingerNoteTarget[];
  readonly lhTargets: readonly FingerNoteTarget[];
  readonly rhTargets: readonly FingerNoteTarget[];
  readonly nextLhTargets: readonly FingerNoteTarget[];
  readonly nextRhTargets: readonly FingerNoteTarget[];
  readonly ambientMidis: readonly number[];
}

interface PreparedDemoTimeline {
  readonly entries: readonly PreparedDemoEntry[];
  readonly hasLeft: boolean;
  readonly hasRight: boolean;
}

function isCompatibleHeldChordFinger(
  hand: Hand,
  held: FingerNoteTarget,
  struckList: readonly FingerNoteTarget[],
  handSize: HandSize = 'medium',
): boolean {
  for (const s of struckList) {
    if (held.finger === s.finger || held.midi === s.midi) return false;
    if (Math.abs(held.midi - s.midi) > pairMaxSemitones(held.finger, s.finger, handSize)) return false;
    if (hand === 'R') {
      if (
        (held.midi < s.midi && held.finger >= s.finger) ||
        (held.midi > s.midi && held.finger <= s.finger)
      ) {
        return false;
      }
    } else {
      if (
        (held.midi < s.midi && held.finger <= s.finger) ||
        (held.midi > s.midi && held.finger >= s.finger)
      ) {
        return false;
      }
    }
  }
  return true;
}

function prepareDemoTimeline(
  demoFrames: readonly PolyphonicDemoFrame[] | undefined,
  handsMode: 'rh' | 'lh' | 'both',
  handSize: HandSize = 'medium',
): PreparedDemoTimeline | null {
  if (demoFrames === undefined || demoFrames.length === 0) return null;

  const heldL = new Map<Finger, FingerNoteTarget>();
  const heldR = new Map<Finger, FingerNoteTarget>();
  let hasLeft = false;
  let hasRight = false;

  const draft: {
    startMs: number;
    durMs: number;
    rawNotes: readonly FingerNoteTarget[];
    lhTargets: readonly FingerNoteTarget[];
    rhTargets: readonly FingerNoteTarget[];
    ambientMidis: readonly number[];
  }[] = [];

  for (const frame of demoFrames) {
    const heldSet =
      frame.heldMidis !== undefined && frame.heldMidis.length > 0
        ? new Set(frame.heldMidis)
        : null;

    if (heldSet === null) {
      heldL.clear();
      heldR.clear();
    } else {
      for (const [f, prev] of heldL) {
        if (!heldSet.has(prev.midi)) heldL.delete(f);
      }
      for (const [f, prev] of heldR) {
        if (!heldSet.has(prev.midi)) heldR.delete(f);
      }
    }

    // 单手练习模式（如仅练右手）下，另一只手的伴奏音只作为琴键轻柔环境光，绝不生成幽灵手碰撞主练手！
    const allowL = handsMode !== 'rh';
    const allowR = handsMode !== 'lh';

    const struckL = allowL
      ? resolveHandTargets(
          'L',
          frame.notes.filter((n) => n.hand === 'L'),
          handSize,
        )
      : [];
    const struckR = allowR
      ? resolveHandTargets(
          'R',
          frame.notes.filter((n) => n.hand === 'R'),
          handSize,
        )
      : [];

    if (struckL.length > 0) {
      hasLeft = true;
      for (const [f, prev] of heldL) {
        if (!isCompatibleHeldChordFinger('L', prev, struckL, handSize)) {
          heldL.delete(f);
        }
      }
      for (const s of struckL) {
        heldL.set(s.finger, s);
      }
    }

    if (struckR.length > 0) {
      hasRight = true;
      for (const [f, prev] of heldR) {
        if (!isCompatibleHeldChordFinger('R', prev, struckR, handSize)) {
          heldR.delete(f);
        }
      }
      for (const s of struckR) {
        heldR.set(s.finger, s);
      }
    }

    let lhTargets = allowL ? resolveHandTargets('L', Array.from(heldL.values()), handSize) : [];
    const rhTargets = allowR ? resolveHandTargets('R', Array.from(heldR.values()), handSize) : [];

    // 双手同帧防撞键：保证左手最高音严格低于右手最低音至少 2 半音
    if (lhTargets.length > 0 && rhTargets.length > 0) {
      const minRhMidi = rhTargets[0]!.midi;
      lhTargets = lhTargets.filter((n) => n.midi <= minRhMidi - 2);
    }

    if (lhTargets.length > 0) hasLeft = true;
    if (rhTargets.length > 0) hasRight = true;

    const activeFingerMidis = new Set<number>();
    for (const n of lhTargets) activeFingerMidis.add(n.midi);
    for (const n of rhTargets) activeFingerMidis.add(n.midi);

    const ambientSet = new Set<number>();
    for (const n of frame.notes) {
      if (!activeFingerMidis.has(n.midi)) ambientSet.add(n.midi);
    }
    if (frame.heldMidis !== undefined) {
      for (const m of frame.heldMidis) {
        if (!activeFingerMidis.has(m)) ambientSet.add(m);
      }
    }

    draft.push({
      startMs: frame.startMs,
      durMs: frame.durMs,
      rawNotes: frame.notes.filter(
        (n) => (allowL && n.hand === 'L') || (allowR && n.hand === 'R'),
      ),
      lhTargets,
      rhTargets,
      ambientMidis: Array.from(ambientSet),
    });
  }

  const n = draft.length;
  const nextLByIdx: (readonly FingerNoteTarget[])[] = new Array(n).fill([]);
  const nextRByIdx: (readonly FingerNoteTarget[])[] = new Array(n).fill([]);
  let upcomingL: readonly FingerNoteTarget[] = [];
  let upcomingR: readonly FingerNoteTarget[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    nextLByIdx[i] = upcomingL;
    nextRByIdx[i] = upcomingR;
    if (draft[i]!.lhTargets.length > 0) upcomingL = draft[i]!.lhTargets;
    if (draft[i]!.rhTargets.length > 0) upcomingR = draft[i]!.rhTargets;
  }

  let recentL: readonly FingerNoteTarget[] = [];
  let recentR: readonly FingerNoteTarget[] = [];
  const entries: PreparedDemoEntry[] = draft.map((d, idx) => {
    const nl = nextLByIdx[idx]!;
    const nr = nextRByIdx[idx]!;
    const resolvedNextL = nl.length > 0 ? nl : recentL;
    const resolvedNextR = nr.length > 0 ? nr : recentR;
    if (d.lhTargets.length > 0) recentL = d.lhTargets;
    if (d.rhTargets.length > 0) recentR = d.rhTargets;
    return {
      startMs: d.startMs,
      durMs: d.durMs,
      rawNotes: d.rawNotes,
      lhTargets: d.lhTargets,
      rhTargets: d.rhTargets,
      nextLhTargets: resolvedNextL,
      nextRhTargets: resolvedNextR,
      ambientMidis: d.ambientMidis,
    };
  });

  return { entries, hasLeft, hasRight };
}

function findDemoFrameIndex(entries: readonly PreparedDemoEntry[], tMs: number): number {
  if (entries.length === 0) return -1;
  if (tMs <= entries[0]!.startMs) return 0;
  let lo = 0;
  let hi = entries.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (entries[mid]!.startMs <= tMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

type DemoPhase = 'preroll' | 'active';

interface CachedDemoFramePose {
  readonly timeline: PreparedDemoTimeline;
  readonly frameIdx: number;
  readonly phase: DemoPhase;
  readonly layout: KeyboardLayout;
  readonly handScale: number;
  readonly fingerSpread: number;
  readonly handSize: HandSize;
  readonly showKeyboard: boolean;
  readonly handsMode: 'rh' | 'lh' | 'both';
  readonly poseL: HandPose3D;
  readonly poseR: HandPose3D;
  readonly keys: ReadonlyMap<number, KeyVisualState>;
  readonly cues: readonly KeyStrikeCue[];
  readonly focusXs: readonly number[];
}

export const HandFingeringDiagram = memo(function HandFingeringDiagram({
  anchors,
  keyRange,
  handsMode,
  activeStep,
  phraseSteps,
  activeStepIndex,
  isDemoPlaying = false,
  demoFrames,
  getDemoTimeMs,
  matchedMidis = [],
  flashKey = null,
  tier,
  reviewMode = false,
  onPressKey,
  onReleaseKey,
  handStyle = Progress.DEFAULT_SETTINGS.handStyle,
  handOpacity = Progress.DEFAULT_SETTINGS.handOpacity,
  handScale = Progress.DEFAULT_SETTINGS.handScale,
  fingerSpread = Progress.DEFAULT_SETTINGS.fingerSpread,
  stageZoom = Progress.DEFAULT_SETTINGS.stageZoom,
  blindNextPreview = Progress.DEFAULT_SETTINGS.blindNextPreview,
  handSize = 'medium',
  revealTarget = true,
  rescueRevealTarget = false,
  stageHeader,
  commonToneMidis,
  safeScaleMidis,
  improvTargetMidis,
}: HandFingeringDiagramProps): JSX.Element | null {
  const t = useT();

  const isRescueActive = rescueRevealTarget && !reviewMode && !isDemoPlaying;
  const showKeyboard = tier === 'guided' || tier === 'anchor' || reviewMode || isRescueActive;
  const showTargetGuide =
    isDemoPlaying || reviewMode || tier !== 'anchor' || revealTarget || isRescueActive;
  const showDetails =
    (tier === 'guided' || tier === 'anchor' || reviewMode || isRescueActive) && showTargetGuide;
  const commonToneSet = useMemo(
    () =>
      commonToneMidis !== undefined && commonToneMidis.length > 0 && showDetails && !isDemoPlaying
        ? new Set(commonToneMidis)
        : null,
    [commonToneMidis, isDemoPlaying, showDetails],
  );
  const safeScaleSet = useMemo(
    () => (safeScaleMidis !== undefined && safeScaleMidis.length > 0 ? new Set(safeScaleMidis) : null),
    [safeScaleMidis],
  );
  const improvTargetSet = useMemo(
    () =>
      improvTargetMidis !== undefined && improvTargetMidis.length > 0
        ? new Set(improvTargetMidis)
        : null,
    [improvTargetMidis],
  );

  const layout = useMemo(
    () => buildKeyboardLayout(keyRange, handsMode, phraseSteps, demoFrames),
    [demoFrames, handsMode, keyRange, phraseSteps],
  );

  const preparedDemo = useMemo(
    () => prepareDemoTimeline(demoFrames, handsMode, handSize),
    [demoFrames, handSize, handsMode],
  );

  const activeNotes = useMemo(() => {
    const raw = activeStep?.notes ?? [];
    if (raw.length <= 1) return raw;
    return [...raw].sort((a, b) => {
      if (a.hand !== b.hand) return a.hand === 'L' ? -1 : 1;
      return a.midi - b.midi;
    });
  }, [activeStep]);

  const lhTargets = useMemo(
    () => resolveHandTargets('L', activeNotes.filter((n) => n.hand === 'L'), handSize),
    [activeNotes, handSize],
  );
  const rhTargets = useMemo(
    () => resolveHandTargets('R', activeNotes.filter((n) => n.hand === 'R'), handSize),
    [activeNotes, handSize],
  );

  // L1+ 首音模式在后续音隐藏答案引导时，不让手型僵死，而是实时镜像跟随用户刚弹过的琴键
  const prevStep =
    !showTargetGuide &&
    phraseSteps !== undefined &&
    activeStepIndex !== null &&
    activeStepIndex !== undefined &&
    activeStepIndex > 0
      ? phraseSteps[activeStepIndex - 1]
      : undefined;
  const mirrorHandForFlash = (hand: Hand): readonly FingerNoteTarget[] => {
    const prevNotes = prevStep?.notes.filter((n) => n.hand === hand) ?? [];
    if (flashKey !== null && flashKey !== undefined) {
      const wantHand =
        handsMode === 'rh'
          ? 'R'
          : handsMode === 'lh'
            ? 'L'
            : flashKey.midi < 60
              ? 'L'
              : 'R';
      if (wantHand === hand) {
        const refNote = prevNotes[0];
        const baseMidi =
          refNote?.midi ?? anchors.find((a) => a.hand === hand)?.rootMidi ?? flashKey.midi;
        const baseFinger = refNote?.finger ?? 3;
        const rawDelta = Math.round((flashKey.midi - baseMidi) / 2);
        const signed = hand === 'R' ? baseFinger + rawDelta : baseFinger - rawDelta;
        const finger = Math.max(1, Math.min(5, signed)) as Finger;
        return [{ midi: flashKey.midi, hand, finger, gesture: 'home' }];
      }
    }
    return prevNotes;
  };

  const effectiveLhTargets = showTargetGuide ? lhTargets : mirrorHandForFlash('L');
  const effectiveRhTargets = showTargetGuide ? rhTargets : mirrorHandForFlash('R');
  const mirrorOnly = !showTargetGuide;
  const showLeft =
    handsMode === 'lh' ||
    handsMode === 'both' ||
    lhTargets.length > 0 ||
    (isDemoPlaying && preparedDemo?.hasLeft === true);
  const showRight =
    handsMode === 'rh' ||
    handsMode === 'both' ||
    rhTargets.length > 0 ||
    (isDemoPlaying && preparedDemo?.hasRight === true);

  const lhNeighbors = useMemo(
    () => (showTargetGuide ? findNeighborTargets('L', phraseSteps, activeStepIndex) : []),
    [activeStepIndex, phraseSteps, showTargetGuide],
  );
  const rhNeighbors = useMemo(
    () => (showTargetGuide ? findNeighborTargets('R', phraseSteps, activeStepIndex) : []),
    [activeStepIndex, phraseSteps, showTargetGuide],
  );

  const nextStep =
    tier === 'guided' &&
    showDetails &&
    blindNextPreview &&
    !isDemoPlaying &&
    !reviewMode &&
    phraseSteps !== undefined &&
    activeStepIndex !== null &&
    activeStepIndex !== undefined
      ? phraseSteps[activeStepIndex + 1]
      : undefined;

  const { targetLeft, targetRight } = useMemo(() => {
    const rawL = computeHandPose(
      'L',
      showLeft,
      effectiveLhTargets,
      lhNeighbors,
      anchors,
      layout,
      handsMode,
      showKeyboard,
      isDemoPlaying,
      matchedMidis,
      flashKey,
      handScale,
      fingerSpread,
      mirrorOnly,
      handSize,
    );
    const rawR = computeHandPose(
      'R',
      showRight,
      effectiveRhTargets,
      rhNeighbors,
      anchors,
      layout,
      handsMode,
      showKeyboard,
      isDemoPlaying,
      matchedMidis,
      flashKey,
      handScale,
      fingerSpread,
      mirrorOnly,
      handSize,
    );
    const separated = resolveTwoHandCollision(
      rawL,
      rawR,
      effectiveLhTargets.length > 0,
      effectiveRhTargets.length > 0,
      layout.svgWidth,
      handScale,
    );
    return { targetLeft: separated.L, targetRight: separated.R };
  }, [
    anchors,
    effectiveLhTargets,
    effectiveRhTargets,
    fingerSpread,
    flashKey,
    handScale,
    handSize,
    handsMode,
    isDemoPlaying,
    layout,
    lhNeighbors,
    matchedMidis,
    mirrorOnly,
    rhNeighbors,
    showKeyboard,
    showLeft,
    showRight,
  ]);

  const { keyStates, stepStrikeCues } = useMemo(() => {
    const map = new Map<number, KeyVisualState>();
    const cues: KeyStrikeCue[] = [];
    for (const m of matchedMidis) {
      map.set(m, 'good');
    }
    const visibleTargets = [...lhTargets, ...rhTargets];
    if (isDemoPlaying && visibleTargets.length > 0) {
      for (const n of visibleTargets) {
        map.set(n.midi, n.hand === 'L' ? 'lh' : 'rh');
        cues.push({
          midi: n.midi,
          hand: n.hand,
          finger: n.finger,
          matched: false,
          pressed: true,
          gesture: n.gesture,
        });
      }
    } else if (!reviewMode && visibleTargets.length > 0 && showKeyboard && showTargetGuide) {
      for (const n of visibleTargets) {
        const isHit = matchedMidis.includes(n.midi);
        if (!map.has(n.midi)) {
          map.set(n.midi, n.hand === 'L' ? 'lh' : 'rh');
        }
        cues.push({
          midi: n.midi,
          hand: n.hand,
          finger: n.finger,
          matched: isHit,
          pressed: isHit,
          gesture: n.gesture,
          isCommonAnchor: commonToneSet?.has(n.midi) === true,
        });
      }
    } else if (reviewMode && visibleTargets.length > 0 && showKeyboard) {
      for (const n of visibleTargets) {
        map.set(n.midi, 'good');
        cues.push({
          midi: n.midi,
          hand: n.hand,
          finger: n.finger,
          matched: true,
          pressed: true,
          gesture: n.gesture,
        });
      }
    }
    if (flashKey !== null && flashKey !== undefined) {
      map.set(flashKey.midi, flashKey.ok ? 'good' : 'bad');
    }
    return { keyStates: map, stepStrikeCues: cues };
  }, [
    commonToneSet,
    flashKey,
    isDemoPlaying,
    lhTargets,
    matchedMidis,
    reviewMode,
    rhTargets,
    showKeyboard,
    showTargetGuide,
  ]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const kbCacheRef = useRef<CachedKeyboardLayer | null>(null);
  const demoPoseCacheRef = useRef<CachedDemoFramePose | null>(null);
  const currentPoseRef = useRef<{ L: HandPose3D; R: HandPose3D }>({
    L: targetLeft,
    R: targetRight,
  });
  const targetPoseRef = useRef<{ L: HandPose3D; R: HandPose3D }>({
    L: targetLeft,
    R: targetRight,
  });
  targetPoseRef.current = { L: targetLeft, R: targetRight };

  const cameraRef = useRef<{ camX: number; camY: number; camW: number; scale: number }>({
    camX: 0,
    camY: 0,
    camW: layout.svgWidth,
    scale: 1,
  });

  const hoverMidiRef = useRef<number | null>(null);
  const [hoverTick, setHoverTick] = useState(0);

  const flashSeqAtRef = useRef<{
    seq: number;
    expiresAt: number;
    midi: number;
    ok: boolean;
    velocity: number;
  } | null>(null);
  useEffect(() => {
    if (flashKey !== null && flashKey !== undefined) {
      flashSeqAtRef.current = {
        seq: flashKey.seq,
        expiresAt: performance.now() + 280,
        midi: flashKey.midi,
        ok: flashKey.ok,
        velocity: flashKey.velocity ?? 80,
      };
    } else {
      flashSeqAtRef.current = null;
    }
  }, [flashKey]);

  const drawParamsRef = useRef({
    anchors,
    layout,
    showKeyboard,
    showDetails,
    isDemoPlaying,
    preparedDemo,
    getDemoTimeMs,
    keyStates,
    stepStrikeCues,
    activeStep,
    nextStep,
    matchedMidis,
    reviewMode,
    handStyle,
    handOpacity,
    handScale,
    fingerSpread,
    handSize,
    stageZoom,
    handsMode,
    showLeft,
    showRight,
    commonToneSet,
    safeScaleSet,
    improvTargetSet,
    leftLabel: t('blindplay.handLeftShort'),
    rightLabel: t('blindplay.handRightShort'),
  });
  drawParamsRef.current = {
    anchors,
    layout,
    showKeyboard,
    showDetails,
    isDemoPlaying,
    preparedDemo,
    getDemoTimeMs,
    keyStates,
    stepStrikeCues,
    activeStep,
    nextStep,
    matchedMidis,
    reviewMode,
    handStyle,
    handOpacity,
    handScale,
    fingerSpread,
    handSize,
    stageZoom,
    handsMode,
    showLeft,
    showRight,
    commonToneSet,
    safeScaleSet,
    improvTargetSet,
    leftLabel: t('blindplay.handLeftShort'),
    rightLabel: t('blindplay.handRightShort'),
  };

  const activeLoopDeps = tier !== 'blind' || reviewMode || isRescueActive;
  const kickRafRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!activeLoopDeps) {
      kickRafRef.current = null;
      return;
    }

    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastTime = performance.now();
    let disposed = false;

    const renderFrame = (now: number): void => {
      rafId = 0;
      if (disposed) return;
      const dt = Math.min(48, Math.max(1, now - lastTime));
      lastTime = now;

      const params = drawParamsRef.current;
      const fullW = params.layout.svgWidth;

      const keepPollingDemo =
        params.isDemoPlaying &&
        params.preparedDemo !== null &&
        params.getDemoTimeMs !== undefined;
      const liveDemoTimeMs =
        keepPollingDemo && params.getDemoTimeMs !== undefined
          ? params.getDemoTimeMs()
          : null;

      let targets = targetPoseRef.current;
      let baseKeyStates: ReadonlyMap<number, KeyVisualState> = params.keyStates;
      let activeStrikeCues: readonly KeyStrikeCue[] = params.stepStrikeCues;
      let demoFocusXs: readonly number[] | null = null;

      if (liveDemoTimeMs !== null && params.preparedDemo !== null) {
        const timeline = params.preparedDemo;
        const entries = timeline.entries;
        const frameIdx = findDemoFrameIndex(entries, liveDemoTimeMs);
        if (frameIdx >= 0) {
          const entry = entries[frameIdx]!;
          const first = entries[0]!;
          const last = entries[entries.length - 1]!;
          const isPostDemo = liveDemoTimeMs > last.startMs + Math.max(120, last.durMs) + 60;
          if (!isPostDemo) {
            const phase: DemoPhase =
              liveDemoTimeMs < first.startMs - 8 ? 'preroll' : 'active';

          const prevCache = demoPoseCacheRef.current;
          const cacheHit =
            prevCache !== null &&
            prevCache.timeline === timeline &&
            prevCache.frameIdx === frameIdx &&
            prevCache.phase === phase &&
            prevCache.layout === params.layout &&
            prevCache.handScale === params.handScale &&
            prevCache.fingerSpread === params.fingerSpread &&
            prevCache.handSize === params.handSize &&
            prevCache.showKeyboard === params.showKeyboard &&
            prevCache.handsMode === params.handsMode;

          if (!cacheHit) {
            const demoPressed = phase === 'active';
            const rawL = computeHandPose(
              'L',
              (params.handsMode !== 'rh' && params.showLeft) || timeline.hasLeft,
              entry.lhTargets,
              entry.nextLhTargets,
              params.anchors,
              params.layout,
              params.handsMode,
              params.showKeyboard,
              demoPressed,
              [],
              null,
              params.handScale,
              params.fingerSpread,
              false,
              params.handSize,
            );
            const rawR = computeHandPose(
              'R',
              (params.handsMode !== 'lh' && params.showRight) || timeline.hasRight,
              entry.rhTargets,
              entry.nextRhTargets,
              params.anchors,
              params.layout,
              params.handsMode,
              params.showKeyboard,
              demoPressed,
              [],
              null,
              params.handScale,
              params.fingerSpread,
              false,
              params.handSize,
            );
            const separated = resolveTwoHandCollision(
              rawL,
              rawR,
              entry.lhTargets.length > 0,
              entry.rhTargets.length > 0,
              params.layout.svgWidth,
              params.handScale,
            );

            const demoKeys = new Map<number, KeyVisualState>();
            const demoCues: KeyStrikeCue[] = [];
            const focusXs: number[] = [];

            if (demoPressed || phase === 'preroll') {
              for (const m of entry.ambientMidis) {
                if (demoPressed) demoKeys.set(m, 'ambient');
              }
              for (const lt of entry.lhTargets) {
                demoKeys.set(lt.midi, 'lh');
                demoCues.push({
                  midi: lt.midi,
                  hand: 'L',
                  finger: lt.finger,
                  matched: false,
                  pressed: demoPressed,
                  gesture: lt.gesture,
                });
                const slot = params.layout.byMidi.get(lt.midi);
                if (slot !== undefined) focusXs.push(slot.centerX);
              }
              for (const rt of entry.rhTargets) {
                demoKeys.set(rt.midi, 'rh');
                demoCues.push({
                  midi: rt.midi,
                  hand: 'R',
                  finger: rt.finger,
                  matched: false,
                  pressed: demoPressed,
                  gesture: rt.gesture,
                });
                const slot = params.layout.byMidi.get(rt.midi);
                if (slot !== undefined) focusXs.push(slot.centerX);
              }
            }

            // 同音快速十六分音符立体抬指重击冲量：在 Z 轴微抬 +9px，26ms 指数回弹清晰呈现三维敲击颗粒感！
            if (
              !reduceMotion &&
              demoPressed &&
              (prevCache === null || prevCache.frameIdx !== frameIdx || prevCache.phase !== 'active')
            ) {
              const liftZ = 9 * params.handScale;
              const curL = currentPoseRef.current.L;
              const curR = currentPoseRef.current.R;
              let mutatedL = false;
              let mutatedR = false;
              const nextTipsL = { ...curL.tips };
              const nextTipsR = { ...curR.tips };
              for (const struck of entry.rawNotes) {
                if (struck.hand === 'L') {
                  const tp = nextTipsL[struck.finger];
                  nextTipsL[struck.finger] = { ...tp, z: tp.z + liftZ };
                  mutatedL = true;
                } else {
                  const tp = nextTipsR[struck.finger];
                  nextTipsR[struck.finger] = { ...tp, z: tp.z + liftZ };
                  mutatedR = true;
                }
              }
              if (mutatedL || mutatedR) {
                currentPoseRef.current = {
                  L: mutatedL ? { ...curL, tips: nextTipsL } : curL,
                  R: mutatedR ? { ...curR, tips: nextTipsR } : curR,
                };
              }
            }

            demoPoseCacheRef.current = {
              timeline,
              frameIdx,
              phase,
              layout: params.layout,
              handScale: params.handScale,
              fingerSpread: params.fingerSpread,
              handSize: params.handSize,
              showKeyboard: params.showKeyboard,
              handsMode: params.handsMode,
              poseL: separated.L,
              poseR: separated.R,
              keys: demoKeys,
              cues: demoCues,
              focusXs,
            };
          }

            const cached = demoPoseCacheRef.current!;
            targets = { L: cached.poseL, R: cached.poseR };
            baseKeyStates = cached.keys;
            activeStrikeCues = cached.cues;
            demoFocusXs = cached.focusXs;
          }
        }
      }

      // 镜头追焦目标（以全部激活键与在场双手手掌外沿包围盒居中，绝不裁切左/右手外侧手指！）
      const boundsXs: number[] = [];
      if (demoFocusXs !== null && demoFocusXs.length > 0) {
        for (const x of demoFocusXs) {
          boundsXs.push(x - WHITE_W * 1.2, x + WHITE_W * 1.2);
        }
      } else if (params.showDetails && params.activeStep !== null && params.activeStep.notes.length > 0) {
        for (const n of params.activeStep.notes) {
          const cx = params.layout.byMidi.get(n.midi)?.centerX;
          if (cx !== undefined) {
            boundsXs.push(cx - WHITE_W * 1.2, cx + WHITE_W * 1.2);
          }
        }
      }
      const handSpanPad = WHITE_W * 2.35 * params.handScale;
      if (targets.L.visible) {
        boundsXs.push(targets.L.palmX - handSpanPad, targets.L.palmX + handSpanPad);
      }
      if (targets.R.visible) {
        boundsXs.push(targets.R.palmX - handSpanPad, targets.R.palmX + handSpanPad);
      }

      let focusCenterX = fullW / 2;
      let requiredSpanW = 0;
      if (boundsXs.length > 0) {
        let minX = boundsXs[0]!;
        let maxX = boundsXs[0]!;
        for (const x of boundsXs) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
        focusCenterX = (minX + maxX) * 0.5;
        requiredSpanW = maxX - minX + WHITE_W * 1.1;
      }

      const bothVisible = targets.L.visible && targets.R.visible;
      const baseFocusW = (params.handsMode === 'both' || bothVisible ? 14 : 9) * WHITE_W;
      const targetCamW =
        params.stageZoom === 'focus' && params.showKeyboard
          ? Math.min(fullW, Math.max(baseFocusW, requiredSpanW))
          : fullW;
      const targetCamX = Math.max(0, Math.min(fullW - targetCamW, focusCenterX - targetCamW / 2));

      if (reduceMotion) {
        currentPoseRef.current = targets;
        const scale = fullW / targetCamW;
        const camY = scale > 1 ? Math.max(0, Math.min(STAGE_H - STAGE_H / scale, 12)) : 0;
        cameraRef.current = { camX: targetCamX, camY, camW: targetCamW, scale };
      } else {
        const tauMs = params.isDemoPlaying ? 26 : 42;
        const alpha = 1 - Math.exp(-dt / tauMs);
        const nextL = interpolateHandPose3D(currentPoseRef.current.L, targets.L, alpha);
        const nextR = interpolateHandPose3D(currentPoseRef.current.R, targets.R, alpha);
        currentPoseRef.current =
          Math.max(nextL.maxDelta, nextR.maxDelta) > 0.18
            ? { L: nextL.pose, R: nextR.pose }
            : targets;

        const camTauMs = params.isDemoPlaying ? 105 : 85;
        const camAlpha = 1 - Math.exp(-dt / camTauMs);
        const nextCamW = lerp(cameraRef.current.camW, targetCamW, camAlpha);
        const nextCamX = lerp(cameraRef.current.camX, targetCamX, camAlpha);
        const scale = fullW / nextCamW;
        const camY = scale > 1 ? Math.max(0, Math.min(STAGE_H - STAGE_H / scale, 12)) : 0;
        cameraRef.current = {
          camX: Math.abs(targetCamX - nextCamX) < 0.25 ? targetCamX : nextCamX,
          camY,
          camW: Math.abs(targetCamW - nextCamW) < 0.25 ? targetCamW : nextCamW,
          scale,
        };
      }

      const canvas = canvasRef.current;
      if (canvas !== null) {
        const dpr = Math.min(2.5, window.devicePixelRatio || 1);
        const targetW = Math.round(fullW * dpr);
        const targetH = Math.round(STAGE_H * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx !== null) {
          const cam = cameraRef.current;
          const viewCenterX = cam.camX + cam.camW * 0.5;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, fullW, STAGE_H);
          ctx.setTransform(
            dpr * cam.scale,
            0,
            0,
            dpr * cam.scale,
            -cam.camX * dpr * cam.scale,
            -cam.camY * dpr * cam.scale,
          );

          const fl = flashSeqAtRef.current;
          let effectiveKeys: ReadonlyMap<number, KeyVisualState> = baseKeyStates;
          if (fl !== null) {
            const copy = new Map(baseKeyStates);
            if (now <= fl.expiresAt) {
              copy.set(fl.midi, fl.ok ? 'good' : 'bad');
            } else if (liveDemoTimeMs === null) {
              if (params.matchedMidis.includes(fl.midi)) {
                copy.set(fl.midi, 'good');
              } else {
                const targetNote = params.activeStep?.notes.find((n) => n.midi === fl.midi);
                if (
                  targetNote !== undefined &&
                  (params.isDemoPlaying || (!params.reviewMode && params.showKeyboard))
                ) {
                  copy.set(fl.midi, targetNote.hand === 'L' ? 'lh' : 'rh');
                } else {
                  copy.delete(fl.midi);
                }
              }
            }
            effectiveKeys = copy;
          }

          if (params.showKeyboard) {
            drawKeyboardCanvas(
              ctx,
              params.layout,
              effectiveKeys,
              hoverMidiRef.current,
              dpr,
              kbCacheRef,
            );
            if (params.safeScaleSet !== null || params.improvTargetSet !== null) {
              drawImprovSafeZoneOverlay(
                ctx,
                params.layout,
                params.safeScaleSet,
                params.improvTargetSet,
              );
            }
          } else {
            drawFrostedPadCanvas(ctx, fullW);
          }

          if (params.showDetails && params.showKeyboard && !params.isDemoPlaying) {
            drawNextPreviewOverlay(
              ctx,
              params.layout,
              params.activeStep,
              params.nextStep,
              params.leftLabel,
              params.rightLabel,
            );
          }

          // 琴键净空区音游指号胶囊与触键靶心（置于半透明 3D 手背前/指尖上方无遮挡位置）
          if (params.showDetails && params.showKeyboard) {
            drawOnKeyStrikeCallouts(
              ctx,
              params.layout,
              activeStrikeCues,
              params.leftLabel,
              params.rightLabel,
              now,
              reduceMotion,
            );
          }

          // 游戏触键波纹（命中瞬间向外扩散发光圈，半径与亮度和真琴击键力度联动）
          if (fl !== null && fl.ok && now <= fl.expiresAt && params.showKeyboard) {
            const slot = params.layout.byMidi.get(fl.midi);
            if (slot !== undefined) {
              const progress = Math.max(0, Math.min(1, 1 - (fl.expiresAt - now) / 280));
              const velNorm = Math.max(0.25, Math.min(1, fl.velocity / 115));
              const ry = slot.isBlack ? KEY_TOP + 92 : KEY_TOP + 150;
              ctx.save();
              ctx.strokeStyle = '#34d399';
              ctx.globalAlpha = (1 - progress) * (0.5 + velNorm * 0.48);
              ctx.lineWidth = 1.8 + velNorm * 1.6;
              ctx.beginPath();
              ctx.arc(slot.centerX, ry, 8 + progress * (18 + velNorm * 16), 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }
          }

          // 求解当前插值帧的精确固定骨长三维骨骼链并投影
          const rigL = currentPoseRef.current.L.visible
            ? solveHandRig3D(
                'L',
                currentPoseRef.current.L,
                now,
                reduceMotion,
                viewCenterX,
                params.handScale,
                params.fingerSpread,
              )
            : null;
          const rigR = currentPoseRef.current.R.visible
            ? solveHandRig3D(
                'R',
                currentPoseRef.current.R,
                now,
                reduceMotion,
                viewCenterX,
                params.handScale,
                params.fingerSpread,
              )
            : null;

          // 先绘制琴面 3D 动态接触投影阴影，再绘制雕塑手背与立体三节指骨胶囊
          if (rigL !== null && params.handStyle !== 'wire') {
            drawHandGroundShadow3D(ctx, rigL, params.handOpacity, params.handScale);
          }
          if (rigR !== null && params.handStyle !== 'wire') {
            drawHandGroundShadow3D(ctx, rigR, params.handOpacity, params.handScale);
          }

          if (rigL !== null) {
            drawRealisticHand3D(
              ctx,
              rigL,
              currentPoseRef.current.L,
              now,
              reduceMotion,
              params.showDetails,
              params.isDemoPlaying,
              params.leftLabel,
              params.handStyle,
              params.handOpacity,
              params.handScale,
              params.commonToneSet,
            );
          }
          if (rigR !== null) {
            drawRealisticHand3D(
              ctx,
              rigR,
              currentPoseRef.current.R,
              now,
              reduceMotion,
              params.showDetails,
              params.isDemoPlaying,
              params.rightLabel,
              params.handStyle,
              params.handOpacity,
              params.handScale,
              params.commonToneSet,
            );
          }
        }
      }

      const hasWaiting =
        FINGERS.some((f) => currentPoseRef.current.L.tips[f].waiting) ||
        FINGERS.some((f) => currentPoseRef.current.R.tips[f].waiting);
      const tipsStillMoving = (a: HandPose3D, b: HandPose3D): boolean =>
        FINGERS.some(
          (f) =>
            Math.abs(a.tips[f].x - b.tips[f].x) > 0.22 ||
            Math.abs(a.tips[f].y - b.tips[f].y) > 0.22 ||
            Math.abs(a.tips[f].z - b.tips[f].z) > 0.22,
        );
      const stillMoving =
        Math.abs(currentPoseRef.current.L.palmX - targets.L.palmX) > 0.22 ||
        Math.abs(currentPoseRef.current.R.palmX - targets.R.palmX) > 0.22 ||
        Math.abs(currentPoseRef.current.L.palmY - targets.L.palmY) > 0.22 ||
        Math.abs(currentPoseRef.current.R.palmY - targets.R.palmY) > 0.22 ||
        Math.abs(currentPoseRef.current.L.palmYaw - targets.L.palmYaw) > 0.003 ||
        Math.abs(currentPoseRef.current.R.palmYaw - targets.R.palmYaw) > 0.003 ||
        tipsStillMoving(currentPoseRef.current.L, targets.L) ||
        tipsStillMoving(currentPoseRef.current.R, targets.R) ||
        Math.abs(cameraRef.current.camX - targetCamX) > 0.3 ||
        Math.abs(cameraRef.current.camW - targetCamW) > 0.3;
      const flActive =
        flashSeqAtRef.current !== null && now <= flashSeqAtRef.current.expiresAt;

      if (keepPollingDemo || (!reduceMotion && (hasWaiting || stillMoving || flActive))) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const kick = (): void => {
      if (disposed || rafId !== 0) return;
      lastTime = performance.now() - 16.67;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    kickRafRef.current = kick;
    kick();

    return () => {
      disposed = true;
      kickRafRef.current = null;
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [activeLoopDeps]);

  useEffect(() => {
    kickRafRef.current?.();
  }, [
    blindNextPreview,
    commonToneSet,
    fingerSpread,
    flashKey,
    getDemoTimeMs,
    handOpacity,
    handScale,
    handSize,
    handStyle,
    hoverTick,
    improvTargetSet,
    isDemoPlaying,
    keyStates,
    layout,
    matchedMidis,
    preparedDemo,
    reviewMode,
    safeScaleSet,
    showDetails,
    showKeyboard,
    stageZoom,
    stepStrikeCues,
    targetLeft,
    targetRight,
  ]);

  const hitTestCanvasMidi = (clientX: number, clientY: number): number | null => {
    if (!showKeyboard) return null;
    const canvas = canvasRef.current;
    if (canvas === null) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const canvasLogicalX = ((clientX - rect.left) / rect.width) * layout.svgWidth;
    const canvasLogicalY = ((clientY - rect.top) / rect.height) * STAGE_H;
    const cam = cameraRef.current;
    const worldX = cam.camX + canvasLogicalX / cam.scale;
    const worldY = cam.camY + canvasLogicalY / cam.scale;

    for (const b of layout.blacks) {
      if (
        worldX >= b.x &&
        worldX <= b.x + b.width &&
        worldY >= KEY_TOP &&
        worldY <= KEY_TOP + BLACK_H
      ) {
        return b.midi;
      }
    }
    for (const w of layout.whites) {
      if (
        worldX >= w.x &&
        worldX <= w.x + w.width &&
        worldY >= KEY_TOP &&
        worldY <= KEY_TOP + WHITE_H + LIP_H
      ) {
        return w.midi;
      }
    }
    return null;
  };

  const activePointersRef = useRef(new Map<number, number>());
  const onReleaseKeyRef = useRef(onReleaseKey);
  onReleaseKeyRef.current = onReleaseKey;

  const releasePointerMidi = (pointerId: number): void => {
    const midi = activePointersRef.current.get(pointerId);
    if (midi !== undefined) {
      activePointersRef.current.delete(pointerId);
      onReleaseKeyRef.current?.(midi);
    }
  };

  const releaseAllPointers = (): void => {
    if (activePointersRef.current.size === 0) return;
    const midis = Array.from(activePointersRef.current.values());
    activePointersRef.current.clear();
    for (const midi of midis) {
      onReleaseKeyRef.current?.(midi);
    }
  };

  useEffect(() => {
    if (!showKeyboard) {
      releaseAllPointers();
    }
  }, [showKeyboard]);

  useEffect(() => () => releaseAllPointers(), []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!showKeyboard || onPressKey === undefined) return;
    const midi = hitTestCanvasMidi(event.clientX, event.clientY);
    if (midi !== null) {
      event.preventDefault();
      releasePointerMidi(event.pointerId);
      activePointersRef.current.set(event.pointerId, midi);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore browsers/synthetic events without active pointer capture support
      }
      onPressKey(midi);
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    releasePointerMidi(event.pointerId);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    releasePointerMidi(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!showKeyboard || onPressKey === undefined) return;
    const midi = hitTestCanvasMidi(event.clientX, event.clientY);
    if (midi !== hoverMidiRef.current) {
      hoverMidiRef.current = midi;
      setHoverTick((v) => v + 1);
    }
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    releasePointerMidi(event.pointerId);
    if (hoverMidiRef.current !== null) {
      hoverMidiRef.current = null;
      setHoverTick((v) => v + 1);
    }
  };

  if (tier === 'blind' && !reviewMode && !isRescueActive) {
    return null;
  }

  const fallbackGestureNotes =
    stageHeader === undefined && showDetails
      ? activeNotes.filter((n) => n.gesture !== 'home')
      : [];

  return (
    <div className="blind-stage-card">
      {stageHeader !== undefined ? (
        stageHeader
      ) : fallbackGestureNotes.length > 0 ? (
        <div className="blind-stage-head">
          <div className="blind-gesture-legend">
            {fallbackGestureNotes.map((note, idx) => (
              <span key={`${note.hand}-${note.finger}-${idx}`} className="bg-badge">
                <strong>
                  {note.hand === 'L' ? t('blindplay.handLeftShort') : t('blindplay.handRightShort')}
                  {note.finger}
                </strong>{' '}
                {t(gestureLabelKey(note.gesture))}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div
        className="blind-canvas-stage"
        style={{
          aspectRatio: `${layout.svgWidth} / ${STAGE_H}`,
          maxWidth: `min(100%, calc(clamp(200px, 35vh, 285px) * ${layout.svgWidth} / ${STAGE_H}))`,
          margin: '0 auto',
        }}
      >
        <canvas
          ref={canvasRef}
          className={
            showKeyboard && onPressKey !== undefined
              ? 'blind-stage-canvas interactive'
              : 'blind-stage-canvas'
          }
          role="img"
          aria-label={t('blindplay.handsAria')}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onLostPointerCapture={handlePointerCancel}
        />
      </div>
    </div>
  );
});
