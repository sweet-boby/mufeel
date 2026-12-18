/**
 * FlowTimelineRibbon — 固定高度 104px（Zero CLS）的 60fps 实时和弦与旋律时间轴。
 *
 * 性能与布局约束：
 *   - 容器严格锁定 `height: 104px; overflow: hidden;`（在 Step 2/3/4/5 与闲置/播放/对错状态间零跳动）；
 *   - 播放指针、节拍脉冲点、1 小节预判和弦、主旋律音高轮廓波与 `.lrc` 同步歌词全部由
 *     `requestAnimationFrame` 直驱 Canvas 2D 与 DOM `ref` 更新，绝不在帧循环里触发 React `setState`。
 */

import { useEffect, useMemo, useRef, type JSX } from 'react';
import {
  findActiveLrcLine,
  type FlowVerdict,
  type GrooveArrangement,
  type ImprovSafeZone,
  type ImprovWindow,
  type LrcLine,
  type SongBlueprint,
  type SongChordSpan,
} from '@yuegan/core';
import { useT } from '../../i18n';
import { pitchClassLabel } from '../../questions';
import '../styles.css';

export type FlowRibbonMode = 'guided' | 'degree-only' | 'improv';

export interface FlowTimelineRibbonProps {
  readonly blueprint: SongBlueprint;
  readonly arrangement: GrooveArrangement | null;
  readonly mode: FlowRibbonMode;
  readonly isPlaying: boolean;
  readonly getElapsedMs: () => number | null;
  readonly lrcLines?: readonly LrcLine[] | undefined;
  readonly pureEarHide?: boolean | undefined;
  readonly activeImprovWindow?: ImprovWindow | null | undefined;
  readonly improvSafeZone?: ImprovSafeZone | null | undefined;
  readonly lastVerdict?: { readonly verdict: FlowVerdict | 'wrong-note' | 'ignored'; readonly seq: number } | null | undefined;
  readonly streakBars?: number | undefined;
}

interface VirtualChordSpan {
  readonly startSec: number;
  readonly endSec: number;
  readonly barIndex: number;
  readonly symbol: string;
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly numeral: string;
  readonly accidental: '' | 'b' | '#';
  readonly rawStartSec: number;
}

interface VirtualMelodyNote {
  readonly atSec: number;
  readonly durSec: number;
  readonly midi: number;
}

interface VirtualBeatDot {
  readonly atSec: number;
  readonly isDownbeat: boolean;
  readonly isCountIn: boolean;
}

function formatDegreeNumeral(span: Pick<SongChordSpan, 'degree' | 'accidental' | 'numeral'>): string {
  const acc = span.accidental === 'b' ? '♭' : span.accidental === '#' ? '♯' : '';
  return `${acc}${span.numeral}`;
}

function formatRibbonChordSymbol(span: SongChordSpan, effectiveKeyRoot: number): string {
  const root = pitchClassLabel(span.rootPc, effectiveKeyRoot);
  switch (span.quality) {
    case 'min':
      return `${root}m`;
    case 'dim':
      return `${root}dim`;
    case 'aug':
      return `${root}aug`;
    case 'sus2':
      return `${root}sus2`;
    case 'sus4':
      return `${root}sus4`;
    case 'dom7':
      return `${root}7`;
    case 'maj7':
      return `${root}maj7`;
    case 'min7':
      return `${root}m7`;
    case 'power':
      return `${root}5`;
    case 'maj':
    default:
      return root;
  }
}

export function FlowTimelineRibbon({
  blueprint,
  arrangement,
  mode,
  isPlaying,
  getElapsedMs,
  lrcLines = [],
  pureEarHide = false,
  activeImprovWindow = null,
  improvSafeZone = null,
  lastVerdict = null,
  streakBars = 0,
}: FlowTimelineRibbonProps): JSX.Element {
  const t = useT();

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chordBadgeRef = useRef<HTMLSpanElement | null>(null);
  const nextBadgeRef = useRef<HTMLSpanElement | null>(null);
  const lrcRef = useRef<HTMLSpanElement | null>(null);

  const labelsRef = useRef({
    nextUp: t('flowRibbon.nextUp'),
    countIn: t('flowRibbon.countIn'),
    pureEarLabel: t('flowRibbon.pureEarLabel'),
    waitingPlay: t('flowRibbon.waitingPlay'),
    degreeHome: (deg: number) => t('flowRibbon.degreeHome', { deg }),
    degreeLabel: (deg: number) => t('flowRibbon.degreeLabel', { deg }),
    improvZone: (scale: string) => t('flowRibbon.improvZone', { scale }),
    improvTargets: (notes: string) => t('flowRibbon.improvTargets', { notes }),
  });
  labelsRef.current = {
    nextUp: t('flowRibbon.nextUp'),
    countIn: t('flowRibbon.countIn'),
    pureEarLabel: t('flowRibbon.pureEarLabel'),
    waitingPlay: t('flowRibbon.waitingPlay'),
    degreeHome: (deg: number) => t('flowRibbon.degreeHome', { deg }),
    degreeLabel: (deg: number) => t('flowRibbon.degreeLabel', { deg }),
    improvZone: (scale: string) => t('flowRibbon.improvZone', { scale }),
    improvTargets: (notes: string) => t('flowRibbon.improvTargets', { notes }),
  };

  const timelineData = useMemo(() => {
    const virtualSpans: VirtualChordSpan[] = [];
    const melody: VirtualMelodyNote[] = [];
    const beats: VirtualBeatDot[] = [];
    let countInSec = 0;
    let totalDurationSec = blueprint.durationSec;
    let tempoScale = 1;

    if (mode === 'improv' && activeImprovWindow !== null) {
      const winStart = activeImprovWindow.startSec;
      for (const sp of activeImprovWindow.chordSpans) {
        virtualSpans.push({
          startSec: Math.max(0, sp.startSec - winStart),
          endSec: Math.max(0.2, sp.endSec - winStart),
          barIndex: sp.barIndex,
          symbol: formatRibbonChordSymbol(sp, blueprint.effectiveKeyRoot),
          degree: sp.degree,
          numeral: sp.numeral,
          accidental: sp.accidental,
          rawStartSec: sp.startSec,
        });
      }
      totalDurationSec = Math.max(1, activeImprovWindow.endSec - activeImprovWindow.startSec);
      const beatSec = totalDurationSec / Math.max(1, activeImprovWindow.beatDur);
      for (let b = 0; b < activeImprovWindow.beatDur; b += 1) {
        beats.push({
          atSec: b * beatSec,
          isDownbeat: b % blueprint.beatsPerBar === 0,
          isCountIn: false,
        });
      }
    } else if (arrangement !== null && arrangement.slots.length > 0) {
      countInSec = arrangement.countInSec;
      totalDurationSec = arrangement.totalDurationSec;
      tempoScale = arrangement.tempoScale;

      if (countInSec > 0) {
        const ciBeatSec = countInSec / Math.max(1, arrangement.beatsPerBar);
        for (let b = 0; b < arrangement.beatsPerBar; b += 1) {
          beats.push({
            atSec: b * ciBeatSec,
            isDownbeat: b === 0,
            isCountIn: true,
          });
        }
      }

      for (const sl of arrangement.slots) {
        beats.push({
          atSec: sl.startSec,
          isDownbeat: sl.isDownbeat,
          isCountIn: false,
        });

        const rawSpan = blueprint.chordSpans[sl.chordSpanIndex];
        const prev = virtualSpans[virtualSpans.length - 1];
        if (prev !== undefined && rawSpan !== undefined && prev.rawStartSec === rawSpan.startSec && prev.barIndex === sl.barIndex) {
          virtualSpans[virtualSpans.length - 1] = {
            ...prev,
            endSec: Math.max(prev.endSec, sl.startSec + sl.durSec),
          };
        } else if (rawSpan !== undefined) {
          virtualSpans.push({
            startSec: sl.startSec,
            endSec: sl.startSec + sl.durSec,
            barIndex: sl.barIndex,
            symbol: formatRibbonChordSymbol(rawSpan, blueprint.effectiveKeyRoot),
            degree: rawSpan.degree,
            numeral: rawSpan.numeral,
            accidental: rawSpan.accidental,
            rawStartSec: rawSpan.startSec,
          });
        }
      }

      for (const mel of arrangement.melodyEvents) {
        melody.push({ atSec: mel.atSec, durSec: mel.durSec, midi: mel.midi });
      }
    } else {
      for (const sp of blueprint.chordSpans) {
        virtualSpans.push({
          startSec: sp.startSec,
          endSec: sp.endSec,
          barIndex: sp.barIndex,
          symbol: formatRibbonChordSymbol(sp, blueprint.effectiveKeyRoot),
          degree: sp.degree,
          numeral: sp.numeral,
          accidental: sp.accidental,
          rawStartSec: sp.startSec,
        });
      }
      for (const mel of blueprint.melodyNotes) {
        melody.push({
          atSec: mel.startSec,
          durSec: Math.max(0.05, mel.endSec - mel.startSec),
          midi: mel.midi,
        });
      }
    }

    let minMidi = 60;
    let maxMidi = 76;
    if (melody.length > 0) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const m of melody) {
        if (m.midi < lo) lo = m.midi;
        if (m.midi > hi) hi = m.midi;
      }
      minMidi = lo - 2;
      maxMidi = Math.max(lo + 6, hi + 2);
    }

    return {
      virtualSpans,
      melody,
      beats,
      countInSec,
      totalDurationSec,
      tempoScale,
      minMidi,
      maxMidi,
    };
  }, [activeImprovWindow, arrangement, blueprint, mode]);

  const improvHudStrings = useMemo(() => {
    if (mode !== 'improv' || improvSafeZone === null) {
      return null;
    }
    const scaleNames = improvSafeZone.pentatonicPcs
      .map((pc) => pitchClassLabel(pc, blueprint.effectiveKeyRoot))
      .join(' · ');
    const targetNames = improvSafeZone.chordTonePcs
      .map((pc) => pitchClassLabel(pc, blueprint.effectiveKeyRoot))
      .join(' · ');
    return { scaleNames, targetNames };
  }, [blueprint.effectiveKeyRoot, improvSafeZone, mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;

    const ctx = canvas.getContext('2d');
    if (ctx === null) return;

    let width = wrap.clientWidth || 640;
    const height = 104;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = (): void => {
      width = Math.max(240, wrap.clientWidth || 640);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    let lastChordText = '';
    let lastNextText = '';
    let lastLrcText = '';

    const setDomText = (
      el: HTMLSpanElement | null,
      next: string,
      prev: string,
    ): string => {
      if (el !== null && next !== prev) {
        el.textContent = next;
      }
      return next;
    };

    const pxPerSec = Math.max(54, Math.min(108, (blueprint.bpm / 75) * 74));
    const playheadRatio = 0.28;

    const drawFrame = (): void => {
      const rawMs = isPlaying ? getElapsedMs() : null;
      const elapsedSec =
        rawMs !== null && Number.isFinite(rawMs)
          ? Math.max(0, rawMs / 1000)
          : 0;
      const playheadX = width * playheadRatio;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Subtle background grid lines
      ctx.fillStyle = 'rgba(19, 24, 37, 0.85)';
      ctx.fillRect(0, 0, width, height);

      const viewLeftSec = elapsedSec - playheadX / pxPerSec;
      const viewRightSec = elapsedSec + (width - playheadX) / pxPerSec;

      // 1. Chord block regions (middle band y=32..76)
      let activeSpan: VirtualChordSpan | null = null;
      let nextSpan: VirtualChordSpan | null = null;

      for (let i = 0; i < timelineData.virtualSpans.length; i += 1) {
        const sp = timelineData.virtualSpans[i]!;
        if (elapsedSec >= sp.startSec && elapsedSec < sp.endSec) {
          activeSpan = sp;
          nextSpan = timelineData.virtualSpans[i + 1] ?? null;
        } else if (activeSpan === null && sp.startSec > elapsedSec && nextSpan === null) {
          nextSpan = sp;
        }

        if (sp.endSec < viewLeftSec || sp.startSec > viewRightSec) continue;

        const x0 = playheadX + (sp.startSec - elapsedSec) * pxPerSec;
        const x1 = playheadX + (sp.endSec - elapsedSec) * pxPerSec;
        const boxW = Math.max(4, x1 - x0 - 3);
        const isCurrent = elapsedSec >= sp.startSec && elapsedSec < sp.endSec;

        if (!(mode === 'degree-only' && pureEarHide)) {
          ctx.fillStyle = isCurrent
            ? 'rgba(45, 212, 191, 0.16)'
            : 'rgba(124, 108, 240, 0.08)';
          ctx.strokeStyle = isCurrent
            ? 'rgba(45, 212, 191, 0.52)'
            : 'rgba(148, 163, 184, 0.18)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(x0 + 1, 32, boxW, 44, 6);
          ctx.fill();
          ctx.stroke();

          if (boxW >= 34) {
            ctx.font = '700 12px var(--font), system-ui, sans-serif';
            ctx.fillStyle = isCurrent ? '#5eead4' : '#94a3b8';
            const label =
              mode === 'degree-only'
                ? formatDegreeNumeral(sp)
                : sp.symbol;
            ctx.fillText(label, x0 + 7, 48, boxW - 10);
          }
        }
      }

      // 2. Vocal melody pitch-contour wave (unless pureEarHide)
      if (!(mode === 'degree-only' && pureEarHide) && timelineData.melody.length > 0) {
        const pitchSpan = Math.max(1, timelineData.maxMidi - timelineData.minMidi);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        let started = false;
        for (const note of timelineData.melody) {
          if (note.atSec + note.durSec < viewLeftSec || note.atSec > viewRightSec) continue;
          const x = playheadX + (note.atSec - elapsedSec) * pxPerSec;
          const xEnd = playheadX + (note.atSec + note.durSec - elapsedSec) * pxPerSec;
          const norm = (note.midi - timelineData.minMidi) / pitchSpan;
          const y = 72 - norm * 32;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
          ctx.lineTo(Math.max(x + 2, xEnd), y);
        }
        if (started) {
          ctx.stroke();
        }
      }

      // 3. Beat pulse dots (y=80)
      for (const beat of timelineData.beats) {
        if (beat.atSec < viewLeftSec || beat.atSec > viewRightSec) continue;
        const bx = playheadX + (beat.atSec - elapsedSec) * pxPerSec;
        const dist = Math.abs(beat.atSec - elapsedSec);
        const nearPlayhead = isPlaying && dist < 0.08;
        ctx.beginPath();
        ctx.arc(bx, 80, beat.isDownbeat ? (nearPlayhead ? 4.2 : 3.2) : 2.0, 0, Math.PI * 2);
        ctx.fillStyle = beat.isCountIn
          ? 'rgba(251, 191, 36, 0.85)'
          : nearPlayhead
            ? '#5eead4'
            : beat.isDownbeat
              ? 'rgba(226, 232, 240, 0.7)'
              : 'rgba(148, 163, 184, 0.35)';
        ctx.fill();
      }

      // 4. Playhead line
      ctx.strokeStyle = isPlaying ? '#2dd4bf' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = isPlaying ? 2 : 1.2;
      ctx.beginPath();
      ctx.moveTo(playheadX, 28);
      ctx.lineTo(playheadX, 86);
      ctx.stroke();

      // 5. Update DOM refs without React setState
      let chordStr = '';
      let nextStr = '';

      if (mode === 'improv' && improvHudStrings !== null) {
        chordStr = labelsRef.current.improvZone(improvHudStrings.scaleNames);
        nextStr = labelsRef.current.improvTargets(improvHudStrings.targetNames);
      } else if (mode === 'degree-only' && pureEarHide) {
        chordStr = labelsRef.current.pureEarLabel;
        nextStr = '';
      } else if (isPlaying && elapsedSec < timelineData.countInSec) {
        chordStr = labelsRef.current.countIn;
        nextStr =
          nextSpan !== null
            ? `${labelsRef.current.nextUp} → ${mode === 'degree-only' ? formatDegreeNumeral(nextSpan) : nextSpan.symbol}`
            : '';
      } else if (activeSpan !== null) {
        const degText =
          activeSpan.degree === 1
            ? labelsRef.current.degreeHome(activeSpan.degree)
            : labelsRef.current.degreeLabel(activeSpan.degree);
        chordStr =
          mode === 'degree-only'
            ? `${formatDegreeNumeral(activeSpan)} · ${degText}`
            : `${activeSpan.symbol} · ${degText}`;
        nextStr =
          nextSpan !== null
            ? `${labelsRef.current.nextUp} → ${mode === 'degree-only' ? formatDegreeNumeral(nextSpan) : nextSpan.symbol}`
            : '';
      } else if (nextSpan !== null) {
        chordStr =
          mode === 'degree-only'
            ? formatDegreeNumeral(nextSpan)
            : `${nextSpan.symbol} · ${labelsRef.current.degreeLabel(nextSpan.degree)}`;
        nextStr = '';
      }

      lastChordText = setDomText(chordBadgeRef.current, chordStr, lastChordText);
      lastNextText = setDomText(nextBadgeRef.current, nextStr, lastNextText);

      if (nextBadgeRef.current !== null) {
        nextBadgeRef.current.style.display = nextStr.length > 0 ? 'inline-flex' : 'none';
      }

      let lrcText = '';
      if (lrcLines.length > 0 && isPlaying && activeSpan !== null) {
        const realSec =
          activeSpan.rawStartSec +
          Math.max(0, elapsedSec - activeSpan.startSec) * timelineData.tempoScale;
        const activeLine = findActiveLrcLine(lrcLines, realSec);
        lrcText = activeLine?.text ?? '';
      } else if (!isPlaying && mode !== 'improv') {
        lrcText = labelsRef.current.waitingPlay;
      }
      lastLrcText = setDomText(lrcRef.current, lrcText, lastLrcText);
    };

    drawFrame();
    if (!isPlaying) {
      return () => {
        ro.disconnect();
      };
    }

    let raf = 0;
    const tick = (): void => {
      drawFrame();
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [
    blueprint.bpm,
    getElapsedMs,
    improvHudStrings,
    isPlaying,
    lrcLines,
    mode,
    pureEarHide,
    timelineData,
  ]);

  const verdictLabel =
    lastVerdict?.verdict === 'perfect'
      ? t('flowRibbon.verdict.perfect')
      : lastVerdict?.verdict === 'early'
        ? t('flowRibbon.verdict.early')
        : lastVerdict?.verdict === 'late'
          ? t('flowRibbon.verdict.late')
          : lastVerdict?.verdict === 'miss'
            ? t('flowRibbon.verdict.miss')
            : lastVerdict?.verdict === 'wrong-note'
              ? t('flowRibbon.verdict.wrongNote')
              : '';

  const verdictCls =
    lastVerdict !== null && lastVerdict.verdict !== 'ignored'
      ? `flow-ribbon-verdict is-visible is-${lastVerdict.verdict}`
      : 'flow-ribbon-verdict';

  return (
    <div
      ref={wrapRef}
      className="flow-ribbon"
      role="region"
      aria-label={t('flowRibbon.aria')}
    >
      <canvas ref={canvasRef} className="flow-ribbon-canvas" />
      <div className="flow-ribbon-hud">
        <div className="flow-ribbon-top">
          <div className="flow-ribbon-chord-group">
            <span ref={chordBadgeRef} className="flow-ribbon-chord-badge" />
            <span ref={nextBadgeRef} className="flow-ribbon-next-badge" />
          </div>
          <div className="flow-ribbon-status-group">
            {streakBars > 0 ? (
              <span className="flow-ribbon-streak">
                🔥 {t('flowRibbon.streakBars', { n: streakBars })}
              </span>
            ) : null}
            <span className={verdictCls}>{verdictLabel}</span>
          </div>
        </div>
        <div className="flow-ribbon-bottom">
          <span ref={lrcRef} className="flow-ribbon-lrc" />
        </div>
      </div>
    </div>
  );
}
