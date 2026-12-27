/**
 * BlindRhythmRibbon — 盲弹页固定高度 82px（Zero CLS）的 60fps 节奏与音符时值时间轴。
 *
 * 设计要点：
 *   - 横条长度正比于真实持续时长 `durMs`，横条间距正比于真实停顿/休止间隔；
 *   - 示范播放时按硬件音频时钟平滑扫过，用户跟弹时准星线停在 30% 位置等待并平滑推进；
 *   - 按住 MIDI/键盘琴键时实时从左向右“注满”当前长音条，直观训练音符保持时值；
 *   - 严格遵守盲弹梯度：答题期绝不显示音名；L1 引导单手显示温和相对高低轮廓，
 *     L1+ / L2 / L3 自动拉平为纯节奏横轨，不泄露音高方向。
 */

import { useEffect, useMemo, useRef, type JSX } from 'react';
import type {
  BlindErrorMode,
  BlindGuidanceTier,
  BlindStep,
  BlindStreamState,
} from '@yuegan/core';
import { useT } from '../../i18n';
import type { BlindStepTiming } from '../../questions/types';

export interface BlindRhythmTimelineItem {
  readonly localIndex: number;
  readonly globalIndex: number;
  readonly startSec: number;
  readonly durSec: number;
  readonly restAfterSec: number;
  readonly hasL: boolean;
  readonly hasR: boolean;
  readonly lCount: number;
  readonly rCount: number;
  readonly totalNotes: number;
  readonly topMidi: number;
}

export interface BlindRhythmTimelineData {
  readonly items: readonly BlindRhythmTimelineItem[];
  readonly baseOffsetMs: number;
  readonly totalSec: number;
  readonly quarterBeatSec: number;
  readonly minMidi: number;
  readonly maxMidi: number;
}

export interface BlindDurationLabelSpec {
  readonly key:
    | 'blindplay.ribbon.beatQuarter'
    | 'blindplay.ribbon.beatHalf'
    | 'blindplay.ribbon.beatThreeQuarter'
    | 'blindplay.ribbon.beatOne'
    | 'blindplay.ribbon.beatCount';
  readonly n?: string;
}

export function formatQuarterBeatDuration(
  durSec: number,
  quarterBeatSec: number,
): BlindDurationLabelSpec {
  const safeQuarter = Math.max(0.16, quarterBeatSec);
  const rawBeats = Math.max(0.125, durSec / safeQuarter);
  const snapped = Math.max(0.25, Math.round(rawBeats * 4) / 4);

  if (snapped <= 0.25) return { key: 'blindplay.ribbon.beatQuarter' };
  if (snapped <= 0.5) return { key: 'blindplay.ribbon.beatHalf' };
  if (snapped <= 0.75) return { key: 'blindplay.ribbon.beatThreeQuarter' };
  if (Math.abs(snapped - 1) < 0.01) return { key: 'blindplay.ribbon.beatOne' };

  const roundedHalf = Math.round(snapped * 2) / 2;
  const formatted = Number.isInteger(roundedHalf)
    ? String(roundedHalf)
    : roundedHalf.toFixed(1);
  return { key: 'blindplay.ribbon.beatCount', n: formatted };
}

export function formatRestBeatsValue(
  restSec: number,
  quarterBeatSec: number,
): string | null {
  const safeQuarter = Math.max(0.16, quarterBeatSec);
  const beats = restSec / safeQuarter;
  if (beats < 0.75) return null;
  const snapped = Math.round(beats * 2) / 2;
  if (snapped < 0.5) return null;
  return Number.isInteger(snapped) ? String(snapped) : snapped.toFixed(1);
}

export function buildBlindRhythmTimeline(
  steps: readonly BlindStep[],
  stepTimingsMs: readonly BlindStepTiming[],
  visibleStartStep: number,
  beatSec: number,
): BlindRhythmTimelineData {
  const quarterBeatSec = Math.max(0.16, beatSec * 2);
  const baseOffsetMs = stepTimingsMs[0]?.startMs ?? 0;

  if (steps.length === 0) {
    return {
      items: [],
      baseOffsetMs,
      totalSec: quarterBeatSec * 4,
      quarterBeatSec,
      minMidi: 60,
      maxMidi: 72,
    };
  }

  let loMidi = Infinity;
  let hiMidi = -Infinity;
  const rawStarts: number[] = [];
  const rawDurs: number[] = [];
  let runningSec = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    const timing = stepTimingsMs[i];
    const startSec =
      timing !== undefined && Number.isFinite(timing.startMs)
        ? Math.max(0, (timing.startMs - baseOffsetMs) / 1000)
        : runningSec;
    const fallbackDurSec = Math.max(0.08, (step.durBeats ?? 1) * beatSec);
    const durSec =
      timing !== undefined && Number.isFinite(timing.durMs)
        ? Math.max(0.07, timing.durMs / 1000)
        : fallbackDurSec;
    rawStarts.push(startSec);
    rawDurs.push(durSec);
    runningSec = Math.max(runningSec, startSec + durSec);
  }

  const items: BlindRhythmTimelineItem[] = [];
  let totalSec = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    const startSec = rawStarts[i]!;
    const hasNext = i + 1 < rawStarts.length;
    const ioiSec = hasNext
      ? Math.max(0.06, rawStarts[i + 1]! - startSec)
      : Math.max(0.12, (step.durBeats ?? 2) * beatSec);
    // 统一以 IOI 封顶有效时长，确保视觉条宽、⏱ 拍值、示范扫屏速度与按住注满进度 1:1 同步
    const durSec = Math.max(0.06, Math.min(rawDurs[i]!, ioiSec));
    const restAfterSec = hasNext ? Math.max(0, rawStarts[i + 1]! - (startSec + durSec)) : 0;

    let lCount = 0;
    let rCount = 0;
    let topMidi = 60;
    let hasTop = false;
    for (const n of step.notes) {
      if (n.hand === 'L') lCount += 1;
      else rCount += 1;
      if (!hasTop || n.midi > topMidi) {
        topMidi = n.midi;
        hasTop = true;
      }
      if (n.midi < loMidi) loMidi = n.midi;
      if (n.midi > hiMidi) hiMidi = n.midi;
    }

    if (startSec + durSec > totalSec) {
      totalSec = startSec + durSec;
    }

    items.push({
      localIndex: i,
      globalIndex: visibleStartStep + i,
      startSec,
      durSec,
      restAfterSec,
      hasL: lCount > 0,
      hasR: rCount > 0,
      lCount,
      rCount,
      totalNotes: step.notes.length,
      topMidi,
    });
  }

  if (!Number.isFinite(loMidi) || !Number.isFinite(hiMidi)) {
    loMidi = 60;
    hiMidi = 72;
  }

  return {
    items,
    baseOffsetMs,
    totalSec: Math.max(quarterBeatSec * 2, totalSec),
    quarterBeatSec,
    minMidi: loMidi,
    maxMidi: Math.max(loMidi + 5, hiMidi),
  };
}

export interface BlindRhythmRibbonProps {
  readonly steps: readonly BlindStep[];
  readonly stepTimingsMs: readonly BlindStepTiming[];
  readonly visibleStartStep: number;
  readonly beatSec: number;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly tier: BlindGuidanceTier;
  readonly errorMode: BlindErrorMode;
  readonly stream: BlindStreamState | null;
  readonly isDemoPlaying: boolean;
  readonly demoStepIdx: number | null;
  readonly getDemoSongRelMs: () => number | null;
  readonly liveStats: {
    readonly done: number;
    readonly total: number;
    readonly mistakes: number;
    readonly speed: number | null;
  } | null;
  readonly combo: number;
  readonly missHintText: string | null;
  readonly shakeSeq: number;
}

const RIBBON_HEIGHT = 82;
const PLAYHEAD_RATIO = 0.3;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
}

export function BlindRhythmRibbon({
  steps,
  stepTimingsMs,
  visibleStartStep,
  beatSec,
  hands,
  tier,
  errorMode,
  stream,
  isDemoPlaying,
  demoStepIdx,
  getDemoSongRelMs,
  liveStats,
  combo,
  missHintText,
  shakeSeq,
}: BlindRhythmRibbonProps): JSX.Element {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const timeline = useMemo(
    () => buildBlindRhythmTimeline(steps, stepTimingsMs, visibleStartStep, beatSec),
    [beatSec, stepTimingsMs, steps, visibleStartStep],
  );

  // 动态缩放：保证任意 BPM 下 1 个四分拍约 56px 宽度，既看清长短又预判 2.5~3 小节
  const pxPerSec = useMemo(
    () => Math.max(68, Math.min(148, 56 / Math.max(0.25, timeline.quarterBeatSec))),
    [timeline.quarterBeatSec],
  );

  const cursorGlobal = stream?.cursor ?? visibleStartStep;
  const focusGlobal =
    isDemoPlaying && demoStepIdx !== null ? demoStepIdx : cursorGlobal;
  const focusLocalIdx = Math.max(
    0,
    Math.min(Math.max(0, timeline.items.length - 1), focusGlobal - visibleStartStep),
  );
  const focusedItem = timeline.items[focusLocalIdx] ?? null;

  const cameraRef = useRef<{ sec: number; phraseKey: string }>({
    sec: focusedItem?.startSec ?? 0,
    phraseKey: `${visibleStartStep}:${timeline.baseOffsetMs}:${steps.length}`,
  });
  const missFlashUntilRef = useRef<number>(0);
  const prevShakeRef = useRef<number>(shakeSeq);

  useEffect(() => {
    if (shakeSeq !== prevShakeRef.current) {
      prevShakeRef.current = shakeSeq;
      missFlashUntilRef.current =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 280;
    }
  }, [shakeSeq]);

  const showPitchContour = tier === 'guided' && hands !== 'both';
  const liveStateRef = useRef({
    timeline,
    pxPerSec,
    hands,
    tier,
    errorMode,
    stream,
    isDemoPlaying,
    focusGlobal,
    focusLocalIdx,
    getDemoSongRelMs,
    showPitchContour,
  });
  liveStateRef.current = {
    timeline,
    pxPerSec,
    hands,
    tier,
    errorMode,
    stream,
    isDemoPlaying,
    focusGlobal,
    focusLocalIdx,
    getDemoSongRelMs,
    showPitchContour,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;

    let width = Math.max(240, wrap.clientWidth || 640);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = (): boolean => {
      const nextWidth = Math.max(240, wrap.clientWidth || 640);
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextPxW = Math.round(nextWidth * nextDpr);
      const nextPxH = Math.round(RIBBON_HEIGHT * nextDpr);
      width = nextWidth;
      dpr = nextDpr;
      if (canvas.width !== nextPxW || canvas.height !== nextPxH) {
        canvas.width = nextPxW;
        canvas.height = nextPxH;
        return true;
      }
      return false;
    };
    resize();

    let rafId = 0;
    let lastPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let cancelled = false;

    const getContourY = (midi: number, minMidi: number, maxMidi: number): number => {
      const span = Math.max(1, maxMidi - minMidi);
      const norm = clamp01((midi - minMidi) / span);
      // 柔和映射到 y=30..58（条高 12px）
      return 54 - norm * 24;
    };

    const draw = (): boolean => {
      const st = liveStateRef.current;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastPerfMs) / 1000));
      lastPerfMs = nowMs;

      const phraseKey = `${st.timeline.items[0]?.globalIndex ?? 0}:${st.timeline.baseOffsetMs}:${st.timeline.items.length}`;
      const targetItem = st.timeline.items[st.focusLocalIdx];
      const targetSec = targetItem?.startSec ?? 0;

      if (cameraRef.current.phraseKey !== phraseKey) {
        cameraRef.current = { sec: targetSec, phraseKey };
      }

      let cameraSec = cameraRef.current.sec;
      let keepAnimating = false;

      if (st.isDemoPlaying) {
        const songRelMs = st.getDemoSongRelMs();
        if (songRelMs !== null && Number.isFinite(songRelMs)) {
          cameraSec = Math.max(0, (songRelMs - st.timeline.baseOffsetMs) / 1000);
        } else {
          cameraSec = targetSec;
        }
        cameraRef.current.sec = cameraSec;
        keepAnimating = true;
      } else {
        const diff = targetSec - cameraSec;
        if (Math.abs(diff) > 0.002) {
          cameraSec += diff * (1 - Math.exp(-dtSec * 15));
          cameraRef.current.sec = cameraSec;
          keepAnimating = true;
        } else {
          cameraSec = targetSec;
          cameraRef.current.sec = cameraSec;
        }
      }

      const activePresses = st.stream?.activePresses ?? [];
      if (activePresses.length > 0) {
        keepAnimating = true;
      }
      const missFlashActive = nowMs < missFlashUntilRef.current;
      if (missFlashActive) {
        keepAnimating = true;
      }

      const playheadX = width * PLAYHEAD_RATIO;
      const scale = st.pxPerSec;
      const viewLeftSec = cameraSec - playheadX / scale - 0.5;
      const viewRightSec = cameraSec + (width - playheadX) / scale + 0.5;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, RIBBON_HEIGHT);

      // Background
      ctx.fillStyle = 'rgba(14, 19, 32, 0.94)';
      ctx.fillRect(0, 0, width, RIBBON_HEIGHT);

      // Subtle lane strip & divider
      if (st.hands === 'both') {
        ctx.fillStyle = 'rgba(45, 212, 191, 0.035)';
        ctx.fillRect(0, 27, width, 18);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.035)';
        ctx.fillRect(0, 48, width, 18);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, 46.5);
        ctx.lineTo(width, 46.5);
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.035)';
        ctx.fillRect(0, 29, width, 36);
      }

      // Beat grid lines & bottom pulse dots
      const qBeat = st.timeline.quarterBeatSec;
      const firstBeatIdx = Math.max(0, Math.floor(viewLeftSec / qBeat));
      const lastBeatIdx = Math.ceil(viewRightSec / qBeat);
      for (let b = firstBeatIdx; b <= lastBeatIdx; b += 1) {
        const beatTime = b * qBeat;
        const bx = playheadX + (beatTime - cameraSec) * scale;
        const isDownbeat = b % 4 === 0;

        ctx.strokeStyle = isDownbeat
          ? 'rgba(226, 232, 240, 0.18)'
          : 'rgba(148, 163, 184, 0.07)';
        ctx.lineWidth = isDownbeat ? 1.2 : 1;
        ctx.beginPath();
        ctx.moveTo(bx, 25);
        ctx.lineTo(bx, 70);
        ctx.stroke();

        const nearHead = st.isDemoPlaying && Math.abs(beatTime - cameraSec) < 0.085;
        ctx.beginPath();
        ctx.arc(bx, 75.5, isDownbeat ? (nearHead ? 3.5 : 2.6) : nearHead ? 2.4 : 1.7, 0, Math.PI * 2);
        ctx.fillStyle = nearHead
          ? '#5eead4'
          : isDownbeat
            ? 'rgba(226, 232, 240, 0.65)'
            : 'rgba(148, 163, 184, 0.28)';
        ctx.fill();
      }

      // Compute visible hold ratios per global step index
      const liveHoldByStep = new Map<number, number>();
      for (const press of activePresses) {
        const localIdx = press.stepIndex - (st.timeline.items[0]?.globalIndex ?? 0);
        const item = st.timeline.items[localIdx];
        if (item === undefined) continue;
        const heldSec = Math.max(0, (nowMs - press.downAtMs) / 1000);
        const ratio = clamp01(heldSec / Math.max(0.08, item.durSec));
        const prev = liveHoldByStep.get(press.stepIndex) ?? 0;
        if (ratio > prev) liveHoldByStep.set(press.stepIndex, ratio);
      }

      // Optional subtle relative pitch-contour connector in L1 single-hand mode
      if (st.showPitchContour && st.timeline.items.length > 1) {
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.2)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (const item of st.timeline.items) {
          if (item.startSec + item.durSec < viewLeftSec || item.startSec > viewRightSec) continue;
          const x = playheadX + (item.startSec - cameraSec) * scale + 5;
          const y = getContourY(item.topMidi, st.timeline.minMidi, st.timeline.maxMidi) + 6;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (started) ctx.stroke();
      }

      // Note duration bars & dashed rest indicators
      const items = st.timeline.items;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const x0 = playheadX + (item.startSec - cameraSec) * scale;
        const nextItem = i + 1 < items.length ? items[i + 1] : undefined;
        const maxGapW =
          nextItem !== undefined
            ? Math.max(8, (nextItem.startSec - item.startSec) * scale - 2.5)
            : Infinity;
        const rawW = item.durSec * scale;
        const barW = Math.max(10, Math.min(rawW, maxGapW));

        // Dashed rest marker in clear empty gap
        if (item.restAfterSec >= qBeat * 0.75 && nextItem !== undefined) {
          const restStartX = x0 + barW + 4;
          const restEndX = playheadX + (nextItem.startSec - cameraSec) * scale - 4;
          if (restEndX - restStartX >= 14 && restEndX >= 0 && restStartX <= width) {
            ctx.save();
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([3, 4]);
            ctx.beginPath();
            ctx.moveTo(restStartX, 46.5);
            ctx.lineTo(restEndX, 46.5);
            ctx.stroke();
            ctx.restore();
          }
        }

        if (x0 + barW < -12 || x0 > width + 12) continue;

        const isDemoHere = st.isDemoPlaying && item.globalIndex === st.focusGlobal;
        const isCurrent =
          !st.isDemoPlaying && st.stream !== null && !st.stream.completed && item.globalIndex === st.stream.cursor;
        const isPast = st.stream !== null && item.globalIndex < st.stream.cursor;
        const hadMistake = (st.stream?.mistakesByStep[item.globalIndex]?.length ?? 0) > 0;
        const recordedHeldMs = st.stream?.heldMsByStep[item.globalIndex] ?? null;
        const liveHoldRatio = liveHoldByStep.get(item.globalIndex);
        const demoProgress =
          isDemoHere ? clamp01((cameraSec - item.startSec) / Math.max(0.08, item.durSec)) : 0;

        // Vertical lanes
        const drawLaneBar = (
          y: number,
          h: number,
          isLeft: boolean,
          isChordInHand: boolean,
        ): void => {
          const accent = isLeft ? '#38bdf8' : '#2dd4bf';
          let fill = isLeft ? 'rgba(56, 189, 248, 0.16)' : 'rgba(45, 212, 191, 0.16)';
          let stroke = isLeft ? 'rgba(56, 189, 248, 0.42)' : 'rgba(45, 212, 191, 0.42)';
          let lineW = 1;

          if (isPast) {
            if (st.errorMode === 'gate') {
              if (hadMistake) {
                fill = 'rgba(251, 191, 36, 0.2)';
                stroke = 'rgba(251, 191, 36, 0.65)';
              } else {
                fill = 'rgba(52, 211, 153, 0.18)';
                stroke = 'rgba(52, 211, 153, 0.62)';
              }
            } else {
              fill = 'rgba(129, 140, 248, 0.22)';
              stroke = 'rgba(129, 140, 248, 0.58)';
            }
          }

          if (isDemoHere) {
            fill = isLeft ? 'rgba(56, 189, 248, 0.28)' : 'rgba(45, 212, 191, 0.28)';
            stroke = accent;
            lineW = 1.6;
          } else if (isCurrent) {
            if (missFlashActive) {
              fill = 'rgba(248, 113, 113, 0.28)';
              stroke = '#f87171';
              lineW = 2;
            } else {
              fill = isLeft ? 'rgba(56, 189, 248, 0.22)' : 'rgba(45, 212, 191, 0.22)';
              stroke = accent;
              lineW = 2;
            }
          }

          drawRoundedBar(ctx, x0, y, barW, h, 5);
          ctx.fillStyle = fill;
          ctx.fill();

          // Live demo sweep fill
          if (isDemoHere && demoProgress > 0) {
            ctx.save();
            drawRoundedBar(ctx, x0, y, barW, h, 5);
            ctx.clip();
            ctx.fillStyle = isLeft ? 'rgba(56, 189, 248, 0.55)' : 'rgba(45, 212, 191, 0.55)';
            ctx.fillRect(x0, y, barW * demoProgress, h);
            ctx.restore();
          }

          // Live active-press hold fill OR recorded held duration fill
          if (liveHoldRatio !== undefined && liveHoldRatio > 0) {
            ctx.save();
            drawRoundedBar(ctx, x0, y, barW, h, 5);
            ctx.clip();
            ctx.fillStyle =
              liveHoldRatio >= 0.85 ? 'rgba(52, 211, 153, 0.78)' : 'rgba(52, 211, 153, 0.52)';
            ctx.fillRect(x0, y, barW * liveHoldRatio, h);
            ctx.restore();
          } else if (isPast && recordedHeldMs !== null && recordedHeldMs > 0) {
            const heldRatio = clamp01(recordedHeldMs / 1000 / Math.max(0.08, item.durSec));
            if (heldRatio > 0.05) {
              ctx.save();
              drawRoundedBar(ctx, x0, y, barW, h, 5);
              ctx.clip();
              ctx.fillStyle =
                st.errorMode === 'gate' && hadMistake
                  ? 'rgba(251, 191, 36, 0.34)'
                  : 'rgba(52, 211, 153, 0.34)';
              ctx.fillRect(x0, y, barW * heldRatio, h);
              ctx.restore();
            }
          }

          drawRoundedBar(ctx, x0, y, barW, h, 5);
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lineW;
          ctx.stroke();

          // Multi-note chord double-layer stripe (without showing pitch names)
          if (isChordInHand && barW >= 14) {
            ctx.strokeStyle = isPast
              ? 'rgba(226, 232, 240, 0.45)'
              : 'rgba(241, 245, 249, 0.55)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(x0 + 4, y + 3.5);
            ctx.lineTo(x0 + barW - 4, y + 3.5);
            ctx.stroke();
          }

          // Crisp attack head cap on current/demo bar
          if (isCurrent || isDemoHere) {
            ctx.fillStyle = missFlashActive && isCurrent ? '#fca5a5' : '#f0fdfa';
            ctx.fillRect(x0 + 1, y + 2, 2.5, Math.max(4, h - 4));
          }
        };

        if (st.hands === 'both') {
          if (item.hasR && item.hasL) {
            ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(x0 + 3, 42);
            ctx.lineTo(x0 + 3, 50);
            ctx.stroke();
          }
          if (item.hasR) {
            drawLaneBar(29, 14, false, item.rCount >= 2);
          }
          if (item.hasL) {
            drawLaneBar(50, 14, true, item.lCount >= 2);
          }
        } else {
          const isLeft = st.hands === 'lh';
          const barY = st.showPitchContour
            ? getContourY(item.topMidi, st.timeline.minMidi, st.timeline.maxMidi)
            : 39;
          const barH = st.showPitchContour ? 12 : 15;
          drawLaneBar(barY, barH, isLeft, item.totalNotes >= 2);
        }
      }

      // Playhead line + top pointer triangle
      ctx.strokeStyle = st.isDemoPlaying ? '#2dd4bf' : 'rgba(94, 234, 212, 0.85)';
      ctx.lineWidth = st.isDemoPlaying ? 2 : 1.6;
      ctx.beginPath();
      ctx.moveTo(playheadX, 24);
      ctx.lineTo(playheadX, 78);
      ctx.stroke();

      ctx.fillStyle = '#5eead4';
      ctx.beginPath();
      ctx.moveTo(playheadX - 4, 22);
      ctx.lineTo(playheadX + 4, 22);
      ctx.lineTo(playheadX, 27);
      ctx.closePath();
      ctx.fill();

      return keepAnimating;
    };

    const tick = (): void => {
      if (cancelled) return;
      const shouldContinue = draw();
      if (shouldContinue) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const ro = new ResizeObserver(() => {
      if (cancelled) return;
      if (resize() && rafId === 0) {
        draw();
      }
    });
    ro.observe(wrap);

    tick();

    return () => {
      cancelled = true;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [
    demoStepIdx,
    errorMode,
    focusGlobal,
    focusLocalIdx,
    getDemoSongRelMs,
    hands,
    isDemoPlaying,
    pxPerSec,
    shakeSeq,
    showPitchContour,
    stream,
    tier,
    timeline,
  ]);

  const durSpec =
    focusedItem !== null
      ? formatQuarterBeatDuration(focusedItem.durSec, timeline.quarterBeatSec)
      : null;
  const durLabel =
    durSpec !== null
      ? durSpec.n !== undefined
        ? t(durSpec.key, { n: durSpec.n })
        : t(durSpec.key)
      : '';
  const restValue =
    focusedItem !== null
      ? formatRestBeatsValue(focusedItem.restAfterSec, timeline.quarterBeatSec)
      : null;
  const isHoldingActive = (stream?.activePresses.length ?? 0) > 0;
  const showPartial =
    !isDemoPlaying &&
    stream !== null &&
    focusedItem !== null &&
    focusedItem.totalNotes > 1 &&
    stream.currentMatchedMidis.length > 0;

  return (
    <div
      ref={wrapRef}
      className="blind-rhythm-ribbon"
      role="region"
      aria-label={t('blindplay.ribbon.aria')}
    >
      <canvas ref={canvasRef} className="brr-canvas" />
      <div className="brr-hud">
        <div className="brr-left">
          {durLabel.length > 0 ? (
            <span className="brr-dur-pill">
              ⏱ {durLabel}
              {restValue !== null
                ? ` · ${t('blindplay.ribbon.afterRest', { n: restValue })}`
                : ''}
            </span>
          ) : null}
          {isDemoPlaying ? (
            <span className="brr-demo-pill">{t('blindplay.ribbon.demoTag')}</span>
          ) : null}
          {!isDemoPlaying && isHoldingActive ? (
            <span className="brr-hold-pill">{t('blindplay.ribbon.holdTip')}</span>
          ) : null}
          {showPartial && stream !== null && focusedItem !== null ? (
            <span className="brr-partial-pill">
              {stream.currentMatchedMidis.length}/{focusedItem.totalNotes}
            </span>
          ) : null}
          {!isDemoPlaying && missHintText !== null ? (
            <span className="brr-miss-pill">{missHintText}</span>
          ) : null}
        </div>
        {liveStats !== null ? (
          <div className="brr-right">
            <span className="brr-metrics">
              <span>
                {liveStats.done}/{liveStats.total}
              </span>
              <span>{t('blindplay.metricMistakes', { n: liveStats.mistakes })}</span>
              {liveStats.speed !== null ? (
                <span>{t('blindplay.metricSpeed', { n: liveStats.speed })}</span>
              ) : null}
            </span>
            {combo >= 2 ? (
              <span className="blind-combo-badge">
                {t('blindplay.metricCombo', { n: combo })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
