/**
 * 节奏与拍感（rhythm）作答与复盘组件：
 * - 1 小节预备拍（柔和木鱼声）→ 自由敲击（支持罗兰电钢琴任意键 / 空格键 / 屏幕打击垫）；
 * - 实时进度游标与已敲击点可视化；
 * - 结算展示每个目标拍点的提前/精准/滞后毫秒偏移与总准确率。
 */

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { patternTargetTimesMs } from '@yuegan/core';
import { useT } from '../../i18n';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import type { RhythmQuestion } from '../../questions/types';
import type { Session } from '../useSession';

export function RhythmAnswer({
  session,
  question,
}: {
  session: Session;
  question: RhythmQuestion;
}): JSX.Element {
  const t = useT();
  const answered = session.state.answered;
  const pattern = question.pattern;
  const msPerBeat = 60_000 / pattern.bpm;
  const totalMs = pattern.bars * pattern.beatsPerBar * msPerBeat;

  const [phase, setPhase] = useState<'ready' | 'countin' | 'tapping'>('ready');
  const [countBeat, setCountBeat] = useState(0);
  const [tapOffsetsMs, setTapOffsetsMs] = useState<number[]>([]);
  const [progressPct, setProgressPct] = useState(0);
  const [padFlash, setPadFlash] = useState(false);

  const tapStartPerfRef = useRef<number | null>(null);
  const tapsRef = useRef<number[]>([]);
  const timersRef = useRef<number[]>([]);
  const rafRef = useRef<number | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const clearScheduled = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearScheduled();
    setPhase('ready');
    setCountBeat(0);
    setTapOffsetsMs([]);
    setProgressPct(0);
    tapsRef.current = [];
    tapStartPerfRef.current = null;
  }, [question, clearScheduled]);

  useEffect(() => () => clearScheduled(), [clearScheduled]);

  const finishTapping = useCallback(() => {
    clearScheduled();
    setPhase('ready');
    setProgressPct(100);
    session.submitRhythm(tapsRef.current);
  }, [clearScheduled, session]);

  const startCountInAndTap = useCallback(() => {
    if (answered) return;
    clearScheduled();
    pianoEngine.unlock();
    tapsRef.current = [];
    setTapOffsetsMs([]);
    setProgressPct(0);
    setPhase('countin');

    const countBeats = pattern.beatsPerBar;
    for (let b = 0; b < countBeats; b += 1) {
      const id = window.setTimeout(() => {
        setCountBeat(b + 1);
        pianoEngine.playWoodblockClick(b === 0);
      }, Math.round(b * msPerBeat));
      timersRef.current.push(id);
    }

    const startId = window.setTimeout(() => {
      const origin = performance.now();
      tapStartPerfRef.current = origin;
      setPhase('tapping');
      const tick = (): void => {
        const elapsed = performance.now() - origin;
        setProgressPct(Math.min(100, (elapsed / totalMs) * 100));
        if (elapsed < totalMs + 280) {
          rafRef.current = window.requestAnimationFrame(tick);
        }
      };
      rafRef.current = window.requestAnimationFrame(tick);
    }, Math.round(countBeats * msPerBeat));
    timersRef.current.push(startId);

    const endId = window.setTimeout(() => {
      finishTapping();
    }, Math.round(countBeats * msPerBeat + totalMs + 260));
    timersRef.current.push(endId);
  }, [answered, clearScheduled, finishTapping, msPerBeat, pattern.beatsPerBar, totalMs]);

  const registerTap = useCallback(() => {
    if (answered || phaseRef.current !== 'tapping' || tapStartPerfRef.current === null) return;
    const offset = Math.round(performance.now() - tapStartPerfRef.current);
    tapsRef.current = [...tapsRef.current, offset];
    setTapOffsetsMs(tapsRef.current);
    pianoEngine.playWoodblockClick(false);
    setPadFlash(true);
    window.setTimeout(() => setPadFlash(false), 95);
  }, [answered]);

  // 键盘空格 / 电钢琴任意键皆可敲击拍点
  useEffect(() => {
    if (answered) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        if (phaseRef.current === 'tapping') {
          registerTap();
        } else if (phaseRef.current === 'ready') {
          startCountInAndTap();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [answered, registerTap, startCountInAndTap]);

  useEffect(() => {
    if (answered) return;
    void midiEngine.reconnectIfGranted();
    return midiEngine.subscribeEvents((ev) => {
      if (ev.type !== 'noteon') return;
      if (phaseRef.current === 'tapping') {
        registerTap();
      }
    });
  }, [answered, registerTap]);

  const targetsMs = patternTargetTimesMs(pattern);
  const summary = session.state.rhythmSummary;

  return (
    <div className="rhythm-stage">
      <div className="rhythm-meta">
        <span className="chip">{pattern.timeSig}</span>
        <span className="chip">{pattern.bpm} BPM</span>
        <span className="chip">{t('rhythm.barsCount', { n: pattern.bars })}</span>
        <span className="chip">{t('rhythm.hitsCount', { n: pattern.events.length })}</span>
      </div>

      <div className="rhythm-timeline" aria-label={t('rhythm.timelineLabel')}>
        {Array.from({ length: pattern.bars * pattern.beatsPerBar }, (_, idx) => (
          <span
            key={`beat-${idx}`}
            className={idx % pattern.beatsPerBar === 0 ? 'rt-grid is-bar' : 'rt-grid'}
            style={{ left: `${(idx / (pattern.bars * pattern.beatsPerBar)) * 100}%` }}
          />
        ))}
        {answered && summary !== null
          ? summary.evals.map((ev, idx) => (
              <span
                key={`t-${idx}`}
                className={`rt-target verdict-${ev.verdict}`}
                style={{ left: `${Math.min(98, (ev.targetMs / totalMs) * 100)}%` }}
                title={ev.offsetMs !== null ? `${ev.offsetMs > 0 ? '+' : ''}${ev.offsetMs}ms` : 'miss'}
              />
            ))
          : targetsMs.map((ms, idx) => (
              <span
                key={`dot-${idx}`}
                className="rt-target is-preview"
                style={{ left: `${Math.min(98, (ms / totalMs) * 100)}%` }}
              />
            ))}
        {tapOffsetsMs.map((ms, idx) => (
          <span
            key={`u-${idx}`}
            className="rt-tap"
            style={{ left: `${Math.max(0, Math.min(99, (ms / totalMs) * 100))}%` }}
          />
        ))}
        {phase === 'tapping' ? (
          <span className="rt-playhead" style={{ left: `${progressPct}%` }} />
        ) : null}
      </div>

      {!answered ? (
        <div className="rhythm-controls">
          {phase === 'ready' ? (
            <button type="button" className="btn primary" onClick={startCountInAndTap}>
              🥁 {t('rhythm.startTap')}
            </button>
          ) : phase === 'countin' ? (
            <div className="rhythm-countin" role="status">
              {t('rhythm.countIn', { n: countBeat, total: pattern.beatsPerBar })}
            </div>
          ) : (
            <button
              type="button"
              className={padFlash ? 'rhythm-pad is-flash' : 'rhythm-pad'}
              onMouseDown={registerTap}
              onTouchStart={(e) => {
                e.preventDefault();
                registerTap();
              }}
            >
              🥁 {t('rhythm.tapNow')} ({tapOffsetsMs.length}/{pattern.events.length})
            </button>
          )}
          <p className="muted tiny">{t('rhythm.inputHint')}</p>
        </div>
      ) : null}
    </div>
  );
}

export function RhythmFeedback({ session }: { session: Session }): JSX.Element {
  const t = useT();
  const summary = session.state.rhythmSummary;
  if (summary === null) return <></>;
  return (
    <div className="fb-detail">
      {t('rhythm.summary', {
        acc: summary.accuracyPct,
        hit: summary.onBeatCount,
        total: summary.totalTargets,
      })}
      {summary.meanAbsOffsetMs !== null
        ? ` · ${t('rhythm.avgOffset', { ms: summary.meanAbsOffsetMs })}`
        : ''}
    </div>
  );
}
