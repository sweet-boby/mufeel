/**
 * 模块页：一关一关的阶梯，带进度圆环、筹码与解锁状态。
 */

import type { JSX } from 'react';
import { moduleById, type LevelDef } from '../../course/curriculum';
import { CHORDS, DEGREES, INTERVALS } from '@yuegan/core';
import { scaleNameKey, INTERVAL_NAME_KEYS, SCALE_NAME_KEYS } from '../../i18n/domain-labels';
import { useT } from '../../i18n';
import * as Progress from '../../infrastructure/progress';
import { Ring, TopBar, formatPct, moduleColor } from '../components/Chrome';
import { go, useProgressVersion } from '../hooks';

export function ModuleScreen({ moduleId }: { moduleId: string }): JSX.Element {
  const t = useT();
  useProgressVersion();
  const mod = moduleById(moduleId);

  if (mod === undefined) {
    return (
      <div className="page">
        <TopBar />
        <p className="muted">{t('module.notFound')}</p>
        <button type="button" className="btn" onClick={() => go('#/')}>
          {t('common.home')}
        </button>
      </div>
    );
  }

  const itemLabel = (id: string): string => {
    switch (moduleId) {
      case 'intervals':
        return INTERVALS[id]?.short ?? id;
      case 'chords':
        return CHORDS[id]?.short ?? id;
      case 'scales':
        return t(scaleNameKey(id));
      case 'degrees':
        return Progress.getState().settings.degreeLabels === 'number'
          ? (DEGREES[id]?.number ?? id)
          : (DEGREES[id]?.solfege ?? id);
      default:
        return id;
    }
  };

  const chipsFor = (level: LevelDef): string[] => {
    // 排序关卡的筹码是「几个音 · 哪一档」，这正是它练的东西。
    if (level.kind === 'rank') {
      return level.accompaniment === undefined
        ? [t('module.pitch.rank.chip', { n: level.noteCount }), t(`tier.${level.tier}`)]
        : [t('module.pitch.rank.chip', { n: level.noteCount }), t('module.pitch.chip.accompanied')];
    }
    if (level.kind === 'test') {
      return [t('module.pitch.chip.test', { total: level.groupCount }), t('module.pitch.chip.pass', { need: level.passNeed })];
    }
    if (level.kind === 'sing') {
      const base = level.ids.length === 0 ? [] : level.ids.map((id) => t((level.material === 'scale' ? SCALE_NAME_KEYS : INTERVAL_NAME_KEYS)[id] ?? id));
      return [...base, t('module.pitch.chip.sing', { n: level.rounds })];
    }
    if ('items' in level) return level.items.map(itemLabel);
    if ('pool' in level) return level.pool.map(itemLabel);
    return [];
  };

  return (
    <div className="page" style={moduleColor(mod.color)}>
      <TopBar />
      <div className="mod-head">
        <button type="button" className="iconbtn" aria-label={t('common.back')} onClick={() => go('#/')}>
          ←
        </button>
        <span className="mod-icon">{mod.icon}</span>
        <div>
          <h1>{t(mod.titleKey)}</h1>
          <p className="muted">{t(mod.blurbKey)}</p>
        </div>
      </div>

      <div className="tipbox">
        <strong>{t('module.howToList')} · </strong>
        {t(mod.tipKey)}
      </div>

      <div className="level-list">
        {mod.levels.map((level, index) => {
          const section = level.sectionKey ?? null;
          const previousSection = mod.levels[index - 1]?.sectionKey ?? null;
          const sectionHeader =
            section !== null && section !== previousSection ? (
              <div className="lv-section" key={`section-${section}`}>
                <h2>{t(section)}</h2>
                {level.sectionTipKey === undefined ? null : <p className="muted">{t(level.sectionTipKey)}</p>}
              </div>
            ) : null;
          const unlocked = Progress.isLevelUnlocked(moduleId, index);
          const complete = Progress.isLevelComplete(moduleId, index);
          const stats = Progress.levelStats(moduleId, index);
          const chips = chipsFor(level);

          const status = complete ? (
            <span className="lv-status done">✓</span>
          ) : unlocked ? (
            <Ring pct={Progress.levelProgress(moduleId, index)} size={34} stroke={4} />
          ) : (
            <span className="lv-status locked">🔒</span>
          );

          const isCurrent = index === Progress.currentLevelIndex(moduleId);
          const className = `card level-row kind-${level.kind}${unlocked ? '' : ' locked'}${complete ? ' complete' : ''}${isCurrent ? ' is-current' : ''}`;
          const body = (
            <>
              <div className="lv-num">{index + 1}</div>
              <div className="lv-main">
                <div className="lv-name">{t(level.nameKey)}</div>
                <div className="lv-hint">{unlocked ? t(level.hintKey) : t('module.lockedHint')}</div>
                {chips.length > 0 ? (
                  <div className="lv-chips">
                    {chips.map((chip, chipIndex) => (
                      <span key={`${chip}-${chipIndex}`} className="chip">
                        {chip}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="lv-side">
                {stats.a > 0 ? <span className="lv-acc">{level.kind === 'sing' ? t('sing.selfLabel') : ''} {formatPct(stats.c, stats.a)}</span> : null}
                {status}
              </div>
            </>
          );

          return (
            <div className="lv-entry" key={level.id}>
              {sectionHeader}
              {unlocked ? (
                <button type="button" className={className} onClick={() => go(`#/practice/${moduleId}/${index}`)}>
                  {body}
                </button>
              ) : (
                <div className={className}>{body}</div>
              )}
              {Progress.shouldReviewPrevious(moduleId, index) ? (
                <button type="button" className="btn small review-hint" onClick={() => go(`#/practice/${moduleId}/${index - 1}`)}>
                  {t('module.pitch.reviewPrevious')}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {Progress.getState().settings.freeRoam ? null : (
        <p className="tiny muted" style={{ textAlign: 'center', marginTop: '0.9rem' }}>
          {t('module.freeRoamHint')}{' '}
          <a href="#/settings">{t('nav.settings')}</a>。
        </p>
      )}
    </div>
  );
}
