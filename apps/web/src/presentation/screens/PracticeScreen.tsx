/**
 * 练习页：题面、播放、六种作答方式、反馈与结算。
 *
 * 作答对应六种题型（含末尾反馈的连续测试 test 与模唱自评 sing）：
 *   choice   选项按钮（比高低 / 音程 / 和弦 / 音阶 / 音级）
 *   sequence 逐槽填级数（和弦进行）
 *   melody   屏幕键盘弹回旋律（听写）
 *   rank     给 n 个音排出相对高低（yuegan 的排序题）
 *
 * 这一层不做任何音乐判断：题目自带答案与判分函数，界面只渲染与转发。
 * 排序题的草稿由 core 的 `assignRank` 维护（档位被占时的互换语义也在 core 里）。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type JSX, type RefObject } from 'react';
import {
  intervalBetween,
  matchMidiToChord,
  matchMidiToDegree,
  matchMidiToInterval,
  matchMidiToScale,
} from '@yuegan/core';
import { moduleById } from '../../course/curriculum';
import { getSongChordDrillBridge } from '../../questions';
import type { RankQuestion } from '../../questions/types';
import { midiName } from '../../i18n/domain-labels';
import { useT } from '../../i18n';
import * as Progress from '../../infrastructure/progress';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { getCustomMidiPiece } from '../../infrastructure/midi/custom-midi-store';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import {
  normalizePop909Id,
  usePop909Catalog,
} from '../../infrastructure/repertoire/open-repertoire-store';
import { moduleColor } from '../components/Chrome';
import { BlindPlayAnswer, BlindPlayFeedback } from '../components/BlindPlayView';
import {
  ChordTransitionAnswer,
  ChordTransitionFeedback,
} from '../components/ChordTransitionView';
import { ContourChart } from '../components/ContourChart';
import { HarmonizeAnswer, HarmonizeFeedback } from '../components/HarmonizeView';
import { NoteTicker } from '../components/NoteTicker';
import { Piano, type PianoHandle } from '../components/Piano';
import { RankGrid } from '../components/RankGrid';
import { RhythmAnswer, RhythmFeedback } from '../components/RhythmView';
import { SingRound } from '../components/SingRound';
import { TestRound } from '../components/TestRound';
import { go, useProgressVersion } from '../hooks';
import { useSession, type Session, type SessionConfig } from '../useSession';

const DAILY_TOTAL = 15;

function formatShortcutKeyBadge(key: string, spaceLabel: string, enterLabel: string): string {
  if (key === ' ') return spaceLabel;
  if (key === 'Enter') return enterLabel;
  if (key === 'ArrowUp') return '↑';
  if (key === 'ArrowDown') return '↓';
  if (key === 'ArrowLeft') return '←';
  if (key === 'ArrowRight') return '→';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function PracticeScreen({
  moduleId,
  levelParam,
}: {
  moduleId: string;
  levelParam: string;
}): JSX.Element {
  const t = useT();
  const mod = moduleById(moduleId);

  if (moduleId === 'blindplay' && levelParam.startsWith('pop909-')) {
    return <Pop909PracticeRoute levelParam={levelParam} />;
  }

  if (moduleId === 'chordtransitions' && levelParam === 'song-drill' && mod !== undefined) {
    const bridge = getSongChordDrillBridge();
    const sub =
      bridge !== null
        ? bridge.isCustomProgression
          ? t('chordtransition.customSub')
          : t('chordtransition.songBridgeSub', { title: bridge.songTitle })
        : t('module.chordtransitions.level.pop1564.name');
    const backTo =
      bridge !== null && !bridge.isCustomProgression && bridge.backHash.length > 0
        ? bridge.backHash
        : '#/module/chordtransitions';
    return (
      <SessionView
        cfg={{ mode: 'level', moduleId, songChordBridge: true }}
        title={t(mod.titleKey)}
        subtitle={sub}
        color={mod.color}
        backTo={backTo}
      />
    );
  }

  if (moduleId === 'blindplay' && levelParam.startsWith('custom-')) {
    const customId = levelParam.slice('custom-'.length);
    const customEntry = getCustomMidiPiece(customId);
    if (mod === undefined || customEntry === undefined) {
      return (
        <div className="page">
          <p className="muted">{t('practice.notFound')}</p>
          <button type="button" className="btn" onClick={() => go('#/')}>
            {t('common.home')}
          </button>
        </div>
      );
    }
    return (
      <SessionView
        cfg={{ mode: 'level', moduleId, customMidiId: customEntry.id }}
        title={customEntry.title}
        subtitle={t('module.blindplay.chipCustomMidi')}
        color={mod.color}
        backTo={`#/module/${moduleId}`}
      />
    );
  }

  const levelIdx = Number(levelParam);
  const level = mod?.levels[levelIdx];

  if (mod === undefined || level === undefined) {
    return (
      <div className="page">
        <p className="muted">{t('practice.notFound')}</p>
        <button type="button" className="btn" onClick={() => go('#/')}>
          {t('common.home')}
        </button>
      </div>
    );
  }

  return (
    <SessionView
      cfg={{ mode: 'level', moduleId, levelIdx }}
      title={t(mod.titleKey)}
      subtitle={`${t('practice.level', { n: levelIdx + 1 })} · ${t(level.nameKey)}`}
      color={mod.color}
      backTo={`#/module/${moduleId}`}
    />
  );
}

export function DailyScreen(): JSX.Element {
  const t = useT();
  return (
    <SessionView
      cfg={{ mode: 'daily', dailyTotal: DAILY_TOTAL }}
      title={t('home.daily')}
      subtitle={t('home.dailySub')}
      color="amber"
      backTo="#/"
    />
  );
}

function Pop909PracticeRoute({ levelParam }: { levelParam: string }): JSX.Element {
  const t = useT();
  const mod = moduleById('blindplay');
  const popId = normalizePop909Id(levelParam);
  const catalog = usePop909Catalog();
  if (mod === undefined || !/^\d{3}$/.test(popId)) {
    return (
      <div className="page">
        <p className="muted">{t('practice.notFound')}</p>
        <button type="button" className="btn" onClick={() => go('#/module/blindplay')}>
          {t('common.back')}
        </button>
      </div>
    );
  }
  const meta = catalog.byId.get(popId);
  const title =
    meta !== undefined
      ? meta.artist.trim().length > 0
        ? `${meta.title} · ${meta.artist}`
        : meta.title
      : `POP909 #${popId}`;
  const subParts = [`#${popId}`, t('module.blindplay.pop909Badge')];
  if (meta?.key !== undefined && meta.key.length > 0) {
    subParts.push(meta.key.replace(':maj', '').replace(':min', 'm'));
  }
  if (meta?.bpm !== undefined && meta.bpm > 0) {
    subParts.push(`${meta.bpm} BPM`);
  }
  return (
    <SessionView
      cfg={{ mode: 'level', moduleId: 'blindplay', pop909Id: popId }}
      title={title}
      subtitle={subParts.join(' · ')}
      color={mod.color}
      backTo="#/module/blindplay"
    />
  );
}

interface SessionViewProps {
  cfg: SessionConfig;
  title: string;
  subtitle: string;
  color: string;
  backTo: string;
}

function SessionView({ cfg, title, subtitle, color, backTo }: SessionViewProps): JSX.Element {
  const t = useT();
  useProgressVersion();
  const session = useSession(cfg);
  const { state, question: q } = session;
  const pianoRef = useRef<PianoHandle>(null);
  const actionsRef = useRef<HTMLDivElement>(null);

  const answered = state.answered;
  const result = state.result;

  // 键盘快捷键：1–9 作答 · R 重听 · ⏎ 下一题 · ⌫ 撤销
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target !== null && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) {
        return;
      }
      if (state.overlay !== 'none') {
        return;
      }
      if (
        (q?.kind === 'blindplay' || q?.kind === 'chordtransition') &&
        session.started &&
        session.audioReady
      ) {
        return;
      }
      // 测试与模唱使用原生按钮键盘操作，不让全局空格/回车吞掉焦点按钮的点击。
      if (q?.kind === 'test' || q?.kind === 'sing') return;
      if (event.key === 'r' || event.key === 'R') {
        if ((q?.kind === 'blindplay' || q?.kind === 'chordtransition') && !answered) {
          return;
        }
        session.play();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!session.started || !session.audioReady) {
          session.start();
        } else if (answered) {
          session.next();
        } else if (!state.everPlayed) {
          session.play();
        } else if (q?.kind === 'rank') {
          session.submitRank();
        }
        return;
      }
      if (event.key === 'Backspace') {
        if (q?.kind === 'sequence') {
          event.preventDefault();
          session.undoSlot();
        }
        if (q?.kind === 'melody') {
          event.preventDefault();
          session.undoMelodyNote();
        }
        if (q?.kind === 'blindplay') {
          event.preventDefault();
          session.undoBlindNote();
        }
        return;
      }
      if (/^[0-9]$/.test(event.key) && !answered && q !== null) {
        const index = event.key === '0' ? 9 : Number(event.key) - 1;
        if (q.kind === 'choice' && q.options[index] !== undefined) {
          session.choose(q.options[index]!.id);
        } else if (q.kind === 'sequence' && q.options[index] !== undefined) {
          session.fillSlot(q.options[index]!.id);
        } else if (q.kind === 'rank') {
          // 数字键 = 给「还没排的第一个音」选档位
          const column = state.rankDraft.findIndex((value) => value === null);
          const rank = index + 1;
          if (column >= 0 && rank <= q.noteCount) {
            session.assign(column, rank);
          }
        }
      }
    };
    document.addEventListener('keydown', onKeydown);
    return () => document.removeEventListener('keydown', onKeydown);
  }, [answered, q, session, state.everPlayed, state.overlay, state.rankDraft]);

  // 原有「旋律听写」题型也支持直接用罗兰电钢琴 MIDI 弹奏作答
  useEffect(() => {
    if (q?.kind !== 'melody' || answered || state.overlay !== 'none') {
      return;
    }
    void midiEngine.reconnectIfGranted();
    return midiEngine.subscribeEvents((event) => {
      if (event.type !== 'noteon') return;
      if (Progress.getState().settings.midiSoundMode === 'web-echo') {
        pianoEngine.triggerNotes([event.midi], 0.7);
      }
      session.playMelodyNote(event.midi);
    });
  }, [answered, q?.kind, session, state.overlay]);

  /**
   * 答完题后把操作区滚进视野。
   *
   * 排序题与旋律题的作答区很高（n 列档位梯 / 一个键盘），反馈一出现，「下一题」就被挤到首屏之外——
   * 用户得自己往下滚才能继续，看起来就像「答完没反应」。这里只在确实超出视野时滚最少的一段，
   * 并留出 ACTION_MARGIN 的余量，别让按钮贴着屏幕底边。
   */
  useEffect(() => {
    if (!answered) {
      return;
    }
    const target = actionsRef.current;
    if (target === null) {
      return;
    }
    const ACTION_MARGIN = 16;
    const rect = target.getBoundingClientRect();
    const belowBy = rect.bottom + ACTION_MARGIN - window.innerHeight;
    const aboveBy = rect.top - ACTION_MARGIN;
    const delta = belowBy > 0 ? belowBy : aboveBy < 0 ? aboveBy : 0;
    if (delta === 0) {
      return;
    }
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollBy({ top: delta, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [answered]);

  // ── 还没开始：先让用户点一下（同时解锁浏览器音频） ─────────────────────────
  if (!session.started) {
    return (
      <div className="session" style={moduleColor(color)}>
        <SessionHead title={title} subtitle={subtitle} score="" onBack={() => go(backTo)} />
        <main className="s-body">
          <div className="s-stage">
            <button type="button" className="playbtn" onClick={session.start} aria-label={t('practice.start')}>
              ▶
            </button>
            <div className="s-prompt">{t('practice.tapToStart')}</div>
            <div className="s-howto">{t('practice.audioNote')}</div>
          </div>
        </main>
      </div>
    );
  }

  if (!session.audioReady) {
    return (
      <div className="session" style={moduleColor(color)}>
        <SessionHead title={title} subtitle={subtitle} score="" onBack={() => go(backTo)} />
        <main className="s-body">
          <div className="s-stage">
            <div className="s-prompt">{t('practice.loadingAudio')}</div>
            <div className="progress">
              <div className="progress-bar" style={{ width: `${Math.round(session.loadProgress * 100)}%` }} />
            </div>
            <div className="s-howto">
              {Math.round(session.loadProgress * 100)}% · {t('practice.loadOnce')}
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (q === null) {
    return (
      <div className="session" style={moduleColor(color)}>
        <SessionHead title={title} subtitle={subtitle} score="" onBack={() => go(backTo)} />
        <main className="s-body">
          <div className="s-stage">
            {session.repertoireError !== null ? (
              <>
                <div className="s-prompt">{t('blindplay.repertoire.loadFailed')}</div>
                <div className="s-howto">{session.repertoireError}</div>
                <button type="button" className="btn primary" onClick={session.retryRepertoire}>
                  {t('blindplay.repertoire.retry')}
                </button>
              </>
            ) : (
              <div className="s-prompt">{t('blindplay.repertoire.loadingSong')}</div>
            )}
          </div>
        </main>
      </div>
    );
  }

  const displayTitle =
    q.kind === 'blindplay' && cfg.pop909Id !== undefined ? q.songTitle : title;

  const mod = moduleById(q.moduleId);
  const score =
    cfg.mode === 'daily'
      ? `${state.dailyDone}/${cfg.dailyTotal ?? DAILY_TOTAL} · ✓ ${state.correctCount}`
      : `${q.kind === 'sing' ? t('sing.selfLabel') : t('practice.score')} ${state.correctCount}/${state.answeredCount}`;

  const isBlindPlay = q.kind === 'blindplay' || q.kind === 'chordtransition';

  return (
    <div
      className={isBlindPlay ? 'session session-blindplay' : 'session'}
      style={moduleColor(mod?.color ?? color)}
    >
      <SessionHead title={displayTitle} subtitle={subtitle} score={score} onBack={() => go(backTo)} />

      <main className="s-body">
        {!isBlindPlay ? (
          <div className="s-stage">
            {q.kind === 'test' || q.kind === 'sing' ? null : (
              <button
                type="button"
                className={state.playing ? 'playbtn playing' : 'playbtn'}
                onClick={session.play}
                disabled={session.replayDisabled}
                aria-label={t('practice.replay')}
              >
                {state.playing ? '…' : state.everPlayed ? '↻' : '▶'}
              </button>
            )}
            {q.kind === 'rank' ? (
              <NoteTicker count={q.noteCount} stepMs={q.noteStepMs} runId={state.replays + (state.everPlayed ? 1 : 0)} playing={state.playing} />
            ) : null}
            {q.kind === 'rank' && q.cue !== null ? <div className="cue">{q.cue}</div> : null}
            {cfg.mode === 'daily' && mod !== undefined ? (
              <div className="s-chip">
                {mod.icon} {t(mod.titleKey)}
              </div>
            ) : null}
            <div className="s-prompt">{q.prompt}</div>
            <div className="s-howto">{q.howTo}</div>
            {session.goalText !== null ? <div className="s-goal">{session.goalText}</div> : null}
            {q.kind === 'rank' && !answered ? (
              <div className="s-goal">
                {t('practice.replaysLeft', { n: Math.max(session.replaysLeft ?? 0, 0) })}
              </div>
            ) : null}
          </div>
        ) : cfg.mode === 'daily' && mod !== undefined ? (
          <div className="s-chip" style={{ textAlign: 'center', marginBottom: '0.35rem' }}>
            {mod.icon} {t(mod.titleKey)}
          </div>
        ) : null}

        <div className="s-answers">
          {q.kind === 'choice' ? (
            <ChoiceAnswer session={session} />
          ) : q.kind === 'sequence' ? (
            <SequenceAnswer session={session} />
          ) : q.kind === 'melody' ? (
            <MelodyAnswer session={session} pianoRef={pianoRef} />
          ) : q.kind === 'blindplay' ? (
            <BlindPlayAnswer session={session} question={q} />
          ) : q.kind === 'chordtransition' ? (
            <ChordTransitionAnswer session={session} question={q} />
          ) : q.kind === 'test' ? (
            <TestRound key={state.questionSerial} session={session} question={q} />
          ) : q.kind === 'sing' ? (
            <SingRound key={state.questionSerial} session={session} question={q} />
          ) : q.kind === 'rhythm' ? (
            <RhythmAnswer key={state.questionSerial} session={session} question={q} />
          ) : q.kind === 'harmonize' ? (
            <HarmonizeAnswer key={state.questionSerial} session={session} question={q} />
          ) : (
            <RankAnswer session={session} question={q} />
          )}
        </div>

        <div className="s-feedback">
          {result !== null ? (
            <div className={result.correct ? 'fb good' : 'fb bad'}>
              <div className="fb-line">
                {q.kind === 'sing'
                  ? result.correct ? t('sing.rated.good') : t('sing.rated.again')
                  : result.correct ? t('practice.correct') : t('practice.notQuite')}
              </div>
              {q.kind === 'choice' ? <ChoiceFeedback session={session} /> : null}
              {q.kind === 'sequence' ? <SequenceFeedback session={session} /> : null}
              {q.kind === 'melody' ? <MelodyFeedback session={session} pianoRef={pianoRef} /> : null}
              {q.kind === 'blindplay' ? <BlindPlayFeedback session={session} question={q} /> : null}
              {q.kind === 'chordtransition' ? (
                <ChordTransitionFeedback session={session} question={q} />
              ) : null}
              {q.kind === 'rhythm' ? <RhythmFeedback session={session} /> : null}
              {q.kind === 'harmonize' ? <HarmonizeFeedback session={session} question={q} /> : null}
              {q.kind === 'rank' ? <RankFeedback session={session} question={q} /> : null}
              {q.kind === 'test' ? <div className="fb-detail">{t('test.passRule', { need: q.passNeed, total: q.groups.length })}</div> : null}
              {q.kind === 'sing' ? <div className="fb-detail">{t('sing.selfNote')}</div> : null}
            </div>
          ) : null}
        </div>

        <div className="s-actions" ref={actionsRef}>
          {answered && state.overlay === 'none' ? (
            <button type="button" className="btn primary" onClick={session.next}>
              <span>{state.pendingCelebration ? t('practice.seeResult') : t('practice.next')} →</span>
              {isBlindPlay ? (
                <kbd className="blind-kbd">
                  {q.kind === 'blindplay'
                    ? `${t('blindplay.pedalBadge.single')} / ${formatShortcutKeyBadge(
                        Progress.getState().settings.blindKeyNextPhrase,
                        t('blindplay.key.space'),
                        t('blindplay.key.enter'),
                      )}`
                    : t('blindplay.pedalNextBadge')}
                </kbd>
              ) : null}
            </button>
          ) : null}
        </div>
      </main>

      {state.overlay === 'level' ? (
        <LevelOverlay session={session} moduleId={q.moduleId} levelIdx={q.levelIdx} />
      ) : null}
      {state.overlay === 'daily' ? <DailyOverlay session={session} total={cfg.dailyTotal ?? DAILY_TOTAL} /> : null}
    </div>
  );
}

function SessionHead({
  title,
  subtitle,
  score,
  onBack,
}: {
  title: string;
  subtitle: string;
  score: string;
  onBack: () => void;
}): JSX.Element {
  const t = useT();
  return (
    <header className="s-head">
      <button type="button" className="iconbtn" aria-label={t('common.back')} onClick={onBack}>
        ←
      </button>
      <div className="s-title">
        <div>{title}</div>
        <div className="s-sub">{subtitle}</div>
      </div>
      <div className="s-score">{score}</div>
    </header>
  );
}

// ── 选项题 ────────────────────────────────────────────────────────────────────

function ChoiceAnswer({ session }: { session: Session }): JSX.Element {
  const t = useT();
  const q = session.question;
  const midiSnapshot = useSyncExternalStore(
    (cb) => midiEngine.subscribeSnapshot(cb),
    () => midiEngine.getSnapshot(),
  );
  const [bufferedCount, setBufferedCount] = useState(0);
  const bufRef = useRef<number[]>([]);
  const timerRef = useRef<number | null>(null);

  const midiInput = q?.kind === 'choice' ? q.midiInput : undefined;
  const answered = session.state.answered;

  useEffect(() => {
    bufRef.current = [];
    setBufferedCount(0);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [q, answered]);

  useEffect(() => {
    if (midiInput === undefined || answered) return;
    void midiEngine.reconnectIfGranted();
    return midiEngine.subscribeEvents((ev) => {
      if (ev.type !== 'noteon') return;
      if (Progress.getState().settings.midiSoundMode === 'web-echo') {
        pianoEngine.triggerNotes([ev.midi], 0.65);
      }
      if (midiInput.kind === 'degree') {
        const matched = matchMidiToDegree(ev.midi, midiInput.rootMidi, midiInput.allowedIds);
        if (matched !== null) session.choose(matched);
        return;
      }
      bufRef.current = [...bufRef.current.slice(-11), ev.midi];
      setBufferedCount(bufRef.current.length);

      if (midiInput.kind === 'interval') {
        const matched = matchMidiToInterval(
          bufRef.current,
          midiInput.dir ?? 'a',
          midiInput.allowedIds,
        );
        if (matched !== null) {
          bufRef.current = [];
          setBufferedCount(0);
          session.choose(matched);
        }
        return;
      }
      if (midiInput.kind === 'scale') {
        const matched = matchMidiToScale(bufRef.current, midiInput.allowedIds);
        if (matched !== null) {
          bufRef.current = [];
          setBufferedCount(0);
          session.choose(matched);
        }
        return;
      }
      if (midiInput.kind === 'chord') {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          const notes = bufRef.current;
          const matched = matchMidiToChord(notes, midiInput.allowedIds);
          bufRef.current = [];
          setBufferedCount(0);
          if (matched !== null) session.choose(matched);
        }, 320);
      }
    });
  }, [answered, midiInput, session]);

  if (q === null || q.kind !== 'choice') return <></>;
  return (
    <>
      {midiInput !== undefined && !answered && midiSnapshot.status === 'connected' ? (
        <div className="choice-midi-pill">
          🎹 {t('practice.midiPlayToAnswer')}
          {bufferedCount > 0 ? ` · ${t('practice.midiBuffered', { n: bufferedCount })}` : ''}
        </div>
      ) : null}
      <div className="opt-grid">
      {q.options.map((option, index) => {
        const isAnswer = option.id === q.answerId;
        const isPick = option.id === session.state.choicePick;
        const classes = ['opt'];
        if (session.state.answered) {
          if (isAnswer) classes.push('good');
          else if (isPick) classes.push('bad');
          else classes.push('dim');
        }
        return (
          <button
            key={option.id}
            type="button"
            className={classes.join(' ')}
            disabled={session.state.answered}
            onClick={() => session.choose(option.id)}
          >
            {index < 10 ? <span className="opt-kbd">{String((index + 1) % 10)}</span> : null}
            <span className="opt-label">{option.label}</span>
            {option.sub !== undefined ? <span className="opt-sub">{option.sub}</span> : null}
          </button>
        );
      })}
      </div>
    </>
  );
}

function ChoiceFeedback({ session }: { session: Session }): JSX.Element {
  const t = useT();
  const q = session.question;
  const result = session.state.result;
  if (q === null || q.kind !== 'choice' || result === null) return <></>;
  const correct = q.options.find((option) => option.id === q.answerId);
  const picked = q.options.find((option) => option.id === session.state.choicePick);
  return (
    <>
      <div className="fb-detail">
        {result.correct
          ? correct?.label
          : t('practice.itWas', { correct: correct?.label ?? '', yours: picked?.label ?? '' })}
      </div>
      {!result.correct && q.playOption !== null ? (
        <div className="fb-compare">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              if (session.state.choicePick !== null) void q.playOption?.(session.state.choicePick);
            }}
          >
            ▶ {t('practice.yourPick')}
          </button>
          <button type="button" className="btn small" onClick={() => void q.playOption?.(q.answerId)}>
            ▶ {t('practice.answer')}
          </button>
        </div>
      ) : null}
      {q.mnemonic !== null ? <div className="fb-mnemonic">♪ {q.mnemonic}</div> : null}
    </>
  );
}

// ── 级数序列题 ────────────────────────────────────────────────────────────────

function SequenceAnswer({ session }: { session: Session }): JSX.Element {
  const t = useT();
  const q = session.question;
  if (q === null || q.kind !== 'sequence') return <></>;
  return (
    <>
      <div className="slots">
        {q.answerSeq.map((_, index) => {
          const value = session.state.seqPick[index] ?? null;
          const given = q.given[index] === true;
          const classes = ['slot'];
          if (given && value === null) classes.push('ghost');
          if (value !== null) classes.push('filled');
          if (session.state.answered) {
            classes.push(value === q.answerSeq[index] ? 'good' : 'bad');
          }
          return (
            <div key={index} className={classes.join(' ')}>
              {value ?? (given ? q.answerSeq[index] : '·')}
            </div>
          );
        })}
      </div>
      <div className="opt-grid numerals">
        {q.options.map((option, index) => (
          <button
            key={option.id}
            type="button"
            className="opt numeral"
            disabled={session.state.answered}
            onClick={() => session.fillSlot(option.id)}
          >
            {index < 10 ? <span className="opt-kbd">{String((index + 1) % 10)}</span> : null}
            <span className="opt-label">{option.label}</span>
          </button>
        ))}
      </div>
      <div className="seq-tools">
        <button type="button" className="btn small" onClick={session.undoSlot} disabled={session.state.answered}>
          ⌫ {t('practice.undo')}
        </button>
      </div>
    </>
  );
}

function SequenceFeedback({ session }: { session: Session }): JSX.Element {
  const t = useT();
  const q = session.question;
  if (q === null || q.kind !== 'sequence') return <></>;
  return (
    <>
      <div className="fb-detail">
        {session.state.result?.correct === true ? '' : `${t('practice.answer')}: `}
        {q.answerSeq.join(' – ')}
      </div>
      <div className="fb-compare">
        <button type="button" className="btn small" onClick={() => void q.playProgressionOnly()}>
          ▶ {t('practice.chordsOnly')}
        </button>
        <button type="button" className="btn small" onClick={() => void q.play()}>
          ▶ {t('practice.withCadence')}
        </button>
      </div>
    </>
  );
}

// ── 旋律听写 ──────────────────────────────────────────────────────────────────

function MelodyAnswer({
  session,
  pianoRef,
}: {
  session: Session;
  pianoRef: RefObject<PianoHandle | null>;
}): JSX.Element {
  const t = useT();
  const q = session.question;
  if (q === null || q.kind !== 'melody') return <></>;
  const slots = q.targetMidis.map((_, index) => {
    const value = session.state.melodyPick[index];
    const given = q.firstGiven && index === 0;
    const classes = ['slot', 'note'];
    if (value === undefined && given) classes.push('ghost');
    if (value !== undefined) classes.push('filled');
    if (session.state.answered) {
      classes.push(value === q.targetMidis[index] ? 'good' : 'bad');
    }
    return (
      <div key={index} className={classes.join(' ')}>
        {/* 第一个音是提示：显示音名，但用户仍要自己弹一遍（沿袭 earpath 的做法） */}
        {value === undefined
          ? given
            ? midiName(q.targetMidis[index] ?? 0)
            : '·'
          : midiName(value)}
      </div>
    );
  });

  return (
    <>
      <div className="slots">{slots}</div>
      <div className="piano-wrap">
        <Piano
          ref={pianoRef}
          lo={q.keyRange[0]}
          hi={q.keyRange[1]}
          tonic={q.tonicMidi}
          enabled={!session.state.answered}
          onKey={(midi) => {
            pianoEngine.triggerNotes([midi], 0.7);
            session.playMelodyNote(midi);
          }}
        />
      </div>
      <div className="seq-tools">
        <button
          type="button"
          className="btn small"
          onClick={session.undoMelodyNote}
          disabled={session.state.answered}
        >
          ⌫ {t('practice.undo')}
        </button>
      </div>
    </>
  );
}

function MelodyFeedback({
  session,
  pianoRef,
}: {
  session: Session;
  pianoRef: RefObject<PianoHandle | null>;
}): JSX.Element {
  const t = useT();
  const q = session.question;
  if (q === null || q.kind !== 'melody') return <></>;
  if (session.state.result?.correct === true) {
    return <div className="fb-detail">{q.targetMidis.map(midiName).join(' ')}</div>;
  }
  return (
    <>
      <div className="fb-detail">
        {t('practice.answer')}: {q.targetMidis.map(midiName).join(' ')}
      </div>
      <div className="fb-compare">
        <button type="button" className="btn small" onClick={() => void q.playMelodyOnly()}>
          ▶ {t('practice.melody')}
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            const tempo = Progress.getState().settings.melodyTempo;
            pianoRef.current?.clear();
            void q.playMelodyOnly();
            q.targetMidis.forEach((midi, index) => {
              window.setTimeout(
                () => pianoRef.current?.flash(midi, 'hl-good', tempo * 880),
                index * tempo * 1000,
              );
            });
          }}
        >
          👆 {t('practice.showOnPiano')}
        </button>
      </div>
    </>
  );
}

// ── 排序题（yuegan 的核心练习） ───────────────────────────────────────────────

function RankAnswer({
  session,
  question,
}: {
  session: Session;
  question: RankQuestion;
}): JSX.Element {
  const t = useT();
  const judgment = session.state.judgment;
  const noteCount = question.noteCount;

  return (
    <>
      <RankGrid
        noteCount={noteCount}
        selected={session.state.rankDraft}
        disabled={session.state.answered}
        details={judgment?.details}
        // 答完之前每一格都能点：自己选过的可以改，别的音占着的点了就是两个音互换——
        // 「被占了怎么办」的规则在 core 的 assignRank 里，这里只把点击交回去。
        onAssign={(noteIndex, rank) => session.assign(noteIndex, rank)}
      />

      {/* 反馈阶段：每个音一行铺满宽度——挤在窄列里会把「与上一个音相差 N 个半音」折成三行 */}
      {judgment === null ? null : (
        <div className="rank-feedback-list">
          {question.exercise.pitches.map((pitch, noteIndex) => {
            const detail = judgment.details[noteIndex];
            if (detail === undefined) {
              return null;
            }
            const semitones =
              noteIndex === 0
                ? null
                : intervalBetween(
                    question.exercise.pitches[noteIndex - 1] as number,
                    pitch,
                  ).semitones;
            return (
              <div key={noteIndex} className="rank-feedback-row">
                <span className="rank-note">{t('practice.noteIndex', { n: noteIndex + 1 })}</span>
                <span className={detail.isCorrect ? 'tag tag-right' : 'tag tag-wrong'}>
                  {detail.isCorrect ? t('practice.rankRight') : t('practice.rankWrong')}
                </span>
                <span className="muted">
                  {t('practice.yours')}{' '}
                  <span className="nowrap">{t('practice.rankValue', { n: detail.answeredRank })}</span>
                </span>
                <span className="muted">
                  {t('practice.correctRank')}{' '}
                  <span className="nowrap">{t('practice.rankValue', { n: detail.correctRank })}</span>
                </span>
                <span className="rank-truth">
                  {t('practice.truthPitch')} <strong>{question.noteNames[noteIndex]}</strong>
                </span>
                {semitones === null ? null : (
                  <span className="muted">{t('practice.fromPrevious', { n: semitones })}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!session.state.answered ? (
        <button
          type="button"
          className="btn primary"
          disabled={!session.canSubmitRank}
          onClick={session.submitRank}
        >
          {session.canSubmitRank ? t('practice.submit') : t('practice.fillAll')}
        </button>
      ) : null}
    </>
  );
}

/** 排序题的总体反馈：排对了几个 + 真实的高低顺序（含每个音的真实音高）。 */
function RankFeedback({
  session,
  question,
}: {
  session: Session;
  question: RankQuestion;
}): JSX.Element {
  const t = useT();
  const judgment = session.state.judgment;
  const truth = question.exercise.pitches
    .map((pitch, index) => ({ pitch, name: question.noteNames[index] ?? '' }))
    .sort((a, b) => a.pitch - b.pitch);

  return (
    <>
      {judgment === null ? null : (
        <div className="fb-detail">
          {t('practice.rankMatched', { matched: judgment.matchedCount, total: judgment.noteCount })}
        </div>
      )}
      {judgment === null ? null : (
        <ContourChart
          yours={judgment.details.map((detail) => detail.answeredRank)}
          correct={judgment.details.map((detail) => detail.correctRank)}
        />
      )}
      <div className="fb-detail">
        {t('practice.truthOrder')}: {truth.map((item) => item.name).join(' → ')}
        {` · ${t('practice.span', { n: question.spanSemitones })}`}
      </div>
    </>
  );
}


// ── 结算浮层 ──────────────────────────────────────────────────────────────────

function LevelOverlay({
  session,
  moduleId,
  levelIdx,
}: {
  session: Session;
  moduleId: string;
  levelIdx: number;
}): JSX.Element {
  const t = useT();
  const mod = moduleById(moduleId);
  const level = mod?.levels[levelIdx];
  const nextLevel = mod?.levels[levelIdx + 1];
  return (
    <div className="overlay">
      <div className="celebrate">
        <div className="celebrate-emoji">🎉</div>
        <div className="celebrate-title">{t('practice.levelComplete')}</div>
        <div className="celebrate-sub">
          {mod === undefined ? '' : t(mod.titleKey)} · {level === undefined ? '' : t(level.nameKey)}
        </div>
        <div className="celebrate-actions">
          {nextLevel !== undefined ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => go(`#/practice/${moduleId}/${levelIdx + 1}`)}
            >
              {t('practice.nextLevel')}: {t(nextLevel.nameKey)} →
            </button>
          ) : null}
          <button type="button" className="btn" onClick={session.keepPracticing}>
            {t('practice.keepPracticing')}
          </button>
          <button type="button" className="btn ghost" onClick={() => go('#/')}>
            {t('common.home')}
          </button>
        </div>
      </div>
    </div>
  );
}

function DailyOverlay({ session, total }: { session: Session; total: number }): JSX.Element {
  const t = useT();
  const correct = session.state.correctCount;
  const pct = Math.round((correct / total) * 100);
  return (
    <div className="overlay">
      <div className="celebrate">
        <div className="celebrate-emoji">{pct >= 80 ? '🔥' : pct >= 50 ? '💪' : '🌱'}</div>
        <div className="celebrate-title">{t('practice.workoutComplete')}</div>
        <div className="celebrate-sub">{t('practice.workoutScore', { correct, total, pct })}</div>
        <div className="celebrate-actions">
          <button type="button" className="btn primary" onClick={() => go('#/')}>
            {t('practice.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
