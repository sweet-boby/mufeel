import { describe, expect, it } from 'vitest';
import type { RepertoireMusicalSection } from '@yuegan/core';
import {
  computeStitchNextAction,
  computeWhiteKeyTranspose,
  matchActiveBlindStage,
  recommendedNextStage,
  stagesForBlindQuestion,
} from './blind-progression';
import type { BlindSongSegmentView } from '../questions/types';

function makeSeg(
  phraseIndex: number,
  startBar: number,
  endBar: number,
  musicalSection: RepertoireMusicalSection = 'verse',
  isChorusHighlight = false,
): BlindSongSegmentView {
  return {
    phraseIndex,
    phraseId: `p-${phraseIndex}`,
    cue: `第 ${startBar}–${endBar} 小节`,
    startStep: phraseIndex * 4,
    endStep: (phraseIndex + 1) * 4,
    startBar,
    endBar,
    musicalSection,
    isChorusHighlight,
  };
}

describe('blind-progression', () => {
  it('返回三套听觉优先进阶阶梯（POP909 双手 5 阶 / 传统双手 5 阶 / 单手 4 阶）', () => {
    const popBoth = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });
    expect(popBoth.map((s) => s.id)).toEqual([
      's1-ear-melody',
      's2-ear-bass',
      's3-ear-together',
      's4-pure-ear',
      's5-pop-play',
    ]);
    expect(popBoth[0]?.params).toEqual({
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'rh',
      tempoScale: 1,
      tier: 'anchor',
    });
    // 全部 5 阶均锁定 2 小节分句，切换阶段时小节数绝不突然翻倍
    expect(popBoth.map((s) => s.params.barsPerPhrase)).toEqual([2, 2, 2, 2, 2]);
    // 前 4 阶保持简版单音按键，第 3 阶开启 autoRamp，第 4 阶纯耳 L3 卡位
    expect(popBoth.slice(0, 4).map((s) => s.params.textureMode)).toEqual([
      'melody',
      'melody',
      'melody',
      'melody',
    ]);
    expect(popBoth[2]?.params.autoRamp).toBe(true);
    expect(popBoth[3]?.params).toEqual({
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'both',
      tempoScale: 1,
      tier: 'blind',
      l3ErrorMode: 'gate',
    });
    // 第 5 阶升级到和弦丰富版，降回 0.75× 并开启完整引导
    expect(popBoth[4]?.params).toEqual({
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'chords',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'guided',
    });

    const tradBoth = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: false, hasBars: false });
    expect(tradBoth.map((s) => s.id)).toEqual([
      's1-ear-melody',
      's2-ear-bass',
      's3-ear-together',
      's4-pure-ear',
      's5-trad-full',
    ]);
    expect(tradBoth.map((s) => s.order)).toEqual([1, 2, 3, 4, 5]);
    expect(tradBoth.every((s, idx) => s.goalKey === `blindplay.stage.trad.s${idx + 1}.goal`)).toBe(true);
    expect(tradBoth.every((s, idx) => s.summaryKey === `blindplay.stage.trad.s${idx + 1}.summary`)).toBe(true);
    expect(tradBoth[4]?.shortLabelKey).toBe('blindplay.stage.trad.s5.short');
    expect(tradBoth[4]?.params.scope).toBe('follow');

    const rhOnly = stagesForBlindQuestion({ pieceHands: 'rh', hasTexture: false, hasBars: false });
    expect(rhOnly.map((s) => s.id)).toEqual([
      'sh1-slow-guide',
      'sh2-tempo-guide',
      'sh3-semi-blind',
      'sh4-pure-blind',
    ]);
    expect(rhOnly.every((s) => s.params.handFocus === 'rh')).toBe(true);
  });

  it('精确匹配当前参数到阶段；Stage 3 自动提速 0.75/0.9/1.0 均保持高亮；微调返回 null', () => {
    const stages = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });

    expect(
      matchActiveBlindStage(
        {
          scope: 'phrase',
          barsPerPhrase: 2,
          textureMode: 'melody',
          handFocus: 'rh',
          tempoScale: 1,
          tier: 'anchor',
        },
        stages,
      )?.id,
    ).toBe('s1-ear-melody');

    // Stage 3 autoRamp：0.75 -> 0.9 -> 1.0 都应保持命中 s3-ear-together
    for (const tempoScale of [0.75, 0.9, 1]) {
      expect(
        matchActiveBlindStage(
          {
            scope: 'phrase',
            barsPerPhrase: 2,
            textureMode: 'melody',
            handFocus: 'both',
            tempoScale,
            tier: 'anchor',
          },
          stages,
        )?.id,
      ).toBe('s3-ear-together');
    }

    // 手动改了倍速到 0.6x 或 1.15x → 视为微调自定义状态
    expect(
      matchActiveBlindStage(
        {
          scope: 'phrase',
          barsPerPhrase: 2,
          textureMode: 'melody',
          handFocus: 'both',
          tempoScale: 0.6,
          tier: 'anchor',
        },
        stages,
      ),
    ).toBeNull();

    // 传统双手第 5 阶 follow 模式下忽略 barsPerPhrase
    const tradStages = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: false, hasBars: false });
    expect(
      matchActiveBlindStage(
        {
          scope: 'follow',
          barsPerPhrase: 8,
          handFocus: 'both',
          tempoScale: 1,
          tier: 'blind',
        },
        tradStages,
      )?.id,
    ).toBe('s5-trad-full');
  });

  it('正确推荐下一阶，全部通关后返回 null', () => {
    const stages = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });

    expect(recommendedNextStage(stages, 's1-ear-melody', {})?.id).toBe('s2-ear-bass');
    expect(recommendedNextStage(stages, 's5-pop-play', {})).toBeNull();
    expect(
      recommendedNextStage(stages, null, {
        's1-ear-melody': 1,
        's2-ear-bass': 1,
      })?.id,
    ).toBe('s3-ear-together');
  });

  it('computeStitchNextAction 正确推进 2小节→4小节→整段副歌→全曲跟弹', () => {
    const segments: readonly BlindSongSegmentView[] = [
      makeSeg(0, 1, 2, 'verse', false),
      makeSeg(1, 3, 4, 'verse', false),
      makeSeg(2, 5, 6, 'chorus', true),
      makeSeg(3, 7, 8, 'chorus', true),
      makeSeg(4, 9, 10, 'chorus', true),
      makeSeg(5, 11, 12, 'chorus', true),
    ];

    // 仅掌握第 0 句，同 4 小节对的相邻第 1 句未掌握 → null
    expect(
      computeStitchNextAction({
        scope: 'phrase',
        barsPerPhrase: 2,
        phraseIndex: 0,
        segments,
        phraseMastery: { '0': 1 },
      }),
    ).toBeNull();

    // 跨 4 小节对（1 与 2 分别属于 1-4 与 5-8）不触发 4 小节串句
    expect(
      computeStitchNextAction({
        scope: 'phrase',
        barsPerPhrase: 2,
        phraseIndex: 1,
        segments,
        phraseMastery: { '1': 1, '2': 1 },
      }),
    ).toBeNull();

    // 同 4 小节对（第 0 句 1-2 与第 1 句 3-4）均掌握 → stitch-4bar，起点为第 1 小节
    expect(
      computeStitchNextAction({
        scope: 'phrase',
        barsPerPhrase: 2,
        phraseIndex: 1,
        segments,
        phraseMastery: { '0': 1, '1': 1 },
      }),
    ).toEqual({
      kind: 'stitch-4bar',
      labelKey: 'blindplay.stage.stitch4Bar',
      startBar: 1,
    });

    // 所有副歌切片（2..5）均掌握 → stitch-chorus
    expect(
      computeStitchNextAction({
        scope: 'phrase',
        barsPerPhrase: 2,
        phraseIndex: 5,
        segments,
        phraseMastery: { '2': 1, '3': 1, '4': 1, '5': 1 },
      }),
    ).toEqual({
      kind: 'stitch-chorus',
      labelKey: 'blindplay.stage.stitchChorus',
      phraseRange: { start: 2, end: 5 },
    });

    // 4 小节分句且掌握 ≥4 句 → stitch-full
    const fourBarSegs = [
      makeSeg(0, 1, 4, 'verse', false),
      makeSeg(1, 5, 8, 'chorus', true),
      makeSeg(2, 9, 12, 'chorus', true),
      makeSeg(3, 13, 16, 'outro', false),
    ];
    expect(
      computeStitchNextAction({
        scope: 'phrase',
        barsPerPhrase: 4,
        phraseIndex: 3,
        segments: fourBarSegs,
        phraseMastery: { '0': 1, '1': 1, '2': 1, '3': 1 },
      }),
    ).toEqual({
      kind: 'stitch-full',
      labelKey: 'blindplay.stage.stitchFull',
    });

    // 已在副歌区间跟弹且全部练熟 → stitch-full
    expect(
      computeStitchNextAction({
        scope: 'follow',
        barsPerPhrase: 2,
        phraseIndex: 2,
        segments,
        phraseRange: { start: 2, end: 5 },
        phraseMastery: { '2': 1, '3': 1, '4': 1, '5': 1 },
      }),
    ).toEqual({
      kind: 'stitch-full',
      labelKey: 'blindplay.stage.stitchFull',
    });
  });

  it('覆盖 12 大调/小调白键简化移调计算（含 B 大调 5 黑键、F# 大调 6 黑键、C 大调无需简化）', () => {
    // C 大调（0 升降号）
    expect(computeWhiteKeyTranspose(60, 'C:maj')).toEqual({
      semitones: 0,
      sharpFlatCount: 0,
      targetKeyIsMinor: false,
      needsFriendlyKey: false,
    });

    // B 大调（5 升号）→ +1 到 C 大调
    expect(computeWhiteKeyTranspose(59, 'B:maj')).toEqual({
      semitones: 1,
      sharpFlatCount: 5,
      targetKeyIsMinor: false,
      needsFriendlyKey: true,
    });

    // F# 大调（6 升号）→ 落在 [-5, +6] 内为 +6
    expect(computeWhiteKeyTranspose(54, 'F#:maj')).toEqual({
      semitones: 6,
      sharpFlatCount: 6,
      targetKeyIsMinor: false,
      needsFriendlyKey: true,
    });

    // A 小调（0 升降号）
    expect(computeWhiteKeyTranspose(57, 'A:min')).toEqual({
      semitones: 0,
      sharpFlatCount: 0,
      targetKeyIsMinor: true,
      needsFriendlyKey: false,
    });

    // G# 小调（5 升号，关系大调 B 大调）→ +1 到 A 小调
    expect(computeWhiteKeyTranspose(56, 'G#:min')).toEqual({
      semitones: 1,
      sharpFlatCount: 5,
      targetKeyIsMinor: true,
      needsFriendlyKey: true,
    });

    // 全部 12 个音高类的大调/小调移调结果均落在 [-5, +6]
    for (let pc = 0; pc < 12; pc += 1) {
      const maj = computeWhiteKeyTranspose(60 + pc, 'maj');
      expect(maj.semitones).toBeGreaterThanOrEqual(-5);
      expect(maj.semitones).toBeLessThanOrEqual(6);
      expect(((pc + maj.semitones) % 12 + 12) % 12).toBe(0);

      const min = computeWhiteKeyTranspose(60 + pc, 'min');
      expect(min.semitones).toBeGreaterThanOrEqual(-5);
      expect(min.semitones).toBeLessThanOrEqual(6);
      expect(((pc + min.semitones) % 12 + 12) % 12).toBe(9);
    }
  });
});
