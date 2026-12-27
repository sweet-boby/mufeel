/**
 * 指法引擎对比抽屉（FingeringCompareDrawer）：
 *   - 顶部：标题、S/M/L 手型分段切换、示范当前方案与关闭按钮；
 *   - 中部：2×2 卡片实时对比 4 套引擎（classic-v2 / ergonomic-v3 / ackit-beam / lumikey-ai）；
 *   - 底部：逐拍指法差异条（支持基准/对比下拉、全部/仅看差异筛选、点击步骤预览手型并试听单拍）。
 *
 * 严格遵守盲弹规则（AGENTS.md）：绝不显示任何音名/音高（如 C4、F#3、Do/Re/Mi），
 * 仅展示步号（#1、#2）、手别+指号（左5 / 右3）以及动作标记（穿/扩/黑）。
 */

import { useEffect, useMemo, useState, type JSX } from 'react';
import type { BlindStep, FingerNoteTarget } from '@yuegan/core';
import { useT } from '../../i18n';
import {
  compareFingeringStepsBridge,
  type FingeringEngineId,
  type FingeringMetrics,
  type HandSize,
  type LumikeyLoadState,
} from '../../questions/blindplay';
import '../styles/app.css';

export interface EngineComparisonEntry {
  readonly steps: readonly BlindStep[];
  readonly metrics: FingeringMetrics;
  readonly elapsedMs: number;
  readonly repairedCount: number;
}

export interface FingeringCompareDrawerProps {
  open: boolean;
  activeEngine: FingeringEngineId;
  handSize: HandSize;
  engineOutputs: Readonly<Partial<Record<FingeringEngineId, EngineComparisonEntry>>>;
  lumikeyLoadState: LumikeyLoadState;
  lumikeyError: string | null;
  selectedStepIndex: number | null;
  onClose: () => void;
  onSelectEngine: (engine: FingeringEngineId) => void;
  onChangeHandSize: (size: HandSize) => void;
  onDemoActive: () => void;
  onPreviewStep: (stepIndex: number) => void;
}

const ENGINE_ORDER: readonly FingeringEngineId[] = [
  'classic-v2',
  'ergonomic-v3',
  'ackit-beam',
  'lumikey-ai',
];

const HAND_SIZE_OPTIONS: readonly HandSize[] = ['small', 'medium', 'large'];

function scoreToneClass(score: number): string {
  if (score >= 82) return 'tone-high';
  if (score >= 60) return 'tone-mid';
  return 'tone-low';
}

function gestureShortKey(gesture: FingerNoteTarget['gesture']): string | null {
  if (gesture === 'cross') return 'blindplay.fingering.gestureShort.cross';
  if (gesture === 'stretch') return 'blindplay.fingering.gestureShort.stretch';
  if (gesture === 'black') return 'blindplay.fingering.gestureShort.black';
  return null;
}

function FingerBadges({
  step,
  leftShort,
  rightShort,
  showGestures,
  t,
}: {
  step: BlindStep | undefined;
  leftShort: string;
  rightShort: string;
  showGestures: boolean;
  t: ReturnType<typeof useT>;
}): JSX.Element {
  if (step === undefined || step.notes.length === 0) {
    return <span>—</span>;
  }
  return (
    <>
      {step.notes.map((n, idx) => {
        const handLabel = n.hand === 'L' ? leftShort : rightShort;
        const gKey = showGestures ? gestureShortKey(n.gesture) : null;
        return (
          <span
            key={`${n.hand}-${n.midi}-${idx}`}
            className={`fcd-finger-badge ${n.hand === 'L' ? 'hand-l' : 'hand-r'}`}
          >
            {handLabel}
            {n.finger}
            {gKey !== null ? (
              <span className={`fcd-gesture-tag g-${n.gesture}`}>{t(gKey)}</span>
            ) : null}
          </span>
        );
      })}
    </>
  );
}

export function FingeringCompareDrawer({
  open,
  activeEngine,
  handSize,
  engineOutputs,
  lumikeyLoadState,
  lumikeyError,
  selectedStepIndex,
  onClose,
  onSelectEngine,
  onChangeHandSize,
  onDemoActive,
  onPreviewStep,
}: FingeringCompareDrawerProps): JSX.Element | null {
  const t = useT();
  const [baselineEngine, setBaselineEngine] = useState<FingeringEngineId>('classic-v2');
  const [candidateEngine, setCandidateEngine] = useState<FingeringEngineId>(activeEngine);
  const [diffOnly, setDiffOnly] = useState(false);

  useEffect(() => {
    setCandidateEngine(activeEngine);
  }, [activeEngine]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, open]);

  const baseOutput = engineOutputs[baselineEngine];
  const candidateOutput = engineOutputs[candidateEngine];

  const cardDiffs = useMemo(() => {
    const map: Partial<Record<FingeringEngineId, ReturnType<typeof compareFingeringStepsBridge>>> = {};
    if (baseOutput === undefined) return map;
    for (const id of ENGINE_ORDER) {
      const out = engineOutputs[id];
      if (out !== undefined) {
        map[id] = compareFingeringStepsBridge(baseOutput.steps, out.steps);
      }
    }
    return map;
  }, [baseOutput, engineOutputs]);

  const stripDiff = useMemo(() => {
    if (baseOutput === undefined || candidateOutput === undefined) {
      return null;
    }
    return compareFingeringStepsBridge(baseOutput.steps, candidateOutput.steps);
  }, [baseOutput, candidateOutput]);

  const diffStepSet = useMemo(
    () => new Set(stripDiff?.diffStepIndices ?? []),
    [stripDiff],
  );

  const visibleStepIndices = useMemo(() => {
    const total = baseOutput?.steps.length ?? candidateOutput?.steps.length ?? 0;
    const all = Array.from({ length: total }, (_, idx) => idx);
    return diffOnly ? all.filter((idx) => diffStepSet.has(idx)) : all;
  }, [baseOutput?.steps.length, candidateOutput?.steps.length, diffOnly, diffStepSet]);

  if (!open) {
    return null;
  }

  const leftShort = t('blindplay.handLeftShort');
  const rightShort = t('blindplay.handRightShort');
  const totalSteps = baseOutput?.steps.length ?? candidateOutput?.steps.length ?? 0;
  const diffCount = diffStepSet.size;

  return (
    <div
      className="fcd-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        className="fcd-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('blindplay.fingering.drawerTitle')}
      >
        {/* Header */}
        <header className="fcd-header">
          <div className="fcd-title-wrap">
            <h2 className="fcd-title">{t('blindplay.fingering.drawerTitle')}</h2>
            <p className="fcd-sub">{t('blindplay.fingering.drawerSub')}</p>
          </div>
          <div className="fcd-header-actions">
            <div
              className="fcd-size-seg"
              role="group"
              aria-label={t('blindplay.fingering.handSizeLabel')}
            >
              {HAND_SIZE_OPTIONS.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={handSize === sz ? 'fcd-size-btn active' : 'fcd-size-btn'}
                  onClick={() => onChangeHandSize(sz)}
                >
                  {t(`blindplay.fingering.handSizeOption.${sz}`)}
                </button>
              ))}
            </div>
            <button type="button" className="fcd-demo-btn" onClick={onDemoActive}>
              ▶ {t('blindplay.fingering.demoBtn')}
            </button>
            <button type="button" className="fcd-close-btn" onClick={onClose}>
              ✕ {t('blindplay.fingering.closeBtn')}
            </button>
          </div>
        </header>

        {/* 2×2 Engine Comparison Cards */}
        <div className="fcd-cards-grid">
          {ENGINE_ORDER.map((id) => {
            const isActive = activeEngine === id;
            const entry = engineOutputs[id];
            const isAi = id === 'lumikey-ai';
            const isLoadingAi = isAi && lumikeyLoadState === 'loading';
            const isErrorAi = isAi && lumikeyLoadState === 'error';

            let statusText: string;
            let statusCls = 'fcd-status-badge';
            if (isLoadingAi) {
              statusText = t('blindplay.fingering.status.loading');
              statusCls += ' is-loading';
            } else if (isErrorAi) {
              statusText = t('blindplay.fingering.status.error');
              statusCls += ' is-error';
            } else if (isActive) {
              statusText = t('blindplay.fingering.status.active');
              statusCls += ' is-active';
            } else if (isAi && entry === undefined) {
              statusText = t('blindplay.fingering.status.loadAi');
              statusCls += ' is-ai';
            } else {
              statusText = t('blindplay.fingering.status.select');
            }

            const diff = cardDiffs[id];
            const diffPct =
              diff !== undefined ? Math.round(Math.max(0, 100 - diff.agreementPct) * 10) / 10 : 0;
            const diffLabel =
              id === baselineEngine
                ? t('blindplay.fingering.diffBaseline')
                : diff === undefined
                  ? '—'
                  : diff.changedNotes === 0
                    ? t('blindplay.fingering.diffNone')
                    : t('blindplay.fingering.diffSummary', {
                        pct: diffPct,
                        n: diff.changedNotes,
                      });

            const score = entry?.metrics.ergonomicScore ?? 0;

            return (
              <button
                key={id}
                type="button"
                className={`fcd-card${isActive ? ' is-active' : ''}${isErrorAi ? ' is-error' : ''}`}
                onClick={() => onSelectEngine(id)}
              >
                <div className="fcd-card-top">
                  <div>
                    <div className="fcd-card-name">{t(`blindplay.fingering.engine.${id}.name`)}</div>
                    <div className="fcd-card-desc">{t(`blindplay.fingering.engine.${id}.desc`)}</div>
                  </div>
                  <span className={statusCls}>{statusText}</span>
                </div>

                {entry !== undefined ? (
                  <>
                    <div className="fcd-score-row">
                      <div className="fcd-score-meta">
                        <span>{t('blindplay.fingering.scoreLabel')}</span>
                        <span className="fcd-score-value">{score}/100</span>
                      </div>
                      <div className="fcd-score-track" aria-hidden="true">
                        <div
                          className={`fcd-score-fill ${scoreToneClass(score)}`}
                          style={{ width: `${Math.max(4, Math.min(100, score))}%` }}
                        />
                      </div>
                    </div>

                    <div className="fcd-diff-meta">
                      <span className="fcd-diff-pill">{diffLabel}</span>
                      <span className="fcd-ms">
                        {t('blindplay.fingering.elapsedMs', {
                          ms: entry.elapsedMs.toFixed(entry.elapsedMs < 10 ? 1 : 0),
                        })}
                      </span>
                    </div>

                    <div className="fcd-chips">
                      <span className="fcd-chip">
                        {t('blindplay.fingering.metric.crossings', { n: entry.metrics.crossings })}
                      </span>
                      <span
                        className={`fcd-chip${entry.metrics.stretches > 0 ? ' is-warn' : ''}`}
                      >
                        {t('blindplay.fingering.metric.stretches', { n: entry.metrics.stretches })}
                      </span>
                      <span className="fcd-chip">
                        {t('blindplay.fingering.metric.maxSpan', {
                          cm: entry.metrics.maxSpanCm.toFixed(1),
                        })}
                      </span>
                      <span
                        className={`fcd-chip${entry.metrics.blackShortFingers > 0 ? ' is-warn' : ''}`}
                      >
                        {t('blindplay.fingering.metric.blackShort', {
                          n: entry.metrics.blackShortFingers,
                        })}
                      </span>
                      <span className="fcd-chip">
                        {t('blindplay.fingering.metric.weakAlt', {
                          n: entry.metrics.weakFingerAlternations,
                        })}
                      </span>
                      {entry.repairedCount > 0 ? (
                        <span className="fcd-chip is-repaired">
                          {t('blindplay.fingering.metric.repaired', { n: entry.repairedCount })}
                        </span>
                      ) : null}
                    </div>
                  </>
                ) : null}

                {isErrorAi && lumikeyError !== null ? (
                  <div className="fcd-card-error">{lumikeyError}</div>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Interactive Step-by-Step Finger Diff Strip */}
        <section
          className="fcd-diff-panel"
          aria-label={t('blindplay.fingering.diffStripTitle')}
        >
          <div className="fcd-diff-toolbar">
            <span className="fcd-diff-title">{t('blindplay.fingering.diffStripTitle')}</span>
            <div className="fcd-diff-selectors">
              <label className="fcd-select-wrap">
                <span>{t('blindplay.fingering.baseLabel')}</span>
                <select
                  className="fcd-select"
                  value={baselineEngine}
                  onChange={(e) => setBaselineEngine(e.target.value as FingeringEngineId)}
                >
                  {ENGINE_ORDER.map((id) => (
                    <option key={id} value={id} disabled={engineOutputs[id] === undefined}>
                      {t(`blindplay.fingering.short.${id}`)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="fcd-select-wrap">
                <span>{t('blindplay.fingering.candidateLabel')}</span>
                <select
                  className="fcd-select"
                  value={candidateEngine}
                  onChange={(e) => setCandidateEngine(e.target.value as FingeringEngineId)}
                >
                  {ENGINE_ORDER.map((id) => (
                    <option key={id} value={id} disabled={engineOutputs[id] === undefined}>
                      {t(`blindplay.fingering.short.${id}`)}
                    </option>
                  ))}
                </select>
              </label>

              <div className="fcd-filter-seg" role="group">
                <button
                  type="button"
                  className={!diffOnly ? 'fcd-filter-btn active' : 'fcd-filter-btn'}
                  onClick={() => setDiffOnly(false)}
                >
                  {t('blindplay.fingering.filterAll', { n: totalSteps })}
                </button>
                <button
                  type="button"
                  className={diffOnly ? 'fcd-filter-btn active' : 'fcd-filter-btn'}
                  onClick={() => setDiffOnly(true)}
                >
                  {t('blindplay.fingering.filterDiff', { n: diffCount })}
                </button>
              </div>
            </div>
          </div>

          <p className="fcd-diff-hint">{t('blindplay.fingering.stepPreviewHint')}</p>

          {diffOnly && visibleStepIndices.length === 0 ? (
            <div className="fcd-diff-empty">{t('blindplay.fingering.noDiffSteps')}</div>
          ) : (
            <div className="fcd-step-strip">
              {visibleStepIndices.map((idx) => {
                const isDiff = diffStepSet.has(idx);
                const isSelected = selectedStepIndex === idx;
                const baseStep = baseOutput?.steps[idx];
                const altStep = candidateOutput?.steps[idx];
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`fcd-step-cell${isDiff ? ' is-diff' : ''}${isSelected ? ' is-selected' : ''}`}
                    onClick={() => onPreviewStep(idx)}
                  >
                    <span className="fcd-step-idx">#{idx + 1}</span>
                    <span className="fcd-step-line is-base">
                      <FingerBadges
                        step={baseStep}
                        leftShort={leftShort}
                        rightShort={rightShort}
                        showGestures={false}
                        t={t}
                      />
                    </span>
                    <span className="fcd-step-line is-alt">
                      <FingerBadges
                        step={altStep}
                        leftShort={leftShort}
                        rightShort={rightShort}
                        showGestures
                        t={t}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
