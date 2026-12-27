import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  advanceBlindStream,
  buildRepertoirePracticeSession,
  compareFingeringSteps,
  createBlindStreamState,
  decodeRawMidiPerformance,
  evaluateFingeringMetrics,
  solveAnatomicalChordFingering,
  summarizeBlindStream,
  type OpenRepertoireAnnotation,
  type OpenRepertoireSongMeta,
  type RepertoireBarsPerPhrase,
} from '../src/index';

const POP909_DIR = fileURLToPath(
  new URL('../../../apps/web/public/repertoire/pop909', import.meta.url),
);

function loadPop909Annotation(id: string): OpenRepertoireAnnotation | undefined {
  const perSongPath = join(POP909_DIR, `${id}.ann.json`);
  if (existsSync(perSongPath)) {
    return JSON.parse(readFileSync(perSongPath, 'utf8')) as OpenRepertoireAnnotation;
  }
  const legacyPath = join(POP909_DIR, 'annotations.json');
  if (existsSync(legacyPath)) {
    const parsed = JSON.parse(readFileSync(legacyPath, 'utf8')) as {
      annotations?: Record<string, OpenRepertoireAnnotation>;
    };
    return parsed.annotations?.[id];
  }
  return undefined;
}

function encodeVlq(value: number): number[] {
  let v = Math.max(0, Math.trunc(value));
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return bytes;
}

function u16be(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function u32be(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

interface SyntheticTrackEvent {
  readonly tick: number;
  readonly bytes: readonly number[];
}

function buildSmfTrack(name: string, rawEvents: readonly SyntheticTrackEvent[]): number[] {
  const sorted = [...rawEvents].sort((a, b) => a.tick - b.tick);
  const body: number[] = [];

  if (name.length > 0) {
    const nameBytes = Array.from(name, (ch) => ch.charCodeAt(0));
    body.push(0x00, 0xff, 0x03, ...encodeVlq(nameBytes.length), ...nameBytes);
  }

  let prevTick = 0;
  for (const ev of sorted) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    body.push(...encodeVlq(delta), ...ev.bytes);
  }

  // End of Track
  body.push(0x00, 0xff, 0x2f, 0x00);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32be(body.length), ...body];
}

function buildSmfFile(tpq: number, tracks: readonly (readonly number[])[]): Uint8Array {
  const header = [
    0x4d,
    0x54,
    0x68,
    0x64,
    ...u32be(6),
    ...u16be(tracks.length > 1 ? 1 : 0),
    ...u16be(tracks.length),
    ...u16be(tpq),
  ];
  const flat: number[] = [...header];
  for (const tr of tracks) {
    flat.push(...tr);
  }
  return new Uint8Array(flat);
}

function tempoMeta(bpm: number): number[] {
  const us = Math.round(60_000_000 / bpm);
  return [0xff, 0x51, 0x03, (us >>> 16) & 0xff, (us >>> 8) & 0xff, us & 0xff];
}

function timeSigMeta(numerator: number, denomPow2: number): number[] {
  return [0xff, 0x58, 0x04, numerator, denomPow2, 24, 8];
}

describe('open-repertoire: 原版多轨 MIDI 无损解码与按小节切分练习引擎', () => {
  it('精确积分多轨变速 Tempo Map、推导拍号强拍、还原 CC64 延音踏板并过滤第 10 通道打击乐', () => {
    const tpq = 480;
    // Track 0: 0..960 tick 为 120 BPM (0.5s/拍，共 1.0s)，960 tick 起变为 60 BPM (1.0s/拍)，拍号 4/4
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) },
      { tick: 960, bytes: tempoMeta(60) },
    ]);

    // Track 1: MELODY，在 tick 960 (t = 1.0s) 弹奏 C6(84)，持续 480 tick (@60BPM = 1.0s)
    // 同时混入一条 channel 9 (打击乐) 音符验证被跳过
    const melody = buildSmfTrack('MELODY', [
      { tick: 0, bytes: [0x99, 36, 100] },
      { tick: 240, bytes: [0x89, 36, 0] },
      { tick: 960, bytes: [0x90, 84, 100] },
      { tick: 1440, bytes: [0x80, 84, 0] },
    ]);

    // Track 2: PIANO，测试 CC64 延音踏板三种行为：
    // 1) C3(48) 在 t=0.0s 按下，t=0.25s(tick 240) 松键，但踏板踩住到 t=1.5s(tick 1200) -> rawDur=0.25s, dur=1.5s
    // 2) G3(55) 在 t=2.0s(tick 1440) 按下，t=2.25s(tick 1560) 松键，踏板一直踩住，但 t=3.0s(tick 1920) 同音重触发 -> 第一颗 G3 截断在 t=3.0s (dur=1.0s)
    // 3) 第二颗 G3(55) 在 t=3.25s(tick 2040) 松键，踏板踩到 t=9.0s(tick 4800) -> 踏板延长受 +3.5s 上限约束 (dur = 0.25 + 3.5 = 3.75s)
    const piano = buildSmfTrack('PIANO', [
      { tick: 0, bytes: [0xb1, 64, 127] }, // pedal down
      { tick: 0, bytes: [0x91, 48, 90] },
      { tick: 240, bytes: [0x81, 48, 0] }, // t = 0.25s
      { tick: 1200, bytes: [0xb1, 64, 0] }, // pedal up at t = 1.0 + (240/480)*1.0 = 1.5s

      { tick: 1440, bytes: [0xb1, 64, 127] }, // pedal down at t = 2.0s
      { tick: 1440, bytes: [0x91, 55, 80] },
      { tick: 1560, bytes: [0x81, 55, 0] }, // key up at t = 2.25s
      { tick: 1920, bytes: [0x91, 55, 96] }, // same-pitch retrigger at t = 3.0s
      { tick: 2040, bytes: [0x81, 55, 0] }, // key up at t = 3.25s
      { tick: 4800, bytes: [0xb1, 64, 0] }, // pedal up at t = 9.0s
    ]);

    const smf = buildSmfFile(tpq, [conductor, melody, piano]);
    const perf = decodeRawMidiPerformance(smf);

    expect(perf.tpq).toBe(480);
    expect(perf.initialBpm).toBe(120);
    expect(perf.timeSigNumerator).toBe(4);
    expect(perf.timeSigDenominator).toBe(4);
    // Bar 1 starts at tick 0 (0.0s); Bar 2 starts at tick 1920 = 1.0s + (960/480)*1.0s = 3.0s
    expect(perf.inferredDownbeatsSec[0]).toBeCloseTo(0, 4);
    expect(perf.inferredDownbeatsSec[1]).toBeCloseTo(3.0, 4);

    // 打击乐通道 9 的 midi=36 不应出现
    expect(perf.notes.some((n) => n.midi === 36)).toBe(false);

    const melNote = perf.notes.find((n) => n.role === 'melody');
    expect(melNote).toBeDefined();
    expect(melNote!.midi).toBe(84);
    expect(melNote!.startSec).toBeCloseTo(1.0, 4);
    expect(melNote!.durSec).toBeCloseTo(1.0, 4);

    const c3 = perf.notes.find((n) => n.midi === 48);
    expect(c3).toBeDefined();
    expect(c3!.role).toBe('piano');
    expect(c3!.rawDurSec).toBeCloseTo(0.25, 4);
    expect(c3!.durSec).toBeCloseTo(1.5, 4);

    const g3s = perf.notes.filter((n) => n.midi === 55);
    expect(g3s).toHaveLength(2);
    // 第一颗 G3 因 t=3.0s 同音重触发被干净截断在 1.0s 时长
    expect(g3s[0]!.rawDurSec).toBeCloseTo(0.25, 4);
    expect(g3s[0]!.durSec).toBeCloseTo(1.0, 4);
    // 第二颗 G3 的踏板延音被限制在 rawDur(0.25s) + 3.5s = 3.75s
    expect(g3s[1]!.rawDurSec).toBeCloseTo(0.25, 4);
    expect(g3s[1]!.durSec).toBeCloseTo(3.75, 4);
  });

  it('支持 1/2/4/8 小节动态切分、前奏角色识别、原八度绝对音高保留与 rh/both/lh 切换', () => {
    const tpq = 480;
    // 120 BPM 4/4 -> 每拍 0.5s，每小节 2.0s (1920 ticks)，共构造 8 小节：
    // Bar 1 (0..2s): BRIDGE 间奏引子 (G5=79, A5=81)
    // Bar 2 (2..4s): PIANO 纯伴奏高音旋律 (E5=76, D5=74) + 低音 C2(36)
    // Bar 3..8 (4..16s): MELODY 主歌（含高音 C6=84 与 D6=86，检验绝不发生八度挤压！）+ PIANO 低音伴奏
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) },
    ]);

    const bridgeEvs: SyntheticTrackEvent[] = [
      { tick: 0, bytes: [0x91, 79, 88] },
      { tick: 480, bytes: [0x81, 79, 0] },
      { tick: 960, bytes: [0x91, 81, 90] },
      { tick: 1440, bytes: [0x81, 81, 0] },
    ];

    const pianoEvs: SyntheticTrackEvent[] = [
      // Bar 1 bass
      { tick: 0, bytes: [0x92, 43, 80] },
      { tick: 960, bytes: [0x82, 43, 0] },
      // Bar 2 piano solo (treble + bass C2=36)
      { tick: 1920, bytes: [0x92, 36, 85] },
      { tick: 2880, bytes: [0x82, 36, 0] },
      { tick: 1920, bytes: [0x92, 76, 86] },
      { tick: 2400, bytes: [0x82, 76, 0] },
      { tick: 2880, bytes: [0x92, 74, 84] },
      { tick: 3360, bytes: [0x82, 74, 0] },
    ];

    const melodyEvs: SyntheticTrackEvent[] = [];
    const barPitches = [67, 71, 74, 79, 84, 86]; // Bar 3..8，最高到 D6(86) > 84！
    for (let b = 0; b < 6; b += 1) {
      const barStartTick = (b + 2) * 1920;
      const p = barPitches[b]!;
      melodyEvs.push(
        { tick: barStartTick, bytes: [0x90, p, 100] },
        { tick: barStartTick + 720, bytes: [0x80, p, 0] },
        { tick: barStartTick + 960, bytes: [0x90, p + 2, 96] },
        { tick: barStartTick + 1680, bytes: [0x80, p + 2, 0] },
      );
      pianoEvs.push(
        { tick: barStartTick, bytes: [0x92, 43, 76] },
        { tick: barStartTick + 900, bytes: [0x82, 43, 0] },
        { tick: barStartTick + 960, bytes: [0x92, 50, 74] },
        { tick: barStartTick + 1800, bytes: [0x82, 50, 0] },
      );
    }

    const perf = decodeRawMidiPerformance(
      buildSmfFile(tpq, [
        conductor,
        buildSmfTrack('MELODY', melodyEvs),
        buildSmfTrack('BRIDGE', bridgeEvs),
        buildSmfTrack('PIANO', pianoEvs),
      ]),
    );

    const meta: OpenRepertoireSongMeta = {
      id: '516',
      title: '测试曲目',
      artist: '测试歌手',
      key: 'G:maj',
      bpm: 120,
      beatsPerBar: 4,
    };
    const annotation: OpenRepertoireAnnotation = {
      downbeats: [0, 2, 4, 6, 8, 10, 12, 14],
      chords: [
        [0, 4, 'G:maj'],
        [4, 8, 'E:min'],
        [8, 12, 'C:maj'],
        [12, 16, 'D:maj'],
      ],
    };

    // 1) 验证 1 / 2 / 4 / 8 小节粒度切分数量与起止小节号
    const expectedPhraseCounts: Readonly<Record<RepertoireBarsPerPhrase, number>> = {
      1: 8,
      2: 4,
      4: 2,
      8: 1,
    };
    for (const bars of [1, 2, 4, 8] as const) {
      const s = buildRepertoirePracticeSession(perf, meta, annotation, {
        barsPerPhrase: bars,
      });
      expect(s.pieceId).toBe('pop909-516');
      expect(s.keyRoot).toBe(67); // G:maj -> 67
      expect(s.pieceHands).toBe('both');
      expect(s.totalPhrases).toBe(expectedPhraseCounts[bars]);
      expect(s.slices).toHaveLength(expectedPhraseCounts[bars]);
      expect(s.slices[0]!.startBar).toBe(1);
      expect(s.slices[0]!.endBar).toBe(bars);
    }

    // 2) 验证 1 小节切分下的前奏角色分类与 includeIntroBars=false 过滤
    const s1 = buildRepertoirePracticeSession(perf, meta, annotation, {
      barsPerPhrase: 1,
      handFocus: 'rh',
    });
    expect(s1.slices[0]!.sectionRole).toBe('intro-bridge');
    expect(s1.slices[1]!.sectionRole).toBe('accompaniment');
    expect(s1.slices[2]!.sectionRole).toBe('melody');
    expect(s1.slices[0]!.chords).toEqual(['G:maj']);

    const vocalOnly = buildRepertoirePracticeSession(perf, meta, annotation, {
      barsPerPhrase: 1,
      includeIntroBars: false,
    });
    expect(vocalOnly.totalPhrases).toBe(6);
    expect(vocalOnly.slices[0]!.startBar).toBe(3);

    // 3) 验证原八度真实音高绝不挤压（D6+2 = E6 = 88 保持原值 88，移调 +3 半音为 91）
    const rhMidis = s1.plan.steps.flatMap((st) => st.notes.map((n) => n.midi));
    expect(rhMidis).toContain(88);
    // 右手聚焦下每步应挂载原版 PIANO/BRIDGE 伴奏事件
    expect(s1.plan.steps.some((st) => (st.accompany?.length ?? 0) > 0)).toBe(true);

    const transposed = buildRepertoirePracticeSession(perf, meta, annotation, {
      barsPerPhrase: 2,
      transposeSemitones: 3,
    });
    expect(transposed.keyRoot).toBe(70); // 67 + 3
    expect(transposed.plan.steps.flatMap((st) => st.notes.map((n) => n.midi))).toContain(91);

    // 4) 验证双手（both）与左手（lh）聚焦
    const bothSession = buildRepertoirePracticeSession(perf, meta, annotation, {
      barsPerPhrase: 2,
      handFocus: 'both',
    });
    const twoHandSteps = bothSession.plan.steps.filter(
      (st) => st.notes.some((n) => n.hand === 'L') && st.notes.some((n) => n.hand === 'R'),
    );
    expect(twoHandSteps.length).toBeGreaterThan(0);
    for (const st of twoHandSteps) {
      const lhMax = Math.max(...st.notes.filter((n) => n.hand === 'L').map((n) => n.midi));
      const rhMin = Math.min(...st.notes.filter((n) => n.hand === 'R').map((n) => n.midi));
      expect(lhMax).toBeLessThan(rhMin);
    }

    const lhSession = buildRepertoirePracticeSession(perf, meta, annotation, {
      barsPerPhrase: 2,
      handFocus: 'lh',
    });
    expect(lhSession.plan.steps.every((st) => st.notes.every((n) => n.hand === 'L'))).toBe(true);
    expect(lhSession.plan.steps.flatMap((st) => st.notes.map((n) => n.midi))).toContain(36);
    expect(lhSession.plan.steps.some((st) => (st.accompany?.length ?? 0) > 0)).toBe(true);
  });

  it('保证原版多轨音频切片 100% 无损且与 BlindPlayView 手型动画时间轴误差 <= 1ms', () => {
    const tpq = 480;
    const conductor = buildSmfTrack('', [{ tick: 0, bytes: tempoMeta(96) }]);
    // 故意制造：
    // - 第 1 小节首拍后 1 拍主旋律才进入（测试 baseStartMs 非零时的对齐）
    // - 第 3 小节强拍前 -15ms 的真人抢拍琶音和弦（测试 -25ms 容差不丢音、手型不漂移）
    const barTicks = 1920; // @96 BPM: 1 beat = 0.625s, 1 bar = 2.5s
    const melody = buildSmfTrack('MELODY', [
      { tick: 480, bytes: [0x90, 64, 100] }, // t = 0.625s
      { tick: 960, bytes: [0x80, 64, 0] },
      { tick: 960, bytes: [0x90, 67, 100] }, // t = 1.250s
      { tick: 1920, bytes: [0x80, 67, 0] },
      // Bar 3 (tick 3840 = 5.000s)，提前 10 ticks (~13ms) 抢拍落下
      { tick: 2 * barTicks - 10, bytes: [0x90, 72, 105] },
      { tick: 2 * barTicks + 960, bytes: [0x80, 72, 0] },
      { tick: 2 * barTicks + 960, bytes: [0x90, 71, 98] },
      { tick: 2 * barTicks + 1900, bytes: [0x80, 71, 0] },
    ]);
    const piano = buildSmfTrack('PIANO', [
      { tick: 0, bytes: [0x91, 48, 84] },
      { tick: 1920, bytes: [0x81, 48, 0] },
      { tick: 2 * barTicks - 12, bytes: [0x91, 45, 86] }, // -15.6ms anticipated bass roll
      { tick: 3 * barTicks, bytes: [0x81, 45, 0] },
    ]);

    const perf = decodeRawMidiPerformance(buildSmfFile(tpq, [conductor, melody, piano]));
    const meta: OpenRepertoireSongMeta = {
      id: '999',
      title: 'Sync Check',
      artist: 'Test',
      key: 'F#:min',
      bpm: 96,
    };
    const annotation: OpenRepertoireAnnotation = {
      downbeats: [0, 2.5, 5.0, 7.5],
    };

    for (const tempoScale of [0.6, 0.75, 1, 1.15] as const) {
      const rep = buildRepertoirePracticeSession(perf, meta, annotation, {
        barsPerPhrase: 2,
        handFocus: 'rh',
        tempoScale,
      });
      expect(rep.keyRoot).toBe(66); // F#:min -> 66
      expect(rep.slices).toHaveLength(2);

      // 1) 全曲连播示范 (fromStep = 0 .. totalSteps)
      const fullAudio = rep.sliceRawAudioForSteps(0, rep.plan.steps.length);
      const fullBaseStartMs = rep.stepTimings[0]!.startMs;
      for (let k = 0; k < rep.plan.steps.length; k += 1) {
        const targetMidi = rep.plan.steps[k]!.notes[0]!.midi;
        const expectedStartMs = rep.stepTimings[k]!.startMs;
        const matchingAudio = fullAudio.find(
          (ev) =>
            ev.role === 'melody' &&
            ev.midi === targetMidi &&
            Math.abs(ev.atSec * 1000 + fullBaseStartMs - expectedStartMs) <= 1.0,
        );
        expect(matchingAudio).toBeDefined();
      }

      // 2) 分句播放 (每个分句从 slice.startStep .. slice.endStep 独立起播)
      for (const sl of rep.slices) {
        const segAudio = rep.sliceRawAudioForSteps(sl.startStep, sl.endStep);
        const segBaseStartMs = rep.stepTimings[sl.startStep]!.startMs;
        for (let k = sl.startStep; k < sl.endStep; k += 1) {
          const targetMidi = rep.plan.steps[k]!.notes[0]!.midi;
          const expectedStartMs = rep.stepTimings[k]!.startMs;
          const matchingAudio = segAudio.find(
            (ev) =>
              ev.role === 'melody' &&
              ev.midi === targetMidi &&
              Math.abs(ev.atSec * 1000 + segBaseStartMs - expectedStartMs) <= 1.0,
          );
          expect(matchingAudio).toBeDefined();
        }
      }

      // 3) 第 2 句（Bar 3–4）小节线前 -15.6ms 的抢拍低音 A2(45) 不被裁切丢音
      const phrase1Audio = rep.sliceRawAudioForPhrase(1);
      expect(phrase1Audio.some((ev) => ev.role === 'piano' && ev.midi === 45)).toBe(true);
    }
  });

  it('无外部标注时基于拍号自动推导强拍切分，并支持弱起音吸收、非连续错句切片与越界游标兜底', () => {
    const tpq = 480;
    // 3/4 华尔兹拍号 (1 bar = 1440 ticks = 1.5s @120BPM)，无轨道名双轨钢琴 SMF
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(3, 2) },
      { tick: 0, bytes: tempoMeta(120) },
    ]);
    const unnamedTreble = buildSmfTrack('', [
      // t = 0.5s 处为弱起音（若外部强拍在 1.5s，应自动吸收进第 1 小节）
      { tick: 480, bytes: [0x90, 67, 92] },
      { tick: 960, bytes: [0x80, 67, 0] },
      { tick: 1440, bytes: [0x90, 72, 98] },
      { tick: 2160, bytes: [0x80, 72, 0] },
      { tick: 2880, bytes: [0x90, 74, 98] },
      { tick: 3600, bytes: [0x80, 74, 0] },
      { tick: 4320, bytes: [0x90, 76, 98] },
      { tick: 5040, bytes: [0x80, 76, 0] },
    ]);
    const unnamedBass = buildSmfTrack('', [
      { tick: 1440, bytes: [0x91, 48, 82] },
      { tick: 2800, bytes: [0x81, 48, 0] },
      { tick: 2880, bytes: [0x91, 43, 82] },
      { tick: 4200, bytes: [0x81, 43, 0] },
      { tick: 4320, bytes: [0x91, 45, 82] },
      { tick: 5600, bytes: [0x81, 45, 0] },
    ]);

    const perf = decodeRawMidiPerformance(
      buildSmfFile(tpq, [conductor, unnamedTreble, unnamedBass]),
    );
    expect(perf.timeSigNumerator).toBe(3);
    expect(perf.inferredDownbeatsSec[1]).toBeCloseTo(1.5, 4);
    expect(perf.notes.some((n) => n.role === 'melody')).toBe(true);
    expect(perf.notes.some((n) => n.role === 'piano')).toBe(true);

    // 1) 无外部 annotation 时回退使用 inferredDownbeatsSec 切分
    const unannotated = buildRepertoirePracticeSession(perf, {
      id: 'waltz-demo',
      title: 'Waltz',
      artist: 'Anon',
    });
    expect(unannotated.totalPhrases).toBe(2);
    expect(unannotated.keyRoot).toBe(60);

    // 2) 外部 annotation 首小节强拍在 1.5s 时，0.5s 处的弱起音 G4(67) 吸收进第 1 句
    const withPickup = buildRepertoirePracticeSession(
      perf,
      { id: 'waltz-pickup', title: 'Waltz', artist: 'Anon', key: 'Bb:maj' },
      { downbeats: [1.5, 3.0, 4.5] },
      { barsPerPhrase: 1, handFocus: 'rh' },
    );
    expect(withPickup.keyRoot).toBe(70);
    expect(withPickup.totalPhrases).toBe(3);
    expect(withPickup.plan.steps[0]!.notes[0]!.midi).toBe(67);

    // 3) 非连续错句特训 phraseIndices: [0, 2] 无缝拼接且保持同步
    const subset = buildRepertoirePracticeSession(
      perf,
      { id: 'waltz-pickup', title: 'Waltz', artist: 'Anon' },
      { downbeats: [1.5, 3.0, 4.5] },
      { barsPerPhrase: 1, handFocus: 'rh', phraseIndices: [0, 2] },
    );
    expect(subset.totalPhrases).toBe(3);
    expect(subset.allSlicesMeta).toHaveLength(3);
    expect(subset.slices.map((s) => s.phraseIndex)).toEqual([0, 2]);
    const subsetAudio = subset.sliceRawAudioForSteps(0, subset.plan.steps.length);
    const baseMs = subset.stepTimings[0]!.startMs;
    for (let k = 0; k < subset.plan.steps.length; k += 1) {
      const m = subset.plan.steps[k]!.notes[0]!.midi;
      const tMs = subset.stepTimings[k]!.startMs;
      expect(
        subsetAudio.some(
          (ev) => ev.midi === m && Math.abs(ev.atSec * 1000 + baseMs - tMs) <= 1.0,
        ),
      ).toBe(true);
    }

    // 4) 越界 phraseIndices 返回空 slices 同时保留 totalPhrases 与 allSlicesMeta 供前端回绕
    const outOfRange = buildRepertoirePracticeSession(
      perf,
      { id: 'waltz-pickup', title: 'Waltz', artist: 'Anon' },
      { downbeats: [1.5, 3.0, 4.5] },
      { barsPerPhrase: 1, phraseIndices: [99] },
    );
    expect(outOfRange.totalPhrases).toBe(3);
    expect(outOfRange.allSlicesMeta).toHaveLength(3);
    expect(outOfRange.slices).toHaveLength(0);
    expect(outOfRange.plan.steps).toHaveLength(0);
  });

  it('解剖学多指和弦求解器保证左右手 2..5 音和弦指号严格单调不交叉，并在 POP909 #236《发如雪》完整还原十指和弦动画与曲式分段', () => {
    // 1) 验证单手 2..5 音解剖学和弦手型
    const rhTriad = solveAnatomicalChordFingering('R', [60, 64, 67]); // C-E-G -> 1-3-5
    expect(rhTriad.map((n) => n.finger)).toEqual([1, 3, 5]);

    const lhOctave = solveAnatomicalChordFingering('L', [47, 59]); // B2-B3 -> 5-1
    expect(lhOctave.map((n) => n.finger)).toEqual([5, 1]);

    const rhBlackDyad = solveAnatomicalChordFingering('R', [61, 64]); // C#4-E4 拇指避黑键
    expect(rhBlackDyad[0]!.finger).toBeGreaterThan(1);
    expect(rhBlackDyad[0]!.finger).toBeLessThan(rhBlackDyad[1]!.finger);

    const rhFour = solveAnatomicalChordFingering('R', [63, 66, 71, 73]); // 发如雪首句 Badd9 右手四音和弦
    expect(rhFour).toHaveLength(4);
    for (let i = 1; i < rhFour.length; i += 1) {
      expect(rhFour[i]!.finger).toBeGreaterThan(rhFour[i - 1]!.finger);
    }

    const lhFour = solveAnatomicalChordFingering('L', [48, 52, 55, 60]);
    expect(lhFour).toHaveLength(4);
    for (let i = 1; i < lhFour.length; i += 1) {
      expect(lhFour[i]!.finger).toBeLessThan(lhFour[i - 1]!.finger);
    }

    // 2) 真实 POP909 #236《发如雪》全链路校验
    const faRuXuePath = join(POP909_DIR, '236.mid');
    expect(existsSync(faRuXuePath)).toBe(true);
    const perf236 = decodeRawMidiPerformance(new Uint8Array(readFileSync(faRuXuePath)));
    const ann236 = loadPop909Annotation('236');
    const meta236: OpenRepertoireSongMeta = {
      id: '236',
      title: '发如雪',
      artist: '周杰伦',
      key: 'B:maj',
      bpm: 116,
      beatsPerBar: 4,
    };

    const sMelody = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    const sChords = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'chords',
    });
    const sFull = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'full',
    });

    // 织体音符丰富度严格递增：full >= chords > melody
    const countNotes = (steps: typeof sMelody.plan.steps): number =>
      steps.reduce((acc, st) => acc + st.notes.length, 0);
    expect(countNotes(sChords.plan.steps)).toBeGreaterThan(countNotes(sMelody.plan.steps));
    expect(countNotes(sFull.plan.steps)).toBeGreaterThanOrEqual(countNotes(sChords.plan.steps));

    // 曲式分段元数据：识别出前奏（intro）、主歌（verse）、副歌（chorus + ★ 副歌高潮）
    const sections = new Set(sChords.allSlicesMeta.map((m) => m.musicalSection));
    expect(sections.has('intro')).toBe(true);
    expect(sections.has('verse')).toBe(true);
    expect(sections.has('chorus')).toBe(true);
    expect(sChords.allSlicesMeta.some((m) => m.isChorusHighlight)).toBe(true);
    for (const sl of sChords.slices) {
      expect(sl.noteCount).toBeGreaterThan(0);
      expect([1, 2, 3]).toContain(sl.difficulty);
    }

    // 验证双手和弦与原谱全音模式下真正出现单手多指同按（右手 >= 3 指和弦、左手 >= 2 指双音/和弦），且指号严格解剖有序
    let maxRhSimultaneous = 0;
    let maxLhSimultaneous = 0;
    for (const step of sFull.plan.steps) {
      const lh = step.notes.filter((n) => n.hand === 'L');
      const rh = step.notes.filter((n) => n.hand === 'R');
      if (lh.length > maxLhSimultaneous) maxLhSimultaneous = lh.length;
      if (rh.length > maxRhSimultaneous) maxRhSimultaneous = rh.length;

      for (let i = 1; i < lh.length; i += 1) {
        expect(lh[i]!.midi).toBeGreaterThan(lh[i - 1]!.midi);
        expect(lh[i]!.finger).toBeLessThan(lh[i - 1]!.finger);
      }
      for (let i = 1; i < rh.length; i += 1) {
        expect(rh[i]!.midi).toBeGreaterThan(rh[i - 1]!.midi);
        expect(rh[i]!.finger).toBeGreaterThan(rh[i - 1]!.finger);
      }
      if (lh.length > 0 && rh.length > 0) {
        expect(lh[lh.length - 1]!.midi).toBeLessThan(rh[0]!.midi);
      }
    }
    expect(maxRhSimultaneous).toBeGreaterThanOrEqual(3);
    expect(maxLhSimultaneous).toBeGreaterThanOrEqual(2);

    // 验证 10 指全音符 Demo 时间轴：覆盖前奏第 5–6 小节古筝五音和弦 [54, 59, 61, 63, 71] 与主歌伴奏全部琶音帧
    const introSlice = sChords.slices[0]!;
    const introFrames = sChords.sliceDemoFramesForPhrase(introSlice.phraseIndex);
    expect(introFrames.length).toBeGreaterThanOrEqual(5);
    expect(introFrames.some((f) => f.notes.length >= 4)).toBe(true);

    const verseSlice = sChords.slices.find((s) => s.musicalSection === 'verse')!;
    const verseStepFrames = sChords.sliceDemoFramesForSteps(
      verseSlice.startStep,
      verseSlice.endStep,
    );
    expect(verseStepFrames.length).toBeGreaterThan(0);
    // 首帧在 songRelMs 坐标轴上与 stepTimings[verseSlice.startStep].startMs 对齐
    expect(verseStepFrames[0]!.startMs).toBeGreaterThanOrEqual(
      sChords.stepTimings[verseSlice.startStep]!.startMs,
    );
    expect(verseStepFrames.some((f) => f.heldMidis.length > f.notes.length)).toBe(true);
  }, 30_000);

  it(
    '在 #236/#516/#640/#074 全曲所有织体与 Demo 帧上穷举校验人体解剖指距极限、双手 >=2 半音间距与单手聚焦过滤',
    () => {
      const PAIR_LIMITS: Readonly<Record<string, number>> = {
        '1-2': 7,
        '1-3': 9,
        '1-4': 10,
        '1-5': 12,
        '2-3': 5,
        '2-4': 7,
        '2-5': 9,
        '3-4': 4,
        '3-5': 6,
        '4-5': 4,
      };

      const checkAnatomicalTargets = (
        notes: readonly {
          readonly midi: number;
          readonly hand: 'L' | 'R';
          readonly finger: 1 | 2 | 3 | 4 | 5;
        }[],
        expectedFocus: 'rh' | 'lh' | 'both',
        contextTag: string,
      ): void => {
        let maxLh = -Infinity;
        let minRh = Infinity;
        const lh: typeof notes[number][] = [];
        const rh: typeof notes[number][] = [];
        for (const n of notes) {
          if (n.hand === 'L') {
            lh.push(n);
            if (n.midi > maxLh) maxLh = n.midi;
          } else {
            rh.push(n);
            if (n.midi < minRh) minRh = n.midi;
          }
        }

        if (expectedFocus === 'rh' && lh.length > 0) {
          throw new Error(`${contextTag}: expected 0 LH targets in rh focus, got ${lh.length}`);
        }
        if (expectedFocus === 'lh' && rh.length > 0) {
          throw new Error(`${contextTag}: expected 0 RH targets in lh focus, got ${rh.length}`);
        }
        if (lh.length > 0 && rh.length > 0 && maxLh > minRh - 2) {
          throw new Error(`${contextTag}: two-hand collision maxLh=${maxLh} minRh=${minRh}`);
        }

        for (const [handTag, list] of [
          ['L', lh],
          ['R', rh],
        ] as const) {
          for (let i = 0; i < list.length; i += 1) {
            if (i > 0) {
              if (list[i]!.midi <= list[i - 1]!.midi) {
                throw new Error(`${contextTag}: non-monotonic midi on ${handTag}`);
              }
              if (handTag === 'R' && list[i]!.finger <= list[i - 1]!.finger) {
                throw new Error(`${contextTag}: RH fingers not strictly increasing`);
              }
              if (handTag === 'L' && list[i]!.finger >= list[i - 1]!.finger) {
                throw new Error(`${contextTag}: LH fingers not strictly decreasing`);
              }
            }
            for (let j = i + 1; j < list.length; j += 1) {
              const loF = Math.min(list[i]!.finger, list[j]!.finger);
              const hiF = Math.max(list[i]!.finger, list[j]!.finger);
              const limit = PAIR_LIMITS[`${loF}-${hiF}`]!;
              const dist = Math.abs(list[j]!.midi - list[i]!.midi);
              if (dist > limit) {
                throw new Error(
                  `${contextTag}: ${handTag} pair ${loF}-${hiF} dist=${dist} > limit=${limit}`,
                );
              }
            }
          }
        }
      };

      // 先对极端密集不规则簇直接测试剔除冗余内声部而不越界（如 [66, 67, 68, 78] 中 3-5=10 > 6 / 4-5=10 > 4）
      const denseSolved = solveAnatomicalChordFingering('R', [66, 67, 68, 78]);
      checkAnatomicalTargets(denseSolved, 'rh', 'denseSolved');
      expect(denseSolved[denseSolved.length - 1]!.midi).toBe(78);

      for (const id of ['236', '516', '640', '074'] as const) {
        const midPath = join(POP909_DIR, `${id}.mid`);
        expect(existsSync(midPath)).toBe(true);
        const perf = decodeRawMidiPerformance(new Uint8Array(readFileSync(midPath)));
        const ann = loadPop909Annotation(id);
        const meta: OpenRepertoireSongMeta = { id, title: `#${id}`, artist: 'POP909' };

        for (const handFocus of ['rh', 'both', 'lh'] as const) {
          for (let tIdx = 0; tIdx < 3; tIdx += 1) {
            const textureMode = (['melody', 'chords', 'full'] as const)[tIdx]!;
            const session = buildRepertoirePracticeSession(perf, meta, ann, {
              barsPerPhrase: 2,
              handFocus,
              textureMode,
            });

            for (const sl of session.slices) {
              let actualNotes = 0;
              for (let s = sl.startStep; s < sl.endStep; s += 1) {
                actualNotes += session.plan.steps[s]!.notes.length;
              }
              if (sl.noteCount !== actualNotes) {
                throw new Error(
                  `#${id} ${handFocus}/${textureMode} slice ${sl.phraseIndex}: noteCount=${sl.noteCount} !== ${actualNotes}`,
                );
              }
            }

            for (let s = 0; s < session.plan.steps.length; s += 1) {
              checkAnatomicalTargets(
                session.plan.steps[s]!.notes,
                handFocus,
                `#${id} ${handFocus}/${textureMode} step ${s}`,
              );
            }

            // sliceDemoFramesForPhrase 仅依赖 (song, handFocus)，每个 handFocus 穷举全曲一次即可，避免 3× 重复计算
            if (tIdx === 0) {
              for (let pIdx = 0; pIdx < session.totalPhrases; pIdx += 1) {
                const phraseFrames = session.sliceDemoFramesForPhrase(pIdx);
                for (let fIdx = 0; fIdx < phraseFrames.length; fIdx += 1) {
                  const frame = phraseFrames[fIdx]!;
                  checkAnatomicalTargets(
                    frame.notes,
                    handFocus,
                    `#${id} ${handFocus} phrase ${pIdx} frame ${fIdx}`,
                  );
                  const heldSet = new Set(frame.heldMidis);
                  for (const n of frame.notes) {
                    if (!heldSet.has(n.midi)) {
                      throw new Error(
                        `#${id} ${handFocus} phrase ${pIdx} frame ${fIdx}: midi ${n.midi} missing from heldMidis`,
                      );
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    30_000,
  );

  it('在磁盘真实 GitHub POP909 原版 .mid 曲库上无损解码、切分并通过盲弹流判分闭环', () => {
    expect(existsSync(POP909_DIR)).toBe(true);
    const onDisk = new Set(
      readdirSync(POP909_DIR).filter((f) => /^\d{3}\.mid$/.test(f)),
    );
    const flagship = [
      '001.mid',
      '074.mid',
      '220.mid',
      '236.mid',
      '516.mid',
      '526.mid',
      '640.mid',
      '757.mid',
    ].filter((f) => onDisk.has(f));
    const extra = [...onDisk].sort().slice(0, 6);
    const midiFiles = [...new Set([...flagship, ...extra])];
    expect(midiFiles.length).toBeGreaterThan(0);

    for (const file of midiFiles) {
      const id = file.slice(0, 3);
      const bytes = new Uint8Array(readFileSync(join(POP909_DIR, file)));
      const perf = decodeRawMidiPerformance(bytes);

      expect(perf.notes.length).toBeGreaterThan(50);
      expect(perf.durationSec).toBeGreaterThan(30);
      expect(perf.notes.some((n) => n.role === 'melody')).toBe(true);
      expect(perf.notes.some((n) => n.role === 'piano')).toBe(true);

      const meta: OpenRepertoireSongMeta = {
        id,
        title: `POP909 #${id}`,
        artist: 'POP909',
      };
      const ann = loadPop909Annotation(id);

      const sessionRh = buildRepertoirePracticeSession(perf, meta, ann, {
        barsPerPhrase: 2,
        handFocus: 'rh',
      });
      expect(sessionRh.totalPhrases).toBeGreaterThan(4);
      expect(sessionRh.slices.length).toBe(sessionRh.totalPhrases);
      expect(sessionRh.plan.steps.length).toBe(sessionRh.stepTimings.length);

      for (const sl of sessionRh.slices) {
        expect(sl.endStep).toBeGreaterThan(sl.startStep);
        expect(sl.endBar).toBeGreaterThanOrEqual(sl.startBar);
      }

      for (const step of sessionRh.plan.steps) {
        expect(step.notes.length).toBeGreaterThanOrEqual(1);
        for (const target of step.notes) {
          expect(target.midi).toBeGreaterThanOrEqual(21);
          expect(target.midi).toBeLessThanOrEqual(108);
          expect(target.finger).toBeGreaterThanOrEqual(1);
          expect(target.finger).toBeLessThanOrEqual(5);
        }
      }

      // 取第 1 个主旋律分句跑完整 BlindStream 作答状态机闭环
      const melSlice =
        sessionRh.slices.find((s) => s.sectionRole === 'melody') ?? sessionRh.slices[0]!;
      const singleSession = buildRepertoirePracticeSession(perf, meta, ann, {
        barsPerPhrase: 2,
        handFocus: 'both',
        phraseIndices: [melSlice.phraseIndex],
      });
      expect(singleSession.totalPhrases).toBe(sessionRh.totalPhrases || singleSession.totalPhrases);
      expect(singleSession.slices).toHaveLength(1);

      let stream = createBlindStreamState(singleSession.plan.steps, 'gate');
      let clockMs = 1000;
      for (const step of singleSession.plan.steps) {
        const lhNotes = step.notes.filter((n) => n.hand === 'L');
        const rhNotes = step.notes.filter((n) => n.hand === 'R');
        if (lhNotes.length > 0 && rhNotes.length > 0) {
          expect(lhNotes[lhNotes.length - 1]!.midi).toBeLessThan(rhNotes[0]!.midi);
        }
        for (const n of step.notes) {
          stream = advanceBlindStream(stream, n.midi, clockMs, 92);
        }
        clockMs += Math.round((step.durBeats ?? 1) * singleSession.beatSec * 1000);
      }
      expect(stream.completed).toBe(true);
      const summary = summarizeBlindStream(stream, clockMs - 1000);
      expect(summary.isCorrect).toBe(true);
      expect(summary.firstTryAccuracyPct).toBe(100);
    }
  }, 30_000);

  it('将相邻乐句边界吸附到真实呼吸口与弱起音前，且零丢音、音画保持 <=1ms 同步', () => {
    const tpq = 480;
    // 120 BPM 4/4 -> 1 拍 = 0.5s (480 ticks), 1 小节 = 2.0s (1920 ticks), 共 6 小节
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) },
    ]);
    // 情景 A (Bar 2 -> Bar 3, rawT = 4.0s): Bar 2 第 4 拍 (t = 3.5s) 弱起音 G4(67) 起句，前有 0.5s 明显换气间隙
    // 情景 B (Bar 4 -> Bar 5, rawT = 8.0s): 上一句句尾落拍 C5(72) 落在 Bar 5 第 1 拍 (t = 8.0s)，之后 0.5s 换气，下一句在 t = 8.5s 开始
    const melodyEvs: SyntheticTrackEvent[] = [
      // Phrase 1: Bar 1..2 (0..2.75s)
      { tick: 0, bytes: [0x90, 60, 96] },
      { tick: 480, bytes: [0x80, 60, 0] },
      { tick: 480, bytes: [0x90, 62, 96] },
      { tick: 960, bytes: [0x80, 62, 0] },
      { tick: 960, bytes: [0x90, 64, 96] },
      { tick: 1920, bytes: [0x80, 64, 0] },
      { tick: 1920, bytes: [0x90, 65, 96] },
      { tick: 2640, bytes: [0x80, 65, 0] }, // ends 2.75s, breath 0.75s before 3.5s pickup!
      // Pickup at Bar 2 beat 4 (t = 3.5s -> tick 3360) for Phrase 2
      { tick: 3360, bytes: [0x90, 67, 100] },
      { tick: 3820, bytes: [0x80, 67, 0] },
      // Bar 3..4 (4.0..8.0s)，持续 legato 解决到第 5 小节第 1 拍句尾落拍 C5(72)
      { tick: 3840, bytes: [0x90, 69, 100] },
      { tick: 4800, bytes: [0x80, 69, 0] },
      { tick: 4800, bytes: [0x90, 71, 100] },
      { tick: 7620, bytes: [0x80, 71, 0] },
      // Cadence tail landing on Bar 5 beat 1 (t = 8.0s -> tick 7680)
      { tick: 7680, bytes: [0x90, 72, 102] },
      { tick: 7920, bytes: [0x80, 72, 0] }, // ends 8.25s, breath 0.5s before 8.75s next phrase!
      // Phrase 3 starts at Bar 5 beat 2.5 (t = 8.75s -> tick 8400)
      { tick: 8400, bytes: [0x90, 64, 98] },
      { tick: 9600, bytes: [0x80, 64, 0] },
      { tick: 9600, bytes: [0x90, 67, 98] },
      { tick: 10560, bytes: [0x80, 67, 0] },
    ];
    const pianoEvs: SyntheticTrackEvent[] = [
      { tick: 0, bytes: [0x91, 48, 80] },
      { tick: 3840, bytes: [0x81, 48, 0] },
      { tick: 3840, bytes: [0x91, 45, 80] },
      { tick: 7680, bytes: [0x81, 45, 0] },
      { tick: 7680, bytes: [0x91, 41, 80] },
      { tick: 11520, bytes: [0x81, 41, 0] },
    ];

    const perf = decodeRawMidiPerformance(
      buildSmfFile(tpq, [
        conductor,
        buildSmfTrack('MELODY', melodyEvs),
        buildSmfTrack('PIANO', pianoEvs),
      ]),
    );
    const meta: OpenRepertoireSongMeta = {
      id: 'snap-test',
      title: 'Snap Test',
      artist: 'Test',
      key: 'C:maj',
      bpm: 120,
      beatsPerBar: 4,
    };
    const ann: OpenRepertoireAnnotation = {
      downbeats: [0, 2, 4, 6, 8, 10],
    };

    const session = buildRepertoirePracticeSession(perf, meta, ann, {
      barsPerPhrase: 2,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    expect(session.slices).toHaveLength(3);

    const p0Midis = session.plan.steps
      .slice(session.slices[0]!.startStep, session.slices[0]!.endStep)
      .map((st) => st.notes[0]!.midi);
    const p1Midis = session.plan.steps
      .slice(session.slices[1]!.startStep, session.slices[1]!.endStep)
      .map((st) => st.notes[0]!.midi);
    const p2Midis = session.plan.steps
      .slice(session.slices[2]!.startStep, session.slices[2]!.endStep)
      .map((st) => st.notes[0]!.midi);

    // 弱起 G4(67) 归入第 2 句开头，句尾落拍 C5(72) 留在第 2 句末尾
    expect(p0Midis).toEqual([60, 62, 64, 65]);
    expect(p1Midis).toEqual([67, 69, 71, 72]);
    expect(p2Midis).toEqual([64, 67]);

    // 零丢音、零重复，且分句音频与手型时间轴误差 <= 1ms
    expect(p0Midis.length + p1Midis.length + p2Midis.length).toBe(10);
    for (const sl of session.slices) {
      const segAudio = session.sliceRawAudioForSteps(sl.startStep, sl.endStep);
      const baseMs = session.stepTimings[sl.startStep]!.startMs;
      for (let k = sl.startStep; k < sl.endStep; k += 1) {
        const targetMidi = session.plan.steps[k]!.notes[0]!.midi;
        const expectedMs = session.stepTimings[k]!.startMs;
        expect(
          segAudio.some(
            (ev) =>
              ev.role === 'melody' &&
              ev.midi === targetMidi &&
              Math.abs(ev.atSec * 1000 + baseMs - expectedMs) <= 1.0,
          ),
        ).toBe(true);
      }
    }
  });

  it('在真实 POP909 #236/#714/#330 上对齐人声超小节相位，并在 #236 说唱段自动切换至歌唱副旋律', () => {
    const pitchStats = (midis: readonly number[], startMs: readonly number[]) => {
      const freq = new Map<number, number>();
      let rapidSame = 0;
      for (let i = 0; i < midis.length; i += 1) {
        freq.set(midis[i]!, (freq.get(midis[i]!) ?? 0) + 1);
        if (i > 0 && midis[i] === midis[i - 1] && startMs[i]! - startMs[i - 1]! < 350) {
          rapidSame += 1;
        }
      }
      const maxCount = Math.max(...freq.values());
      return {
        count: midis.length,
        distinct: freq.size,
        dom: maxCount / midis.length,
        rapidSameRatio: midis.length > 1 ? rapidSame / (midis.length - 1) : 0,
      };
    };

    // 1) #236《发如雪》：前奏 6–9，人声严格从 Bar 10 起按 8 小节对齐，且 50–57 与 98–105 不再卡在 B4 单音说唱上
    const perf236 = decodeRawMidiPerformance(new Uint8Array(readFileSync(join(POP909_DIR, '236.mid'))));
    const ann236 = loadPop909Annotation('236');
    const s236 = buildRepertoirePracticeSession(
      perf236,
      { id: '236', title: '发如雪', artist: '周杰伦', key: 'B:maj', bpm: 116, beatsPerBar: 4 },
      ann236,
      { barsPerPhrase: 8, handFocus: 'rh', textureMode: 'melody' },
    );
    expect(s236.slices[0]!.startBar).toBe(6);
    expect(s236.slices[0]!.endBar).toBe(9);
    expect(s236.slices[1]!.startBar).toBe(10);
    expect(s236.slices[1]!.endBar).toBe(17);

    for (const targetStartBar of [50, 98] as const) {
      const sl = s236.slices.find((s) => s.startBar === targetStartBar);
      expect(sl).toBeDefined();
      const midis = s236.plan.steps
        .slice(sl!.startStep, sl!.endStep)
        .map((st) => st.notes[0]!.midi);
      const startMs = s236.stepTimings
        .slice(sl!.startStep, sl!.endStep)
        .map((t) => t.startMs);
      const st = pitchStats(midis, startMs);
      expect(st.distinct).toBeGreaterThanOrEqual(4);
      expect(st.dom).toBeLessThan(0.45);
      expect(st.rapidSameRatio).toBeLessThan(0.32);
    }

    // 正常歌唱段落（如 10–17、34–41、106–113）保持在原版 MELODY 主旋律
    const verseSl = s236.slices.find((s) => s.startBar === 10)!;
    const verseMidis = s236.plan.steps
      .slice(verseSl.startStep, verseSl.endStep)
      .map((st) => st.notes[0]!.midi);
    expect(verseMidis.slice(0, 4)).toEqual([73, 75, 75, 73]);

    // 2) #714《红豆》：Bar 7 第 4 拍弱起 G4(67) 归入第 8 小节首句
    const perf714 = decodeRawMidiPerformance(new Uint8Array(readFileSync(join(POP909_DIR, '714.mid'))));
    const ann714 = loadPop909Annotation('714');
    const s714 = buildRepertoirePracticeSession(
      perf714,
      { id: '714', title: '红豆', artist: '王菲', key: 'C:maj', bpm: 112, beatsPerBar: 4 },
      ann714,
      { barsPerPhrase: 8, handFocus: 'rh', textureMode: 'melody' },
    );
    const firstVocal714 = s714.slices.find((s) => s.sectionRole === 'melody')!;
    expect(firstVocal714.startBar).toBe(8);
    expect(s714.plan.steps[firstVocal714.startStep]!.notes[0]!.midi).toBe(67);

    // 3) #330《小幸运》：主歌从 Bar 6 起，3 小节间奏（47–49）后的第二段主歌严格重对齐到 Bar 50
    const perf330 = decodeRawMidiPerformance(new Uint8Array(readFileSync(join(POP909_DIR, '330.mid'))));
    const ann330 = loadPop909Annotation('330');
    const s330 = buildRepertoirePracticeSession(
      perf330,
      { id: '330', title: '小幸运', artist: '田馥甄', beatsPerBar: 4 },
      ann330,
      { barsPerPhrase: 8, handFocus: 'rh', textureMode: 'melody' },
    );
    expect(s330.slices.some((s) => s.startBar === 6)).toBe(true);
    expect(s330.slices.some((s) => s.startBar === 50)).toBe(true);
  }, 30_000);

  it('在 melody 模式下过滤瞬时倚音修饰音并穿透纯伴奏高音持续音，同时保持 full 模式原谱完整', () => {
    const tpq = 480;
    // 120 BPM 4/4 -> 1 tick = 1/960 s (~1.04ms)
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) },
    ]);
    // Bar 1 (0..2s): MELODY 含 50ms 倚音 C#5(73) -> 紧跟 450ms 主音 D5(74)
    const melodyEvs: SyntheticTrackEvent[] = [
      { tick: 0, bytes: [0x90, 73, 72] },
      { tick: 48, bytes: [0x80, 73, 0] }, // 0.05s grace note
      { tick: 48, bytes: [0x90, 74, 100] },
      { tick: 480, bytes: [0x80, 74, 0] }, // 0.45s structural note
      { tick: 480, bytes: [0x90, 76, 98] },
      { tick: 960, bytes: [0x80, 76, 0] },
      { tick: 960, bytes: [0x90, 79, 98] },
      { tick: 1920, bytes: [0x80, 79, 0] },
    ];
    // Bar 2 (2..4s): 纯 PIANO 伴奏，上方固定重复持续音 E5(76)，下方是流动旋律 G4-A4-B4-C5-D5-C5
    const pianoEvs: SyntheticTrackEvent[] = [];
    const innerLine = [67, 69, 71, 72, 74, 72];
    for (let i = 0; i < innerLine.length; i += 1) {
      const startTick = 1920 + i * 320;
      const endTick = startTick + 280;
      pianoEvs.push(
        { tick: startTick, bytes: [0x91, innerLine[i]!, 90] },
        { tick: endTick, bytes: [0x81, innerLine[i]!, 0] },
        { tick: startTick, bytes: [0x91, 76, 70] }, // static high ostinato E5
        { tick: startTick + 200, bytes: [0x81, 76, 0] },
      );
    }

    const perf = decodeRawMidiPerformance(
      buildSmfFile(tpq, [
        conductor,
        buildSmfTrack('MELODY', melodyEvs),
        buildSmfTrack('PIANO', pianoEvs),
      ]),
    );
    const meta: OpenRepertoireSongMeta = {
      id: 'ornament-test',
      title: 'Ornament Test',
      artist: 'Test',
      key: 'G:maj',
      bpm: 120,
      beatsPerBar: 4,
    };
    const ann: OpenRepertoireAnnotation = { downbeats: [0, 2] };

    const sMel = buildRepertoirePracticeSession(perf, meta, ann, {
      barsPerPhrase: 1,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    const sFull = buildRepertoirePracticeSession(perf, meta, ann, {
      barsPerPhrase: 1,
      handFocus: 'rh',
      textureMode: 'full',
    });

    const bar1Mel = sMel.plan.steps
      .slice(sMel.slices[0]!.startStep, sMel.slices[0]!.endStep)
      .map((st) => st.notes[0]!.midi);
    const bar1Full = sFull.plan.steps
      .slice(sFull.slices[0]!.startStep, sFull.slices[0]!.endStep)
      .flatMap((st) => st.notes.map((n) => n.midi));

    // melody 模式过滤掉 50ms 倚音 73；full 模式完整保留 73
    expect(bar1Mel).toEqual([74, 76, 79]);
    expect(bar1Full).toContain(73);

    // Bar 2 纯伴奏窗口在 melody 模式下穿透静态 E5(76) 持续音，改跟流动内声部 [67, 69, 71, 72, 74, 72]
    const bar2Mel = sMel.plan.steps
      .slice(sMel.slices[1]!.startStep, sMel.slices[1]!.endStep)
      .map((st) => st.notes[0]!.midi);
    expect(bar2Mel).toEqual(innerLine);
  });

  it('跨 12 首不同风格 POP909 曲目验证通用性：保护纯间奏/尾奏、消除慢歌误切、吸收 1 小节句尾孤片与修复开篇音画同步', () => {
    const loadSong = (id: string, meta?: Partial<OpenRepertoireSongMeta>) => {
      const perf = decodeRawMidiPerformance(
        new Uint8Array(readFileSync(join(POP909_DIR, `${id}.mid`))),
      );
      const ann = loadPop909Annotation(id);
      return {
        perf,
        ann,
        meta: { id, title: `#${id}`, artist: 'POP909', ...meta } as OpenRepertoireSongMeta,
      };
    };

    const countBridgeVsMelodyMatches = (
      session: ReturnType<typeof buildRepertoirePracticeSession>,
      sl: ReturnType<typeof buildRepertoirePracticeSession>['slices'][number],
    ) => {
      const segAudio = session.sliceRawAudioForSteps(sl.startStep, sl.endStep);
      const baseMs = session.stepTimings[sl.startStep]!.startMs;
      let melMatches = 0;
      let brMatches = 0;
      for (let k = sl.startStep; k < sl.endStep; k += 1) {
        const m = session.plan.steps[k]!.notes[0]!.midi;
        const expMs = session.stepTimings[k]!.startMs;
        if (
          segAudio.some(
            (ev) => ev.role === 'melody' && ev.midi === m && Math.abs(ev.atSec * 1000 + baseMs - expMs) <= 2,
          )
        ) {
          melMatches += 1;
        }
        if (
          segAudio.some(
            (ev) => ev.role === 'bridge' && ev.midi === m && Math.abs(ev.atSec * 1000 + baseMs - expMs) <= 2,
          )
        ) {
          brMatches += 1;
        }
      }
      return { melMatches, brMatches };
    };

    // 1) #516《晴天》：间奏 (41-44) 与尾奏 (69-76) 保持完整纯器乐 (intro-bridge, >=20 步)，不被前句末尾偷切
    const s516Raw = loadSong('516', { bpm: 69 });
    const s516 = buildRepertoirePracticeSession(s516Raw.perf, s516Raw.meta, s516Raw.ann, {
      barsPerPhrase: 8,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    const interlude516 = s516.slices.find((s) => s.startBar === 41)!;
    expect(interlude516.sectionRole).toBe('intro-bridge');
    expect(interlude516.endStep - interlude516.startStep).toBeGreaterThanOrEqual(20);
    const outro516 = s516.slices.find((s) => s.startBar === 69)!;
    expect(outro516.sectionRole).toBe('intro-bridge');
    expect(outro516.endStep - outro516.startStep).toBeGreaterThanOrEqual(20);
    // Bar 44 第 4 拍弱起 F#4(66) 干净并入第二段主歌 (45-52)
    const verse2_516 = s516.slices.find((s) => s.startBar === 45)!;
    expect(s516.plan.steps[verse2_516.startStep]!.notes[0]!.midi).toBe(66);

    // 2) #001《123我爱你》：所有多小节切片都不允许退化成 1-2 步残片
    const s001Raw = loadSong('001', { bpm: 90 });
    const s001 = buildRepertoirePracticeSession(s001Raw.perf, s001Raw.meta, s001Raw.ann, {
      barsPerPhrase: 8,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    for (const sl of s001.slices) {
      if (sl.endBar - sl.startBar >= 1) {
        expect(sl.endStep - sl.startStep).toBeGreaterThanOrEqual(4);
      }
    }

    // 3) 慢速抒情歌 #091《亲亲我的宝贝》(63 BPM) 与 #174《关于郑州的记忆》(73 BPM)：不误切到 BRIDGE
    for (const [id, bpm] of [
      ['091', 63],
      ['174', 73],
    ] as const) {
      const raw = loadSong(id, { bpm });
      const s = buildRepertoirePracticeSession(raw.perf, raw.meta, raw.ann, {
        barsPerPhrase: 8,
        handFocus: 'rh',
        textureMode: 'melody',
      });
      for (const sl of s.slices) {
        if (sl.sectionRole !== 'melody') continue;
        const { melMatches, brMatches } = countBridgeVsMelodyMatches(s, sl);
        expect(melMatches).toBeGreaterThanOrEqual(brMatches);
      }
    }

    // 4) 快嘴说唱段 #003《9420》Bars 9-16 / 41-48：与 #236 一样自动切换至歌唱 BRIDGE 副旋律
    const s003Raw = loadSong('003', { bpm: 82 });
    const s003 = buildRepertoirePracticeSession(s003Raw.perf, s003Raw.meta, s003Raw.ann, {
      barsPerPhrase: 8,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    for (const startBar of [9, 41] as const) {
      const sl = s003.slices.find((x) => x.startBar === startBar)!;
      const { melMatches, brMatches } = countBridgeVsMelodyMatches(s003, sl);
      expect(brMatches).toBeGreaterThan(melMatches);
    }

    // 5) 1 小节句尾孤片吸收：#220《十年》、#714《红豆》、#330《小幸运》间奏前不出现 1 小节 <=3 步孤片
    for (const [id, bpm] of [
      ['220', 124],
      ['714', 112],
      ['330', 79],
      ['526', 72],
      ['640', 128],
      ['074', 73],
    ] as const) {
      const raw = loadSong(id, { bpm });
      const s = buildRepertoirePracticeSession(raw.perf, raw.meta, raw.ann, {
        barsPerPhrase: 8,
        handFocus: 'rh',
        textureMode: 'melody',
      });
      for (const sl of s.slices) {
        if (sl.startBar === sl.endBar && sl.sectionRole === 'melody') {
          expect(sl.endStep - sl.startStep).toBeGreaterThan(3);
        }
      }
    }

    // 6) #063《不能说的秘密》及全 12 曲在 2/4/8 小节粒度下均满足单调边界、非空与 <=40ms 音画对齐
    const testIds = ['236', '516', '074', '714', '220', '640', '526', '330', '346', '001', '003', '063'];
    for (const id of testIds) {
      const raw = loadSong(id);
      for (const barsPerPhrase of [2, 4, 8] as const) {
        const s = buildRepertoirePracticeSession(raw.perf, raw.meta, raw.ann, {
          barsPerPhrase,
          handFocus: 'rh',
          textureMode: 'melody',
        });
        expect(s.slices.length).toBeGreaterThan(0);
        for (let i = 0; i < s.slices.length; i += 1) {
          const sl = s.slices[i]!;
          expect(sl.endStep).toBeGreaterThan(sl.startStep);
          expect(sl.endSec).toBeGreaterThan(sl.startSec);
          if (i > 0) {
            expect(sl.startSec).toBeGreaterThanOrEqual(s.slices[i - 1]!.endSec - 0.001);
          }
          const segAudio = s.sliceRawAudioForSteps(sl.startStep, sl.endStep);
          const baseMs = s.stepTimings[sl.startStep]!.startMs;
          for (const k of [sl.startStep, sl.endStep - 1]) {
            const m = s.plan.steps[k]!.notes[0]!.midi;
            const expMs = s.stepTimings[k]!.startMs;
            const bestDt = Math.min(
              ...segAudio
                .filter((ev) => ev.midi === m)
                .map((ev) => Math.abs(ev.atSec * 1000 + baseMs - expMs)),
            );
            expect(bestDt).toBeLessThanOrEqual(40);
          }
        }
      }
    }
  }, 30_000);

  it('剥离 CC64 延音踏板尾音并将步进时值封顶于 IOI，确保练习进度条与示范节奏 1:1 同步', () => {
    const perf236 = decodeRawMidiPerformance(
      new Uint8Array(readFileSync(join(POP909_DIR, '236.mid'))),
    );
    const ann236 = loadPop909Annotation('236');
    const meta236: OpenRepertoireSongMeta = {
      id: '236',
      title: '发如雪',
      artist: '周杰伦',
      key: 'B:maj',
      bpm: 116,
      beatsPerBar: 4,
    };

    for (const [textureMode, handFocus] of [
      ['melody', 'rh'],
      ['chords', 'both'],
      ['full', 'both'],
    ] as const) {
      const s = buildRepertoirePracticeSession(perf236, meta236, ann236, {
        barsPerPhrase: 2,
        handFocus,
        textureMode,
      });
      for (const sl of s.slices) {
        for (let k = sl.startStep; k < sl.endStep - 1; k += 1) {
          const curr = s.stepTimings[k]!;
          const next = s.stepTimings[k + 1]!;
          const ioiMs = next.startMs - curr.startMs;
          expect(curr.durMs).toBeLessThanOrEqual(ioiMs + 2);
          expect(curr.durMs).toBeGreaterThanOrEqual(40);
        }
      }
    }

    // #236 前奏第 6–7 小节（melody/rh）的八分音符步不再被踏板拉长至 3.7s
    const sIntro = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    const intro = sIntro.slices[0]!;
    expect(sIntro.stepTimings[intro.startStep + 1]!.durMs).toBeLessThanOrEqual(320);
    expect(sIntro.stepTimings[intro.startStep + 2]!.durMs).toBeLessThanOrEqual(320);
  });

  it('自动修正 POP909 误标的 1/4 与 2/4 拍号头、暴露强拍偏移与双手独立物理时值，并在 0.6x/1.0x/1.15x 下线性缩放', () => {
    // 1) 真实 POP909 不变量：不传 meta.bpm / meta.beatsPerBar 时仍精准恢复真实 BPM 与 4/4 拍号
    const expectedBpmRange: Readonly<Record<string, readonly [number, number]>> = {
      '001': [85, 95],
      '074': [68, 78],
      '236': [111, 121],
      '330': [74, 84],
      '516': [64, 74],
      '640': [122, 133],
      '714': [107, 117],
    };

    for (const [id, [loBpm, hiBpm]] of Object.entries(expectedBpmRange)) {
      const perf = decodeRawMidiPerformance(
        new Uint8Array(readFileSync(join(POP909_DIR, `${id}.mid`))),
      );
      const ann = loadPop909Annotation(id);
      const bareMeta: OpenRepertoireSongMeta = { id, title: `#${id}`, artist: 'POP909' };

      for (const [textureMode, handFocus] of [
        ['melody', 'rh'],
        ['chords', 'both'],
        ['full', 'both'],
      ] as const) {
        const s = buildRepertoirePracticeSession(perf, bareMeta, ann, {
          barsPerPhrase: 4,
          handFocus,
          textureMode,
        });
        expect(s.beatsPerBar, `${id}/${textureMode}`).toBe(4);
        expect(s.estimatedBpm, `${id}/${textureMode}`).toBeGreaterThanOrEqual(loBpm);
        expect(s.estimatedBpm, `${id}/${textureMode}`).toBeLessThanOrEqual(hiBpm);
        expect(s.firstDownbeatOffsetMs, `${id}/${textureMode}`).toBeGreaterThanOrEqual(0);
        expect(s.firstDownbeatOffsetMs).toBe(s.slices[0]!.barOffsetMs);

        for (const sl of s.slices) {
          expect(sl.barOffsetMs).toBeGreaterThanOrEqual(0);
          for (let k = sl.startStep; k < sl.endStep; k += 1) {
            const st = s.plan.steps[k]!;
            const tm = s.stepTimings[k]!;
            const hasL = st.notes.some((n) => n.hand === 'L');
            const hasR = st.notes.some((n) => n.hand === 'R');

            if (k < sl.endStep - 1) {
              const ioiMs = s.stepTimings[k + 1]!.startMs - tm.startMs;
              expect(tm.durMs, `${id}/${textureMode} step ${k}`).toBeLessThanOrEqual(ioiMs + 2);
            }

            if (hasL) {
              expect(tm.lhDurMs).toBeDefined();
              let nextL = -1;
              for (let j = k + 1; j < sl.endStep; j += 1) {
                if (s.plan.steps[j]!.notes.some((n) => n.hand === 'L')) {
                  nextL = j;
                  break;
                }
              }
              if (nextL >= 0) {
                expect(tm.lhDurMs!).toBeLessThanOrEqual(s.stepTimings[nextL]!.startMs - tm.startMs + 2);
              }
            } else {
              expect(tm.lhDurMs).toBeUndefined();
            }

            if (hasR) {
              expect(tm.rhDurMs).toBeDefined();
              let nextR = -1;
              for (let j = k + 1; j < sl.endStep; j += 1) {
                if (s.plan.steps[j]!.notes.some((n) => n.hand === 'R')) {
                  nextR = j;
                  break;
                }
              }
              if (nextR >= 0) {
                expect(tm.rhDurMs!).toBeLessThanOrEqual(s.stepTimings[nextR]!.startMs - tm.startMs + 2);
              }
            } else {
              expect(tm.rhDurMs).toBeUndefined();
            }
          }
        }
      }
    }

    // 2) 无外部标注但原始 MIDI 误标 1/4 时，仍能恢复真实 4/4 与 ~68 BPM（不再退化为 bpm=30）
    const perf516 = decodeRawMidiPerformance(
      new Uint8Array(readFileSync(join(POP909_DIR, '516.mid'))),
    );
    const s516NoAnn = buildRepertoirePracticeSession(
      perf516,
      { id: '516', title: '晴天', artist: '周杰伦' },
      undefined,
      { barsPerPhrase: 4, handFocus: 'rh', textureMode: 'melody' },
    );
    expect(s516NoAnn.beatsPerBar).toBe(4);
    expect(s516NoAnn.estimatedBpm).toBeGreaterThanOrEqual(64);
    expect(s516NoAnn.estimatedBpm).toBeLessThanOrEqual(74);

    // 3) 弱起强拍偏移：#714 第 8 小节首句吸收了第 7 小节第 4 拍弱起 G4(67)，barOffsetMs 必须 > 0
    const perf714 = decodeRawMidiPerformance(
      new Uint8Array(readFileSync(join(POP909_DIR, '714.mid'))),
    );
    const ann714 = loadPop909Annotation('714');
    const s714 = buildRepertoirePracticeSession(
      perf714,
      { id: '714', title: '红豆', artist: '王菲' },
      ann714,
      { barsPerPhrase: 8, handFocus: 'rh', textureMode: 'melody' },
    );
    const vocal714 = s714.slices.find((sl) => sl.sectionRole === 'melody')!;
    expect(vocal714.startBar).toBe(8);
    expect(vocal714.barOffsetMs).toBeGreaterThan(200);

    // 4) tempoScale 线性缩放（0.6x / 1.0x / 1.15x）
    const sBase = buildRepertoirePracticeSession(
      perf714,
      { id: '714', title: '红豆', artist: '王菲' },
      ann714,
      { barsPerPhrase: 2, handFocus: 'both', textureMode: 'chords', tempoScale: 1.0, phraseIndices: [vocal714.phraseIndex] },
    );
    for (const scale of [0.6, 1.15] as const) {
      const sScaled = buildRepertoirePracticeSession(
        perf714,
        { id: '714', title: '红豆', artist: '王菲' },
        ann714,
        { barsPerPhrase: 2, handFocus: 'both', textureMode: 'chords', tempoScale: scale, phraseIndices: [vocal714.phraseIndex] },
      );
      expect(sScaled.beatSec).toBeCloseTo(sBase.beatSec / scale, 5);
      expect(Math.abs(sScaled.firstDownbeatOffsetMs - sBase.firstDownbeatOffsetMs / scale)).toBeLessThanOrEqual(2);
      for (let i = 0; i < Math.min(12, sBase.stepTimings.length); i += 1) {
        const b = sBase.stepTimings[i]!;
        const sc = sScaled.stepTimings[i]!;
        expect(Math.abs(sc.startMs - b.startMs / scale)).toBeLessThanOrEqual(2);
        expect(Math.abs(sc.durMs - b.durMs / scale)).toBeLessThanOrEqual(2);
        if (b.lhDurMs !== undefined && sc.lhDurMs !== undefined) {
          expect(Math.abs(sc.lhDurMs - b.lhDurMs / scale)).toBeLessThanOrEqual(2);
        }
        if (b.rhDurMs !== undefined && sc.rhDurMs !== undefined) {
          expect(Math.abs(sc.rhDurMs - b.rhDurMs / scale)).toBeLessThanOrEqual(2);
        }
      }
    }

    // 5) 合成双手独立时值用例：左手 2 拍长低音 + 右手 4 个八分音符（每音 0.5 拍）
    const tpq = 480;
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) }, // 1 quarter = 500ms, 1 eighth = 250ms
    ]);
    const rhEvs: SyntheticTrackEvent[] = [0, 1, 2, 3].flatMap((i) => [
      { tick: i * 240, bytes: [0x90, 64 + i * 2, 95] },
      { tick: i * 240 + 210, bytes: [0x80, 64 + i * 2, 0] },
    ]);
    const lhEvs: SyntheticTrackEvent[] = [
      { tick: 0, bytes: [0x91, 48, 82] },
      { tick: 940, bytes: [0x81, 48, 0] }, // ~979ms
    ];
    const synthPerf = decodeRawMidiPerformance(
      buildSmfFile(tpq, [conductor, buildSmfTrack('MELODY', rhEvs), buildSmfTrack('PIANO', lhEvs)]),
    );
    const synthSession = buildRepertoirePracticeSession(
      synthPerf,
      { id: 'indep-hands', title: 'Independent Hands', artist: 'Test' },
      { downbeats: [0, 2] },
      { barsPerPhrase: 1, handFocus: 'both', textureMode: 'chords' },
    );
    const firstTm = synthSession.stepTimings[0]!;
    expect(firstTm.rhDurMs).toBeGreaterThanOrEqual(180);
    expect(firstTm.rhDurMs).toBeLessThanOrEqual(260);
    expect(firstTm.lhDurMs).toBeGreaterThan(firstTm.rhDurMs! * 3);
    expect(firstTm.durMs).toBeLessThanOrEqual(synthSession.stepTimings[1]!.startMs - firstTm.startMs + 2);
  }, 30_000);

  it('ergonomic-v3 联合复调 Beam/Viterbi 在真实 POP909 #236 与合成和弦-旋律混合句上零解剖违例且支持 S/M/L 手型', () => {
    const tpq = 480;
    const conductor = buildSmfTrack('', [
      { tick: 0, bytes: timeSigMeta(4, 2) },
      { tick: 0, bytes: tempoMeta(120) },
    ]);
    // 右手：和弦 [C4, E4, G4] -> 上行旋律 A4, B4, C5 -> 和弦 [F4, A4, C5]
    // 考验前瞻：和弦不能盲目用完 5 指导致紧接着上行被迫尴尬穿跳
    const rhEvs: SyntheticTrackEvent[] = [
      { tick: 0, bytes: [0x90, 60, 92] },
      { tick: 0, bytes: [0x90, 64, 92] },
      { tick: 0, bytes: [0x90, 67, 92] },
      { tick: 440, bytes: [0x80, 60, 0] },
      { tick: 440, bytes: [0x80, 64, 0] },
      { tick: 440, bytes: [0x80, 67, 0] },
      { tick: 480, bytes: [0x90, 69, 95] },
      { tick: 900, bytes: [0x80, 69, 0] },
      { tick: 960, bytes: [0x90, 71, 95] },
      { tick: 1380, bytes: [0x80, 71, 0] },
      { tick: 1440, bytes: [0x90, 72, 96] },
      { tick: 1860, bytes: [0x80, 72, 0] },
      { tick: 1920, bytes: [0x90, 65, 92] },
      { tick: 1920, bytes: [0x90, 69, 92] },
      { tick: 1920, bytes: [0x90, 72, 92] },
      { tick: 2800, bytes: [0x80, 65, 0] },
      { tick: 2800, bytes: [0x80, 69, 0] },
      { tick: 2800, bytes: [0x80, 72, 0] },
    ];
    const perf = decodeRawMidiPerformance(buildSmfFile(tpq, [conductor, buildSmfTrack('PIANO', rhEvs)]));
    const meta: OpenRepertoireSongMeta = {
      id: 'joint-dp-test',
      title: 'Joint DP',
      artist: 'Test',
      key: 'C:maj',
      bpm: 120,
      beatsPerBar: 4,
    };
    const ann: OpenRepertoireAnnotation = { downbeats: [0, 2] };

    const sClassic = buildRepertoirePracticeSession(perf, meta, ann, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'chords',
      fingeringEngine: 'classic-v2',
      handSize: 'medium',
    });
    const sErgo = buildRepertoirePracticeSession(perf, meta, ann, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'chords',
      fingeringEngine: 'ergonomic-v3',
      handSize: 'medium',
    });

    const mClassic = evaluateFingeringMetrics(sClassic.plan.steps, 'medium');
    const mErgo = evaluateFingeringMetrics(sErgo.plan.steps, 'medium');
    expect(mErgo.anatomicalViolations).toBe(0);
    expect(mErgo.ergonomicScore).toBeGreaterThanOrEqual(mClassic.ergonomicScore);
    expect(compareFingeringSteps(sClassic.plan.steps, sErgo.plan.steps).totalComparedNotes).toBeGreaterThan(0);

    // 真实 POP909 #236《发如雪》上测试 S/M/L 三档手型全链路
    const faRuXuePath = join(POP909_DIR, '236.mid');
    const perf236 = decodeRawMidiPerformance(new Uint8Array(readFileSync(faRuXuePath)));
    const ann236 = loadPop909Annotation('236');
    const meta236: OpenRepertoireSongMeta = { id: '236', title: '发如雪', artist: '周杰伦', key: 'B:maj' };

    for (const handSize of ['small', 'medium', 'large'] as const) {
      const session = buildRepertoirePracticeSession(perf236, meta236, ann236, {
        barsPerPhrase: 2,
        handFocus: 'both',
        textureMode: 'full',
        fingeringEngine: 'ergonomic-v3',
        handSize,
      });
      const metrics = evaluateFingeringMetrics(session.plan.steps, handSize);
      let chordViols = 0;
      for (const st of session.plan.steps) {
        for (const h of ['L', 'R'] as const) {
          const ns = st.notes.filter((n) => n.hand === h).sort((a, b) => a.midi - b.midi);
          for (let i = 0; i < ns.length; i += 1) {
            for (let j = i + 1; j < ns.length; j += 1) {
              const a = ns[i]!;
              const b = ns[j]!;
              if (h === 'R' ? b.finger <= a.finger : b.finger >= a.finger) chordViols += 1;
            }
          }
        }
      }
      expect(chordViols).toBe(0);
      expect(metrics.totalNotes).toBeGreaterThan(200);
      expect(metrics.ergonomicScore).toBeGreaterThan(50);

      // Demo 帧同样通过 ergonomic-v3 零和弦违例校验
      const firstVocal = session.slices.find((s) => s.musicalSection === 'verse') ?? session.slices[0]!;
      const frames = session.sliceDemoFramesForPhrase(firstVocal.phraseIndex);
      expect(frames.length).toBeGreaterThan(0);
      for (const f of frames) {
        for (const h of ['L', 'R'] as const) {
          const ns = f.notes.filter((n) => n.hand === h).sort((a, b) => a.midi - b.midi);
          for (let i = 1; i < ns.length; i += 1) {
            if (h === 'R') expect(ns[i]!.finger).toBeGreaterThan(ns[i - 1]!.finger);
            else expect(ns[i]!.finger).toBeLessThan(ns[i - 1]!.finger);
          }
        }
      }
    }

    // 验证 #236 上 ergonomic-v3 与 classic-v2 确实产生真实 A/B 差异且均具备高流畅度
    const base236 = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'full',
      fingeringEngine: 'classic-v2',
    });
    const ergo236 = buildRepertoirePracticeSession(perf236, meta236, ann236, {
      barsPerPhrase: 2,
      handFocus: 'both',
      textureMode: 'full',
      fingeringEngine: 'ergonomic-v3',
    });
    const diff = compareFingeringSteps(base236.plan.steps, ergo236.plan.steps);
    expect(diff.totalComparedNotes).toBeGreaterThan(200);
    expect(diff.changedNotes).toBeGreaterThan(0);
    expect(diff.agreementPct).toBeLessThan(100);
    const mBase236 = evaluateFingeringMetrics(base236.plan.steps, 'medium');
    const mErgo236 = evaluateFingeringMetrics(ergo236.plan.steps, 'medium');
    expect(mBase236.ergonomicScore).toBeGreaterThan(40);
    expect(mErgo236.ergonomicScore).toBeGreaterThan(40);
  }, 30_000);

  it('简版单音模式（melody）满足 1 + 2 = 3 严格投影不变量（#236 含第 44–45 小节副歌 & #516）', () => {
    const handMidis = (steps: readonly { readonly notes: readonly { readonly hand: 'L' | 'R'; readonly midi: number }[] }[], hand: 'L' | 'R') =>
      steps
        .map((st) => st.notes.filter((n) => n.hand === hand).map((n) => n.midi))
        .filter((arr) => arr.length > 0);

    for (const song of [
      { id: '236', title: '发如雪', artist: '周杰伦', key: 'B:maj' },
      { id: '516', title: '晴天', artist: '周杰伦', key: 'G:maj' },
    ]) {
      const perf = decodeRawMidiPerformance(new Uint8Array(readFileSync(join(POP909_DIR, `${song.id}.mid`))));
      const ann = loadPop909Annotation(song.id);
      const sRh = buildRepertoirePracticeSession(perf, song, ann, {
        barsPerPhrase: 2,
        handFocus: 'rh',
        textureMode: 'melody',
      });
      const sLh = buildRepertoirePracticeSession(perf, song, ann, {
        barsPerPhrase: 2,
        handFocus: 'lh',
        textureMode: 'melody',
      });
      const sBoth = buildRepertoirePracticeSession(perf, song, ann, {
        barsPerPhrase: 2,
        handFocus: 'both',
        textureMode: 'melody',
      });

      const rhByBar = new Map<string, readonly (readonly number[])[]>();
      const lhByBar = new Map<string, readonly (readonly number[])[]>();
      for (const sl of sRh.slices) {
        rhByBar.set(`${sl.startBar}-${sl.endBar}`, handMidis(sRh.plan.steps.slice(sl.startStep, sl.endStep), 'R'));
      }
      for (const sl of sLh.slices) {
        lhByBar.set(`${sl.startBar}-${sl.endBar}`, handMidis(sLh.plan.steps.slice(sl.startStep, sl.endStep), 'L'));
      }

      let comparedSlices = 0;
      let checkedBar44 = false;
      for (const sl of sBoth.slices) {
        if (sl.musicalSection !== 'verse' && sl.musicalSection !== 'chorus') continue;
        const barKey = `${sl.startBar}-${sl.endBar}`;
        const bothSteps = sBoth.plan.steps.slice(sl.startStep, sl.endStep);
        const bothRh = handMidis(bothSteps, 'R');
        const bothLh = handMidis(bothSteps, 'L');
        // 简版双手模式下左右手每步都应是单音，绝不突然冒出 4 音右手和弦
        expect(bothRh.every((g) => g.length === 1)).toBe(true);
        expect(bothLh.every((g) => g.length === 1)).toBe(true);
        if (rhByBar.has(barKey)) {
          expect(rhByBar.get(barKey)).toEqual(bothRh);
        }
        // 严格 1 + 2 = 3：无论 bothLh 是否为空，LH 投影都必须与 Stage 3 的 LH 完全一致，绝不兜底掺入高音区音符
        expect(lhByBar.get(barKey) ?? []).toEqual(bothLh);
        if (song.id === '236' && sl.startBar === 44 && sl.endBar === 45) {
          checkedBar44 = true;
        }
        comparedSlices += 1;
      }

      expect(comparedSlices).toBeGreaterThan(8);
      if (song.id === '236') {
        expect(checkedBar44).toBe(true);
      }
    }
  }, 30_000);

  it('简版单音模式下演示帧（phrase 与 steps）必须与 plan.steps 的键位及指法 1:1 完全一致', () => {
    for (const song of [
      { id: '236', title: '发如雪', artist: '周杰伦', key: 'B:maj' },
      { id: '516', title: '晴天', artist: '周杰伦', key: 'G:maj' },
    ]) {
      const perf = decodeRawMidiPerformance(new Uint8Array(readFileSync(join(POP909_DIR, `${song.id}.mid`))));
      const ann = loadPop909Annotation(song.id);

      for (const handFocus of ['rh', 'lh', 'both'] as const) {
        const session = buildRepertoirePracticeSession(perf, song, ann, {
          barsPerPhrase: 2,
          handFocus,
          textureMode: 'melody',
        });

        let checkedBar44 = false;
        for (const sl of session.slices) {
          const expectedSteps = session.plan.steps.slice(sl.startStep, sl.endStep);
          const phraseFrames = session.sliceDemoFramesForPhrase(sl.phraseIndex);
          const stepFrames = session.sliceDemoFramesForSteps(sl.startStep, sl.endStep);

          expect(phraseFrames.length).toBe(expectedSteps.length);
          expect(stepFrames.length).toBe(expectedSteps.length);

          for (let i = 0; i < expectedSteps.length; i += 1) {
            const expectedNotes = expectedSteps[i]!.notes.map((n) => ({
              hand: n.hand,
              midi: n.midi,
              finger: n.finger,
            }));
            expect(
              phraseFrames[i]!.notes.map((n) => ({
                hand: n.hand,
                midi: n.midi,
                finger: n.finger,
              })),
            ).toEqual(expectedNotes);
            expect(
              stepFrames[i]!.notes.map((n) => ({
                hand: n.hand,
                midi: n.midi,
                finger: n.finger,
              })),
            ).toEqual(expectedNotes);
            // 简版单音模式下每只手每帧最多只有 1 个目标键，绝无多指幽灵和弦
            expect(expectedNotes.filter((n) => n.hand === 'R').length).toBeLessThanOrEqual(1);
            expect(expectedNotes.filter((n) => n.hand === 'L').length).toBeLessThanOrEqual(1);
          }

          if (song.id === '236' && sl.startBar === 44 && sl.endBar === 45) {
            checkedBar44 = true;
          }
        }

        if (song.id === '236') {
          expect(checkedBar44).toBe(true);
        }
      }
    }
  }, 30_000);

  it('回归测试：纯高音句 LH 绝不回退高音（1+2=3）、step[0] 不齐爆前置伴奏音、移调同步更新 slice.chords 且不双移调 stepChords', () => {
    const tpq = 480; // @120 BPM: 1 beat = 0.5s, 1 bar = 2.0s
    const conductor = buildSmfTrack('', [{ tick: 0, bytes: tempoMeta(120) }]);

    // 1) 纯高音 MELODY 切片（没有任何 < 64 低音），验证 textureMode='melody' + handFocus='lh' 严格为空
    const trebleOnlyMelody = buildSmfTrack('MELODY', [
      { tick: 0, bytes: [0x90, 72, 95] },
      { tick: 480, bytes: [0x80, 72, 0] },
      { tick: 480, bytes: [0x90, 74, 95] },
      { tick: 960, bytes: [0x80, 74, 0] },
      { tick: 960, bytes: [0x90, 76, 95] },
      { tick: 1920, bytes: [0x80, 76, 0] },
    ]);
    const treblePerf = decodeRawMidiPerformance(buildSmfFile(tpq, [conductor, trebleOnlyMelody]));
    const trebleMeta: OpenRepertoireSongMeta = { id: 'synth-treble', title: 'Treble Only', artist: 'Test', key: 'C:maj', bpm: 120 };
    const trebleBoth = buildRepertoirePracticeSession(treblePerf, trebleMeta, { downbeats: [0, 2] }, {
      barsPerPhrase: 1,
      handFocus: 'both',
      textureMode: 'melody',
    });
    const trebleLh = buildRepertoirePracticeSession(treblePerf, trebleMeta, { downbeats: [0, 2] }, {
      barsPerPhrase: 1,
      handFocus: 'lh',
      textureMode: 'melody',
    });
    const bothLhNotes = trebleBoth.plan.steps.flatMap((s) => s.notes.filter((n) => n.hand === 'L'));
    expect(bothLhNotes).toHaveLength(0);
    expect(trebleLh.plan.steps).toHaveLength(0);

    // 2) step[0] 延迟 1.5s（tick 1440）进入，前 1.2s 内有 6 个前置 PIANO 伴奏音 + 1 个 -20ms 齐奏低音（tick 1421）+ 1 个后拍伴奏（tick 1680）
    const delayedMelody = buildSmfTrack('MELODY', [
      { tick: 1440, bytes: [0x90, 72, 100] }, // 1.500s
      { tick: 1920, bytes: [0x80, 72, 0] },
      { tick: 1920, bytes: [0x90, 74, 100] }, // 2.000s
      { tick: 2880, bytes: [0x80, 74, 0] },
    ]);
    const preAccompPiano = buildSmfTrack('PIANO', [
      // 6 pre-step[0] notes at 0.00s..1.00s (all earlier than 1.50 - 0.035 = 1.465s)
      { tick: 0, bytes: [0x91, 48, 80] },
      { tick: 160, bytes: [0x81, 48, 0] },
      { tick: 192, bytes: [0x91, 52, 80] },
      { tick: 350, bytes: [0x81, 52, 0] },
      { tick: 384, bytes: [0x91, 55, 80] },
      { tick: 540, bytes: [0x81, 55, 0] },
      { tick: 576, bytes: [0x91, 60, 80] },
      { tick: 730, bytes: [0x81, 60, 0] },
      { tick: 768, bytes: [0x91, 64, 80] },
      { tick: 920, bytes: [0x81, 64, 0] },
      { tick: 960, bytes: [0x91, 67, 80] },
      { tick: 1120, bytes: [0x81, 67, 0] },
      // 1 simultaneous bass note at 1.480s (within 0.035s window of 1.500s) -> MIDI 43
      { tick: 1421, bytes: [0x91, 43, 85] },
      { tick: 1600, bytes: [0x81, 43, 0] },
      // 1 after-beat accompany note at 1.750s -> MIDI 50
      { tick: 1680, bytes: [0x91, 50, 82] },
      { tick: 1900, bytes: [0x81, 50, 0] },
    ]);
    const blastPerf = decodeRawMidiPerformance(buildSmfFile(tpq, [conductor, delayedMelody, preAccompPiano]));
    const blastAnn: OpenRepertoireAnnotation = {
      downbeats: [0, 2, 4],
      chords: [
        [0, 1.0, 'G:maj'],
        [1.0, 2.0, 'C:maj7/5'],
        [2.0, 3.0, 'E:min/b3'],
        [3.0, 4.0, 'D/F#'],
      ],
    };
    const blastMeta: OpenRepertoireSongMeta = { id: 'synth-blast', title: 'Blast Check', artist: 'Test', key: 'G:maj', bpm: 120 };
    const rhNoBlast = buildRepertoirePracticeSession(blastPerf, blastMeta, blastAnn, {
      barsPerPhrase: 2,
      handFocus: 'rh',
      textureMode: 'melody',
    });
    const step0Acc = rhNoBlast.plan.steps[0]!.accompany ?? [];
    // 前置 6 个音绝不能被挤压到 offsetBeats = 0 齐爆
    const accMidisAtZero = step0Acc.filter((a) => a.offsetBeats === 0).map((a) => a.target.midi);
    expect(accMidisAtZero).toEqual([43]);
    expect(step0Acc.map((a) => a.target.midi)).toEqual([43, 50]);
    expect(step0Acc.find((a) => a.target.midi === 50)!.offsetBeats).toBeGreaterThan(0);

    // 3) 移调 +3 半音（G:maj -> Bb:maj）：slice.chords 与 allSlicesMeta.chords 移调，stepChords 保持原谱未移调
    const shifted = buildRepertoirePracticeSession(blastPerf, blastMeta, blastAnn, {
      barsPerPhrase: 2,
      handFocus: 'rh',
      textureMode: 'melody',
      transposeSemitones: 3,
    });
    expect(shifted.slices[0]!.chords).toEqual(['Bb:maj', 'Eb:maj7/5', 'G:min/b3', 'F/A']);
    expect(shifted.allSlicesMeta[0]!.chords).toEqual(['Bb:maj', 'Eb:maj7/5', 'G:min/b3', 'F/A']);
    expect(shifted.stepChords[0]).toBe('C:maj7/5');
    expect(shifted.stepChords[1]).toBe('E:min/b3');
  });
});
