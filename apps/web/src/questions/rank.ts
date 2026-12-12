/**
 * 排序题生成器：yuegan 的核心练习，接到 earpath 的题型协议上。
 *
 * 分工是刻意的：
 *   * **core 决定一切规则**——音数、音域、跨度上限、出题算法、正确答案、判分口径；
 *   * 本文件只做翻译工作：调 core、把音高序列交给 core 的播放端口（`playPitches`，时序也由
 *     core 的领域配置给出）；带伴奏时用事件适配器翻译槽位。把判分结果换成界面协议，不做音乐判断。
 *
 * 因此 `rank` 题型的业务规则在 packages/core 里有唯一一份（并带行为测试），
 * 这里既没有第二个出题器，也没有第二个判分器。
 */

import {
  TARGET_RANGE_BY_SIDE,
  createDrillSpec,
  createDrillSpecForTier,
  createExerciseGenerator,
  createMathRandomSource,
  createRankOrderJudge,
  planAccompaniedExercise,
  spanOf,
  type RankSequence,
} from '@yuegan/core';
import { SLOT_SECONDS, accompaniedEvents } from './accompaniment-events';
import type { RankLevel } from '../course/curriculum';
import { midiFromPitch, midiName, midiNamesFrom } from '../i18n/domain-labels';
import type { GenerateContext, RankQuestion } from './types';

const generator = createExerciseGenerator(createMathRandomSource());
const judge = createRankOrderJudge();

let questionCounter = 0;

/**
 * 带伴奏的干扰关：出题与伴奏规划都在 core（目标音取同一调的五声音阶，伴奏同调、不与目标同音区）。
 * 判分仍是同一个排序判分器——伴奏不属于作答。
 */
function generateAccompaniedRank(
  level: RankLevel,
  setup: NonNullable<RankLevel['accompaniment']>,
  levelIdx: number,
  ctx: GenerateContext,
): RankQuestion {
  const plan = planAccompaniedExercise({ noteCount: level.noteCount, ...setup }, createMathRandomSource());
  const exercise = { ...plan.exercise, id: `rank-${level.id}-${questionCounter}` };
  const { events } = accompaniedEvents(plan, setup.texture);
  const spec = createDrillSpec({
    noteCount: level.noteCount,
    spanPattern: 'unrestricted',
    range: TARGET_RANGE_BY_SIDE[setup.side],
    label: setup.side,
  });
  return {
    kind: 'rank',
    moduleId: 'pitch',
    levelIdx,
    prompt: ctx.t(level.promptKey ?? 'module.pitch.rank.prompt'),
    howTo: ctx.t(level.howToKey ?? 'module.pitch.rank.howTo'),
    exercise,
    spec,
    noteCount: exercise.pitches.length,
    replayLimit: spec.replayLimit,
    // 同一调里的音名统一一种拼写（不混排 ♯ 与 ♭）
    noteNames: midiNamesFrom(plan.keyRoot, exercise.pitches.map(midiFromPitch)),
    spanSemitones: spanOf(exercise.pitches),
    noteStepMs: SLOT_SECONDS * 1000,
    cue: ctx.t(`module.pitch.cue.${setup.side}.${setup.texture}`),
    play: () => ctx.play(events),
    grade(ranks: RankSequence) {
      const judgment = judge.judge(exercise, { exerciseId: exercise.id, ranks });
      return {
        result: {
          correct: judgment.isCorrect,
          itemResults: [
            {
              key: `rk:acc:${setup.side}:${setup.texture}:${setup.distance}:${level.noteCount}`,
              correct: judgment.isCorrect,
            },
          ],
          confusion: null,
        },
        judgment,
      };
    },
  };
}

export function generateRank(
  level: RankLevel,
  levelIdx: number,
  ctx: GenerateContext,
): RankQuestion {
  questionCounter += 1;
  if (level.accompaniment !== undefined) {
    return generateAccompaniedRank(level, level.accompaniment, levelIdx, ctx);
  }
  // 规格是 core 的概念：音数 + 难度档 → 音域 + 跨度规则。这里只是把关卡的两项传进去。
  const spec = createDrillSpecForTier(level.tier, level.noteCount);
  const exercise = generator.generate(spec, `rank-${level.id}-${questionCounter}`);

  // 音名与跨度在出题时算好并闭包住：重听放的一定是同一道题（音高序列不改）。
  const noteNames = exercise.pitches.map((pitch) => midiName(midiFromPitch(pitch)));

  return {
    kind: 'rank',
    moduleId: 'pitch',
    levelIdx,
    prompt: ctx.t(level.promptKey ?? 'module.pitch.rank.prompt'),
    howTo: ctx.t(level.howToKey ?? 'module.pitch.rank.howTo'),
    exercise,
    spec,
    noteCount: exercise.pitches.length,
    replayLimit: spec.replayLimit,
    noteNames,
    spanSemitones: spanOf(exercise.pitches),
    noteStepMs: SLOT_SECONDS * 1000,
    cue: null,
    // 播放走 core 的 AudioPlayer 端口：音高序列来自 core，时序也来自 core 的领域配置。
    play: () => ctx.playPitches(exercise.pitches),
    grade(ranks: RankSequence) {
      const judgment = judge.judge(exercise, { exerciseId: exercise.id, ranks });
      return {
        result: {
          correct: judgment.isCorrect,
          // 技能项按「难度档 + 音数」记：这正是这一关练的东西。
          itemResults: [
            { key: `rk:${level.tier}:${level.noteCount}`, correct: judgment.isCorrect },
          ],
          confusion: null,
        },
        judgment,
      };
    },
  };
}
