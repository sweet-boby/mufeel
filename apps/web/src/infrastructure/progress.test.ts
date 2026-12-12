import { beforeEach, describe, expect, it, vi } from 'vitest';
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
});
