import { describe, expect, it } from 'vitest';
import {
  compileSongPack,
  createSampleSongPack,
  detectTextNotationFormat,
  inspectMidiBytes,
  midiToScientificName,
  midiToSongPack,
  parseSongPitch,
  parseTextNotationToSongPack,
  PERFORMANCE_PRESETS,
  TEXT_NOTATION_PRESETS,
  validateSongPack,
  type SongPackSpec,
} from '../src';

describe('SongPackSpec v1 与统一演奏编译器（compileSongPack）', () => {
  it('parseSongPitch 支持科学音名、升降记号、MIDI 号与相对半音偏移', () => {
    expect(parseSongPitch('C4')).toBe(60);
    expect(parseSongPitch('F#4')).toBe(66);
    expect(parseSongPitch('Bb3')).toBe(58);
    expect(parseSongPitch('A0')).toBe(21);
    expect(parseSongPitch(72)).toBe(72);
    expect(parseSongPitch({ offset: 7 }, 60)).toBe(67);
    expect(midiToScientificName(66)).toBe('F#4');
    expect(() => parseSongPitch('H4')).toThrow();
    expect(() => parseSongPitch(12)).toThrow();
  });

  it('validateSongPack 校验合法样板并精准拦截非法配置', () => {
    const sample = createSampleSongPack();
    const ok = validateSongPack(sample);
    expect(ok.ok).toBe(true);

    const bad = validateSongPack({
      schemaVersion: 2,
      id: '',
      title: 123,
      key: { root: 'Z9' },
      meter: { bpm: 999 },
      hands: 'left-only',
      phrases: [{ id: 'p1', cue: 'bad', steps: [{ dur: -1 }] }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.length).toBeGreaterThanOrEqual(6);
    }
  });

  it('compileSongPack 保证音频事件与手型动画关键帧严格共享毫秒时间轴，且奏法/休止/摇摆生效', () => {
    const spec: SongPackSpec = {
      schemaVersion: 1,
      id: 'test-expressive',
      title: { zh: '测试表现力', en: 'Test Expressive' },
      key: { root: 'C4', mode: 'major' },
      meter: { timeSig: '4/4', bpm: 100, beatUnit: 'eighth' },
      hands: 'rh',
      performance: {
        preset: 'baroque',
        swing: 0.15,
        phraseEndRubato: 1.2,
      },
      phrases: [
        {
          id: 'p1',
          cue: { zh: '句一', en: 'P1' },
          steps: [
            { rh: 'C4', dur: 1, articulation: 'staccato' },
            { rh: 'D4', dur: 1, articulation: 'legato' },
            { rh: 'E4', dur: 1, restBefore: 1, articulation: 'tenuto' },
            { rh: ['C4', 'E4', 'G4'], dur: 2 },
          ],
        },
      ],
    };

    const compiled = compileSongPack(spec);
    expect(compiled.profile.preset).toBe('baroque');
    expect(compiled.animationFrames).toHaveLength(4);
    expect(compiled.audioEvents).toHaveLength(4);

    // 音频事件 onset 与动画关键帧 startMs 毫秒级一致
    for (let i = 0; i < 4; i += 1) {
      expect(Math.round(compiled.audioEvents[i]!.atSec * 1000)).toBe(
        compiled.animationFrames[i]!.startMs,
      );
    }
    // staccato 明显短于 legato
    expect(compiled.audioEvents[0]!.durSec).toBeLessThan(compiled.audioEvents[1]!.durSec);
    // restBefore 在第 3 步前插入了真实停顿
    const gap12 = compiled.animationFrames[2]!.startMs - compiled.animationFrames[1]!.startMs;
    expect(gap12).toBeGreaterThan(compiled.animationFrames[1]!.durMs * 1.5);
    // 第 4 步保留完整三和弦
    expect(compiled.audioEvents[3]!.midis).toHaveLength(3);
  });

  it('4 种演奏预设与移调/分手伴奏/倍速全部正常编译', () => {
    const sample = createSampleSongPack();
    for (const preset of Object.keys(PERFORMANCE_PRESETS) as (keyof typeof PERFORMANCE_PRESETS)[]) {
      const c = compileSongPack(
        { ...sample, performance: { preset } },
        { transposeSemitones: 2, handFocus: 'rh', tempoScale: 0.8 },
      );
      expect(c.plan.steps.length).toBe(14);
      expect(c.audioEvents.some((e) => e.isAccompany)).toBe(true);
      expect(c.totalDurationSec).toBeGreaterThan(0);
    }
  });

  it('midiToSongPack 可将标准 SMF 二进制无损转为通过 validateSongPack 与 compileSongPack 的配置', () => {
    const trk = [
      0x00, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0,
      0x00, 0x90, 64, 90, 0x83, 0x60, 0x80, 64, 0,
      0x00, 0x90, 67, 90, 0x83, 0x60, 0x80, 67, 0,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const smf = new Uint8Array([
      0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, 0x01, 0xe0,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, trk.length, ...trk,
    ]);
    const pack = midiToSongPack(smf, 'Arp Demo', { id: 'arp-demo' });
    const checked = validateSongPack(pack);
    expect(checked.ok).toBe(true);
    const compiled = compileSongPack(pack);
    expect(compiled.plan.steps.length).toBe(3);
  });

  it('compileSongPack 对双手步执行左右手独立声部延音：左手根音持续托底至下一个左手音，不被右手短音硬切', () => {
    const spec: SongPackSpec = {
      schemaVersion: 1,
      id: 'lh-sustain-test',
      title: 'LH Sustain',
      key: { root: 'C4', mode: 'major' },
      meter: { timeSig: '4/4', bpm: 100, beatUnit: 'eighth' },
      hands: 'both',
      phrases: [
        {
          id: 'p1',
          cue: 'P1',
          steps: [
            { lh: 'C3', rh: 'G4', dur: 0.5 },
            { rh: 'G4', dur: 0.5 },
            { rh: 'E4', dur: 1 },
            { rh: 'D4', dur: 1 },
            { lh: 'G2', rh: 'C4', dur: 2 },
          ],
        },
      ],
    };
    const compiled = compileSongPack(spec);
    const step0Events = compiled.audioEvents.filter((e) => e.stepIndex === 0);
    expect(step0Events).toHaveLength(2);
    const rhEv = step0Events.find((e) => e.midis.includes(67))!;
    const lhEv = step0Events.find((e) => e.midis.includes(48))!;
    // 左手 C3 跨越前 4 步（0.5 + 0.5 + 1 + 1 = 3 个八分拍），时值应显著大于右手十六分音符
    expect(lhEv.durSec).toBeGreaterThan(rhEv.durSec * 4.5);
  });

  it('纯文本中文数字简谱编译器兼容日常网络简谱（下划线/括号/延音线/RH+LH双手对齐）与 GitHub jianpu-ly 语法', () => {
    const webJianpu = [
      '标题: 送别片段',
      '1=D 4/4 BPM=86',
      '[长亭外]',
      'RH: 5 (35) 1\' - | 6 1\' 5 -',
      'LH: 1, - 5, - | 4, - 1, -',
    ].join('\n');
    expect(detectTextNotationFormat(webJianpu)).toBe('jianpu');
    const spec = parseTextNotationToSongPack(webJianpu);
    expect(validateSongPack(spec).ok).toBe(true);
    expect(spec.hands).toBe('both');
    expect(spec.key.root).toBe('D4');
    expect(spec.meter.bpm).toBe(86);
    expect(spec.phrases).toHaveLength(1);
    const compiled = compileSongPack(spec);
    expect(compiled.plan.steps.length).toBeGreaterThanOrEqual(6);

    // GitHub ssb22/jianpu-ly / Francium-223/jianpu-db 前缀时值与连音线语法
    const jianpuLy = "1=G 4/4\nq5 s5 s3 q2 q3 | 6, -";
    const lySpec = parseTextNotationToSongPack(jianpuLy);
    expect(validateSongPack(lySpec).ok).toBe(true);
    expect(lySpec.key.root).toBe('G4');
    expect(lySpec.phrases[0]!.steps.map((s) => s.dur)).toEqual([1, 0.5, 0.5, 1, 1, 4]);
  });

  it('英文 ABC Notation 编译器支持 K: 调号、小节升降号记忆、切分 > 与双引号和弦左手自动低音', () => {
    const abc = [
      'X:1',
      'T:Greensleeves Snippet',
      'M:6/8',
      'L:1/8',
      'Q:1/4=96',
      'K:Am',
      '"Am" c2 d e>fe | "E" B2 ^G G2 A |',
    ].join('\n');
    expect(detectTextNotationFormat(abc)).toBe('abc');
    const spec = parseTextNotationToSongPack(abc);
    expect(validateSongPack(spec).ok).toBe(true);
    expect(spec.hands).toBe('both');
    expect(spec.meter.timeSig).toBe('6/8');
    // 第 2 小节的 `^G` 临时升号在同一小节第二个 `G2` 上应持续生效为 G#4
    const allRh = spec.phrases[0]!.steps.map((s) => s.rh);
    expect(allRh.filter((p) => p === 'G#4')).toHaveLength(2);
    // e>fe 附点切分应编译出 1.5 与 0.5 八分拍
    expect(spec.phrases[0]!.steps.some((s) => s.dur === 1.5)).toBe(true);
    expect(spec.phrases[0]!.steps.some((s) => s.dur === 0.5)).toBe(true);
  });

  it('内置 4 套公版中英纯文本简谱与 ABC 样板全部通过校验与人体工学指法编译', () => {
    expect(TEXT_NOTATION_PRESETS.length).toBe(4);
    for (const preset of TEXT_NOTATION_PRESETS) {
      const spec = parseTextNotationToSongPack(preset.notation, {
        id: `preset-${preset.id}`,
        format: preset.format,
      });
      expect(validateSongPack(spec).ok).toBe(true);
      const compiled = compileSongPack(spec);
      expect(compiled.plan.steps.length).toBeGreaterThan(8);
      expect(compiled.audioEvents.length).toBeGreaterThan(8);
    }
  });

  it('inspectMidiBytes 原生识别 GitHub POP909 数据集的 MELODY / BRIDGE / PIANO 轨道角色', () => {
    const buildNamedTrack = (name: string, midi: number): number[] => {
      const nameBytes = [...name].map((c) => c.charCodeAt(0));
      return [
        0x00, 0xff, 0x03, nameBytes.length, ...nameBytes,
        0x00, 0x90, midi, 90,
        0x83, 0x60, 0x80, midi, 0,
        0x00, 0xff, 0x2f, 0x00,
      ];
    };
    const tMelody = buildNamedTrack('MELODY', 67);
    const tBridge = buildNamedTrack('BRIDGE', 64);
    const tPiano = buildNamedTrack('PIANO', 60); // 即使中位音 >= 57，POP909 的 PIANO 轨也应精准归入左手伴奏 lh
    const smf = new Uint8Array([
      0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x03, 0x01, 0xe0,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, tMelody.length, ...tMelody,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, tBridge.length, ...tBridge,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, tPiano.length, ...tPiano,
    ]);
    const info = inspectMidiBytes(smf);
    expect(info.tracks.map((t) => [t.name, t.suggestedRole])).toEqual([
      ['MELODY', 'rh'],
      ['BRIDGE', 'ignore'],
      ['PIANO', 'lh'],
    ]);
  });

  it('compileSongPack 在 swing / restBefore / 多预设 / 0.6x-1.0x-1.15x 倍速下零重叠、保留真实休止并线性缩放', () => {
    const spec: SongPackSpec = {
      schemaVersion: 1,
      id: 'timing-parity',
      title: 'Timing Parity',
      key: { root: 'C4', mode: 'major' },
      meter: { timeSig: '4/4', bpm: 120, beatUnit: 'eighth' },
      hands: 'both',
      performance: { preset: 'baroque', swing: 0.25, phraseEndRubato: 1.0 },
      phrases: [
        {
          id: 'p1',
          cue: 'P1',
          steps: [
            { lh: 'C3', rh: 'C4', dur: 1 },
            { rh: 'D4', dur: 1 }, // swung off-beat
            { rh: 'E4', dur: 1 },
            { rh: 'F4', dur: 0.5, restBefore: 1 },
            { lh: 'G2', rh: 'G4', dur: 0.5 },
          ],
        },
      ],
    };

    const base = compileSongPack(spec, { tempoScale: 1.0 });
    // swing 下任意相邻动画帧严格零重叠
    for (let i = 0; i < base.animationFrames.length - 1; i += 1) {
      const curr = base.animationFrames[i]!;
      const next = base.animationFrames[i + 1]!;
      expect(curr.startMs + curr.durMs).toBeLessThanOrEqual(next.startMs + 1);
    }
    // restBefore=1 在 step 2 -> step 3 间保留真实休止空白
    const step2 = base.animationFrames[2]!;
    const step3 = base.animationFrames[3]!;
    expect(step3.startMs - (step2.startMs + step2.durMs)).toBeGreaterThanOrEqual(200);

    // baroque (legatoRatio=0.78) 应严格短于 folk-rubato (0.95)
    const baroqueLeg = compileSongPack({
      ...spec,
      performance: { preset: 'baroque', swing: 0, phraseEndRubato: 1.0 },
    });
    const folkLeg = compileSongPack({
      ...spec,
      performance: { preset: 'folk-rubato', swing: 0, phraseEndRubato: 1.0 },
    });
    const bEv0 = baroqueLeg.audioEvents.find((e) => e.stepIndex === 0 && e.midis.includes(60))!;
    const fEv0 = folkLeg.audioEvents.find((e) => e.stepIndex === 0 && e.midis.includes(60))!;
    expect(bEv0.durSec).toBeLessThan(fEv0.durSec * 0.9);

    // 0.6x / 1.0x / 1.15x 严格线性缩放
    for (const scale of [0.6, 1.15] as const) {
      const scaled = compileSongPack(spec, { tempoScale: scale });
      expect(scaled.beatSec).toBeCloseTo(base.beatSec / scale, 5);
      expect(scaled.totalDurationSec).toBeCloseTo(base.totalDurationSec / scale, 3);
      for (let i = 0; i < base.animationFrames.length; i += 1) {
        expect(Math.abs(scaled.animationFrames[i]!.startMs - base.animationFrames[i]!.startMs / scale)).toBeLessThanOrEqual(2);
        expect(Math.abs(scaled.animationFrames[i]!.durMs - base.animationFrames[i]!.durMs / scale)).toBeLessThanOrEqual(2);
      }
    }

    // 超快十六分音符（tempoScale=1.6）绝不被 140ms 下限撑长超出 IOI
    const fast = compileSongPack(spec, { tempoScale: 1.6 });
    const fastRh3 = fast.audioEvents.find((e) => e.stepIndex === 3 && e.midis.includes(65))!;
    const fastIoi3 = (fast.animationFrames[4]!.startMs - fast.animationFrames[3]!.startMs) / 1000;
    expect(fastRh3.durSec).toBeLessThanOrEqual(fastIoi3 + 0.002);
  });

  it('handFocus 为 rh / lh 时 flatMeta 与过滤后的 plan.steps 精确对齐（restBefore / staccato / phraseEndRubato 不错位不丢失）', () => {
    const spec: SongPackSpec = {
      schemaVersion: 1,
      id: 'hand-focus-meta-alignment',
      title: 'Hand Focus Alignment',
      key: { root: 'C4', mode: 'major' },
      meter: { bpm: 120, timeSig: '4/4', beatUnit: 'eighth' },
      hands: 'both',
      performance: {
        preset: 'pop-ballad',
        legatoRatio: 0.9,
        swing: 0,
        phraseEndRubato: 1.3,
      },
      phrases: [
        {
          id: 'p1',
          cue: 'Phrase 1',
          steps: [
            // raw 0: LH-only lead-in (folded to leadInAccompany under rh focus)
            { lh: 'C3', dur: 1 },
            // raw 1: RH + LH (rh step 0, lh step 1)
            { rh: 'E4', lh: 'G3', dur: 2 },
            // raw 2: LH-only interlude with staccato (lh step 2)
            { lh: 'F3', dur: 1, articulation: 'staccato' },
            // raw 3: RH-only with restBefore=2 and staccato (rh step 1)
            { rh: 'G4', dur: 2, restBefore: 2, articulation: 'staccato' },
            // raw 4: RH-only final RH step (rh step 2 -> must get phraseEndRubato!)
            { rh: 'C5', dur: 2 },
            // raw 5: trailing LH-only step (folded into rh step 2 accompany; lh step 3 -> must get phraseEndRubato!)
            { lh: 'C3', dur: 2 },
          ],
        },
      ],
    };

    const rhCompiled = compileSongPack(spec, { handFocus: 'rh' });
    // RH 有 3 个过滤步：E4 (dur 2 + folded LH dur 1 = 3), G4 (restBefore=2, staccato, dur 2), C5 (dur 2 + folded LH dur 2 = 4, phraseEnd)
    expect(rhCompiled.plan.steps).toHaveLength(3);
    expect(rhCompiled.animationFrames).toHaveLength(3);

    const beatSec = rhCompiled.beatSec; // 0.25s
    const rhFrame0 = rhCompiled.animationFrames[0]!;
    const rhFrame1 = rhCompiled.animationFrames[1]!;
    const rhFrame2 = rhCompiled.animationFrames[2]!;

    // restBefore=2 (0.5s) 必须精准落在 rh step 0 与 rh step 1 之间，绝不前移到 step 0 之前
    expect(rhFrame0.startMs).toBe(Math.round(1 * beatSec * 1000)); // right after 1-beat lead-in
    const gap01Ms = rhFrame1.startMs - (rhFrame0.startMs + rhFrame0.durMs);
    expect(gap01Ms).toBeGreaterThanOrEqual(450);

    // staccato 必须精准落在 rh step 1 (G4) 上，使其时长显著短于普通 legato（<= 0.48 * stepSec）
    const rhEv0 = rhCompiled.audioEvents.find((e) => !e.isAccompany && e.stepIndex === 0)!;
    const rhEv1 = rhCompiled.audioEvents.find((e) => !e.isAccompany && e.stepIndex === 1)!;
    expect(rhEv1.durSec).toBeLessThan(2 * beatSec * 0.55);
    expect(rhEv0.durSec).toBeGreaterThan(2 * beatSec * 0.7);

    // phraseEndRubato=1.3 必须落在 rh step 2（最后一个 RH 步，哪怕后面还有拖尾 LH 步）
    expect(rhFrame2.durMs).toBeGreaterThanOrEqual(Math.round(4 * beatSec * 1.25 * 1000));

    // 同理验证 handFocus='lh'：lh step 2 (raw 2, F3) 必须命中 staccato，且 lh step 3 (raw 5, C3) 拿到 phraseEndRubato
    const lhCompiled = compileSongPack(spec, { handFocus: 'lh' });
    expect(lhCompiled.plan.steps).toHaveLength(4);
    const lhEv2 = lhCompiled.audioEvents.find((e) => !e.isAccompany && e.stepIndex === 2)!;
    const lhStep2Beats = lhCompiled.plan.steps[2]!.durBeats ?? 1;
    expect(lhEv2.durSec).toBeLessThan(lhStep2Beats * beatSec * 0.55);
    const lhFrame3 = lhCompiled.animationFrames[3]!;
    expect(lhFrame3.durMs).toBeGreaterThanOrEqual(Math.round(2 * beatSec * 1.25 * 1000));
  });
});
