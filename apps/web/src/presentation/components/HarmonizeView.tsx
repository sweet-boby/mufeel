/**
 * 听旋律配伴奏（harmonize）作答与复盘组件：
 * - 逐小节试听右手旋律，点击级数按钮或直接在罗兰电钢琴上弹根音/三和弦配伴奏；
 * - 选中和声后立刻叠放「左手和弦 + 右手旋律」，让耳朵验证是否贴合；
 * - 提交后逐小节揭晓正确和声并支持整段带伴奏回放。
 */

import { useEffect, useRef, useState, type JSX } from 'react';
import { matchMidiNotesToNumeral } from '@yuegan/core';
import { useT } from '../../i18n';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import type { HarmonizeQuestion } from '../../questions/types';
import type { Session } from '../useSession';

export function HarmonizeAnswer({
  session,
  question,
}: {
  session: Session;
  question: HarmonizeQuestion;
}): JSX.Element {
  const t = useT();
  const answered = session.state.answered;
  const picks = session.state.harmonizePick;
  const summary = session.state.harmonizeSummary;
  const [activeBar, setActiveBar] = useState(0);
  const midiBufRef = useRef<number[]>([]);
  const midiTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveBar(0);
  }, [question]);

  // 电钢琴左手弹单音根音或三和弦直接填入当前选中槽位
  useEffect(() => {
    if (answered) return;
    void midiEngine.reconnectIfGranted();
    return midiEngine.subscribeEvents((ev) => {
      if (ev.type !== 'noteon') return;
      midiBufRef.current = [...midiBufRef.current.slice(-5), ev.midi];
      if (midiTimerRef.current !== null) window.clearTimeout(midiTimerRef.current);
      midiTimerRef.current = window.setTimeout(() => {
        const notes = midiBufRef.current;
        midiBufRef.current = [];
        const matched = matchMidiNotesToNumeral(
          notes,
          question.exercise.keyRoot,
          question.exercise.pool,
        );
        if (matched !== null) {
          session.pickHarmonizeBar(activeBar, matched);
          if (activeBar + 1 < question.exercise.bars.length) {
            setActiveBar(activeBar + 1);
          }
        }
      }, 260);
    });
  }, [activeBar, answered, question.exercise.bars.length, question.exercise.keyRoot, question.exercise.pool, session]);

  useEffect(
    () => () => {
      if (midiTimerRef.current !== null) window.clearTimeout(midiTimerRef.current);
    },
    [],
  );

  const allPicked = picks.length === question.exercise.bars.length && !picks.includes(null);

  return (
    <div className="harmonize-stage">
      <div className="harmonize-bars">
        {question.exercise.bars.map((_, idx) => {
          const picked = picks[idx] ?? null;
          const grade = summary?.barGrades[idx];
          const cls = ['harmonize-bar-card'];
          if (!answered && idx === activeBar) cls.push('is-active');
          if (answered && grade !== undefined) {
            cls.push(grade.correct ? 'is-good' : 'is-bad');
          }
          return (
            <button
              key={idx}
              type="button"
              className={cls.join(' ')}
              onClick={() => {
                setActiveBar(idx);
                void question.playBar(idx, picked);
              }}
            >
              <span className="hb-num">{t('harmonize.barLabel', { n: idx + 1 })}</span>
              <strong className="hb-chord">{picked ?? '?'}</strong>
              {answered && grade !== undefined && !grade.correct ? (
                <span className="hb-ans">{t('harmonize.answerTag', { chord: grade.target })}</span>
              ) : (
                <span className="hb-hint">🔊</span>
              )}
            </button>
          );
        })}
      </div>

      {!answered ? (
        <>
          <div className="harmonize-pool" role="group" aria-label={t('harmonize.poolLabel')}>
            {question.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={picks[activeBar] === opt.id ? 'btn primary' : 'btn'}
                onClick={() => {
                  session.pickHarmonizeBar(activeBar, opt.id);
                  if (activeBar + 1 < question.exercise.bars.length) {
                    setActiveBar(activeBar + 1);
                  }
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="harmonize-actions">
            <button
              type="button"
              className="btn small"
              disabled={!picks.some((p) => p !== null)}
              onClick={() => void question.playWithHarmony(picks)}
            >
              ▶ {t('harmonize.previewAll')}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!allPicked}
              onClick={session.submitHarmonize}
            >
              {t('practice.submit')}
            </button>
          </div>
          <p className="muted tiny">{t('harmonize.midiHint')}</p>
        </>
      ) : null}
    </div>
  );
}

export function HarmonizeFeedback({
  session,
  question,
}: {
  session: Session;
  question: HarmonizeQuestion;
}): JSX.Element {
  const t = useT();
  const summary = session.state.harmonizeSummary;
  if (summary === null) return <></>;
  const targetSeq = question.exercise.bars.map((b) => b.targetNumeral);
  return (
    <div className="fb-compare">
      <span className="fb-detail">
        {t('harmonize.summary', {
          matched: summary.matchedBars,
          total: summary.totalBars,
        })}
      </span>
      <button
        type="button"
        className="btn small"
        onClick={() => void question.playWithHarmony(targetSeq)}
      >
        ▶ {t('harmonize.hearCorrectHarmony')}
      </button>
    </div>
  );
}
