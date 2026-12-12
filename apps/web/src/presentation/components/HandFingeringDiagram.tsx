/**
 * 琴上全息半透明写实双手舞台（High-DPI Canvas 2D + 游戏化实时手型/视角调校台）。
 *
 * 核心设计：
 *   1. 默认全息玻璃半透明（holo，不透明度 38%）+ 极简线框（wire）/ 自然暖肤（skin）三态切换，
 *      透视清晰不遮挡下方黑白琴键缝隙；
 *   2. 真实人手纵深（STAGE_H = 416）+ 1:5 手琴比例 + 三段式“握蛋”C 型内扣拇指 + 错落指蹼；
 *   3. 游戏级 60fps 追焦镜头（全局琴键 vs 特写跟随）与 L1 下一音预备弧线准星、触键波纹；
 *   4. 内置 `⚙ 手型与视角` 实时调校面板，边调手掌大小、指距张角、透明度、材质边实时观察；
 *   5. Canvas 原生世界坐标反算点击与悬停高亮，fit / focus 任意缩放下都 100% 精准。
 */

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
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

interface HandFingeringDiagramProps {
  anchors: readonly HandAnchor[];
  keyRange: readonly [number, number];
  handsMode: 'rh' | 'lh' | 'both';
  activeStep: BlindStep | null;
  phraseSteps?: readonly BlindStep[];
  activeStepIndex?: number | null;
  isDemoPlaying?: boolean;
  matchedMidis?: readonly number[];
  flashKey?: FlashKeyFeedback | null;
  tier: BlindGuidanceTier;
  reviewMode?: boolean;
  onPressKey?: (midi: number) => void;
  handStyle?: HandVisualStyle;
  handOpacity?: number;
  handScale?: number;
  fingerSpread?: number;
  stageZoom?: StageZoomMode;
  blindNextPreview?: boolean;
  revealTarget?: boolean;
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

const BLACK_CHROMA_OFFSET: Readonly<Record<number, number>> = {
  1: -0.07,
  3: 0.07,
  6: -0.08,
  8: 0.0,
  10: 0.08,
};

const SLOT_WHITE_OFFSET_R: Record<Finger, number> = {
  1: -2.0,
  2: -1.0,
  3: 0,
  4: 1.0,
  5: 2.0,
};

const SLOT_WHITE_OFFSET_L: Record<Finger, number> = {
  5: -2.0,
  4: -1.0,
  3: 0,
  2: 1.0,
  1: 2.0,
};

const MCP_OFFSET_X_R: Record<Finger, number> = {
  1: -1.42,
  2: -0.92,
  3: 0,
  4: 0.92,
  5: 1.72,
};

const MCP_OFFSET_X_L: Record<Finger, number> = {
  5: -1.72,
  4: -0.92,
  3: 0,
  2: 0.92,
  1: 1.42,
};

const MCP_OFFSET_Y: Record<Finger, number> = {
  1: 14,
  2: -24,
  3: -28,
  4: -24,
  5: -16,
};

const WHITE_CONTACT_Y: Record<Finger, number> = {
  1: KEY_TOP + 160,
  2: KEY_TOP + 132,
  3: KEY_TOP + 128,
  4: KEY_TOP + 132,
  5: KEY_TOP + 146,
};

const REST_DY_FROM_PALM: Record<Finger, number> = {
  1: -60,
  2: -116,
  3: -126,
  4: -116,
  5: -92,
};

const FINGER_RADII: Record<Finger, { readonly base: number; readonly tip: number }> = {
  1: { base: WHITE_W * 0.34, tip: WHITE_W * 0.27 },
  2: { base: WHITE_W * 0.31, tip: WHITE_W * 0.23 },
  3: { base: WHITE_W * 0.32, tip: WHITE_W * 0.24 },
  4: { base: WHITE_W * 0.3, tip: WHITE_W * 0.22 },
  5: { base: WHITE_W * 0.26, tip: WHITE_W * 0.2 },
};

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

interface FingerTipPose {
  readonly x: number;
  readonly y: number;
  readonly active: boolean;
  readonly pressed: boolean;
  readonly matched: boolean;
  readonly waiting: boolean;
  readonly gesture: FingerGesture;
}

interface HandPose {
  readonly visible: boolean;
  readonly palmX: number;
  readonly palmY: number;
  readonly wristX: number;
  readonly wristY: number;
  readonly tips: Record<Finger, FingerTipPose>;
}

function findNeighborTarget(
  hand: Hand,
  phraseSteps: readonly BlindStep[] | undefined,
  activeStepIndex: number | null | undefined,
): FingerNoteTarget | undefined {
  if (phraseSteps === undefined || activeStepIndex === null || activeStepIndex === undefined) {
    return undefined;
  }
  for (let i = activeStepIndex + 1; i < phraseSteps.length; i += 1) {
    const found = phraseSteps[i]?.notes.find((n) => n.hand === hand);
    if (found !== undefined) return found;
  }
  for (let i = activeStepIndex - 1; i >= 0; i -= 1) {
    const found = phraseSteps[i]?.notes.find((n) => n.hand === hand);
    if (found !== undefined) return found;
  }
  return undefined;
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
      return hand === 'L' ? totalWhites * 0.27 : totalWhites * 0.73;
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
    if (loSlot !== undefined) {
      return loSlot.whitePos + (hand === 'R' ? 2 : -2);
    }
  }
  if (handsMode === 'both') {
    return hand === 'L' ? totalWhites * 0.27 : totalWhites * 0.73;
  }
  return totalWhites * 0.5;
}

function computeHandPose(
  hand: Hand,
  visible: boolean,
  target: FingerNoteTarget | undefined,
  neighbor: FingerNoteTarget | undefined,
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
): HandPose {
  const slotOffsets = hand === 'R' ? SLOT_WHITE_OFFSET_R : SLOT_WHITE_OFFSET_L;
  const restCenterWhite = defaultRestCenterWhite(hand, anchors, layout, handsMode, showKeys);
  let centerWhite = restCenterWhite;
  let palmY = 278;

  const targetSlot = target !== undefined ? layout.byMidi.get(target.midi) : undefined;
  const neighborSlot = neighbor !== undefined ? layout.byMidi.get(neighbor.midi) : undefined;

  if (showKeys && target !== undefined && targetSlot !== undefined) {
    const lean = slotOffsets[target.finger] * 0.06;
    const rawCenter =
      targetSlot.whitePos - slotOffsets[target.finger] * handScale * fingerSpread + lean;
    // 把位「以静制动」：目标音仍在当前五指舒适圈内且非穿指/大跨时，手掌稳住减少左右晃动
    const inHomePocket =
      target.gesture !== 'cross' &&
      target.gesture !== 'stretch' &&
      Math.abs(rawCenter - restCenterWhite) <= 1.15;
    centerWhite = inHomePocket ? restCenterWhite * 0.62 + rawCenter * 0.38 : rawCenter;

    const contactY = targetSlot.isBlack
      ? KEY_TOP + 86
      : WHITE_CONTACT_Y[target.finger];
    // 黑键手腕自然推进（In-and-Out），避免硬拉单根手指
    const blackWristIn = targetSlot.isBlack ? -14 * handScale : 0;
    palmY = contactY - REST_DY_FROM_PALM[target.finger] * handScale + blackWristIn;
  } else if (!showKeys && target !== undefined) {
    palmY = target.gesture === 'black' ? 246 : 278;
  }

  const marginX = WHITE_W * 2.0 * handScale;
  const palmX = Math.max(
    marginX,
    Math.min(layout.svgWidth - marginX, centerWhite * WHITE_W),
  );
  palmY = Math.max(202, Math.min(STAGE_H - 96 * handScale, palmY));

  const tips = {} as Record<Finger, FingerTipPose>;
  for (const f of FINGERS) {
    const isTarget = target !== undefined && target.finger === f;
    const isMatched = !mirrorOnly && isTarget && matchedMidis.includes(target.midi);
    const isPressed =
      isTarget &&
      ((!mirrorOnly && (isDemoPlaying || isMatched)) ||
        (flashKey !== null &&
          flashKey !== undefined &&
          (mirrorOnly ? flashKey.midi === target.midi : flashKey.ok && flashKey.midi === target.midi)));
    const isWaiting = !mirrorOnly && isTarget && !isPressed && !isDemoPlaying;

    let tipX = palmX + slotOffsets[f] * WHITE_W * handScale * fingerSpread;
    let tipY = palmY + REST_DY_FROM_PALM[f] * handScale;

    if (showKeys && isTarget && target !== undefined && targetSlot !== undefined) {
      tipX = targetSlot.centerX;
      tipY = targetSlot.isBlack ? KEY_TOP + 86 : WHITE_CONTACT_Y[f];
    } else if (showKeys && !isTarget) {
      if (
        neighbor !== undefined &&
        neighbor.finger === f &&
        neighborSlot !== undefined &&
        targetSlot !== undefined &&
        Math.abs(neighborSlot.whitePos - targetSlot.whitePos) <= 5.5
      ) {
        // 下一指提前微抬预备并滑向下一键（Anticipation）
        tipX = tipX + (neighborSlot.centerX - tipX) * 0.45;
        tipY -= (neighborSlot.isBlack ? 18 : 6) * handScale;
      } else if (target !== undefined) {
        if (target.gesture === 'stretch') {
          const sign = f > target.finger ? (hand === 'R' ? 1 : -1) : hand === 'R' ? -1 : 1;
          tipX += sign * WHITE_W * 0.16 * handScale;
        } else if (target.gesture === 'cross') {
          if (f === 1) {
            // 穿指时大拇指往掌心底侧钻入
            tipX += (hand === 'R' ? WHITE_W * 0.44 : -WHITE_W * 0.44) * handScale;
            tipY += 12 * handScale;
          } else if (target.finger === 1 && (f === 2 || f === 3)) {
            // 1 指钻掌底时，2/3 指轻微拱起让出下方空间
            tipY -= 7 * handScale;
          }
        }
      }
    }

    tipY = Math.max(40, tipY);
    if (isPressed) {
      const vel =
        flashKey !== null && flashKey !== undefined && flashKey.midi === target?.midi
          ? (flashKey.velocity ?? 80)
          : 80;
      tipY += 3 + Math.round((vel / 127) * 5);
    }

    tips[f] = {
      x: tipX,
      y: tipY,
      active: !mirrorOnly && isTarget,
      pressed: isPressed,
      matched: isMatched,
      waiting: isWaiting,
      gesture: isTarget && target !== undefined ? target.gesture : 'home',
    };
  }

  // 手腕自然随黑键/穿指轻微旋转引导，符合真实钢琴手腕带指发力
  const wristCrossSwing =
    target?.gesture === 'cross' ? (hand === 'R' ? 14 : -14) * handScale : 0;
  const wristBlackLead =
    showKeys && targetSlot !== undefined && targetSlot.isBlack
      ? (targetSlot.centerX - palmX) * 0.14
      : 0;

  return {
    visible,
    palmX,
    palmY,
    wristX: palmX + (hand === 'R' ? 8 : -8) * handScale + wristCrossSwing + wristBlackLead,
    wristY: Math.min(STAGE_H - 42, palmY + 76 * handScale),
    tips,
  };
}

function lerp(a: number, b: number, alpha: number): number {
  return a + (b - a) * alpha;
}

function interpolateHandPose(
  curr: HandPose,
  target: HandPose,
  alpha: number,
): { pose: HandPose; maxDelta: number } {
  let maxDelta = Math.max(
    Math.abs(target.palmX - curr.palmX),
    Math.abs(target.palmY - curr.palmY),
    Math.abs(target.wristX - curr.wristX),
    Math.abs(target.wristY - curr.wristY),
  );
  const tips = {} as Record<Finger, FingerTipPose>;
  for (const f of FINGERS) {
    const ct = curr.tips[f];
    const tt = target.tips[f];
    maxDelta = Math.max(maxDelta, Math.abs(tt.x - ct.x), Math.abs(tt.y - ct.y));
    tips[f] = {
      x: lerp(ct.x, tt.x, alpha),
      y: lerp(ct.y, tt.y, alpha),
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
      wristX: lerp(curr.wristX, target.wristX, alpha),
      wristY: lerp(curr.wristY, target.wristY, alpha),
      tips,
    },
    maxDelta,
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

function drawSingleWhiteKey(
  ctx: CanvasRenderingContext2D,
  slot: KeySlot,
  state: 'demo' | 'good' | 'bad' | null,
  isHover: boolean,
): void {
  const pressed = state !== null;
  const sink = pressed ? 4 : 0;
  const kx = slot.x + 1;
  const kw = slot.width - 2;
  const ky = KEY_TOP + sink;
  const kh = WHITE_H - sink;

  ctx.fillStyle =
    state === 'good'
      ? '#2d9d74'
      : state === 'bad'
        ? '#b84040'
        : state === 'demo'
          ? '#1d9e8e'
          : '#9ea8bc';
  drawRoundedRect(ctx, kx, ky + kh - 6, kw, LIP_H + 6 - sink * 0.5, 5);
  ctx.fill();

  const wGrad = ctx.createLinearGradient(kx, ky, kx, ky + kh);
  if (state === 'good') {
    wGrad.addColorStop(0, '#c6f7e4');
    wGrad.addColorStop(1, '#79dfba');
  } else if (state === 'bad') {
    wGrad.addColorStop(0, '#ffd4d4');
    wGrad.addColorStop(1, '#f49595');
  } else if (state === 'demo') {
    wGrad.addColorStop(0, '#b9f5ee');
    wGrad.addColorStop(1, '#68dcd0');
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

  ctx.strokeStyle = 'rgba(15, 20, 32, 0.44)';
  ctx.lineWidth = 1;
  ctx.stroke();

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
  state: 'demo' | 'good' | 'bad' | null,
  isHover: boolean,
): void {
  const pressed = state !== null;
  const sink = pressed ? 3 : 0;
  const bx = slot.x;
  const by = KEY_TOP + sink * 0.6;
  const bw = slot.width;
  const bh = BLACK_H - sink * 0.6;

  ctx.fillStyle = pressed ? 'rgba(6, 9, 16, 0.28)' : 'rgba(6, 9, 16, 0.42)';
  drawRoundedRect(ctx, bx - 1.5, by + 3, bw + 4, bh + 4, 4);
  ctx.fill();

  const baseGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
  if (state === 'good') {
    baseGrad.addColorStop(0, '#1e8c63');
    baseGrad.addColorStop(1, '#125c40');
  } else if (state === 'bad') {
    baseGrad.addColorStop(0, '#c83535');
    baseGrad.addColorStop(1, '#7f1d1d');
  } else if (state === 'demo') {
    baseGrad.addColorStop(0, '#1e9a8d');
    baseGrad.addColorStop(1, '#105f58');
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

  const topFaceGrad = ctx.createLinearGradient(bx + 3, by + 2, bx + 3, by + bh - 12);
  if (state === null) {
    topFaceGrad.addColorStop(0, isHover ? '#4c566e' : '#3a4254');
    topFaceGrad.addColorStop(0.9, '#1c222e');
    topFaceGrad.addColorStop(1, '#2b3242');
  } else {
    topFaceGrad.addColorStop(0, 'rgba(255, 255, 255, 0.22)');
    topFaceGrad.addColorStop(1, 'rgba(255, 255, 255, 0.04)');
  }
  ctx.fillStyle = topFaceGrad;
  drawRoundedRect(ctx, bx + 3.5, by + 2, bw - 7, bh - 12, 2.5);
  ctx.fill();
}

const KB_CACHE_H = KEY_TOP + WHITE_H + LIP_H + 8;

interface CachedKeyboardLayer {
  readonly layout: KeyboardLayout;
  readonly dpr: number;
  readonly canvas: HTMLCanvasElement;
}

/** 离屏缓存静态未按下琴键底图：每帧仅 1 次 GPU 贴图 + 仅局部重绘激活琴键，消除每帧 50+ 渐变对象分配开销。 */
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
  keyStates: ReadonlyMap<number, 'demo' | 'good' | 'bad'>,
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

interface FingerSegmentGeom {
  readonly finger: Finger;
  readonly mcpX: number;
  readonly mcpY: number;
  readonly pipX: number;
  readonly pipY: number;
  readonly tipX: number;
  readonly tipY: number;
  readonly leftBaseX: number;
  readonly leftBaseY: number;
  readonly rightBaseX: number;
  readonly rightBaseY: number;
  readonly leftTipX: number;
  readonly leftTipY: number;
  readonly rightTipX: number;
  readonly rightTipY: number;
  readonly leftPipX: number;
  readonly leftPipY: number;
  readonly rightPipX: number;
  readonly rightPipY: number;
  readonly capX: number;
  readonly capY: number;
  readonly ux: number;
  readonly uy: number;
  readonly tipR: number;
  readonly baseR: number;
  readonly len: number;
}

function buildFingerGeom(
  hand: Hand,
  finger: Finger,
  pose: HandPose,
  bobOffset: number,
  handScale: number,
): FingerSegmentGeom {
  const mcpMap = hand === 'R' ? MCP_OFFSET_X_R : MCP_OFFSET_X_L;
  const mcpX = pose.palmX + mcpMap[finger] * WHITE_W * handScale;
  const mcpY = pose.palmY + MCP_OFFSET_Y[finger] * handScale;
  const tipPose = pose.tips[finger];
  const tipX = tipPose.x;
  const tipY = tipPose.y + bobOffset;

  const dx = tipX - mcpX;
  const dy = tipY - mcpY;
  const len = Math.max(22, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const lx = uy;
  const ly = -ux;

  const { base: baseRaw, tip: tipRaw } = FINGER_RADII[finger];
  const baseR = baseRaw * handScale;
  const tipR = tipRaw * handScale;
  const pipR = (baseR + tipR) * 0.5 + (finger === 1 ? 0.5 : 1.2) * handScale;
  const pipRatio = finger === 1 ? 0.54 : 0.48;
  const pipX = mcpX + dx * pipRatio;
  const pipY = mcpY + dy * pipRatio;

  return {
    finger,
    mcpX,
    mcpY,
    pipX,
    pipY,
    tipX,
    tipY,
    leftBaseX: mcpX + lx * baseR,
    leftBaseY: mcpY + ly * baseR,
    rightBaseX: mcpX - lx * baseR,
    rightBaseY: mcpY - ly * baseR,
    leftPipX: pipX + lx * pipR,
    leftPipY: pipY + ly * pipR,
    rightPipX: pipX - lx * pipR,
    rightPipY: pipY - ly * pipR,
    leftTipX: tipX + lx * tipR,
    leftTipY: tipY + ly * tipR,
    rightTipX: tipX - lx * tipR,
    rightTipY: tipY - ly * tipR,
    capX: tipX + ux * (tipR * 1.15),
    capY: tipY + uy * (tipR * 1.15),
    ux,
    uy,
    tipR,
    baseR,
    len,
  };
}

/** 连续闭合贝塞尔曲线绘制真实握蛋手型（全息玻璃 / 极简线框 / 自然暖肤三材质）。 */
function drawRealisticHand(
  ctx: CanvasRenderingContext2D,
  hand: Hand,
  pose: HandPose,
  nowMs: number,
  reduceMotion: boolean,
  showDetails: boolean,
  isDemoPlaying: boolean,
  handBadge: string,
  gestureMap: ReadonlyMap<Finger, FingerGesture>,
  handStyle: HandVisualStyle,
  handOpacity: number,
  handScale: number,
): void {
  if (!pose.visible) return;

  const orderedFingers: readonly Finger[] = hand === 'R' ? [1, 2, 3, 4, 5] : [5, 4, 3, 2, 1];
  const geoms = orderedFingers.map((f) => {
    const tp = pose.tips[f];
    const bob = tp.waiting && !reduceMotion ? Math.sin(nowMs / 170) * 3.5 : 0;
    return buildFingerGeom(hand, f, pose, bob, handScale);
  });

  const wristHalfW = WHITE_W * 1.18 * handScale;
  const armHalfW = WHITE_W * 1.34 * handScale;
  const armBottomY = STAGE_H + 22;
  const wristLeftX = pose.wristX - wristHalfW;
  const wristRightX = pose.wristX + wristHalfW;
  const armLeftX = pose.wristX + (hand === 'R' ? 8 : -8) * handScale - armHalfW;
  const armRightX = pose.wristX + (hand === 'R' ? 8 : -8) * handScale + armHalfW;

  const first = geoms[0] as FingerSegmentGeom;
  const accentHex = hand === 'L' ? '#38bdf8' : '#2dd4bf';
  const rimRgb = hand === 'L' ? '125, 211, 252' : '94, 234, 212';
  const bodyRgb = hand === 'L' ? '56, 189, 248' : '45, 212, 191';

  const traceSilhouette = (): void => {
    ctx.beginPath();
    ctx.moveTo(armLeftX, armBottomY);
    ctx.quadraticCurveTo(
      (armLeftX + wristLeftX) / 2,
      (armBottomY + pose.wristY) / 2,
      wristLeftX,
      pose.wristY,
    );

    // 左侧掌缘：右手是大鱼际圆弧，左手是小鱼际平滑曲线
    if (hand === 'R') {
      ctx.bezierCurveTo(
        wristLeftX - WHITE_W * 0.16 * handScale,
        pose.wristY - 22 * handScale,
        pose.palmX - WHITE_W * 1.92 * handScale,
        pose.palmY + 26 * handScale,
        first.leftBaseX,
        first.leftBaseY,
      );
    } else {
      ctx.bezierCurveTo(
        wristLeftX - WHITE_W * 0.1 * handScale,
        pose.wristY - 24 * handScale,
        pose.palmX - WHITE_W * 1.98 * handScale,
        pose.palmY + 14 * handScale,
        first.leftBaseX,
        first.leftBaseY,
      );
    }

    for (let i = 0; i < geoms.length; i += 1) {
      const g = geoms[i] as FingerSegmentGeom;
      if (g.finger === 1) {
        // 拇指 C 型内扣：近端微外展，远端向食指微内扣约 15°
        const inward = hand === 'R' ? 1 : -1;
        ctx.quadraticCurveTo(
          g.leftPipX - inward * 3 * handScale,
          g.leftPipY,
          g.leftTipX,
          g.leftTipY,
        );
        ctx.quadraticCurveTo(g.capX, g.capY, g.rightTipX, g.rightTipY);
        ctx.quadraticCurveTo(
          g.rightPipX + inward * 2 * handScale,
          g.rightPipY,
          g.rightBaseX,
          g.rightBaseY,
        );
      } else {
        // 四指带 PIP 关节微隆起的真实轮廓
        ctx.quadraticCurveTo(
          (g.leftBaseX + g.leftPipX) / 2,
          (g.leftBaseY + g.leftPipY) / 2,
          g.leftPipX,
          g.leftPipY,
        );
        ctx.quadraticCurveTo(
          (g.leftPipX + g.leftTipX) / 2,
          (g.leftPipY + g.leftTipY) / 2,
          g.leftTipX,
          g.leftTipY,
        );
        ctx.quadraticCurveTo(g.capX, g.capY, g.rightTipX, g.rightTipY);
        ctx.quadraticCurveTo(
          (g.rightPipX + g.rightTipX) / 2,
          (g.rightPipY + g.rightTipY) / 2,
          g.rightPipX,
          g.rightPipY,
        );
        ctx.quadraticCurveTo(
          (g.rightBaseX + g.rightPipX) / 2,
          (g.rightBaseY + g.rightPipY) / 2,
          g.rightBaseX,
          g.rightBaseY,
        );
      }

      if (i < geoms.length - 1) {
        const next = geoms[i + 1] as FingerSegmentGeom;
        const isPurlicue =
          (g.finger === 1 && next.finger === 2) || (g.finger === 2 && next.finger === 1);
        const isPinkyWeb =
          (g.finger === 4 && next.finger === 5) || (g.finger === 5 && next.finger === 4);
        const webMidX = (g.rightBaseX + next.leftBaseX) / 2;
        const webDipY = isPurlicue
          ? Math.max(g.rightBaseY, next.leftBaseY) + 16 * handScale
          : isPinkyWeb
            ? Math.max(g.rightBaseY, next.leftBaseY) + 7 * handScale
            : Math.max(g.rightBaseY, next.leftBaseY) + 3 * handScale;
        ctx.quadraticCurveTo(webMidX, webDipY, next.leftBaseX, next.leftBaseY);
      }
    }

    // 右侧掌缘
    if (hand === 'L') {
      ctx.bezierCurveTo(
        pose.palmX + WHITE_W * 1.92 * handScale,
        pose.palmY + 26 * handScale,
        wristRightX + WHITE_W * 0.16 * handScale,
        pose.wristY - 22 * handScale,
        wristRightX,
        pose.wristY,
      );
    } else {
      ctx.bezierCurveTo(
        pose.palmX + WHITE_W * 1.98 * handScale,
        pose.palmY + 14 * handScale,
        wristRightX + WHITE_W * 0.1 * handScale,
        pose.wristY - 24 * handScale,
        wristRightX,
        pose.wristY,
      );
    }

    ctx.quadraticCurveTo(
      (armRightX + wristRightX) / 2,
      (armBottomY + pose.wristY) / 2,
      armRightX,
      armBottomY,
    );
    ctx.closePath();
  };

  const anyPressed = geoms.some((g) => pose.tips[g.finger].pressed);

  ctx.save();

  // 1. 填充与外轮廓（依材质分支；避免使用高开销的 shadowBlur 高斯模糊，改用 GPU 零开销双描边/平移投影）
  if (handStyle === 'skin') {
    ctx.globalAlpha = handOpacity;
    ctx.save();
    ctx.translate(0, anyPressed ? 2 : 7);
    traceSilhouette();
    ctx.fillStyle = 'rgba(4, 6, 12, 0.24)';
    ctx.fill();
    ctx.restore();

    traceSilhouette();
    const skinGrad = ctx.createLinearGradient(
      pose.palmX - WHITE_W * 1.4,
      pose.palmY - 120,
      pose.palmX + WHITE_W * 1.6,
      armBottomY,
    );
    skinGrad.addColorStop(0, '#f7dac9');
    skinGrad.addColorStop(0.48, '#e8bc9f');
    skinGrad.addColorStop(0.88, '#ce987d');
    skinGrad.addColorStop(1, '#b67f66');
    ctx.fillStyle = skinGrad;
    ctx.fill();

    ctx.strokeStyle = 'rgba(132, 78, 58, 0.58)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
  } else if (handStyle === 'holo') {
    traceSilhouette();
    const holoGrad = ctx.createLinearGradient(
      pose.palmX,
      pose.palmY - 140,
      pose.palmX,
      armBottomY,
    );
    const topAlpha = Math.min(0.62, handOpacity * 0.58);
    const botAlpha = Math.min(0.72, handOpacity * 0.72);
    holoGrad.addColorStop(0, `rgba(${rimRgb}, ${topAlpha.toFixed(2)})`);
    holoGrad.addColorStop(0.55, `rgba(${bodyRgb}, ${(topAlpha * 0.78).toFixed(2)})`);
    holoGrad.addColorStop(1, `rgba(15, 28, 46, ${botAlpha.toFixed(2)})`);
    ctx.fillStyle = holoGrad;
    ctx.fill();

    // Fresnel 双层零高斯光晕轮廓边（零主线程模糊阻塞）
    ctx.strokeStyle = `rgba(${rimRgb}, 0.20)`;
    ctx.lineWidth = anyPressed ? 3.8 : 5.6;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${rimRgb}, ${Math.min(0.95, handOpacity + 0.42).toFixed(2)})`;
    ctx.lineWidth = 1.7;
    ctx.stroke();
  } else {
    traceSilhouette();
    // 极简线框 wire：超低底色 + 锐利轮廓线
    ctx.fillStyle = `rgba(${bodyRgb}, ${(handOpacity * 0.16).toFixed(2)})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(${rimRgb}, ${Math.min(0.95, handOpacity + 0.46).toFixed(2)})`;
    ctx.lineWidth = 1.65;
    ctx.stroke();
  }

  // 2. 手部内部肌理 / 骨骼 / 袖口标识
  ctx.save();
  traceSilhouette();
  ctx.clip();

  if (handStyle === 'wire') {
    // 极简骨骼连线 Wrist → MCP → PIP → Tip
    ctx.strokeStyle = `rgba(${rimRgb}, 0.42)`;
    ctx.lineWidth = 1.2;
    for (const g of geoms) {
      ctx.beginPath();
      ctx.moveTo(pose.wristX, pose.wristY);
      ctx.lineTo(g.mcpX, g.mcpY);
      ctx.lineTo(g.pipX, g.pipY);
      ctx.lineTo(g.tipX, g.tipY);
      ctx.stroke();

      for (const [jx, jy] of [
        [g.mcpX, g.mcpY],
        [g.pipX, g.pipY],
      ] as const) {
        ctx.fillStyle = `rgba(${rimRgb}, 0.55)`;
        ctx.beginPath();
        ctx.arc(jx, jy, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // holo 与 skin 模式下的手背肌腱微光
    for (const g of geoms) {
      if (g.finger === 1) continue;
      ctx.strokeStyle =
        handStyle === 'holo'
          ? `rgba(${rimRgb}, 0.24)`
          : 'rgba(255, 244, 236, 0.24)';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pose.wristX + (g.mcpX - pose.palmX) * 0.35, pose.wristY - 4);
      ctx.lineTo(g.mcpX, g.mcpY + 2);
      ctx.stroke();
    }
  }

  // 腕部袖口标识线与文字（左/右）
  const cuffY = pose.wristY + 12 * handScale;
  ctx.fillStyle =
    handStyle === 'skin'
      ? hand === 'L'
        ? '#1e3a5f'
        : '#134e4a'
      : hand === 'L'
        ? 'rgba(14, 165, 233, 0.22)'
        : 'rgba(20, 184, 166, 0.22)';
  ctx.fillRect(pose.wristX - WHITE_W * 2.4, cuffY, WHITE_W * 4.8, armBottomY);

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(pose.wristX - WHITE_W * 2.0, cuffY);
  ctx.quadraticCurveTo(pose.wristX, cuffY + 5, pose.wristX + WHITE_W * 2.0, cuffY);
  ctx.stroke();

  ctx.fillStyle = 'rgba(232, 236, 246, 0.92)';
  ctx.font = '700 12px Outfit, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(handBadge, pose.wristX, Math.min(STAGE_H - 14, cuffY + 18));

  ctx.restore(); // 结束手部内部 clip

  // 3. 逐指细节：激活聚光、指节折纹、写实/全息指甲、1–5 指号与动作提示
  for (const g of geoms) {
    const tp = pose.tips[g.finger];
    const angle = Math.atan2(g.tipY - g.mcpY, g.tipX - g.mcpX) + Math.PI / 2;

    if (tp.active) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(g.leftBaseX, g.leftBaseY);
      ctx.lineTo(g.leftPipX, g.leftPipY);
      ctx.lineTo(g.leftTipX, g.leftTipY);
      ctx.quadraticCurveTo(g.capX, g.capY, g.rightTipX, g.rightTipY);
      ctx.lineTo(g.rightPipX, g.rightPipY);
      ctx.lineTo(g.rightBaseX, g.rightBaseY);
      ctx.closePath();
      ctx.fillStyle = tp.matched
        ? 'rgba(52, 211, 153, 0.36)'
        : `rgba(${bodyRgb}, ${handStyle === 'wire' ? 0.28 : 0.42})`;
      ctx.fill();
      ctx.strokeStyle = tp.matched ? '#34d399' : '#ffffff';
      ctx.lineWidth = 1.65;
      ctx.stroke();
      ctx.restore();
    }

    // 指节折纹
    if (handStyle !== 'wire') {
      for (const ratio of [0.44, 0.7]) {
        const cx = g.mcpX + (g.tipX - g.mcpX) * ratio;
        const cy = g.mcpY + (g.tipY - g.mcpY) * ratio;
        const halfSpan = (g.baseR + (g.tipR - g.baseR) * ratio) * 0.54;
        const nx = g.uy;
        const ny = -g.ux;
        ctx.strokeStyle =
          handStyle === 'holo' ? `rgba(${rimRgb}, 0.38)` : 'rgba(130, 74, 54, 0.36)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx + nx * halfSpan, cy + ny * halfSpan);
        ctx.quadraticCurveTo(
          cx + g.ux * 2.5,
          cy + g.uy * 2.5,
          cx - nx * halfSpan,
          cy - ny * halfSpan,
        );
        ctx.stroke();
      }
    }

    // 指甲轮廓（skin 填粉白甲床，holo/wire 用透视线框指甲）
    const isThumb = g.finger === 1;
    const nailDist = g.len - g.tipR * 0.25;
    const nailCenterX =
      g.mcpX + g.ux * nailDist + (isThumb ? (hand === 'R' ? 2.4 : -2.4) * handScale : 0);
    const nailCenterY = g.mcpY + g.uy * nailDist;
    const nailRx = (isThumb ? g.tipR * 0.44 : g.tipR * 0.58);
    const nailRy = g.tipR * 0.72;
    const nailAngle = angle + (isThumb ? (hand === 'R' ? 0.35 : -0.35) : 0);

    ctx.save();
    ctx.translate(nailCenterX, nailCenterY);
    ctx.rotate(nailAngle);

    if (handStyle === 'skin') {
      const nailGrad = ctx.createLinearGradient(0, -nailRy, 0, nailRy);
      nailGrad.addColorStop(0, '#fcf4f0');
      nailGrad.addColorStop(0.26, '#f6d4cc');
      nailGrad.addColorStop(0.85, '#eab9ae');
      nailGrad.addColorStop(1, '#f4dbd4');
      ctx.fillStyle = nailGrad;
      ctx.strokeStyle = 'rgba(145, 86, 68, 0.42)';
    } else {
      ctx.fillStyle = `rgba(${rimRgb}, 0.16)`;
      ctx.strokeStyle = `rgba(${rimRgb}, 0.65)`;
    }
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(0, 0, nailRx, nailRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 1–5 指号圆章
    const badgeRatio = isThumb ? 0.34 : 0.27;
    const bx = g.mcpX + (g.tipX - g.mcpX) * badgeRatio;
    const by = g.mcpY + (g.tipY - g.mcpY) * badgeRatio;
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by, 9.5, 0, Math.PI * 2);
    if (tp.active) {
      ctx.fillStyle = tp.matched ? '#10b981' : hand === 'L' ? '#0ea5e9' : '#14b8a6';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
    } else {
      ctx.fillStyle = 'rgba(11, 16, 26, 0.82)';
      ctx.strokeStyle = `rgba(${rimRgb}, 0.55)`;
      ctx.lineWidth = 1;
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 11px Outfit, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(g.finger), bx, by + 0.5);
    ctx.restore();

    // 激活指尖触键脉冲环 & L1 动作符号
    if (tp.active) {
      const ringRadius = tp.pressed
        ? g.tipR * 1.15
        : g.tipR * (1.05 + (reduceMotion ? 0 : 0.2 * (0.5 + 0.5 * Math.sin(nowMs / 170))));
      ctx.save();
      ctx.strokeStyle = tp.matched ? '#34d399' : accentHex;
      ctx.lineWidth = tp.pressed || isDemoPlaying ? 2.4 : 1.8;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(g.tipX, g.tipY, ringRadius, 0, Math.PI * 2);
      ctx.stroke();

      const gesture = gestureMap.get(g.finger);
      if (showDetails && gesture !== undefined && gesture !== 'home') {
        ctx.fillStyle = accentHex;
        ctx.font = '800 14px Outfit, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(gestureSymbol(gesture), g.tipX, g.tipY - g.tipR - 6);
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
    const ny = nextSlot.isBlack ? KEY_TOP + 88 : WHITE_CONTACT_Y[nextNote.finger];
    const color = nextNote.hand === 'L' ? '#38bdf8' : '#2dd4bf';

    const prevNote = currentStep?.notes.find((n) => n.hand === nextNote.hand);
    if (prevNote !== undefined) {
      const prevSlot = layout.byMidi.get(prevNote.midi);
      if (prevSlot !== undefined && prevSlot.midi !== nextSlot.midi) {
        const px = prevSlot.centerX;
        const py = prevSlot.isBlack ? KEY_TOP + 88 : WHITE_CONTACT_Y[prevNote.finger];
        const midX = (px + nx) / 2;
        const ctrlY = Math.min(py, ny) - 26;

        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 1.6;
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
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(nx, ny, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const badge = `→${nextNote.hand === 'L' ? leftShort : rightShort}${nextNote.finger}`;
    ctx.fillStyle = 'rgba(11, 16, 26, 0.85)';
    drawRoundedRect(ctx, nx - 16, ny - 26, 32, 14, 5);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '700 9px Outfit, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, nx, ny - 19);
    ctx.restore();
  }
}

export const HandFingeringDiagram = memo(function HandFingeringDiagram({
  anchors,
  keyRange,
  handsMode,
  activeStep,
  phraseSteps,
  activeStepIndex,
  isDemoPlaying = false,
  matchedMidis = [],
  flashKey = null,
  tier,
  reviewMode = false,
  onPressKey,
  handStyle = Progress.DEFAULT_SETTINGS.handStyle,
  handOpacity = Progress.DEFAULT_SETTINGS.handOpacity,
  handScale = Progress.DEFAULT_SETTINGS.handScale,
  fingerSpread = Progress.DEFAULT_SETTINGS.fingerSpread,
  stageZoom = Progress.DEFAULT_SETTINGS.stageZoom,
  blindNextPreview = Progress.DEFAULT_SETTINGS.blindNextPreview,
  revealTarget = true,
}: HandFingeringDiagramProps): JSX.Element | null {
  const t = useT();

  const showKeyboard = tier === 'guided' || tier === 'anchor' || reviewMode;
  const showTargetGuide = isDemoPlaying || reviewMode || tier !== 'anchor' || revealTarget;
  const showDetails = (tier === 'guided' || tier === 'anchor' || reviewMode) && showTargetGuide;

  const layout = useMemo(
    () => buildKeyboardLayout(keyRange, handsMode, phraseSteps),
    [handsMode, keyRange, phraseSteps],
  );

  const activeNotes = activeStep?.notes ?? [];
  const lhTarget = activeNotes.find((n) => n.hand === 'L');
  const rhTarget = activeNotes.find((n) => n.hand === 'R');

  // L1+ 首音模式在后续音隐藏答案引导时，不让手型僵死，而是实时镜像跟随用户刚弹过的琴键
  const prevStep =
    !showTargetGuide &&
    phraseSteps !== undefined &&
    activeStepIndex !== null &&
    activeStepIndex !== undefined &&
    activeStepIndex > 0
      ? phraseSteps[activeStepIndex - 1]
      : undefined;
  const mirrorHandForFlash = (hand: Hand): FingerNoteTarget | undefined => {
    const prevNote = prevStep?.notes.find((n) => n.hand === hand);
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
        const baseMidi = prevNote?.midi ?? anchors.find((a) => a.hand === hand)?.rootMidi ?? flashKey.midi;
        const baseFinger = prevNote?.finger ?? (hand === 'R' ? 3 : 3);
        const rawDelta = Math.round((flashKey.midi - baseMidi) / 2);
        const signed = hand === 'R' ? baseFinger + rawDelta : baseFinger - rawDelta;
        const finger = Math.max(1, Math.min(5, signed)) as Finger;
        return { midi: flashKey.midi, hand, finger, gesture: 'home' };
      }
    }
    return prevNote;
  };

  const effectiveLhTarget = showTargetGuide ? lhTarget : mirrorHandForFlash('L');
  const effectiveRhTarget = showTargetGuide ? rhTarget : mirrorHandForFlash('R');
  const mirrorOnly = !showTargetGuide;
  const showLeft = handsMode === 'lh' || handsMode === 'both' || lhTarget !== undefined;
  const showRight = handsMode === 'rh' || handsMode === 'both' || rhTarget !== undefined;

  const lhNeighbor = useMemo(
    () => (showTargetGuide ? findNeighborTarget('L', phraseSteps, activeStepIndex) : undefined),
    [activeStepIndex, phraseSteps, showTargetGuide],
  );
  const rhNeighbor = useMemo(
    () => (showTargetGuide ? findNeighborTarget('R', phraseSteps, activeStepIndex) : undefined),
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

  const targetLeft = useMemo(
    () =>
      computeHandPose(
        'L',
        showLeft,
        effectiveLhTarget,
        lhNeighbor,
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
      ),
    [
      anchors,
      effectiveLhTarget,
      fingerSpread,
      flashKey,
      handScale,
      handsMode,
      isDemoPlaying,
      layout,
      lhNeighbor,
      matchedMidis,
      mirrorOnly,
      showKeyboard,
      showLeft,
    ],
  );

  const targetRight = useMemo(
    () =>
      computeHandPose(
        'R',
        showRight,
        effectiveRhTarget,
        rhNeighbor,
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
      ),
    [
      anchors,
      effectiveRhTarget,
      fingerSpread,
      flashKey,
      handScale,
      handsMode,
      isDemoPlaying,
      layout,
      matchedMidis,
      mirrorOnly,
      rhNeighbor,
      showKeyboard,
      showRight,
    ],
  );

  const keyStates = useMemo(() => {
    const map = new Map<number, 'demo' | 'good' | 'bad'>();
    for (const m of matchedMidis) {
      map.set(m, 'good');
    }
    if (isDemoPlaying && activeStep !== null) {
      for (const n of activeStep.notes) {
        map.set(n.midi, 'demo');
      }
    } else if (!reviewMode && activeStep !== null && showKeyboard && showTargetGuide) {
      for (const n of activeStep.notes) {
        if (!map.has(n.midi)) map.set(n.midi, 'demo');
      }
    }
    if (flashKey !== null && flashKey !== undefined) {
      map.set(flashKey.midi, flashKey.ok ? 'good' : 'bad');
    }
    return map;
  }, [activeStep, flashKey, isDemoPlaying, matchedMidis, reviewMode, showKeyboard, showTargetGuide]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const kbCacheRef = useRef<CachedKeyboardLayer | null>(null);
  const currentPoseRef = useRef<{ L: HandPose; R: HandPose }>({
    L: targetLeft,
    R: targetRight,
  });
  const targetPoseRef = useRef<{ L: HandPose; R: HandPose }>({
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
    layout,
    showKeyboard,
    showDetails,
    isDemoPlaying,
    keyStates,
    activeStep,
    nextStep,
    matchedMidis,
    reviewMode,
    handStyle,
    handOpacity,
    handScale,
    stageZoom,
    handsMode,
    lhGesture: lhTarget?.gesture,
    rhGesture: rhTarget?.gesture,
    lhFinger: lhTarget?.finger,
    rhFinger: rhTarget?.finger,
    leftLabel: t('blindplay.handLeftShort'),
    rightLabel: t('blindplay.handRightShort'),
  });
  drawParamsRef.current = {
    layout,
    showKeyboard,
    showDetails,
    isDemoPlaying,
    keyStates,
    activeStep,
    nextStep,
    matchedMidis,
    reviewMode,
    handStyle,
    handOpacity,
    handScale,
    stageZoom,
    handsMode,
    lhGesture: lhTarget?.gesture,
    rhGesture: rhTarget?.gesture,
    lhFinger: lhTarget?.finger,
    rhFinger: rhTarget?.finger,
    leftLabel: t('blindplay.handLeftShort'),
    rightLabel: t('blindplay.handRightShort'),
  };

  const activeLoopDeps = tier !== 'blind' || reviewMode;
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

      const targets = targetPoseRef.current;
      const params = drawParamsRef.current;
      const fullW = params.layout.svgWidth;

      // 镜头追焦目标
      const targetCamW =
        params.stageZoom === 'focus' && params.showKeyboard
          ? Math.min(fullW, (params.handsMode === 'both' ? 14 : 8.5) * WHITE_W)
          : fullW;
      let focusCenterX = fullW / 2;
      if (params.showDetails && params.activeStep !== null && params.activeStep.notes.length > 0) {
        const xs = params.activeStep.notes
          .map((n) => params.layout.byMidi.get(n.midi)?.centerX)
          .filter((v): v is number => v !== undefined);
        if (xs.length > 0) {
          focusCenterX = xs.reduce((a, b) => a + b, 0) / xs.length;
        }
      } else {
        const visXs: number[] = [];
        if (targets.L.visible) visXs.push(targets.L.palmX);
        if (targets.R.visible) visXs.push(targets.R.palmX);
        if (visXs.length > 0) {
          focusCenterX = visXs.reduce((a, b) => a + b, 0) / visXs.length;
        }
      }
      const targetCamX = Math.max(0, Math.min(fullW - targetCamW, focusCenterX - targetCamW / 2));

      if (reduceMotion) {
        currentPoseRef.current = targets;
        const scale = fullW / targetCamW;
        const camY = scale > 1 ? Math.max(0, Math.min(STAGE_H - STAGE_H / scale, 12)) : 0;
        cameraRef.current = { camX: targetCamX, camY, camW: targetCamW, scale };
      } else {
        const alpha = 1 - Math.pow(0.001, dt / 170);
        const nextL = interpolateHandPose(currentPoseRef.current.L, targets.L, alpha);
        const nextR = interpolateHandPose(currentPoseRef.current.R, targets.R, alpha);
        currentPoseRef.current =
          Math.max(nextL.maxDelta, nextR.maxDelta) > 0.2
            ? { L: nextL.pose, R: nextR.pose }
            : targets;

        const camAlpha = 1 - Math.pow(0.001, dt / 190);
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

          const effectiveKeys = new Map(params.keyStates);
          const fl = flashSeqAtRef.current;
          if (fl !== null && now > fl.expiresAt) {
            if (params.matchedMidis.includes(fl.midi)) {
              effectiveKeys.set(fl.midi, 'good');
            } else if (
              (params.isDemoPlaying || (!params.reviewMode && params.showKeyboard)) &&
              params.activeStep?.notes.some((n) => n.midi === fl.midi) === true
            ) {
              effectiveKeys.set(fl.midi, 'demo');
            } else {
              effectiveKeys.delete(fl.midi);
            }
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
          } else {
            drawFrostedPadCanvas(ctx, fullW);
          }

          if (params.showDetails && params.showKeyboard) {
            drawNextPreviewOverlay(
              ctx,
              params.layout,
              params.activeStep,
              params.nextStep,
              params.leftLabel,
              params.rightLabel,
            );
          }

          // 游戏触键波纹（命中瞬间向外扩散发光圈，半径与亮度和真琴击键力度联动）
          if (fl !== null && fl.ok && now <= fl.expiresAt && params.showKeyboard) {
            const slot = params.layout.byMidi.get(fl.midi);
            if (slot !== undefined) {
              const progress = Math.max(0, Math.min(1, 1 - (fl.expiresAt - now) / 280));
              const velNorm = Math.max(0.25, Math.min(1, fl.velocity / 115));
              const ry = slot.isBlack ? KEY_TOP + 88 : KEY_TOP + 144;
              ctx.save();
              ctx.strokeStyle = '#34d399';
              ctx.globalAlpha = (1 - progress) * (0.45 + velNorm * 0.5);
              ctx.lineWidth = 1.6 + velNorm * 1.6;
              ctx.beginPath();
              ctx.arc(slot.centerX, ry, 8 + progress * (16 + velNorm * 16), 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }
          }

          const lhGestures = new Map<Finger, FingerGesture>();
          if (params.lhFinger !== undefined && params.lhGesture !== undefined) {
            lhGestures.set(params.lhFinger, params.lhGesture);
          }
          const rhGestures = new Map<Finger, FingerGesture>();
          if (params.rhFinger !== undefined && params.rhGesture !== undefined) {
            rhGestures.set(params.rhFinger, params.rhGesture);
          }

          drawRealisticHand(
            ctx,
            'L',
            currentPoseRef.current.L,
            now,
            reduceMotion,
            params.showDetails,
            params.isDemoPlaying,
            params.leftLabel,
            lhGestures,
            params.handStyle,
            params.handOpacity,
            params.handScale,
          );
          drawRealisticHand(
            ctx,
            'R',
            currentPoseRef.current.R,
            now,
            reduceMotion,
            params.showDetails,
            params.isDemoPlaying,
            params.rightLabel,
            rhGestures,
            params.handStyle,
            params.handOpacity,
            params.handScale,
          );
        }
      }

      const hasWaiting =
        FINGERS.some((f) => currentPoseRef.current.L.tips[f].waiting) ||
        FINGERS.some((f) => currentPoseRef.current.R.tips[f].waiting);
      const tipsStillMoving = (a: HandPose, b: HandPose): boolean =>
        FINGERS.some(
          (f) => Math.abs(a.tips[f].x - b.tips[f].x) > 0.25 || Math.abs(a.tips[f].y - b.tips[f].y) > 0.25,
        );
      const stillMoving =
        Math.abs(currentPoseRef.current.L.palmX - targets.L.palmX) > 0.25 ||
        Math.abs(currentPoseRef.current.R.palmX - targets.R.palmX) > 0.25 ||
        Math.abs(currentPoseRef.current.L.palmY - targets.L.palmY) > 0.25 ||
        Math.abs(currentPoseRef.current.R.palmY - targets.R.palmY) > 0.25 ||
        Math.abs(currentPoseRef.current.L.wristX - targets.L.wristX) > 0.25 ||
        Math.abs(currentPoseRef.current.R.wristX - targets.R.wristX) > 0.25 ||
        tipsStillMoving(currentPoseRef.current.L, targets.L) ||
        tipsStillMoving(currentPoseRef.current.R, targets.R) ||
        Math.abs(cameraRef.current.camX - targetCamX) > 0.3 ||
        Math.abs(cameraRef.current.camW - targetCamW) > 0.3;
      const flActive =
        flashSeqAtRef.current !== null && now <= flashSeqAtRef.current.expiresAt;

      if (!reduceMotion && (hasWaiting || stillMoving || flActive)) {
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

  // 当目标姿态、闪键、材质或镜头参数变化时，仅在 RAF 处于休眠态时唤醒下一帧，绝不中途取消正在排队的 VSync 帧
  useEffect(() => {
    kickRafRef.current?.();
  }, [
    blindNextPreview,
    fingerSpread,
    flashKey,
    handOpacity,
    handScale,
    handStyle,
    hoverTick,
    isDemoPlaying,
    keyStates,
    layout,
    matchedMidis,
    reviewMode,
    showDetails,
    showKeyboard,
    stageZoom,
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

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!showKeyboard || onPressKey === undefined) return;
    const midi = hitTestCanvasMidi(event.clientX, event.clientY);
    if (midi !== null) {
      event.preventDefault();
      onPressKey(midi);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!showKeyboard || onPressKey === undefined) return;
    const midi = hitTestCanvasMidi(event.clientX, event.clientY);
    if (midi !== hoverMidiRef.current) {
      hoverMidiRef.current = midi;
      setHoverTick((v) => v + 1);
    }
  };

  const handlePointerLeave = (): void => {
    if (hoverMidiRef.current !== null) {
      hoverMidiRef.current = null;
      setHoverTick((v) => v + 1);
    }
  };

  if (tier === 'blind' && !reviewMode) {
    return null;
  }

  return (
    <div className="blind-stage-card">
      {showDetails && activeNotes.length > 0 ? (
        <div className="blind-stage-head">
          <div className="blind-gesture-legend">
            {activeNotes.map((note, idx) => (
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
          maxWidth: `min(100%, calc(clamp(210px, 41vh, 305px) * ${layout.svgWidth} / ${STAGE_H}))`,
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
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        />
      </div>
    </div>
  );
});
