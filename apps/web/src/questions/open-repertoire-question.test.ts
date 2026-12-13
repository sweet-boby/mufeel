/**
 * 开源曲库（POP909 原始多轨 MIDI 按小节切分）盲弹出题适配层测试：
 *   1. 课程表中盲弹模块严禁残留任何手写流行歌曲音符关卡；
 *   2. `generateOpenRepertoireBlindPlay` 默认以右手主旋律（`handFocus: 'rh'`）配原谱伴奏开局，
 *      支持 `1 / 2 / 4 / 8` 小节动态重切分与 `rh / both / lh` 切换；
 *   3. 所有示范播放入口均输出原始多轨 MIDI 无损音频切片，且分句提示走中英 `t(...)` 格式化。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeRawMidiPerformance,
  describeBlindStepCoaching,
  type OpenRepertoireAnnotation,
} from '@yuegan/core';
import { MODULES, moduleById } from '../course/curriculum';
import { translator } from '../i18n/translate';
import * as Progress from '../infrastructure/progress';
import {
  clearBlindLevelScopes,
  generateOpenRepertoireBlindPlay,
  setBlindLevelBarsPerPhrase,
  setBlindLevelHandFocus,
  setBlindLevelScope,
  setBlindLevelTextureMode,
  setBlindLevelTranspose,
} from './blindplay';
import type { PlaybackEvent } from './playback';
import type { GenerateContext } from './types';

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function vlq(value: number): number[] {
  let v = Math.max(0, Math.trunc(value));
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return bytes;
}

function makeTrack(name: string, rawEvents: readonly { tick: number; data: number[] }[]): number[] {
  const sorted = [...rawEvents].sort((a, b) => a.tick - b.tick);
  const body: number[] = [];
  if (name.length > 0) {
    const ascii = Array.from(name, (ch) => ch.charCodeAt(0));
    body.push(0x00, 0xff, 0x03, ...vlq(ascii.length), ...ascii);
  }
  let cursor = 0;
  for (const ev of sorted) {
    const delta = Math.max(0, ev.tick - cursor);
    cursor += delta;
    body.push(...vlq(delta), ...ev.data);
  }
  body.push(0x00, 0xff, 0x2f, 0x00);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

/** 构造 4 小节标准三轨（Tempo + MELODY + PIANO）原始 SMF 测试夹具（120 BPM，4/4，每小节 2.0s）。 */
function buildSyntheticPop909Midi(): Uint8Array {
  const tpq = 480;
  const barTicks = tpq * 4;
  const tempoTrack = makeTrack('TEMPO', [
    { tick: 0, data: [0xff, 0x51, 0x03, 0x07, 0xa1, 0x20] }, // 500,000 us = 120 BPM
    { tick: 0, data: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] }, // 4/4
  ]);

  // 第 1 小节仅 PIANO 前奏；第 2..4 小节含 MELODY + PIANO 双手伴奏 + CC64 踏板
  const melodyEvents: { tick: number; data: number[] }[] = [];
  const melodyNotes = [
    { tick: barTicks * 1, dur: tpq * 2, midi: 64 },
    { tick: barTicks * 1 + tpq * 2, dur: tpq * 2, midi: 67 },
    { tick: barTicks * 2, dur: tpq * 2, midi: 69 },
    { tick: barTicks * 2 + tpq * 2, dur: tpq * 2, midi: 67 },
    { tick: barTicks * 3, dur: tpq * 2, midi: 65 },
    { tick: barTicks * 3 + tpq * 2, dur: tpq * 2, midi: 60 },
  ];
  for (const n of melodyNotes) {
    melodyEvents.push({ tick: n.tick, data: [0x90, n.midi, 96] });
    melodyEvents.push({ tick: n.tick + n.dur, data: [0x80, n.midi, 0] });
  }
  const melodyTrack = makeTrack('MELODY', melodyEvents);

  const pianoEvents: { tick: number; data: number[] }[] = [];
  for (let b = 0; b < 4; b += 1) {
    const base = b * barTicks;
    const bass = b % 2 === 0 ? 48 : 43;
    const chordTop = b === 0 ? 72 : 60;
    pianoEvents.push({ tick: base, data: [0xb1, 64, 127] });
    pianoEvents.push({ tick: base, data: [0x91, bass, 78] });
    pianoEvents.push({ tick: base, data: [0x81, bass, 0] });
    pianoEvents.push({ tick: base + tpq, data: [0x91, 55, 72] });
    pianoEvents.push({ tick: base + tpq * 2, data: [0x81, 55, 0] });
    pianoEvents.push({ tick: base + tpq * 2, data: [0x91, chordTop, 74] });
    pianoEvents.push({ tick: base + tpq * 3, data: [0x81, chordTop, 0] });
    pianoEvents.push({ tick: base + barTicks - 10, data: [0xb1, 64, 0] });
  }
  const pianoTrack = makeTrack('PIANO', pianoEvents);

  const header = [
    0x4d, 0x54, 0x68, 0x64,
    ...u32(6),
    ...u16(1),
    ...u16(3),
    ...u16(tpq),
  ];
  return new Uint8Array([...header, ...tempoTrack, ...melodyTrack, ...pianoTrack]);
}

function makeFakeContext(lang: 'zh' | 'en', captured: PlaybackEvent[][]): GenerateContext {
  return {
    t: translator(lang),
    weight: () => 1,
    play: async (events) => {
      captured.push([...events]);
    },
    playPitches: async () => {},
    settings: {
      chordStyle: 'block+arp',
      degreeLabels: 'solfege',
      melodyTempo: 0.55,
    },
  };
}

describe('盲弹课程与开源曲库适配层', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    Progress.resetAll();
    clearBlindLevelScopes();
  });

  it('课程表盲弹关卡零手写流行歌曲，所有流行关均绑定真实 POP909 原始编号', () => {
    const mod = moduleById('blindplay');
    expect(mod).toBeDefined();
    const bannedPrefixes = [
      'qhc',
      'qingtian',
      'dongfengpo',
      'juhuatai',
      'yueliang',
      'tianmimi',
      'shinian',
      'shanghaitan',
      'yijianmei',
      'canghai',
      'songbie',
    ];
    for (const lv of mod!.levels) {
      expect(lv.kind).toBe('blindplay');
      if (lv.kind !== 'blindplay') continue;
      for (const prefix of bannedPrefixes) {
        expect(lv.id.startsWith(prefix)).toBe(false);
        expect(lv.pieceId.startsWith(prefix)).toBe(false);
      }
      if (lv.id.startsWith('pop')) {
        expect(lv.pop909Id).toMatch(/^\d{3}$/);
        expect(lv.pieceId).toBe(`pop909-${lv.pop909Id}`);
        expect(lv.defaultScope).toBe('phrase');
      }
    }
    expect(
      mod!.levels.some((lv) => lv.kind === 'blindplay' && lv.pop909Id === '236'),
    ).toBe(true);
    expect(MODULES.some((m) => m.id === 'blindplay')).toBe(true);
  });

  it('默认进入分散小节精练（phrase）、支持织体切换与 10 指复音示范帧同步', async () => {
    const mod = moduleById('blindplay')!;
    const perf = decodeRawMidiPerformance(buildSyntheticPop909Midi());
    const annotation: OpenRepertoireAnnotation = {
      downbeats: [0, 2, 4, 6],
      chords: [
        [0, 2, 'C:maj'],
        [2, 4, 'G:maj/3'],
        [4, 6, 'A:min'],
        [6, 8, 'F:maj7'],
      ],
    };
    const loaded = {
      id: '236',
      pieceId: 'pop909-test-236',
      meta: {
        id: '236',
        title: '发如雪',
        artist: '周杰伦',
        key: 'C:maj',
        bpm: 120,
        beatsPerBar: 4,
        barCount: 4,
        durationSec: 8,
      },
      annotation,
      performance: perf,
    };

    const capturedZh: PlaybackEvent[][] = [];
    // 默认不传 defaultScope 时应直接进入分散小节精练（scope: 'phrase'，2 小节微练习）
    const qDefault = generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      { levelId: 'test-236' },
      makeFakeContext('zh', capturedZh),
    );
    expect(qDefault.scope).toBe('phrase');
    expect(qDefault.barsPerPhrase).toBe(2);
    expect(qDefault.textureMode).toBe('melody');
    expect(qDefault.segments.every((s) => s.musicalSection !== undefined)).toBe(true);
    expect(qDefault.segments.every((s) => (s.noteCount ?? 0) > 0)).toBe(true);
    expect((qDefault.getDemoFrames?.() ?? []).length).toBeGreaterThan(0);

    // 跟弹模式：验证小节+段落+化简和弦提示与原始多轨音频回放
    setBlindLevelScope('test-236', 'follow');
    const q2 = generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      { levelId: 'test-236', defaultBarsPerPhrase: 2 },
      makeFakeContext('zh', capturedZh),
    );

    expect(q2.pop909Id).toBe('236');
    expect(q2.barsPerPhrase).toBe(2);
    expect(q2.handFocus).toBe('rh');
    expect(q2.pieceHands).toBe('both');
    expect(q2.hands).toBe('rh');
    expect(q2.totalPhrases).toBe(2);
    expect(q2.segments[0]?.cue).toContain('第 1–2 小节');
    expect(q2.segments[0]?.cue).toContain('C → G/3');
    expect(q2.segments[1]?.cue).toContain('第 3–4 小节');
    expect(q2.segments[1]?.cue).toContain('Am → Fmaj7');
    expect(q2.stepChords?.length).toBe(q2.plan.steps.length);
    expect(q2.rawKeyRoot).toBe(60);
    expect(q2.keySignature).toBe('C:maj');

    // 第 1–2 小节切片中 MELODY 首音位于 t=2.0s（第 2 小节起点，对应和弦 G:maj/3 -> C 大调 5级转位 V）
    const coach0 = describeBlindStepCoaching({
      steps: q2.plan.steps,
      stepIndex: 0,
      effectiveKeyRoot: q2.effectiveKeyRoot,
      rawKeyRoot: q2.rawKeyRoot,
      transposeSemitones: q2.transposeSemitones,
      keySignature: q2.keySignature,
      stepChords: q2.stepChords,
    });
    expect(coach0.chord.degree).toBe(5);
    expect(coach0.chord.numeral).toBe('V');
    expect(coach0.chord.isInversion).toBe(true);
    expect(coach0.phraseProgression.length).toBeGreaterThanOrEqual(2);

    // 移调 +4 半音至 E 大调后，功能级数仍严格保持 5级转位 (V) 不变
    setBlindLevelTranspose('test-236', 4);
    const q2Transposed = generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      { levelId: 'test-236', defaultBarsPerPhrase: 2 },
      makeFakeContext('zh', capturedZh),
    );
    const coach0Transposed = describeBlindStepCoaching({
      steps: q2Transposed.plan.steps,
      stepIndex: 0,
      effectiveKeyRoot: q2Transposed.effectiveKeyRoot,
      rawKeyRoot: q2Transposed.rawKeyRoot,
      transposeSemitones: q2Transposed.transposeSemitones,
      keySignature: q2Transposed.keySignature,
      stepChords: q2Transposed.stepChords,
    });
    expect(coach0Transposed.chord.degree).toBe(5);
    expect(coach0Transposed.chord.numeral).toBe('V');
    setBlindLevelTranspose('test-236', 0);

    // 播放首句与全曲连播：必须输出包含 PIANO 低音伴奏与 MELODY 在内的完整原始多轨事件 + 示范帧
    await q2.playCurrentSegmentOnly(0);
    expect(capturedZh.length).toBe(1);
    const seg0Midis = capturedZh[0]!.map((e) => e.midi);
    expect(seg0Midis).toContain(48); // PIANO 低音
    expect(seg0Midis).toContain(64); // MELODY 右手
    expect((q2.getDemoFrames?.() ?? []).length).toBeGreaterThan(0);

    await q2.playFullDemo(0);
    expect(capturedZh.length).toBe(2);
    const fullMidis = capturedZh[1]!.map((e) => e.midi);
    expect(fullMidis).toContain(48);
    expect(fullMidis).toContain(43);
    expect(fullMidis).toContain(69);
    expect(fullMidis).toContain(60);

    // 切换为 1 小节粒度 + 英文界面：第一小节纯伴奏前奏应标记 Bar 1 · Intro
    setBlindLevelBarsPerPhrase('test-236', 1);
    const capturedEn: PlaybackEvent[][] = [];
    const q1En = generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      { levelId: 'test-236', defaultScope: 'follow' },
      makeFakeContext('en', capturedEn),
    );
    expect(q1En.barsPerPhrase).toBe(1);
    expect(q1En.totalPhrases).toBe(4);
    expect(q1En.segments[0]?.cue).toContain('Bar 1 · Intro');
    expect(q1En.segments[1]?.cue).toContain('Bar 2');
    expect(q1En.segments[1]?.cue).toContain('G/3');

    // 切换为双手和弦 / 原谱全音（full）与分句精练（phrase）
    setBlindLevelHandFocus('test-236', 'both');
    setBlindLevelTextureMode('test-236', 'full');
    setBlindLevelScope('test-236', 'phrase');
    const qBothPhrase = generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      { levelId: 'test-236' },
      makeFakeContext('zh', capturedZh),
    );
    expect(qBothPhrase.scope).toBe('phrase');
    expect(qBothPhrase.handFocus).toBe('both');
    expect(qBothPhrase.textureMode).toBe('full');
    expect(qBothPhrase.hands).toBe('both');
    expect(qBothPhrase.plan.steps.some((s) => s.notes.some((n) => n.hand === 'L'))).toBe(true);
    expect(qBothPhrase.plan.steps.some((s) => s.notes.some((n) => n.hand === 'R'))).toBe(true);
  });
});
