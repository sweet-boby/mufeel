/**
 * 连续测试题：一轮若干组排序，中途不给对错，全部交完才揭晓（视频 008–010 的改编）。
 *
 * 每一组都走 core：无干扰组用「八度内」规格出题，有干扰组用 `planAccompaniedExercise`，
 * 判分用同一个排序判分器。本文件只把一轮的结果汇总：至少排对 passNeed 组，这一轮才算通过。
 */

import {
  createDrillSpecForTier,
  createExerciseGenerator,
  createMathRandomSource,
  createRankOrderJudge,
  planAccompaniedExercise,
  type AccompanimentSide,
  type Exercise,
  type Judgment,
  type RankSequence,
} from '@yuegan/core';
import type { TestLevel } from '../course/curriculum';
import { midiFromPitch, midiName, midiNamesFrom } from '../i18n/domain-labels';
import { SLOT_SECONDS, accompaniedEvents, targetEventsOf } from './accompaniment-events';
import type { GenerateContext, TestGroup, TestQuestion } from './types';

const random = createMathRandomSource();
const judge = createRankOrderJudge();

/** 每组最多听两遍（视频 005 明确「每题播放两遍」；这里把它用在所有测试组上，属产品规则）。 */
export const TEST_PLAY_LIMIT = 2;

function sideOf(level: TestLevel, groupIndex: number): AccompanimentSide | null {
  if (level.interference === 'none') return null;
  if (level.interference === 'mixed') return groupIndex % 2 === 0 ? 'low' : 'high';
  return level.interference;
}

function makeGroup(level: TestLevel, groupIndex: number, ctx: GenerateContext): TestGroup {
  const side = sideOf(level, groupIndex);
  const names = (exercise: Exercise): string[] => exercise.pitches.map((p) => midiName(midiFromPitch(p)));

  if (side === null) {
    const spec = createDrillSpecForTier('octave', level.noteCount);
    const exercise = createExerciseGenerator(random).generate(spec, `test-${level.id}-${groupIndex}`);
    const events = targetEventsOf(exercise.pitches);
    return {
      exercise,
      noteNames: names(exercise),
      play: () => ctx.play(events),
      playTargetsOnly: () => ctx.play(events),
      cue: null,
    };
  }

  const plan = planAccompaniedExercise(
    { noteCount: level.noteCount, side, texture: level.texture, distance: level.distance, progression: level.progression },
    random,
  );
  const exercise = { ...plan.exercise, id: `test-${level.id}-${groupIndex}` };
  const { events, targetEvents } = accompaniedEvents(plan, level.texture);
  return {
    exercise,
    // 同一调里的音名统一一种拼写
    noteNames: midiNamesFrom(plan.keyRoot, exercise.pitches.map(midiFromPitch)),
    play: () => ctx.play(events),
    playTargetsOnly: () => ctx.play(targetEvents),
    cue: ctx.t(`module.pitch.cue.${side}.${level.texture}`),
  };
}

export function generateTestRound(level: TestLevel, levelIdx: number, ctx: GenerateContext): TestQuestion {
  const groups = Array.from({ length: level.groupCount }, (_, index) => makeGroup(level, index, ctx));
  return {
    kind: 'test',
    moduleId: 'pitch',
    levelIdx,
    prompt: ctx.t(level.promptKey ?? 'module.pitch.test.prompt'),
    howTo: ctx.t(level.howToKey ?? 'module.pitch.test.howTo', { need: level.passNeed, total: level.groupCount }),
    noteCount: level.noteCount,
    groups,
    playLimit: TEST_PLAY_LIMIT,
    passNeed: level.passNeed,
    noteStepMs: SLOT_SECONDS * 1000,
    // 整轮的播放入口没有意义（每组各自播放），保留协议要求的方法：播第一组。
    play: () => (groups[0] as TestGroup).play(),
    gradeRound(answers: readonly RankSequence[]) {
      const judgments: Judgment[] = groups.map((group, index) =>
        judge.judge(group.exercise, { exerciseId: group.exercise.id, ranks: answers[index] as RankSequence }),
      );
      const correctGroups = judgments.filter((judgment) => judgment.isCorrect).length;
      return {
        judgments,
        correctGroups,
        result: {
          correct: correctGroups >= level.passNeed,
          itemResults: judgments.map((judgment) => ({
            key: `rk:test:${level.interference}:${level.noteCount}`,
            correct: judgment.isCorrect,
          })),
          confusion: null,
        },
      };
    },
  };
}
