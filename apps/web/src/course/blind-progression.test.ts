import { describe, expect, it } from 'vitest';
import {
  computeWhiteKeyTranspose,
  matchActiveBlindStage,
  recommendedNextStage,
  stagesForBlindQuestion,
} from './blind-progression';

describe('blind-progression', () => {
  it('返回三套符合教学规律的进阶阶梯（POP909 双手 6 阶 / 传统双手 5 阶 / 单手 4 阶）', () => {
    const popBoth = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });
    expect(popBoth.map((s) => s.id)).toEqual([
      's1-rh-melody',
      's2-lh-harmony',
      's3-slow-together',
      's4-tempo-fade',
      's5-full-texture',
      's6-blind-run',
    ]);
    expect(popBoth[0]?.params).toEqual({
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'melody',
      handFocus: 'rh',
      tempoScale: 1,
      tier: 'guided',
    });
    // 前四阶保持同一套简版单音按键（1 右手 + 2 左手 === 3 双手），绝不中途突然冒出多音和弦
    expect(popBoth.slice(0, 4).map((s) => s.params.textureMode)).toEqual([
      'melody',
      'melody',
      'melody',
      'melody',
    ]);
    // 前五阶分句练习全部锁定 2 小节，切换阶段时小节数绝不突然翻倍
    expect(popBoth.slice(0, 5).map((s) => s.params.barsPerPhrase)).toEqual([2, 2, 2, 2, 2]);
    // 第五阶升级到和弦丰富版时主动降回 0.75× 并重开引导
    expect(popBoth[4]?.params).toEqual({
      scope: 'phrase',
      barsPerPhrase: 2,
      textureMode: 'chords',
      handFocus: 'both',
      tempoScale: 0.75,
      tier: 'guided',
    });
    // 第六阶完整盲弹
    expect(popBoth[5]?.params.textureMode).toBe('full');
    expect(popBoth[5]?.params.tier).toBe('blind');

    const tradBoth = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: false, hasBars: false });
    expect(tradBoth.map((s) => s.order)).toEqual([1, 2, 3, 4, 5]);
    expect(tradBoth.some((s) => s.id === 's5-full-texture')).toBe(false);

    const rhOnly = stagesForBlindQuestion({ pieceHands: 'rh', hasTexture: false, hasBars: false });
    expect(rhOnly.map((s) => s.id)).toEqual([
      'sh1-slow-guide',
      'sh2-tempo-guide',
      'sh3-semi-blind',
      'sh4-pure-blind',
    ]);
    expect(rhOnly.every((s) => s.params.handFocus === 'rh')).toBe(true);
  });

  it('精确匹配当前参数到阶段；微调后返回 null；忽略 follow 下的 barsPerPhrase', () => {
    const stages = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });

    expect(
      matchActiveBlindStage(
        {
          scope: 'phrase',
          barsPerPhrase: 2,
          textureMode: 'melody',
          handFocus: 'rh',
          tempoScale: 1,
          tier: 'guided',
        },
        stages,
      )?.id,
    ).toBe('s1-rh-melody');

    // 手动改了倍速到 0.6x → 视为微调自定义状态
    expect(
      matchActiveBlindStage(
        {
          scope: 'phrase',
          barsPerPhrase: 2,
          textureMode: 'melody',
          handFocus: 'rh',
          tempoScale: 0.6,
          tier: 'guided',
        },
        stages,
      ),
    ).toBeNull();

    // 第 6 阶 follow 模式下忽略 barsPerPhrase
    expect(
      matchActiveBlindStage(
        {
          scope: 'follow',
          barsPerPhrase: 8,
          textureMode: 'full',
          handFocus: 'both',
          tempoScale: 1,
          tier: 'blind',
        },
        stages,
      )?.id,
    ).toBe('s6-blind-run');
  });

  it('正确推荐下一阶，全部通关后返回 null', () => {
    const stages = stagesForBlindQuestion({ pieceHands: 'both', hasTexture: true, hasBars: true });

    expect(recommendedNextStage(stages, 's1-rh-melody', {})?.id).toBe('s2-lh-harmony');
    expect(recommendedNextStage(stages, 's6-blind-run', {})).toBeNull();
    expect(
      recommendedNextStage(stages, null, {
        's1-rh-melody': 1,
        's2-lh-harmony': 1,
      })?.id,
    ).toBe('s3-slow-together');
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
