import { beforeEach, describe, expect, it, vi } from 'vitest';
import { planMetronomeClicks } from './audio/piano-engine';
import * as Progress from './progress';

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  Progress.resetAll();
});

describe('扩展音高课程的存档口径', () => {
  it('测试每轮只记一次，最近三轮通过两轮才解锁下一关', () => {
    const record = (correct: boolean) => Progress.recordAnswer('pitch', 22, [{ key: 'rk:test:none:5', correct }], correct);
    expect(record(true).justCompleted).toBe(false);
    expect(record(false).justCompleted).toBe(false);
    expect(Progress.isLevelUnlocked('pitch', 23)).toBe(false);
    expect(record(true).justCompleted).toBe(true);
    expect(Progress.levelStats('pitch', 22).recent).toEqual([1, 0, 1]);
    expect(Progress.isLevelUnlocked('pitch', 23)).toBe(true);
  });

  it('模唱自评保留关卡进度和活动，但不混入全站客观正确率', () => {
    for (const correct of [true, true, false, true, true, true]) {
      Progress.recordAnswer('pitch', 26, [{ key: 'sg:singMemory3', correct }], correct);
    }
    expect(Progress.isLevelComplete('pitch', 26)).toBe(true);
    expect(Progress.levelStats('pitch', 26).a).toBe(6);
    expect(Progress.getState().totals).toEqual({ a: 0, c: 0 });
    expect(Progress.itemStats('sg:singMemory3').c).toBe(5);
    expect(Object.values(Progress.getState().activity).reduce((sum, day) => sum + day.a, 0)).toBe(6);
    Progress.recordAnswer('pitch', 10, [], true);
    expect(Progress.getState().totals).toEqual({ a: 1, c: 1 });
  });

  it('回退提示需要足够样本，不强制解锁或影响模唱', () => {
    for (let i = 0; i < 11; i++) Progress.recordAnswer('pitch', 10, [], false);
    expect(Progress.shouldReviewPrevious('pitch', 10)).toBe(false);
    Progress.recordAnswer('pitch', 10, [], false);
    expect(Progress.shouldReviewPrevious('pitch', 10)).toBe(true);
    expect(Progress.isLevelUnlocked('pitch', 11)).toBe(false);
    for (let i = 0; i < 12; i++) Progress.recordAnswer('pitch', 26, [], false);
    expect(Progress.shouldReviewPrevious('pitch', 26)).toBe(false);
  });

  it('追加新关卡不会改变前十关的存档位置与完成规则', () => {
    for (let i = 0; i < 11; i++) Progress.recordAnswer('pitch', 9, [], i >= 1);
    expect(Progress.isLevelComplete('pitch', 9)).toBe(false);
    Progress.recordAnswer('pitch', 9, [], true);
    expect(Progress.isLevelComplete('pitch', 9)).toBe(true);
    expect(Progress.isLevelUnlocked('pitch', 10)).toBe(true);
    const backup = Progress.exportJSON();
    Progress.resetAll();
    Progress.importJSON(backup);
    expect(Progress.levelStats('pitch', 9).a).toBe(12);
    expect(Progress.isLevelUnlocked('pitch', 10)).toBe(true);
  });

  it('按曲目隔离保存盲弹 tier / l3ErrorMode / transposeExplicit，互不污染全局与其他曲目', () => {
    expect(Progress.DEFAULT_SETTINGS.blindTier).toBe('anchor');
    expect(Progress.getEffectiveBlindTier('pop909-236', 'both')).toBe('anchor');
    expect(Progress.getEffectiveBlindTier('ode-rh-c', 'rh')).toBe('guided');

    Progress.updateBlindPiecePrefs('pop909-236', {
      tier: 'blind',
      l3ErrorMode: 'flow',
      barsPerPhrase: 4,
      transposeSemitones: 0,
      transposeExplicit: true,
    });

    expect(Progress.getEffectiveBlindTier('pop909-236', 'both')).toBe('blind');
    expect(Progress.getEffectiveBlindL3ErrorMode('pop909-236')).toBe('flow');
    expect(Progress.getBlindPieceRecord('pop909-236').transposeExplicit).toBe(true);

    // 另一首曲目与全局设置不受影响
    expect(Progress.getState().settings.blindTier).toBe('anchor');
    expect(Progress.getState().settings.blindL3ErrorMode).toBe('gate');
    expect(Progress.getState().settings.blindBarsPerPhrase).toBe(2);
    expect(Progress.getEffectiveBlindTier('pop909-516', 'both')).toBe('anchor');
    expect(Progress.getEffectiveBlindL3ErrorMode('pop909-516')).toBe('gate');

    // 导出/导入完整保留分曲目字段
    const backup = Progress.exportJSON();
    Progress.resetAll();
    Progress.importJSON(backup);
    expect(Progress.getEffectiveBlindTier('pop909-236', 'both')).toBe('blind');
    expect(Progress.getEffectiveBlindL3ErrorMode('pop909-236')).toBe('flow');
    expect(Progress.getBlindPieceRecord('pop909-236').transposeExplicit).toBe(true);
  });

  it('慢速抒情曲 0.5× 节拍器周期上限放宽至 3.0s（如 2.14s 不再被错误钳制到 2.0s）', () => {
    const clicks = planMetronomeClicks(0, 2.14, { beatsPerBar: 4 }, 0, 5.0);
    expect(clicks.length).toBeGreaterThanOrEqual(3);
    expect(clicks[1]!.atCtxSec - clicks[0]!.atCtxSec).toBeCloseTo(2.14, 6);
    expect(clicks[2]!.atCtxSec - clicks[1]!.atCtxSec).toBeCloseTo(2.14, 6);

    const clampedHigh = planMetronomeClicks(0, 4.5, { beatsPerBar: 4 }, 0, 7.0);
    expect(clampedHigh[1]!.atCtxSec - clampedHigh[0]!.atCtxSec).toBeCloseTo(3.0, 6);
  });

  it('单手曲目默认 0.75× 精准落在第 1 阶，练完一句后不漂移，显式切换 1× 后持久保留', () => {
    expect(Progress.getEffectiveBlindTempoScale('ode-rh-c', 'rh')).toBe(0.75);
    expect(Progress.getEffectiveBlindTempoScale('pop909-236', 'both')).toBe(1);

    Progress.recordBlindAttempt('ode-rh-c', {
      tier: 'guided',
      accuracyPct: 100,
      speedNpm: 80,
      rhythmPct: 95,
      phraseResults: [{ phraseIndex: 0, clean: true }],
    });
    expect(Progress.getEffectiveBlindTempoScale('ode-rh-c', 'rh')).toBe(0.75);

    Progress.updateBlindPiecePrefs('ode-rh-c', { tempoScale: 1 });
    expect(Progress.getEffectiveBlindTempoScale('ode-rh-c', 'rh')).toBe(1);
    expect(Progress.getBlindPieceRecord('ode-rh-c').tempoExplicit).toBe(true);
  });
});
