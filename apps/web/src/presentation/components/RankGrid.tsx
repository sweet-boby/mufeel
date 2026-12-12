/**
 * 排序题的档位梯（纯展示）：一列一个音，越高的档位放得越高。
 * 练习页与连续测试共用——不做任何音乐判断，点击全部交给调用方（core 的 assignRank）。
 */

import type { JSX } from 'react';
import { useT } from '../../i18n';

export interface RankGridDetail {
  readonly isCorrect: boolean;
  readonly correctRank: number;
  readonly answeredRank: number;
}

export function RankGrid({
  noteCount,
  selected,
  disabled,
  details,
  activeIndex,
  onAssign,
}: {
  noteCount: number;
  selected: readonly (number | null)[];
  disabled: boolean;
  details?: readonly RankGridDetail[] | undefined;
  /** 播放时正在响的第几个音（0 起），其它情况为 -1。 */
  activeIndex?: number | undefined;
  onAssign: (noteIndex: number, rank: number) => void;
}): JSX.Element {
  const t = useT();
  const ranks = Array.from({ length: noteCount }, (_, index) => noteCount - index);
  return (
    <div className="rank-board">
      {Array.from({ length: noteCount }, (_, noteIndex) => {
        const value = selected[noteIndex] ?? null;
        const detail = details?.[noteIndex];
        const classes = ['rank-col'];
        if (detail !== undefined) classes.push(detail.isCorrect ? 'is-correct' : 'is-wrong');
        if (activeIndex === noteIndex) classes.push('is-active');
        return (
          <div key={noteIndex} className={classes.join(' ')}>
            <span className="rank-col-label">{t('practice.noteIndex', { n: noteIndex + 1 })}</span>
            <div className="rank-track">
              {ranks.map((rank) => {
                const cell = ['rank-cell'];
                if (value === rank) cell.push('is-selected');
                if (detail !== undefined) {
                  if (detail.correctRank === rank) cell.push('is-correct');
                  else if (detail.answeredRank === rank) cell.push('is-wrong');
                }
                return (
                  <button key={rank} type="button" className={cell.join(' ')} disabled={disabled} onClick={() => onAssign(noteIndex, rank)}>
                    {rank}
                  </button>
                );
              })}
            </div>
            <span className={value === null ? 'rank-value is-empty' : 'rank-value'}>
              {value === null ? t('practice.noPick') : t('practice.rankValue', { n: value })}
            </span>
          </div>
        );
      })}
    </div>
  );
}
