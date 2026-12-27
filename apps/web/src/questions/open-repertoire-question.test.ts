/**
 * 开源曲库（POP909 原始多轨 MIDI 按小节切分）盲弹出题适配层测试：
 *   1. 课程表中盲弹模块严禁残留任何手写流行歌曲音符关卡；
 *   2. `generateOpenRepertoireBlindPlay` 默认以右手主旋律（`handFocus: 'rh'`）配原谱伴奏开局，
 *      支持 `1 / 2 / 4 / 8` 小节动态重切分与 `rh / both / lh` 切换；
 *   3. 所有示范播放入口均输出原始多轨 MIDI 无损音频切片，且分句提示走中英 `t(...)` 格式化。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compileSongPack,
  decodeRawMidiPerformance,
  describeBlindStepCoaching,
  songPackToParsedPiece,
  type OpenRepertoireAnnotation,
  type SongPackSpec,
} from '@yuegan/core';
import {
  computeWhiteKeyTranspose,
  matchActiveBlindStage,
  stagesForBlindQuestion,
} from '../course/blind-progression';
import { MODULES, moduleById } from '../course/curriculum';
import { translator } from '../i18n/translate';
import * as Progress from '../infrastructure/progress';
import {
  cadenceAnchorEvents,
  clearBlindLevelScopes,
  generateBlindPlay,
  generateCustomMidiBlindPlay,
  generateOpenRepertoireBlindPlay,
  setBlindLevelBarsPerPhrase,
  setBlindLevelHandFocus,
  setBlindLevelScope,
  setBlindLevelTextureMode,
  setBlindLevelTranspose,
  setBlindPieceCursor,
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
    // 答题期 cue 不得泄露绝对和弦名（绝对和弦名仅存 shortChords 供反馈/桥接使用）
    expect(q2.segments[0]?.cue).not.toContain('C → G/3');
    expect(q2.segments[0]?.shortChords).toContain('C → G/3');
    expect(q2.segments[0]?.barOffsetMs).toBeTypeOf('number');
    expect(q2.segments[1]?.cue).toContain('第 3–4 小节');
    expect(q2.segments[1]?.cue).not.toContain('Am → Fmaj7');
    expect(q2.segments[1]?.shortChords).toContain('Am → Fmaj7');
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
    expect(q1En.segments[1]?.cue).not.toContain('G/3');
    expect(q1En.segments[1]?.shortChords).toContain('G/3');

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

  it('首次进入黑键多 POP909 自动白键简化 + 不在出题时预递增游标 + 独奏 playAtStep 不泄旋律', async () => {
    const mod = moduleById('blindplay')!;
    const perf = decodeRawMidiPerformance(buildSyntheticPop909Midi());
    const annotation: OpenRepertoireAnnotation = {
      downbeats: [0, 2, 4, 6],
      chords: [
        [0, 2, 'B:maj'],
        [2, 4, 'F#:maj/3'],
        [4, 6, 'G#:min'],
        [6, 8, 'E:maj'],
      ],
    };
    const loadedB = {
      id: '236',
      pieceId: 'pop909-test-bmaj',
      meta: {
        id: '236',
        title: '发如雪',
        artist: '周杰伦',
        key: 'B:maj', // 5 升号，首次进入应自动移调 +1 到 C 大调
        bpm: 120,
        beatsPerBar: 4,
        barCount: 4,
        durationSec: 8,
      },
      annotation,
      performance: perf,
    };

    const captured: PlaybackEvent[][] = [];
    const q1 = generateOpenRepertoireBlindPlay(
      mod,
      loadedB,
      { levelId: 'test-bmaj' },
      makeFakeContext('zh', captured),
    );
    expect(q1.transposeSemitones).toBe(1);
    expect(q1.effectiveKeyRoot % 12).toBe(0);

    // 连续重新生成（模拟从「练本句和弦」返回）应停留在完全相同的 phraseIndex，绝不自动 +1
    const q1Again = generateOpenRepertoireBlindPlay(
      mod,
      loadedB,
      { levelId: 'test-bmaj' },
      makeFakeContext('zh', captured),
    );
    expect(q1Again.phraseIndex).toBe(q1.phraseIndex);

    // 显式切回原调 0 后应牢记用户选择，不再被自动白键覆盖
    Progress.updateBlindPiecePrefs(loadedB.pieceId, {
      transposeSemitones: 0,
      transposeExplicit: true,
    });
    const qOriginal = generateOpenRepertoireBlindPlay(
      mod,
      loadedB,
      { levelId: 'test-bmaj' },
      makeFakeContext('zh', captured),
    );
    expect(qOriginal.transposeSemitones).toBe(0);

    // 独奏（full）模式即使从中间 step 调用 playAtStep 也只放 I-V-I 基准终止式，绝不泄旋律
    setBlindLevelScope('test-bmaj', 'full');
    const qSolo = generateOpenRepertoireBlindPlay(
      mod,
      loadedB,
      { levelId: 'test-bmaj' },
      makeFakeContext('zh', captured),
    );
    captured.length = 0;
    await qSolo.playAtStep(Math.max(1, qSolo.plan.steps.length - 1));
    expect(captured).toHaveLength(1);
    expect(captured[0]).toEqual(cadenceAnchorEvents(qSolo.effectiveKeyRoot, false));

    // 大调/小调 I-V-I / i-V-i 立调终止式各 3 组和弦，约 0.86s
    const majCad = cadenceAnchorEvents(60, false);
    const minCad = cadenceAnchorEvents(69, true);
    expect(majCad).toHaveLength(3);
    expect(majCad[0]?.midis).toEqual([60, 64, 67]);
    expect(minCad[0]?.midis).toEqual([57, 60, 64]);
  });

  it('古典小调曲目自带 A:min 调号且所有古典关卡首次进入均精确命中阶梯（零误报自定义圆点）', () => {
    const mod = moduleById('blindplay')!;
    const captured: PlaybackEvent[][] = [];
    const ctx = makeFakeContext('zh', captured);

    const classicLevels = mod.levels
      .map((lv, idx) => ({ lv, idx }))
      .filter(({ lv }) => lv.kind === 'blindplay' && lv.pop909Id === undefined);
    expect(classicLevels.length).toBeGreaterThanOrEqual(9);

    for (const { lv, idx } of classicLevels) {
      if (lv.kind !== 'blindplay') continue;
      setBlindPieceCursor(lv.pieceId, 0);
      const q = generateBlindPlay(mod, lv, idx, ctx);
      expect(q).not.toBeNull();
      if (q === null) continue;

      const stages = stagesForBlindQuestion({
        pieceHands: q.pieceHands,
        hasTexture: q.textureMode !== undefined,
        hasBars: q.barsPerPhrase !== undefined,
      });
      const tier = Progress.getEffectiveBlindTier(q.pieceId, q.pieceHands);
      const matched = matchActiveBlindStage(
        {
          scope: q.scope,
          ...(q.barsPerPhrase !== undefined ? { barsPerPhrase: q.barsPerPhrase } : {}),
          ...(q.textureMode !== undefined ? { textureMode: q.textureMode } : {}),
          handFocus: q.handFocus,
          tempoScale: q.tempoScale,
          tier,
        },
        stages,
      );
      expect(matched, `Level ${lv.id} should match a progression stage on fresh entry`).not.toBeNull();
      expect(matched?.order, `Level ${lv.id} should start on Stage 1`).toBe(1);

      if (lv.pieceId === 'elise-rh-am' || lv.pieceId === 'elise-both-am' || lv.pieceId === 'greensleeves-both-am') {
        expect(q.keySignature).toBe('A:min');
        const wk = computeWhiteKeyTranspose(q.rawKeyRoot ?? q.effectiveKeyRoot, q.keySignature);
        expect(wk.needsFriendlyKey).toBe(false);
        expect(wk.semitones).toBe(0);
      }
      if (lv.hands === 'rh') {
        expect(q.handFocus).toBe('rh');
      }
    }
  });

  it('generateCustomMidiBlindPlay 与 compileSongPack 的 beatSec 完全对齐，且小调 SongPack 正确带出 keySignature', () => {
    const mod = moduleById('blindplay')!;
    const pack: SongPackSpec = {
      schemaVersion: 1,
      id: 'fast-minor-pack',
      title: { zh: '高速小调测试', en: 'Fast Minor Test' },
      key: { root: 'A4', mode: 'minor' },
      meter: { timeSig: '4/4', bpm: 160, beatUnit: 'eighth' },
      hands: 'rh',
      phrases: [
        {
          id: 'p1',
          cue: { zh: '第一句', en: 'Phrase 1' },
          steps: [
            { rh: 'A4', dur: 1 },
            { rh: 'C5', dur: 1 },
            { rh: 'E5', dur: 2 },
          ],
        },
      ],
    };
    const parsed = songPackToParsedPiece(pack);
    const captured: PlaybackEvent[][] = [];
    const ctx: GenerateContext = {
      ...makeFakeContext('zh', captured),
      settings: {
        chordStyle: 'block+arp',
        degreeLabels: 'solfege',
        melodyTempo: 0.85, // 故意偏离默认 0.55，验证不再误缩放 SongPack beatSec
      },
    };
    const q = generateCustomMidiBlindPlay(
      mod,
      {
        id: 'test-fast-minor',
        title: '高速小调测试',
        createdAt: 0,
        piece: parsed,
        songPack: pack,
      },
      ctx,
    );
    const compiled = compileSongPack(pack, {
      handFocus: 'rh',
      tempoScale: q.tempoScale,
      phraseIndices: [0],
    });
    expect(q.tempoScale).toBe(0.75);
    expect(q.beatSec).toBeCloseTo(compiled.beatSec, 6);
    expect(q.keySignature).toBe('A:min');
    expect(q.handFocus).toBe('rh');
  });

  it('首次进入未练过的 POP909 曲目优先落到首句副歌，显式选句后则尊重用户游标', () => {
    const mod = moduleById('blindplay')!;
    const tpq = 480;
    const barTicks = tpq * 4;
    const tempoTrack = makeTrack('TEMPO', [
      { tick: 0, data: [0xff, 0x51, 0x03, 0x07, 0xa1, 0x20] },
      { tick: 0, data: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] },
    ]);
    // 12 小节：第 1-4 小节稀疏低音区（前奏/主歌），第 5-8 小节高音区密集高潮（副歌），第 9-12 小节稀疏尾声
    const melEvs: { tick: number; data: number[] }[] = [];
    const pianoEvs: { tick: number; data: number[] }[] = [];
    for (let b = 0; b < 12; b += 1) {
      const base = b * barTicks;
      pianoEvs.push({ tick: base, data: [0x91, 48, 72] });
      pianoEvs.push({ tick: base + tpq * 2, data: [0x81, 48, 0] });
      if (b >= 4 && b < 8) {
        for (let q = 0; q < 4; q += 1) {
          const midi = 72 + (q % 2) * 4;
          melEvs.push({ tick: base + q * tpq, data: [0x90, midi, 108] });
          melEvs.push({ tick: base + q * tpq + tpq - 40, data: [0x80, midi, 0] });
        }
      } else if (b >= 2) {
        melEvs.push({ tick: base, data: [0x90, 60, 76] });
        melEvs.push({ tick: base + tpq * 2, data: [0x80, 60, 0] });
      }
    }
    const header = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(1), ...u16(3), ...u16(tpq)];
    const bytes = new Uint8Array([
      ...header,
      ...tempoTrack,
      ...makeTrack('MELODY', melEvs),
      ...makeTrack('PIANO', pianoEvs),
    ]);
    const loadedChorus = {
      id: '999',
      pieceId: 'pop909-test-chorus-first',
      meta: {
        id: '999',
        title: '副歌优先测试',
        artist: 'Test',
        key: 'C:maj',
        bpm: 120,
        beatsPerBar: 4,
        barCount: 12,
        durationSec: 24,
      },
      annotation: {
        downbeats: Array.from({ length: 12 }, (_, i) => i * 2),
        chords: Array.from({ length: 12 }, (_, i): [number, number, string] => [i * 2, (i + 1) * 2, 'C:maj']),
      },
      performance: decodeRawMidiPerformance(bytes),
    };

    // 模拟 ModuleScreen 点卡片时仅写入 barsPerPhrase/scope（未写 lastPhraseIndex）
    Progress.updateBlindPiecePrefs(loadedChorus.pieceId, {
      barsPerPhrase: 2,
      scope: 'phrase',
    });
    const captured: PlaybackEvent[][] = [];
    const qFresh = generateOpenRepertoireBlindPlay(
      mod,
      loadedChorus,
      { levelId: 'test-chorus-first' },
      makeFakeContext('zh', captured),
    );
    const expectedChorus =
      qFresh.segments.find((s) => s.isChorusHighlight) ??
      qFresh.segments.find((s) => s.musicalSection === 'chorus');
    expect(expectedChorus).toBeDefined();
    expect(expectedChorus!.phraseIndex).toBeGreaterThan(0);
    expect(qFresh.phraseIndex).toBe(expectedChorus!.phraseIndex);

    // 显式切到第 0 句后应尊重用户选择
    setBlindPieceCursor(loadedChorus.pieceId, 0);
    Progress.updateBlindPiecePrefs(loadedChorus.pieceId, { lastPhraseIndex: 0 });
    const qExplicit0 = generateOpenRepertoireBlindPlay(
      mod,
      loadedChorus,
      { levelId: 'test-chorus-first' },
      makeFakeContext('zh', captured),
    );
    expect(qExplicit0.phraseIndex).toBe(0);
  });
});
