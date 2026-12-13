/**
 * i18n 门禁（跑在 vitest 里）：
 *
 * 1. 中英两份字典的 key 必须完全一致——少一条就是界面上少一句文案；
 * 2. 同一条文案的插值占位符必须一致——否则换语言会丢参数（`{n}` 变字面量）；
 * 3. 源码里 `t('key')` 用到的 key 必须都存在——防手滑写错 key，界面直接显示 key 本身；
 * 4. 课程表与乐理数据里所有 `*Key` 字段必须都存在——这两处是动态拼 key 的重灾区。
 *
 * 用 `import.meta.glob` 读源码而不是 node:fs：浏览器包的 tsconfig 不引 node 类型，
 * 这样测试文件本身也能过 typecheck。
 */

import { describe, expect, it } from 'vitest';
import { CHORDS, DEGREES, INTERVALS, SCALES, SONG_PHRASES, SONGS } from '@yuegan/core';
import { MODULES, ONBOARDING_PATHS } from '../course/curriculum';
import {
  CHORD_NAME_KEYS,
  DIRECTIONS,
  INTERVAL_NAME_KEYS,
  INTERVAL_SONG_KEYS,
  SCALE_NAME_KEYS,
  SCALE_SUB_KEYS,
  SONG_PHRASE_CUE_KEYS,
  SONG_TITLE_KEYS,
} from './domain-labels';
import { en } from './en';
import { placeholders } from './translate';
import { zh } from './zh';

const sources = import.meta.glob('../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function usedKeys(): Map<string, string> {
  const found = new Map<string, string>();
  for (const [file, content] of Object.entries(sources)) {
    if (file.includes('/i18n/')) continue;
    for (const match of content.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) {
      found.set(match[1] as string, file);
    }
  }
  return found;
}

describe('字典完整性', () => {
  it('中英 key 完全一致', () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(zhKeys.filter((key) => !enKeys.includes(key))).toEqual([]);
    expect(enKeys.filter((key) => !zhKeys.includes(key))).toEqual([]);
    expect(zhKeys.length).toBeGreaterThan(200);
  });

  it('没有空文案', () => {
    for (const [lang, dict] of Object.entries({ zh, en })) {
      const empty = Object.entries(dict)
        .filter(([, value]) => value.trim() === '')
        .map(([key]) => `${lang}:${key}`);
      expect(empty).toEqual([]);
    }
  });

  it('同一 key 在两种语言里的插值占位符一致', () => {
    const mismatched: string[] = [];
    for (const key of Object.keys(zh)) {
      const a = placeholders(zh[key] ?? '').sort();
      const b = placeholders(en[key] ?? '').sort();
      if (a.join(',') !== b.join(',')) {
        mismatched.push(`${key}: zh={${a}} en={${b}}`);
      }
    }
    expect(mismatched).toEqual([]);
  });
});

describe('源码引用的 key', () => {
  it('每个 t(\'...\') 都能在字典里找到', () => {
    const missing: string[] = [];
    for (const [key, file] of usedKeys()) {
      if (zh[key] === undefined) {
        missing.push(`${key} (${file})`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('课程表与乐理数据的 key', () => {
  it('模块与关卡的每一条文案都存在', () => {
    const missing: string[] = [];
    for (const mod of MODULES) {
      for (const key of [mod.titleKey, mod.blurbKey, mod.tipKey, mod.promptKey, mod.howToKey]) {
        if (key !== undefined && zh[key] === undefined) missing.push(key);
      }
      for (const level of mod.levels) {
        for (const key of [
          level.nameKey,
          level.hintKey,
          level.promptKey,
          level.howToKey,
          level.sectionKey,
          level.sectionTipKey,
        ]) {
          if (key !== undefined && zh[key] === undefined) missing.push(key);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  /**
   * 内容在 core（有哪些音程/和弦/音阶），名字在 Web（`domain-labels.ts` + 两份字典）。
   * 这张测试守的正是这条缝：core 里有的内容，这里必须有名字，否则界面会显示 id 本身。
   */
  it('core 的每一条内容都有名字，且参考曲目都能查到文案', () => {
    const missing: string[] = [];

    // 1) 内容 id 与名字映射必须一一对应（多一个、少一个都算漂移）
    const expectSameIds = (label: string, content: Record<string, unknown>, names: Record<string, string>) => {
      const contentIds = Object.keys(content).sort();
      const nameIds = Object.keys(names).sort();
      if (contentIds.join(',') !== nameIds.join(',')) {
        missing.push(`${label}: core=[${contentIds}] names=[${nameIds}]`);
      }
    };
    expectSameIds('音程', INTERVALS, INTERVAL_NAME_KEYS);
    expectSameIds('和弦', CHORDS, CHORD_NAME_KEYS);
    expectSameIds('音阶', SCALES, SCALE_NAME_KEYS);
    expectSameIds('盲弹曲目', SONGS, SONG_TITLE_KEYS);
    expectSameIds('盲弹乐句', SONG_PHRASES, SONG_PHRASE_CUE_KEYS);

    // 2) 每一条名字都要在字典里
    for (const key of [
      ...Object.values(INTERVAL_NAME_KEYS),
      ...Object.values(CHORD_NAME_KEYS),
      ...Object.values(SCALE_NAME_KEYS),
      ...Object.values(SCALE_SUB_KEYS),
      ...Object.values(SONG_TITLE_KEYS),
      ...Object.values(SONG_PHRASE_CUE_KEYS),
      ...Object.values(DIRECTIONS).map((direction) => direction.nameKey),
    ]) {
      if (zh[key] === undefined) missing.push(key);
    }

    // 3) 参考曲目：key 必须真实存在，且只挂在真实存在的音程上
    for (const [id, songs] of Object.entries(INTERVAL_SONG_KEYS)) {
      if (INTERVALS[id] === undefined) missing.push(`参考曲目挂在不存在的音程上：${id}`);
      for (const songKey of Object.values(songs)) {
        if (zh[songKey] === undefined) missing.push(songKey);
      }
    }

    // 4) 音级标签（Do / 1）是记号，刻意不进字典；数量与 core 对齐即可
    expect(Object.keys(DEGREES)).toHaveLength(12);
    expect(missing).toEqual([]);
  });

  /**
   * 动态拼出来的 key 是门禁的盲区：`t('tier.' + level.tier)` 这类写法在源码里
   * 只是一个字符串拼接，扫不出具体取值，漏一条就会把 key 本身显示给用户。
   * 所以按课程表里真实出现的取值逐个查一遍。
   */
  it('动态拼出来的 key 也都在字典里', () => {
    const missing: string[] = [];

    // 1) 排序关卡的档位显示名：t(`tier.${level.tier}`)
    const tiers = new Set<string>();
    for (const mod of MODULES) {
      for (const level of mod.levels) {
        if (level.kind === 'rank') tiers.add(level.tier);
      }
    }
    expect(tiers.size).toBeGreaterThan(0);
    for (const tier of tiers) {
      for (const key of [`tier.${tier}`]) {
        if (zh[key] === undefined) missing.push(key);
      }
    }

    // 2) 音程模块的选项与提示：t(`theory.interval.${id}`) / t(`theory.direction.${dir}`)
    for (const mod of MODULES) {
      for (const level of mod.levels) {
        if (level.kind !== 'intervals') continue;
        for (const id of level.items) {
          if (zh[`theory.interval.${id}`] === undefined) missing.push(`theory.interval.${id}`);
        }
        for (const dir of level.dirs) {
          if (zh[`theory.direction.${dir}`] === undefined) missing.push(`theory.direction.${dir}`);
        }
      }
    }

    // 3) 比高低题型的三个选项：t(`module.pitch.option.${id}`)
    for (const id of ['up', 'down', 'same']) {
      if (zh[`module.pitch.option.${id}`] === undefined) missing.push(`module.pitch.option.${id}`);
    }

    // 4) 入门路径：t(path.labelKey) / t(path.descKey)
    for (const path of Object.values(ONBOARDING_PATHS)) {
      for (const key of [path.labelKey, path.descKey]) {
        if (zh[key] === undefined) missing.push(key);
      }
    }

    // 5) 盲听盲弹手势动作：blindplay.gesture.* 与调校台动态选项
    for (const gesture of ['home', 'black', 'stretch', 'cross']) {
      if (zh[`blindplay.gesture.${gesture}`] === undefined) {
        missing.push(`blindplay.gesture.${gesture}`);
      }
    }
    for (const style of ['holo', 'wire', 'skin']) {
      if (zh[`blindplay.tuner.style.${style}`] === undefined) {
        missing.push(`blindplay.tuner.style.${style}`);
      }
    }
    for (const zoom of ['fit', 'focus']) {
      if (zh[`blindplay.tuner.zoom.${zoom}`] === undefined) {
        missing.push(`blindplay.tuner.zoom.${zoom}`);
      }
    }
    for (const mode of ['smart', 'phrase-first', 'sustain-only']) {
      for (const prefix of ['pedalMode', 'pedalDesc', 'pedalShort']) {
        if (zh[`blindplay.${prefix}.${mode}`] === undefined) {
          missing.push(`blindplay.${prefix}.${mode}`);
        }
      }
    }
    for (const tier of ['guided', 'anchor', 'fingering', 'blind']) {
      if (zh[`blindplay.tier.${tier}`] === undefined) {
        missing.push(`blindplay.tier.${tier}`);
      }
    }
    for (const focus of ['lh', 'both', 'rh']) {
      if (zh[`blindplay.handFocus.${focus}`] === undefined) {
        missing.push(`blindplay.handFocus.${focus}`);
      }
    }
    for (const voicing of ['melody-clear', 'balanced', 'bass-heavy']) {
      if (zh[`blindplay.voicing.${voicing}`] === undefined) {
        missing.push(`blindplay.voicing.${voicing}`);
      }
    }
    for (const role of ['rh', 'lh', 'ignore']) {
      if (zh[`module.blindplay.trackRole.${role}`] === undefined) {
        missing.push(`module.blindplay.trackRole.${role}`);
      }
    }
    for (const tier of ['quarters', 'eighths', 'waltz', 'syncopated', 'sixteenths', 'compound']) {
      if (zh[`module.rhythm.chip.${tier}`] === undefined) {
        missing.push(`module.rhythm.chip.${tier}`);
      }
    }
    for (const tier of ['two-chord', 'three-chord', 'pop-four', 'full-diatonic', 'minor-basic']) {
      if (zh[`module.harmonize.chip.${tier}`] === undefined) {
        missing.push(`module.harmonize.chip.${tier}`);
      }
    }
    for (const scope of ['phrase', 'follow', 'full']) {
      if (zh[`blindplay.scope.${scope}`] === undefined) {
        missing.push(`blindplay.scope.${scope}`);
      }
    }
    for (const tag of ['steady', 'rushed', 'dragged', 'clipped']) {
      if (zh[`blindplay.timing.${tag}`] === undefined) {
        missing.push(`blindplay.timing.${tag}`);
      }
    }
    for (const artist of [
      'jaychou',
      'jjlin',
      'eason',
      'teresa',
      'faye',
      'jacky',
      'stefanie',
      'mayday',
    ]) {
      if (zh[`module.blindplay.pop909Artist.${artist}`] === undefined) {
        missing.push(`module.blindplay.pop909Artist.${artist}`);
      }
    }
    for (const sec of ['intro', 'verse', 'chorus', 'interlude', 'outro']) {
      if (zh[`blindplay.section.${sec}`] === undefined) {
        missing.push(`blindplay.section.${sec}`);
      }
    }
    for (const tex of ['melody', 'chords', 'full']) {
      if (zh[`blindplay.texture.${tex}`] === undefined) {
        missing.push(`blindplay.texture.${tex}`);
      }
    }
    for (const q of [
      'maj',
      'domMaj',
      'min',
      'dom7',
      'maj7',
      'min7',
      'dim',
      'aug',
      'sus2',
      'sus4',
      'power',
    ]) {
      if (zh[`blindplay.coach.quality.${q}`] === undefined) {
        missing.push(`blindplay.coach.quality.${q}`);
      }
    }
    for (const fn of [
      'tonic',
      'supertonic',
      'mediant',
      'subdominant',
      'dominant',
      'submediant',
      'leading',
    ]) {
      if (zh[`blindplay.coach.fn.${fn}`] === undefined) {
        missing.push(`blindplay.coach.fn.${fn}`);
      }
    }
    for (const sh of [
      'second',
      'third',
      'fourth',
      'fifth',
      'lhFifth',
      'sixth',
      'seventh',
      'octave',
      'triad',
      'four-plus-chord',
    ]) {
      if (zh[`blindplay.coach.shape.${sh}`] === undefined) {
        missing.push(`blindplay.coach.shape.${sh}`);
      }
    }

    // 6) 和弦与转换专项模块的动态 key
    for (const v of ['smooth', 'root-only']) {
      if (zh[`chordtransition.voicing.${v}`] === undefined) {
        missing.push(`chordtransition.voicing.${v}`);
      }
    }
    for (const hm of ['both-pop', 'rh-triad', 'lh-triad', 'arpeggio']) {
      if (zh[`chordtransition.handsMode.${hm}`] === undefined) {
        missing.push(`chordtransition.handsMode.${hm}`);
      }
    }
    for (const ctTier of ['learn', 'symbol', 'ear']) {
      if (zh[`chordtransition.tier.${ctTier}`] === undefined) {
        missing.push(`chordtransition.tier.${ctTier}`);
      }
    }
    for (const inv of ['root', 'first', 'second', 'third']) {
      if (zh[`chordtransition.inv.${inv}`] === undefined) {
        missing.push(`chordtransition.inv.${inv}`);
      }
      if (zh[`chordtransition.invShort.${inv}`] === undefined) {
        missing.push(`chordtransition.invShort.${inv}`);
      }
    }
    for (const q of [
      'maj',
      'min',
      'dom7',
      'maj7',
      'min7',
      'dim',
      'aug',
      'sus2',
      'sus4',
      'power',
    ]) {
      if (zh[`chordtransition.qualityFull.${q}`] === undefined) {
        missing.push(`chordtransition.qualityFull.${q}`);
      }
    }
    for (const role of ['root', 'third', 'fifth', 'seventh', 'sus']) {
      if (zh[`chordtransition.toneRole.${role}`] === undefined) {
        missing.push(`chordtransition.toneRole.${role}`);
      }
    }
    for (const rule of [
      'standard-triad',
      'rh-first-inv-use-2',
      'lh-second-inv-use-2',
      'seventh-four-finger',
      'bass-fifth-octave',
      'bass-root',
      'black-key-ergonomic',
    ]) {
      if (zh[`chordtransition.rule.${rule}`] === undefined) {
        missing.push(`chordtransition.rule.${rule}`);
      }
    }

    expect([...new Set(missing)]).toEqual([]);
  });
});
