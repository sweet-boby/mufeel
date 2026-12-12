/**
 * 节奏与拍感（rhythm）题型生成器：调用 `@yuegan/core` 的 `generateRhythmPattern` 与 `evaluateRhythmTaps`。
 */

import {
  createMathRandomSource,
  evaluateRhythmTaps,
  generateRhythmPattern,
} from '@yuegan/core';
import type { ModuleDef, RhythmLevel } from '../course/curriculum';
import type { PlaybackEvent } from './playback';
import { playFresh } from './shared';
import type { GenerateContext, RhythmQuestion } from './types';

export function generateRhythm(
  mod: ModuleDef,
  level: RhythmLevel,
  levelIdx: number,
  ctx: GenerateContext,
): RhythmQuestion {
  const pattern = generateRhythmPattern(level.tier, createMathRandomSource());
  const secPerBeat = 60 / pattern.bpm;

  // 用钢琴清晰高低双音模拟重拍（C5）与节奏拍点（G4），纯采样零外部依赖
  const events: PlaybackEvent[] = pattern.events.map((ev) => ({
    midi: ev.accent ? 72 : 67,
    at: ev.beatPos * secPerBeat,
    dur: Math.min(0.45, Math.max(0.14, ev.durBeats * secPerBeat * 0.85)),
    vel: ev.accent ? 0.95 : 0.72,
  }));

  return {
    kind: 'rhythm',
    moduleId: mod.id,
    levelIdx,
    prompt: ctx.t(level.promptKey ?? mod.promptKey),
    howTo: ctx.t(level.howToKey ?? mod.howToKey ?? mod.tipKey),
    pattern,
    play: () => playFresh(ctx, events),
    grade(tapOffsetsMs: readonly number[]) {
      const summary = evaluateRhythmTaps(pattern, tapOffsetsMs);
      return {
        result: {
          correct: summary.isCorrect,
          itemResults: [{ key: `rh:${level.tier}`, correct: summary.isCorrect }],
          confusion: null,
        },
        summary,
      };
    },
  };
}
