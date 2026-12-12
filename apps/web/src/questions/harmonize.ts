/**
 * 听旋律配伴奏（harmonize）题型生成器：调用 `@yuegan/core` 的 `generateHarmonizeExercise` 与 `gradeHarmonizeBars`。
 */

import {
  createMathRandomSource,
  generateHarmonizeExercise,
  gradeHarmonizeBars,
  voiceNumeral,
} from '@yuegan/core';
import type { HarmonizeLevel, ModuleDef } from '../course/curriculum';
import { eventsDuration, shiftEvents, type PlaybackEvent } from './playback';
import { cadenceFor, playFresh } from './shared';
import type { GenerateContext, HarmonizeQuestion } from './types';

export function generateHarmonize(
  mod: ModuleDef,
  level: HarmonizeLevel,
  levelIdx: number,
  ctx: GenerateContext,
): HarmonizeQuestion {
  const exercise = generateHarmonizeExercise(level.tier, createMathRandomSource());
  const secPerBeat = 60 / exercise.bpm;

  const buildBarEvents = (barIdx: number, numeral: string | null): PlaybackEvent[] => {
    const bar = exercise.bars[barIdx];
    if (bar === undefined) return [];
    const evs: PlaybackEvent[] = [];
    let t = 0;
    const barDur = bar.melodyDurBeats.reduce((a, b) => a + b, 0) * secPerBeat;
    if (numeral !== null) {
      const chordMidis = voiceNumeral(exercise.keyRoot, numeral);
      for (const m of chordMidis) {
        evs.push({ midi: m, at: 0, dur: Math.max(0.6, barDur * 0.94), vel: 0.52 });
      }
    }
    for (let i = 0; i < bar.melodyMidis.length; i += 1) {
      const dur = (bar.melodyDurBeats[i] ?? 1) * secPerBeat;
      evs.push({
        midi: (bar.melodyMidis[i] as number) + 12,
        at: t,
        dur: Math.max(0.25, dur * 0.9),
        vel: 0.95,
      });
      t += dur;
    }
    return evs;
  };

  const buildFullMelody = (chosenNumerals?: readonly (string | null)[]): PlaybackEvent[] => {
    const cadence = cadenceFor(exercise.keyRoot, exercise.mode);
    let cursor = chosenNumerals === undefined ? eventsDuration(cadence) + 0.5 : 0;
    const out: PlaybackEvent[] = chosenNumerals === undefined ? [...cadence] : [];
    for (let b = 0; b < exercise.bars.length; b += 1) {
      const barEvs = buildBarEvents(b, chosenNumerals?.[b] ?? null);
      out.push(...shiftEvents(barEvs, cursor));
      const barBeats = exercise.bars[b]!.melodyDurBeats.reduce((x, y) => x + y, 0);
      cursor += barBeats * secPerBeat;
    }
    return out;
  };

  return {
    kind: 'harmonize',
    moduleId: mod.id,
    levelIdx,
    prompt: ctx.t(level.promptKey ?? mod.promptKey),
    howTo: ctx.t(level.howToKey ?? mod.howToKey ?? mod.tipKey),
    exercise,
    options: exercise.pool.map((numeral) => ({ id: numeral, label: numeral })),
    play: () => playFresh(ctx, buildFullMelody()),
    playBar: (barIdx, chosenNumeral = null) => playFresh(ctx, buildBarEvents(barIdx, chosenNumeral)),
    playWithHarmony: (chosenNumerals) => playFresh(ctx, buildFullMelody(chosenNumerals)),
    grade(chosenNumerals: readonly (string | null)[]) {
      const summary = gradeHarmonizeBars(exercise, chosenNumerals);
      const itemResults = summary.barGrades.map((g) => ({
        key: `hm:${exercise.mode}:${g.target}`,
        correct: g.correct,
      }));
      return {
        result: {
          correct: summary.isCorrect,
          itemResults,
          confusion: null,
        },
        summary,
      };
    },
  };
}
