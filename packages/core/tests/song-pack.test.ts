import { describe, expect, it } from 'vitest';
import {
  compileSongPack,
  createSampleSongPack,
  midiToScientificName,
  midiToSongPack,
  parseSongPitch,
  PERFORMANCE_PRESETS,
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
});
