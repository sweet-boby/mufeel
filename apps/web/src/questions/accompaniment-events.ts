/**
 * 带伴奏的听感题的播放翻译：core 给出「第几槽放哪些音」，这里只换算成秒与力度。
 *
 * 不做任何音乐判断——哪些音、几个音、离目标多远都是 core 的 `planAccompaniedExercise` 定好的。
 * 这里唯一的「决定」是音量：伴奏必须比目标轻，否则目标听不清（视频 006/007 的前提）。
 */

import type { AccompaniedExercisePlan, AccompanimentTexture } from '@yuegan/core';
import type { PlaybackEvent } from './playback';

/** 一个目标音的起音间隔（秒）：与 core 的 DEFAULT_PLAYBACK 一致（1.2 秒音长 + 0.4 秒间隔）。 */
export const SLOT_SECONDS = 1.6;
export const TARGET_SECONDS = 1.2;
export const TARGET_VELOCITY = 0.85;

/** 各质感的伴奏力度：单音可以稍响，和弦每个音要更轻，免得叠起来盖过目标音。 */
const ACCOMPANIMENT_VELOCITY: Record<AccompanimentTexture, number> = {
  drone: 0.3,
  chords: 0.2,
  arpeggio: 0.27,
  melody: 0.3,
};

/** 只含目标音的事件（校对重放用，时序与整段播放里完全一致）。 */
export function targetEventsOf(pitches: readonly number[]): PlaybackEvent[] {
  return pitches.map((pitch, index) => ({
    midi: pitch + 60,
    at: index * SLOT_SECONDS,
    dur: TARGET_SECONDS,
    vel: TARGET_VELOCITY,
  }));
}

/** 目标音 + 伴奏的整段事件。 */
export function accompaniedEvents(
  plan: AccompaniedExercisePlan,
  texture: AccompanimentTexture,
): { events: PlaybackEvent[]; targetEvents: PlaybackEvent[] } {
  const targetEvents = targetEventsOf(plan.exercise.pitches);
  const vel = ACCOMPANIMENT_VELOCITY[texture];
  const accompaniment: PlaybackEvent[] = plan.accompaniment.notes.map((note) =>
    note.pitches.length === 1
      ? { midi: (note.pitches[0] as number) + 60, at: note.at * SLOT_SECONDS, dur: note.length * SLOT_SECONDS, vel }
      : { midis: note.pitches.map((pitch) => pitch + 60), at: note.at * SLOT_SECONDS, dur: note.length * SLOT_SECONDS, vel },
  );
  return {
    targetEvents,
    events: [...targetEvents, ...accompaniment].sort((a, b) => a.at - b.at),
  };
}
