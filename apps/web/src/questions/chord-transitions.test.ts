import { beforeEach, describe, expect, it } from 'vitest';
import { advanceBlindStream, createBlindStreamState } from '@yuegan/core';
import { moduleById } from '../course/curriculum';
import { translator } from '../i18n/translate';
import {
  clearChordDrillOverrides,
  formatChordNodeSymbol,
  generate,
  generateSongBridgeChordTransition,
  getSongChordDrillBridge,
  setChordDrillHandsMode,
  setChordDrillKeyRoot,
  setChordDrillVoicingStyle,
  setSongChordDrillBridge,
  transposeRawChordSymbol,
  type GenerateContext,
} from './index';
import type { PlaybackEvent } from './playback';

function makeFakeContext(playedBatches: (readonly PlaybackEvent[])[]): GenerateContext {
  return {
    t: translator('zh'),
    weight: () => 1,
    play: async (events) => {
      playedBatches.push(events);
    },
    playPitches: async () => undefined,
    settings: {
      chordStyle: 'block',
      degreeLabels: 'number',
      melodyTempo: 100,
    },
  };
}

describe('chordtransitions 课程关卡与生成器适配测试', () => {
  beforeEach(() => {
    clearChordDrillOverrides();
  });

  it('课程表包含全部 10 关渐进和弦与转换练习，且每关均可正常出题、放音与流式判分', async () => {
    const mod = moduleById('chordtransitions');
    expect(mod).toBeDefined();
    expect(mod?.levels).toHaveLength(10);

    const played: (readonly PlaybackEvent[])[] = [];
    const ctx = makeFakeContext(played);

    for (let idx = 0; idx < (mod?.levels.length ?? 0); idx += 1) {
      const q = generate('chordtransitions', idx, ctx);
      expect(q).not.toBeNull();
      if (q === null || q.kind !== 'chordtransition') {
        throw new Error(`Expected chordtransition question at index ${idx}`);
      }
      expect(q.plan.chords.length).toBeGreaterThanOrEqual(4);
      expect(q.plan.steps.length).toBeGreaterThanOrEqual(q.plan.chords.length);
      expect(q.getDemoFrames()).toHaveLength(q.plan.steps.length);

      await q.playCurrentChord(0);
      expect(played.length).toBeGreaterThan(0);

      // 模拟完整按对整组和弦流并判分通过
      let stream = createBlindStreamState(q.plan.steps, 'gate');
      let now = 1000;
      for (const step of q.plan.steps) {
        for (const n of step.notes) {
          stream = advanceBlindStream(stream, n.midi, now, 92);
          now += 20;
        }
        now += 220;
      }
      expect(stream.completed).toBe(true);
      const graded = q.grade(stream, now - 1000);
      expect(graded.result.correct).toBe(true);
      expect(graded.summary.firstTryAccuracyPct).toBe(100);
    }
  });

  it('支持在局内动态切换就近转位/纯原位、四种左右手织体与 12 调移调', () => {
    const played: (readonly PlaybackEvent[])[] = [];
    const ctx = makeFakeContext(played);

    // 第 6 关：pop1564（默认 smooth + both-pop + C大调）
    const smoothQ = generate('chordtransitions', 5, ctx);
    if (smoothQ === null || smoothQ.kind !== 'chordtransition') {
      throw new Error('Expected pop1564 chordtransition question');
    }
    expect(smoothQ.voicingStyle).toBe('smooth');
    expect(smoothQ.handsMode).toBe('both-pop');
    expect(smoothQ.hands).toBe('both');
    expect(smoothQ.plan.totalVoiceDistance).toBeLessThan(smoothQ.plan.rootOnlyVoiceDistance);

    // 切换为纯原位对比 + 右手单手 + F大调 (65)
    setChordDrillVoicingStyle(smoothQ.levelId, 'root-only');
    setChordDrillHandsMode(smoothQ.levelId, 'rh-triad');
    setChordDrillKeyRoot(smoothQ.levelId, 65);

    const rootRhF = generate('chordtransitions', 5, ctx);
    if (rootRhF === null || rootRhF.kind !== 'chordtransition') {
      throw new Error('Expected overridden chordtransition question');
    }
    expect(rootRhF.voicingStyle).toBe('root-only');
    expect(rootRhF.handsMode).toBe('rh-triad');
    expect(rootRhF.hands).toBe('rh');
    expect(rootRhF.keyRoot).toBe(65);
    expect(formatChordNodeSymbol(rootRhF.plan.chords[0]!, 65)).toBe('F');
    expect(formatChordNodeSymbol(rootRhF.plan.chords[3]!, 65)).toBe('B♭');

    // 切换为分解琶音模式时，每个和弦拆解为逐音步骤
    setChordDrillHandsMode(smoothQ.levelId, 'arpeggio');
    const arpQ = generate('chordtransitions', 5, ctx);
    if (arpQ === null || arpQ.kind !== 'chordtransition') {
      throw new Error('Expected arpeggio chordtransition question');
    }
    expect(arpQ.handsMode).toBe('arpeggio');
    expect(arpQ.plan.steps.length).toBeGreaterThan(arpQ.plan.chords.length * 2);
  });

  it('支持从 POP909 曲目乐句和弦一键桥接并正确处理移调和弦记号', () => {
    expect(transposeRawChordSymbol('C:maj', 2)).toBe('D:maj');
    expect(transposeRawChordSymbol('G:maj/3', 2)).toBe('A:maj/3');
    expect(transposeRawChordSymbol('G/B', 2)).toBe('A/C#');
    expect(transposeRawChordSymbol('A:min7', -3)).toBe('F#:min7');

    setSongChordDrillBridge({
      songTitle: '晴天 · 周杰伦',
      backHash: '#/practice/blindplay/pop909-516',
      keyRoot: 67,
      rawChordSymbols: ['G:maj', 'D:maj/3', 'E:min7', 'C:maj'],
    });
    const stored = getSongChordDrillBridge();
    expect(stored).not.toBeNull();

    const mod = moduleById('chordtransitions')!;
    const played: (readonly PlaybackEvent[])[] = [];
    const q = generateSongBridgeChordTransition(mod, stored!, makeFakeContext(played));
    expect(q.kind).toBe('chordtransition');
    expect(q.backBridge).toEqual({
      songTitle: '晴天 · 周杰伦',
      backHash: '#/practice/blindplay/pop909-516',
    });
    expect(q.keyRoot).toBe(67);
    expect(q.plan.chords).toHaveLength(4);
    expect(formatChordNodeSymbol(q.plan.chords[0]!, 67)).toBe('G');
  });

  it('song-drill 切换 12 调主音时同步移调桥接和弦，保持所有和弦级数徽章 100% 准确', () => {
    setSongChordDrillBridge({
      songTitle: '晴天 · 周杰伦',
      backHash: '#/practice/blindplay/pop909-516',
      keyRoot: 67, // G 大调
      rawChordSymbols: ['C:maj', 'G:maj/3', 'D:maj/5'], // IV → I/3 → V/5
    });
    const stored = getSongChordDrillBridge()!;
    const mod = moduleById('chordtransitions')!;
    const played: (readonly PlaybackEvent[])[] = [];

    const qG = generateSongBridgeChordTransition(mod, stored, makeFakeContext(played));
    expect(qG.plan.chords.map((c) => c.degree)).toEqual([4, 1, 5]);
    expect(qG.plan.chords.map((c) => formatChordNodeSymbol(c, 67))).toEqual(['C', 'G/B', 'D/A']);

    // 在下拉框切换到 C 大调（60）：和弦同步移调为 F → C/E → G/D，级数仍严格保持 4 → 1 → 5
    setChordDrillKeyRoot('song-drill', 60);
    const qC = generateSongBridgeChordTransition(mod, stored, makeFakeContext(played));
    expect(qC.keyRoot).toBe(60);
    expect(qC.plan.chords.map((c) => c.degree)).toEqual([4, 1, 5]);
    expect(qC.plan.chords.map((c) => formatChordNodeSymbol(c, 60))).toEqual(['F', 'C/E', 'G/D']);
  });
});
