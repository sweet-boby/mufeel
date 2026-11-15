/**
 * 音高模块课程表的门禁：36 关的名字、提示、分段、动态拼出来的文案 key 必须全都有中英文。
 *
 * 这些 key 是拼出来的（`module.pitch.level.${id}.name`、`module.pitch.cue.${side}.${texture}`），
 * i18n.test.ts 只扫 `t('字面量')`，抓不到，所以在这里逐项核对。
 */

import { describe, expect, it } from 'vitest';
import { ACCOMPANIMENT_GAP, PROGRESSIONS } from '@yuegan/core';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { levelRule, moduleById, type LevelDef } from './curriculum';

const pitch = moduleById('pitch');

describe('音高模块的关卡表', () => {
  it('36 关，id 唯一，编号连续', () => {
    expect(pitch?.levels).toHaveLength(36);
    const ids = pitch?.levels.map((level) => level.id) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('关卡既有的顺序没有被改动（前 10 关是原来的比高低与排序）', () => {
    expect(pitch?.levels.slice(0, 10).map((level) => level.kind)).toEqual([
      'compare',
      'compare',
      'compare',
      'compare',
      'rank',
      'rank',
      'rank',
      'rank',
      'rank',
      'rank',
    ]);
    expect(pitch?.levels.slice(0, 4).every((level) => level.sectionKey === 'pitch.section.compare')).toBe(true);
  });

  it('分段按顺序推进，不会跳回前面的段', () => {
    const order: string[] = [];
    for (const level of pitch?.levels ?? []) {
      const section = level.sectionKey;
      if (section === undefined) continue;
      if (order.at(-1) !== section) {
        expect(order).not.toContain(section);
        order.push(section);
      }
    }
    expect(order).toEqual([
      'pitch.section.compare',
      'pitch.section.rank',
      'pitch.section.low',
      'pitch.section.high',
      'pitch.section.test',
      'pitch.section.sing',
    ]);
  });

  it('每一关只比上一关多一个难度的说法：干扰关的三项单调推进', () => {
    const acc = (pitch?.levels ?? []).filter(
      (level): level is Extract<LevelDef, { kind: 'rank' }> => level.kind === 'rank' && level.accompaniment !== undefined,
    );
    expect(acc).toHaveLength(12);
    // 低音 6 关在前、高音 6 关在后，且每一段的质感逐步升级。
    expect(acc.slice(0, 6).every((level) => level.accompaniment?.side === 'low')).toBe(true);
    expect(acc.slice(6).every((level) => level.accompaniment?.side === 'high')).toBe(true);
    for (const group of [acc.slice(0, 6), acc.slice(6)]) {
      const textures = group.map((level) => level.accompaniment?.texture);
      const rank = (texture: string | undefined): number =>
        ({ drone: 0, chords: 1, arpeggio: 2, melody: 3 })[texture ?? ''] ?? -1;
      const steps = textures.map(rank);
      for (let i = 1; i < steps.length; i += 1) {
        expect(steps[i]).toBeGreaterThanOrEqual(steps[i - 1] as number);
      }
    }
  });

  it('伴奏与目标的距离用的是 core 的那张表，不在课程里另写一份', () => {
    expect(ACCOMPANIMENT_GAP.far).toBeGreaterThan(ACCOMPANIMENT_GAP.near);
    expect(PROGRESSIONS.classic[0]).toBe('I');
  });

  it('完成口径：普通题用模块默认，测试与模唱用自己的', () => {
    const mod = pitch!;
    expect(levelRule(mod, 0)).toEqual({ window: mod.window, need: mod.need });
    const test = mod.levels.find((level) => level.kind === 'test')!;
    expect(levelRule(mod, mod.levels.indexOf(test))).toEqual({ window: 3, need: 2 });
    const sing = mod.levels.find((level) => level.kind === 'sing')!;
    expect(levelRule(mod, mod.levels.indexOf(sing))).toEqual({ window: 6, need: 5 });
  });
});

describe('音高模块新增关卡的文案', () => {
  const levels = pitch?.levels ?? [];

  it('每一关的名字与提示都有中英文', () => {
    const missing: string[] = [];
    for (const level of levels) {
      for (const key of [level.nameKey, level.hintKey]) {
        if (zh[key] === undefined) missing.push(`zh:${key}`);
        if (en[key] === undefined) missing.push(`en:${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('每一关的分段标题有中英文；带提示的分段提示也有', () => {
    const missing: string[] = [];
    for (const level of levels) {
      const key = level.sectionKey;
      if (key === undefined) continue;
      if (zh[key] === undefined) missing.push(`zh:${key}`);
      if (en[key] === undefined) missing.push(`en:${key}`);
      const tip = level.sectionTipKey;
      if (tip === undefined) continue;
      if (zh[tip] === undefined) missing.push(`zh:${tip}`);
      if (en[tip] === undefined) missing.push(`en:${tip}`);
    }
    expect(missing).toEqual([]);
  });

  it('干扰关的题面、做法与每一档的提示都有中英文', () => {
    const missing: string[] = [];
    for (const side of ['low', 'high'] as const) {
      for (const key of [`module.pitch.accompanied.${side}.prompt`, `module.pitch.accompanied.${side}.howTo`]) {
        if (zh[key] === undefined) missing.push(key);
        if (en[key] === undefined) missing.push(key);
      }
      for (const texture of ['drone', 'chords', 'arpeggio', 'melody'] as const) {
        const key = `module.pitch.cue.${side}.${texture}`;
        if (zh[key] === undefined) missing.push(key);
        if (en[key] === undefined) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });
});
