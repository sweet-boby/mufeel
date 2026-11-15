/**
 * 走向对比图：把「你排的」与「正确的」两条高低折线叠在一起（视频里「画走向」的排序版）。
 *
 * 纵轴只有档位 1…n，没有音名刻度；反馈阶段才渲染，所以不违反「作答时不显示音高」。
 */

import type { JSX } from 'react';
import { useT } from '../../i18n';

const W = 240;
const H = 120;
const PAD = 14;

function points(ranks: readonly number[], noteCount: number): { x: number; y: number }[] {
  const stepX = ranks.length > 1 ? (W - PAD * 2) / (ranks.length - 1) : 0;
  return ranks.map((rank, index) => ({
    x: PAD + index * stepX,
    y: H - PAD - ((rank - 1) / Math.max(noteCount - 1, 1)) * (H - PAD * 2),
  }));
}

const toPath = (items: readonly { x: number; y: number }[]): string =>
  items.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');

export function ContourChart({
  yours,
  correct,
}: {
  yours: readonly number[];
  correct: readonly number[];
}): JSX.Element {
  const t = useT();
  const n = correct.length;
  const right = points(correct, n);
  const mine = points(yours, n);
  return (
    <figure className="contour">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('contour.label')}>
        {Array.from({ length: n }, (_, index) => {
          const y = H - PAD - (index / Math.max(n - 1, 1)) * (H - PAD * 2);
          return <line key={index} x1={PAD} x2={W - PAD} y1={y} y2={y} className="contour-grid" />;
        })}
        <path d={toPath(right)} className="contour-line is-correct" />
        <path d={toPath(mine)} className="contour-line is-yours" />
        {right.map((point, index) => (
          <circle key={`c${index}`} cx={point.x} cy={point.y} r={4} className="contour-dot is-correct" />
        ))}
        {mine.map((point, index) => (
          <circle key={`y${index}`} cx={point.x} cy={point.y} r={2.6} className="contour-dot is-yours" />
        ))}
      </svg>
      <figcaption>
        <span className="legend is-correct">{t('contour.correct')}</span>
        <span className="legend is-yours">{t('contour.yours')}</span>
      </figcaption>
    </figure>
  );
}
