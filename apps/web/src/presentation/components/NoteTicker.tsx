/**
 * 播放时轮流点亮「第几个音」的小圆点（视频 005/006 的「边听边跟」的排序版）。
 *
 * 只显示序号、不显示音高或音名——作答前的界面不许泄露音高（AGENTS.md「别做的事」）。
 * 点亮用 CSS 动画的延迟排程，不开定时器，所以卸载或换题不会残留回调。
 */

import type { CSSProperties, JSX } from 'react';

export function NoteTicker({
  count,
  stepMs,
  runId,
  playing,
}: {
  count: number;
  stepMs: number;
  /** 每次重新播放换一个值，强制动画从头开始。 */
  runId: number;
  playing: boolean;
}): JSX.Element {
  return (
    <div className="ticker" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <span
          key={`${runId}-${index}`}
          className={playing ? 'tick is-running' : 'tick'}
          style={{ '--tick-delay': `${index * stepMs}ms`, '--tick-dur': `${stepMs}ms` } as CSSProperties}
        >
          {index + 1}
        </span>
      ))}
    </div>
  );
}
