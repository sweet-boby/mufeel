/**
 * 模唱：示范 → 留白自唱 → 重听校对 → 自评。
 *
 * 不请求麦克风、不录音、不检测音准；对错由用户自评，所以这里的「唱准了」只是自评记录。
 * 起始音由题目自带（系统在十二个调里轮流给出），界面不提供选择。
 */

import { useEffect, useRef, useState, type JSX } from 'react';
import type { SingQuestion } from '../../questions/types';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { useT } from '../../i18n';
import type { Session } from '../useSession';

type Phase = 'listen' | 'sing' | 'check';

export function SingRound({ session, question }: { session: Session; question: SingQuestion }): JSX.Element {
  const t = useT();
  const [phase, setPhase] = useState<Phase>('listen');
  const [heard, setHeard] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [checked, setChecked] = useState(false);
  const busy = useRef(false);
  const answered = session.state.answered;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; pianoEngine.stopNow(); };
  }, []);

  const play = async (after?: () => void): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setPlaying(true);
    try {
      await pianoEngine.load();
      if (!alive.current) return;
      await question.play();
      if (alive.current) after?.();
    } catch (error) {
      console.warn('yuegan: 播放失败', error);
    } finally {
      busy.current = false;
      if (alive.current) setPlaying(false);
    }
  };

  const steps: readonly { id: Phase; label: string }[] = [
    { id: 'listen', label: t('sing.step.listen') },
    { id: 'sing', label: t('sing.step.sing') },
    { id: 'check', label: t('sing.step.check') },
  ];
  const order = steps.findIndex((step) => step.id === phase);

  return (
    <div className="sing">
      <ol className="sing-steps">
        {steps.map((step, index) => (
          <li key={step.id} className={index === order ? 'is-current' : index < order ? 'is-done' : ''}>
            <span className="sing-step-no">{index + 1}</span>
            {step.label}
          </li>
        ))}
      </ol>
      <div className="sing-key muted">{t('sing.keyIndex', { n: question.keyIndex })}</div>

      {phase === 'listen' ? (
        <div className="sing-panel">
          <p>{t('sing.listen.tip')}</p>
          <button type="button" className="btn primary" disabled={playing} onClick={() => void play(() => setHeard(true))}>
            {heard ? `↻ ${t('sing.hearAgain')}` : `▶ ${t('sing.hear')}`}
          </button>
          <button type="button" className="btn" disabled={!heard || playing} onClick={() => setPhase('sing')}>
            {t('sing.ready')} →
          </button>
        </div>
      ) : null}

      {phase === 'sing' ? (
        <div className="sing-panel">
          <p className="sing-now" role="status">{t('sing.sing.tip')}</p>
          <p className="muted tiny">{t('sing.comfort')}</p>
          <button type="button" className="btn primary" onClick={() => setPhase('check')}>
            {t('sing.done')} →
          </button>
        </div>
      ) : null}

      {phase === 'check' ? (
        <div className="sing-panel">
          <p>{t('sing.check.tip')}</p>
          <button
            type="button"
            className="btn primary"
            disabled={playing}
            onClick={() => void play(() => setChecked(true))}
          >
            ▶ {t('sing.hearAnswer')}
          </button>
          {checked || answered ? (
            <>
              <div className="sing-notes">
                {question.materialLabel === null ? null : <span className="chip">{question.materialLabel}</span>}
                {question.noteNames.map((name, index) => (
                  <span key={index} className="note-chip">{name}</span>
                ))}
              </div>
              <p className="muted tiny">{t('sing.selfNote')}</p>
              {answered ? null : (
                <div className="sing-rate">
                  <button type="button" className="btn primary" disabled={playing} onClick={() => session.rateSing(true)}>
                    ✓ {t('sing.gotIt')}
                  </button>
                  <button type="button" className="btn" disabled={playing} onClick={() => session.rateSing(false)}>
                    ↻ {t('sing.notYet')}
                  </button>
                </div>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
