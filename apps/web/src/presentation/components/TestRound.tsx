/**
 * 连续测试的作答与揭晓：一组一组排，中途只显示「第几组」，不给对错；全部交完才揭晓。
 *
 * 草稿的「被占档位互换」与「能否提交」仍然是 core 的 assignRank / isDraftSubmittable，
 * 这里只持有每一组的草稿并转发点击。
 */

import { useEffect, useRef, useState, type JSX } from 'react';
import { assignRank, createAnswerDraft, isDraftSubmittable, type RankSequence } from '@yuegan/core';
import type { TestQuestion } from '../../questions/types';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { useT } from '../../i18n';
import { ContourChart } from './ContourChart';
import { NoteTicker } from './NoteTicker';
import { RankGrid } from './RankGrid';
import type { Session } from '../useSession';

export function TestRound({ session, question }: { session: Session; question: TestQuestion }): JSX.Element {
  const t = useT();
  const total = question.groups.length;
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState(() => question.groups.map(() => createAnswerDraft(question.noteCount)));
  const [plays, setPlays] = useState<number[]>(() => question.groups.map(() => 0));
  const [playing, setPlaying] = useState(false);
  const [heard, setHeard] = useState(() => question.groups.map(() => false));
  const [runId, setRunId] = useState(0);
  const busy = useRef(false);
  /** 播放令牌：换组就把令牌作废，迟到的收尾不会把新一组锁在「正在播放」。 */
  const token = useRef(0);

  useEffect(() => () => {
    token.current += 1;
    pianoEngine.stopNow();
  }, []);

  const replayTargets = async (playTargets: () => Promise<void>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    const mine = ++token.current;
    setPlaying(true);
    try {
      await pianoEngine.load();
      if (token.current === mine) await playTargets();
    } catch (error) {
      console.warn('yuegan: 播放失败', error);
    } finally {
      if (token.current === mine) { busy.current = false; setPlaying(false); }
    }
  };

  const reveal = session.state.testReveal;
  const group = question.groups[index];

  if (reveal !== null) {
    return (
      <div className="test-reveal">
        <div className={session.state.result?.correct === true ? 'test-score is-pass' : 'test-score'}>
          {t('test.score', { got: reveal.correctGroups, total })}
        </div>
        <p className="muted">{t('test.passRule', { need: question.passNeed, total })}</p>
        <div className="test-grid">
          {question.groups.map((item, groupIndex) => {
            const judgment = reveal.judgments[groupIndex];
            const ok = judgment?.isCorrect === true;
            return (
              <div key={item.exercise.id} className={ok ? 'test-card is-correct' : 'test-card is-wrong'}>
                <div className="test-card-head">
                  <strong>{t('test.group', { n: groupIndex + 1 })}</strong>
                  <span className={ok ? 'tag tag-right' : 'tag tag-wrong'}>
                    {ok ? t('practice.rankRight') : t('practice.rankWrong')}
                  </span>
                </div>
                {judgment === undefined ? null : (
                  <ContourChart
                    yours={judgment.details.map((detail) => detail.answeredRank)}
                    correct={judgment.details.map((detail) => detail.correctRank)}
                  />
                )}
                <div className="rank-truth">
                  {t('practice.truthPitch')} <strong>{item.noteNames.join(' · ')}</strong>
                </div>
                {item.cue === null ? null : <div className="muted tiny">{item.cue}</div>}
                <button type="button" className="btn small" disabled={playing} onClick={() => void replayTargets(item.playTargetsOnly)}>
                  ▶ {t('test.replayTargets')}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (group === undefined) return <></>;
  const draft = drafts[index] ?? createAnswerDraft(question.noteCount);
  const played = plays[index] ?? 0;
  const left = question.playLimit - played;
  const complete = isDraftSubmittable(draft, question.noteCount);
  const allDone = drafts.every((item, i) => heard[i] === true && isDraftSubmittable(item, question.noteCount));

  const play = async (): Promise<void> => {
    if (busy.current || left <= 0) return;
    busy.current = true;
    token.current += 1;
    const mine = token.current;
    setPlays((current) => current.map((value, i) => (i === index ? value + 1 : value)));
    setRunId((value) => value + 1);
    setPlaying(true);
    try {
      await pianoEngine.load();
      if (token.current !== mine) return;
      await group.play();
      if (token.current === mine) {
        setHeard((current) => current.map((value, i) => i === index ? true : value));
      }
    } catch (error) {
      console.warn('yuegan: 播放失败', error);
    } finally {
      // 只有最后一次发起的播放有权解锁；被换组打断的旧播放不许改状态。
      if (token.current === mine) {
        busy.current = false;
        setPlaying(false);
      }
    }
  };

  /** 换组一律先停掉正在放的音：否则下一组的「听这一组」要等上一组播完才能点。 */
  const goTo = (target: number): void => {
    token.current += 1;
    pianoEngine.stopNow();
    busy.current = false;
    setPlaying(false);
    setIndex(target);
  };

  const submit = (): void => {
    if (!allDone || busy.current) return;
    pianoEngine.stopNow();
    session.submitTest(drafts.map((item) => item as unknown as RankSequence));
  };

  return (
    <div className="test-run">
      <div className="test-progress" role="tablist" aria-label={t('test.progress')}>
        {question.groups.map((item, groupIndex) => {
          const done = isDraftSubmittable(drafts[groupIndex] ?? [], question.noteCount);
          const classes = ['test-pip'];
          if (groupIndex === index) classes.push('is-current');
          if (done) classes.push('is-done');
          return (
            <button
              key={item.exercise.id}
              type="button"
              role="tab"
              aria-selected={groupIndex === index}
              className={classes.join(' ')}
              disabled={playing}
              onClick={() => goTo(groupIndex)}
            >
              {groupIndex + 1}
            </button>
          );
        })}
      </div>

      <div className="test-play">
        <button type="button" className={playing ? 'btn primary playing' : 'btn primary'} disabled={playing || left <= 0} onClick={() => void play()}>
          {played === 0 ? `▶ ${t('test.play')}` : `↻ ${t('test.replay')}`}
        </button>
        <span className="muted">{t('test.playsLeft', { n: Math.max(left, 0) })}</span>
      </div>
      <NoteTicker count={question.noteCount} stepMs={question.noteStepMs} runId={runId} playing={playing} />
      {group.cue === null ? null : <div className="cue">{group.cue}</div>}

      <RankGrid
        noteCount={question.noteCount}
        selected={draft}
        disabled={!heard[index] || playing}
        onAssign={(noteIndex, rank) =>
          setDrafts((current) => current.map((item, i) => (i === index ? assignRank(item, noteIndex, rank) : item)))
        }
      />

      <div className="test-nav">
        <button type="button" className="btn" disabled={playing || index === 0} onClick={() => goTo(index - 1)}>
          ← {t('test.prev')}
        </button>
        {index < total - 1 ? (
          <button type="button" className="btn" disabled={playing || !complete || !heard[index]} onClick={() => goTo(index + 1)}>
            {t('test.next')} →
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={playing || !allDone} onClick={submit}>
            {allDone ? t('test.submit') : t('test.fillAll')}
          </button>
        )}
      </div>
    </div>
  );
}
