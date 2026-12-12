/**
 * 模唱：示范 → 留白自唱 → 重听校对 → 自评。
 *
 * 不请求麦克风、不录音、不检测音准；对错由用户自评，所以这里的「唱准了」只是自评记录。
 * 起始音由题目自带（系统在十二个调里轮流给出），界面不提供选择。
 */

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { detectPitchHz, evaluateSungPitch, hzToMidiFloat } from '@yuegan/core';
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
  const [micOn, setMicOn] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [centsOff, setCentsOff] = useState<number | null>(null);
  const [inTune, setInTune] = useState(false);
  const busy = useRef(false);
  const answered = session.state.answered;
  const alive = useRef(true);
  const micCleanupRef = useRef<(() => void) | null>(null);

  const stopMic = useCallback(() => {
    micCleanupRef.current?.();
    micCleanupRef.current = null;
    setMicOn(false);
    setCentsOff(null);
    setInTune(false);
  }, []);

  const toggleMic = useCallback(async () => {
    if (micOn) {
      stopMic();
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicError(t('sing.micUnsupported'));
      return;
    }
    setMicError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext;
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      src.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      let rafId = 0;
      let stopped = false;

      const loop = (): void => {
        if (stopped) return;
        analyser.getFloatTimeDomainData(buf);
        const hz = detectPitchHz(buf, ctx.sampleRate);
        if (hz !== null) {
          const ev = evaluateSungPitch(hzToMidiFloat(hz), question.targetMidis);
          if (ev !== null) {
            setCentsOff(ev.centsOff);
            setInTune(ev.inTune);
          }
        } else {
          setCentsOff(null);
          setInTune(false);
        }
        rafId = window.requestAnimationFrame(loop);
      };
      rafId = window.requestAnimationFrame(loop);
      micCleanupRef.current = () => {
        stopped = true;
        window.cancelAnimationFrame(rafId);
        for (const tr of stream.getTracks()) tr.stop();
        void ctx.close();
      };
      setMicOn(true);
    } catch {
      setMicError(t('sing.micDenied'));
    }
  }, [micOn, question.targetMidis, stopMic, t]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopMic();
      pianoEngine.stopNow();
    };
  }, [stopMic]);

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
          <div className="sing-tuner-box">
            <button
              type="button"
              className={micOn ? 'btn small active' : 'btn small'}
              onClick={() => void toggleMic()}
            >
              🎤 {t(micOn ? 'sing.micStop' : 'sing.micStart')}
            </button>
            {micError !== null ? <span className="tiny bad-text">{micError}</span> : null}
            {micOn ? (
              <div className={inTune ? 'sing-tuner is-lock' : 'sing-tuner'}>
                <div className="st-track">
                  <span className="st-center" />
                  {centsOff !== null ? (
                    <span
                      className="st-needle"
                      style={{
                        left: `${Math.max(4, Math.min(96, 50 + (centsOff / 100) * 44))}%`,
                      }}
                    />
                  ) : null}
                </div>
                <span className="tiny muted">
                  {centsOff === null
                    ? t('sing.micListening')
                    : inTune
                      ? t('sing.micInTune')
                      : centsOff > 0
                        ? t('sing.micSharp', { c: centsOff })
                        : t('sing.micFlat', { c: Math.abs(centsOff) })}
                </span>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              stopMic();
              setPhase('check');
            }}
          >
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
