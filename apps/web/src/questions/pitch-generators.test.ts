import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  correctRanks,
  createDrillSpecForTier,
  createRankOrderJudge,
  intervalSemitones,
  scaleSemitones,
  spanOf,
  type Exercise,
  type RankSequence,
} from '@yuegan/core';
import { moduleById } from '../course/curriculum';
import { midiName } from '../i18n/domain-labels';
import type { PlaybackEvent } from './playback';
import { generateRank } from './rank';
import { generateSing, resetSingKeys } from './sing';
import { generateTestRound } from './test-round';
import type { GenerateContext } from './types';

const levels = moduleById('pitch')!.levels;
const rankLevels = levels.filter((level) => level.kind === 'rank');
const testLevels = levels.filter((level) => level.kind === 'test');
const singLevels = levels.filter((level) => level.kind === 'sing');
const coreJudge = createRankOrderJudge();

/** No browser audio: capture exactly what the generator sends to its playback ports. */
function context() {
  const play = vi.fn<GenerateContext['play']>().mockResolvedValue(undefined);
  const playPitches = vi.fn<GenerateContext['playPitches']>().mockResolvedValue(undefined);
  const ctx: GenerateContext = {
    t: (key) => key,
    weight: () => 1,
    play,
    playPitches,
    settings: { chordStyle: 'block', degreeLabels: 'number', melodyTempo: 0.5 },
  };
  return { ctx, play, playPitches };
}

function wrongRanks(exercise: Exercise): RankSequence {
  // Swap two distinct ranks: still a complete assignment, but objectively wrong.
  const ranks = [...correctRanks(exercise)];
  [ranks[0], ranks[1]] = [ranks[1]!, ranks[0]!];
  return ranks;
}

function expectTargets(events: readonly PlaybackEvent[], exercise: Exercise) {
  expect(events).toEqual(exercise.pitches.map((pitch, index) => ({
    midi: pitch + 60,
    at: index * 1.6,
    dur: 1.2,
    vel: 0.85,
  })));
}

function expectLegalEvents(events: readonly PlaybackEvent[]) {
  let previous = -Infinity;
  for (const event of events) {
    expect(Number.isFinite(event.at)).toBe(true);
    expect(event.at).toBeGreaterThanOrEqual(previous);
    expect(event.at).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(event.dur)).toBe(true);
    expect(event.dur).toBeGreaterThan(0);
    expect(event.midi === undefined).not.toBe(event.midis === undefined);
    const midis = event.midis ?? [event.midi!];
    expect(midis.length).toBeGreaterThan(0);
    for (const midi of midis) {
      expect(Number.isInteger(midi)).toBe(true);
      expect(midi).toBeGreaterThanOrEqual(0);
      expect(midi).toBeLessThanOrEqual(127);
    }
    if (event.vel !== undefined) {
      expect(event.vel).toBeGreaterThan(0);
      expect(event.vel).toBeLessThanOrEqual(1);
    }
    previous = event.at;
  }
}

beforeEach(() => {
  // Reproducible property runs, without replacing any domain generator or judge.
  let seed = 0x12345678;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  });
  resetSingKeys();
});

afterEach(() => {
  resetSingKeys();
  vi.restoreAllMocks();
});

describe('generateRank: existing fields and accompanied playback', () => {
  it.each(rankLevels)('$id retains the rank protocol and core judgment for 200 questions', async (level) => {
    const { ctx, play, playPitches } = context();
    const levelIdx = levels.indexOf(level);
    for (let round = 0; round < 200; round += 1) {
      const question = generateRank(level, levelIdx, ctx);
      expect(question).toMatchObject({ kind: 'rank', moduleId: 'pitch', levelIdx,
        noteCount: level.noteCount, replayLimit: question.spec.replayLimit, noteStepMs: 1600,
        prompt: level.promptKey, howTo: level.howToKey });
      expect(question.exercise.pitches).toHaveLength(level.noteCount);
      expect(new Set(question.exercise.pitches).size).toBe(level.noteCount);
      expect(question.noteNames).toHaveLength(level.noteCount);
      expect(question.noteNames.every((name) => /^[A-G][♯♭]?-?\d+$/.test(name))).toBe(true);
      expect(question.spanSemitones).toBe(spanOf(question.exercise.pitches));
      for (const ranks of [correctRanks(question.exercise), wrongRanks(question.exercise)]) {
        const expected = coreJudge.judge(question.exercise, { exerciseId: question.exercise.id, ranks });
        const graded = question.grade(ranks);
        expect(graded.judgment).toEqual(expected);
        expect(graded.result).toEqual({ correct: expected.isCorrect, confusion: null,
          itemResults: [{ key: level.accompaniment === undefined
            ? 'rk:' + level.tier + ':' + level.noteCount
            : 'rk:acc:' + level.accompaniment.side + ':' + level.accompaniment.texture + ':' + level.accompaniment.distance + ':' + level.noteCount, correct: expected.isCorrect }] });
      }
      await question.play();
      if (level.accompaniment === undefined) {
        expect(question.spec).toEqual(createDrillSpecForTier(level.tier, level.noteCount));
        expect(question.cue).toBeNull();
        expect(question.noteNames).toEqual(question.exercise.pitches.map((pitch) => midiName(pitch + 60)));
        expect(play).not.toHaveBeenCalled();
        expect(playPitches).toHaveBeenLastCalledWith(question.exercise.pitches);
      } else {
        expect(playPitches).not.toHaveBeenCalled();
        const events = play.mock.calls.at(-1)![0];
        expectLegalEvents(events);
        expectTargets(events.filter((event) => event.vel === 0.85), question.exercise);
        const accompaniment = events.filter((event) => event.vel !== 0.85);
        expect(accompaniment.length).toBeGreaterThan(0);
        const velocities = { drone: 0.3, chords: 0.2, arpeggio: 0.27, melody: 0.3 };
        expect(accompaniment.every((event) => event.vel === velocities[level.accompaniment!.texture])).toBe(true);
        expect(question.cue).toBe('module.pitch.cue.' + level.accompaniment.side + '.' + level.accompaniment.texture);
        const first = events;
        await question.play();
        expect(play.mock.calls.at(-1)![0]).toEqual(first);
      }
      play.mockClear();
      playPitches.mockClear();
    }
  });
});

describe('generateTestRound: deferred feedback and whole-round grading', () => {
  it.each(testLevels)('$id provides six groups, target-only replay and a 5/6 threshold', async (level) => {
    const { ctx, play, playPitches } = context();
    for (let round = 0; round < 200; round += 1) {
      const question = generateTestRound(level, levels.indexOf(level), ctx);
      expect(question.groups).toHaveLength(6);
      expect(question).toMatchObject({ kind: 'test', moduleId: 'pitch', noteCount: level.noteCount,
        levelIdx: levels.indexOf(level), passNeed: 5, playLimit: 2, noteStepMs: 1600 });
      expect(question).not.toHaveProperty('grade');
      for (const [index, group] of question.groups.entries()) {
        // Only the round has a grading entry point; a group cannot emit interim feedback.
        expect(Object.keys(group).filter((key) => typeof group[key as keyof typeof group] === 'function').sort())
          .toEqual(['play', 'playTargetsOnly']);
        expect(group).not.toHaveProperty('judgment');
        expect(group.exercise.pitches).toHaveLength(level.noteCount);
        await group.play();
        const events = play.mock.calls.at(-1)![0];
        expectLegalEvents(events);
        expectTargets(events.filter((event) => event.vel === 0.85), group.exercise);
        await group.playTargetsOnly();
        expectTargets(play.mock.calls.at(-1)![0], group.exercise);
        const side = level.interference === 'mixed' ? (index % 2 === 0 ? 'low' : 'high') : level.interference;
        expect(group.cue).toBe(side === 'none' ? null : 'module.pitch.cue.' + side + '.' + level.texture);
        if (side === 'none') expect(events).toEqual(play.mock.calls.at(-1)![0]);
        else expect(events.length).toBeGreaterThan(level.noteCount);
      }
      for (const correctCount of [6, 5, 4, 0]) {
        const answers = question.groups.map((group, index) => index < correctCount
          ? correctRanks(group.exercise) : wrongRanks(group.exercise));
        const grade = question.gradeRound(answers);
        expect(grade.correctGroups).toBe(correctCount);
        expect(grade.judgments).toEqual(question.groups.map((group, index) => coreJudge.judge(group.exercise,
          { exerciseId: group.exercise.id, ranks: answers[index]! })));
        expect(grade.result).toEqual({ correct: correctCount >= 5, confusion: null,
          itemResults: question.groups.map((_, index) => ({
            key: 'rk:test:' + level.interference + ':' + level.noteCount, correct: index < correctCount,
          })) });
      }
      await question.play();
      await question.groups[0]!.play();
      expect(play.mock.calls.at(-2)![0]).toEqual(play.mock.calls.at(-1)![0]);
      expect(playPitches).not.toHaveBeenCalled();
      play.mockClear();
    }
  });
});

describe('generateSing: transposition, legal materials and self-assessment', () => {
  it('draws all twelve keys without replacement for 200 consecutive bags and resets partial bags', () => {
    const { ctx } = context();
    const level = singLevels[0]!;
    resetSingKeys();
    for (let round = 0; round < 200; round += 1) {
      const roots: string[] = [];
      for (let index = 1; index <= 12; index += 1) {
        const question = generateSing(level, levels.indexOf(level), ctx);
        expect(question.keyIndex).toBe(index);
        roots.push(question.rootName);
      }
      expect(new Set(roots).size).toBe(12);
      expect([...roots].sort()).toEqual(Array.from({ length: 12 }, (_, index) => midiName(52 + index)).sort());
    }
    generateSing(level, 0, ctx);
    generateSing(level, 0, ctx);
    resetSingKeys();
    expect(generateSing(level, 0, ctx).keyIndex).toBe(1);
  });

  it.each(singLevels)('$id generates legal material and replay for 200 questions', async (level) => {
    const { ctx, play, playPitches } = context();
    for (let round = 0; round < 200; round += 1) {
      const question = generateSing(level, levels.indexOf(level), ctx);
      expect(question).toMatchObject({ kind: 'sing', moduleId: 'pitch', levelIdx: levels.indexOf(level) });
      await question.play();
      const events = play.mock.calls.at(-1)![0];
      expectLegalEvents(events);
      const midis = events.map((event) => event.midi!);
      expect(events).toHaveLength(level.noteCount);
      expect(question.noteNames).toHaveLength(level.noteCount);
      expect(question.rootName).toBe(midiName(Math.min(...midis)));
      expect(Math.min(...midis)).toBeGreaterThanOrEqual(52);
      expect(Math.min(...midis)).toBeLessThanOrEqual(63);
      const tempo = level.material === 'scale' ? 0.5 : 0.9;
      events.forEach((event, index) => {
        expect(event.at).toBeCloseTo(index * tempo);
        expect(event.dur).toBeCloseTo(tempo * 0.92);
      });
      if (level.material === 'memory') {
        expect(question.materialLabel).toBeNull();
        expect(Math.max(...midis) - Math.min(...midis)).toBeLessThanOrEqual(24);
        midis.slice(1).forEach((midi, index) => expect(Math.abs(midi - midis[index]!)).toBeLessThanOrEqual(2));
      } else if (level.material === 'interval') {
        expect(level.ids.map(intervalSemitones)).toContain(midis[1]! - midis[0]!);
        expect(question.materialLabel).not.toBeNull();
      } else {
        const offsets = midis.map((midi) => midi - midis[0]!);
        expect(level.ids.map((id) => [...scaleSemitones(id)])).toContainEqual(offsets);
        expect(question.materialLabel).not.toBeNull();
      }
      for (const gotIt of [true, false]) {
        expect(question.grade(gotIt)).toEqual({ correct: gotIt, confusion: null,
          itemResults: [{ key: 'sg:' + level.id, correct: gotIt }] });
      }
      await question.play();
      expect(play.mock.calls.at(-1)![0]).toEqual(events);
      expect(playPitches).not.toHaveBeenCalled();
      play.mockClear();
    }
  });
});
