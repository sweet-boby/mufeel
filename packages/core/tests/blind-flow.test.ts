import { describe, expect, it } from 'vitest';
import {
  advanceBlindStream,
  createBlindStreamState,
  releaseBlindStreamNote,
  summarizeBlindStream,
  undoBlindStream,
} from '../src/index';

function melody(...midis: number[]) {
  return midis.map((midi) => ({
    notes: [{ midi, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const }],
  }));
}

function play(steps: ReturnType<typeof melody>, midis: number[], mode: 'flow' | 'gate' = 'flow') {
  return midis.reduce(
    (state, midi, i) => advanceBlindStream(state, midi, i * 400, 70 + i),
    createBlindStreamState(steps, mode),
  );
}

describe('L3 连续弹完：单旋律错位恢复', () => {
  const steps = melody(60, 62, 64, 65);

  it('多弹一个音，不提前结束，保留错音和后续落键', () => {
    const state = play(steps, [60, 61, 62, 64]);
    expect(state.completed).toBe(false);
    expect(state.onsetMsByStep).toEqual([0, 800, 1200, null]);
    expect(releaseBlindStreamNote(state, 62, 1300).heldMsByStep[1]).toBe(500);
    const end = advanceBlindStream(state, 65);
    expect(end.completed).toBe(true);
    expect(end.playedByStep).toEqual([[60], [61, 62], [64], [65]]);
    const result = summarizeBlindStream(end);
    expect(result).toMatchObject({ isCorrect: false, totalMistakes: 1, cleanSteps: 3 });
    expect(result.stepResults[1]?.wrongMidis).toEqual([61]);
  });

  it('漏掉一个音，末音后完成且只记一次错', () => {
    const end = play(steps, [60, 64, 65]);
    expect(end.completed).toBe(true);
    expect(end.playedByStep).toEqual([[60], [], [64], [65]]);
    expect(end.onsetMsByStep).toEqual([0, null, 400, 800]);
    expect(end.velocitiesByStep[2]).toEqual([{ midi: 64, hand: 'R', velocity: 71 }]);
    expect(summarizeBlindStream(end)).toMatchObject({ totalMistakes: 1, cleanSteps: 3 });
    expect(advanceBlindStream(end, 66).lastOutcome).toBe('ignored');
  });

  it('单次替换、句尾仅一音证据和双向歧义均按原步数推进', () => {
    expect(play(steps, [60, 64, 64, 65]).completed).toBe(true);
    expect(play(steps, [60, 62, 65]).cursor).toBe(3);
    expect(play(steps, [60, 62, 63, 64]).completed).toBe(true);
    expect(play(melody(60, 62, 60, 62), [61, 60, 62]).cursor).toBe(3);
  });

  it('恢复后可撤销最后一步再继续', () => {
    const state = undoBlindStream(play(steps, [60, 61, 62, 64]));
    expect(state.cursor).toBe(2);
    const end = advanceBlindStream(advanceBlindStream(state, 64), 65);
    expect(summarizeBlindStream(end).totalMistakes).toBe(1);
  });

  it('gate 仍卡位；整段含和弦时，连单音部分也不重排', () => {
    const gate = play(steps, [60, 64, 65], 'gate');
    expect(gate.cursor).toBe(1);
    expect(gate.totalMistakes).toBe(2);
    const chord = { notes: melody(67, 71).flatMap((s) => s.notes) };
    const mixed = play([...steps, chord], [60, 64, 65]);
    expect(mixed.cursor).toBe(3);
    const partial = advanceBlindStream(advanceBlindStream(mixed, 65), 71);
    expect(partial.lastOutcome).toBe('partial');
    expect(advanceBlindStream(partial, 67).completed).toBe(true);
  });
});
