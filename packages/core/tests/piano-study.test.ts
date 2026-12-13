import { describe, expect, it } from 'vitest';
import {
  analyzeStudy,
  studyCursor,
  studyKeyMidi,
  studyMidis,
  studyPatterns,
  studyStage,
  type StudyHit,
  type StudyStep,
} from '../src/index';

function play(steps: readonly StudyStep[], beat = 400): StudyHit[] {
  return steps.flatMap((step, i) => studyMidis(step).reverse().map((midi, j) => ({
    midi, ms: 1000 + i * beat + j * 20,
  })));
}

const right = studyPatterns[0]!.steps;
const together = studyPatterns[4]!.steps;
const accompaniment = studyPatterns[5]!.steps;

describe('固定五指位', () => {
  it('按低到高映射，两手拇指在内侧，非法指号不能越界到另一只手', () => {
    expect(Array.from({ length: 10 }, (_, i) => studyKeyMidi(i)))
      .toEqual([48, 50, 52, 53, 55, 60, 62, 64, 65, 67]);
    expect(studyMidis({ left: 1, right: 1 })).toEqual([55, 60]);
    expect(studyMidis({ left: 5, right: 5 })).toEqual([48, 67]);
    expect(() => studyMidis({ right: 0 })).toThrow(RangeError);
    expect(() => studyKeyMidi(10)).toThrow(RangeError);
  });

  it('六个乐句由单手渐进到交替、齐奏与稀疏伴奏，手型舞台与判分使用相同音符', () => {
    expect(studyPatterns.map((p) => p.id))
      .toEqual(['right', 'left', 'skips', 'alternate', 'together', 'accompaniment']);
    expect(studyPatterns.map((p) => studyStage(p.steps).handsMode))
      .toEqual(['rh', 'lh', 'rh', 'both', 'both', 'both']);
    for (const { steps } of studyPatterns) {
      const stage = studyStage(steps);
      expect(stage.steps.map((s) => s.notes.map((n) => n.midi))).toEqual(steps.map(studyMidis));
      for (const step of stage.steps) {
        expect(step.durBeats).toBe(1);
        expect(step.notes.length).toBeGreaterThan(0);
        for (const note of step.notes) {
          const anchor = stage.anchors.find((a) => a.hand === note.hand)!;
          expect(note.midi).toBeGreaterThanOrEqual(anchor.lowMidi);
          expect(note.midi).toBeLessThanOrEqual(anchor.highMidi);
          expect(stage.keyRange[0]).toBeLessThan(anchor.lowMidi);
          expect(stage.keyRange[1]).toBeGreaterThan(anchor.highMidi);
        }
      }
    }
  });

  it('实时游标允许错音占位，只展示当前步已命中的音，末尾不越界', () => {
    const hits = play(accompaniment);
    expect(studyCursor(accompaniment, hits.slice(0, 1))).toEqual({ index: 0, matched: [64] });
    const miss = { midi: 61, ms: 0 };
    expect(studyCursor(accompaniment, [miss])).toEqual({ index: 0, matched: [] });
    expect(studyCursor(accompaniment, [miss, miss, miss])).toEqual({ index: 2, matched: [] });
    expect(studyCursor(accompaniment, [...hits, miss])).toEqual({ index: accompaniment.length, matched: [] });
  });
});

describe('整句对齐与复练定位', () => {
  it.each(studyPatterns)('$id：逐音插入、删除、替换均不带偏后续步骤', ({ steps }) => {
    const hits = play(steps);
    const total = hits.length;
    expect(analyzeStudy(steps, hits)).toMatchObject({
      correct: total, total, steadyPct: 100, issue: 'none', statuses: steps.map(() => 'ok'),
    });
    for (const [i, hit] of hits.entries()) {
      const index = Math.floor((hit.ms - 1000) / 400);
      const stray = { midi: 61, ms: hit.ms - 1 };
      for (const issue of ['extra', 'missing', 'wrong'] as const) {
        const edited = [...hits];
        edited.splice(i, issue === 'extra' ? 0 : 1, ...issue === 'missing' ? [] : [stray]);
        expect(analyzeStudy(steps, edited)).toMatchObject({
          issue, index, total, [issue]: 1, correct: issue === 'extra' ? total : total - 1,
          statuses: steps.map((_, j) => j === index ? issue : 'ok'),
          start: Math.max(index - 1, 0), end: Math.min(steps.length, index + 2),
        });
      }
    }
  });

  it('实弹总数相同也能同时检出漏弹和多弹，保留中间命中', () => {
    const hits = play(right);
    hits.splice(1, 1);
    hits.push({ midi: 59, ms: 5000 });
    expect(analyzeStudy(right, hits)).toMatchObject({
      issue: 'missing', index: 1, missing: 1, extra: 1, wrong: 0, correct: right.length - 1,
    });
  });

  it('空录音按音数算漏弹，无可用样本时不虚构节奏与同步数据', () => {
    expect(analyzeStudy(together, [])).toMatchObject({
      missing: together.length * 2, correct: 0, steadyPct: null, syncMs: null, index: 0,
    });
    expect(analyzeStudy([], play(right))).toMatchObject({ total: 0, extra: right.length, statuses: [], end: 0 });
  });
});

describe('演奏表现', () => {
  it('快慢均可，偏离中位间隔超过 25% 才标出最不稳定的步', () => {
    for (const beat of [200, 1200]) {
      const shifted = (delay: number) => play(right, beat).map((hit, i) => ({
        ...hit, ms: hit.ms + (i >= 4 ? delay : 0),
      }));
      expect(analyzeStudy(right, shifted(beat / 4))).toMatchObject({ issue: 'none', steadyPct: 100 });
      expect(analyzeStudy(right, shifted(beat / 4 + 1))).toMatchObject({ issue: 'timing', index: 4, steadyPct: 88 });
    }
  });

  it('齐奏允许任一手先弹，取最大起音差，超过 80ms 优先于节奏问题', () => {
    const hits = play(together);
    hits[5] = { midi: 52, ms: 1720 };
    expect(analyzeStudy(together, hits)).toMatchObject({ issue: 'none', syncMs: 80 });
    hits[5] = { midi: 52, ms: 1550 };
    expect(analyzeStudy(together, hits)).toMatchObject({ issue: 'sync', index: 2, syncMs: 250 });
  });

  it('只在稀疏伴奏有力度数据且左手强出 20% 以上时提示', () => {
    const voiced = (steps: readonly StudyStep[], bass: number) => play(steps).map((hit) => ({
      ...hit, velocity: hit.midi < 60 ? bass : 50,
    }));
    expect(analyzeStudy(accompaniment, voiced(accompaniment, 60)).issue).toBe('none');
    expect(analyzeStudy(accompaniment, voiced(accompaniment, 61)).issue).toBe('balance');
    expect(analyzeStudy(together, voiced(together, 90)).issue).toBe('none');
  });
});
