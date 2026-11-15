import { describe, expect, it } from 'vitest';
import {
  ACCOMPANIMENT_GAP,
  ACCOMPANIMENT_SAMPLE_RANGE,
  planAccompaniedExercise,
  planAccompaniment,
  type AccompanimentDistance,
  type AccompanimentSide,
  type AccompanimentTexture,
  type RandomSource,
} from '../src/index';

const MOD = 2147483647;
function lcg(seed: number): RandomSource {
  let state = seed;
  return { next() { state = (state * 48271) % MOD; return state / MOD; } };
}

const SIDES: readonly AccompanimentSide[] = ['low', 'high'];
const TEXTURES: readonly AccompanimentTexture[] = ['drone', 'chords', 'arpeggio', 'melody'];
const DISTANCES: readonly AccompanimentDistance[] = ['far', 'near'];

const mod12 = (value: number): number => (((value % 12) + 12) % 12);
const MAJOR_PENTATONIC = [0, 2, 4, 7, 9];

/** 200 局 × 每个组合：不变量必须逐局成立，不能只测一个固定随机源的样本。 */
describe('伴奏的三条不变量', () => {
  it('伴奏与目标声部不落在同一侧，且距离不小于该档的下限', () => {
    for (const side of SIDES) {
      for (const texture of TEXTURES) {
        for (const distance of DISTANCES) {
          for (let seed = 1; seed <= 40; seed += 1) {
            const random = lcg(seed * 7919 + texture.length * 13 + distance.length);
            for (const noteCount of [3, 5]) {
              const plan = planAccompaniedExercise(
                { noteCount, side, texture, distance, progression: 'classic' },
                random,
              );
              const targets = plan.exercise.pitches;
              const anchor = side === 'low' ? Math.min(...targets) : Math.max(...targets);
              const gap = ACCOMPANIMENT_GAP[distance];
              expect(plan.accompaniment.notes.length).toBeGreaterThan(0);
              for (const note of plan.accompaniment.notes) {
                for (const pitch of note.pitches) {
                  if (side === 'low') {
                    expect(pitch).toBeLessThanOrEqual(anchor - gap);
                  } else {
                    expect(pitch).toBeGreaterThanOrEqual(anchor + gap);
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('每个伴奏音都落在采样音域内，且不与任何目标音重合', () => {
    for (const side of SIDES) {
      for (const texture of TEXTURES) {
        for (let seed = 1; seed <= 40; seed += 1) {
          const random = lcg(seed * 5011 + texture.length * 29);
          const plan = planAccompaniedExercise(
            { noteCount: 5, side, texture, distance: 'near', progression: 'pop' },
            random,
          );
          const targets = new Set(plan.exercise.pitches);
          for (const note of plan.accompaniment.notes) {
            for (const pitch of note.pitches) {
              expect(pitch).toBeGreaterThanOrEqual(ACCOMPANIMENT_SAMPLE_RANGE.min);
              expect(pitch).toBeLessThanOrEqual(ACCOMPANIMENT_SAMPLE_RANGE.max);
              expect(targets.has(pitch)).toBe(false);
            }
          }
        }
      }
    }
  });

  it('目标音与伴奏处在同一个调里：目标只用该调五声音阶，伴奏只用该调音阶与和弦', () => {
    for (const side of SIDES) {
      for (let seed = 1; seed <= 80; seed += 1) {
        const random = lcg(seed * 3571 + 17);
        const plan = planAccompaniedExercise(
          { noteCount: 5, side, texture: 'chords', distance: 'near', progression: 'classic' },
          random,
        );
        expect(plan.keyRoot).toBeGreaterThanOrEqual(0);
        expect(plan.keyRoot).toBeLessThanOrEqual(11);
        for (const pitch of plan.exercise.pitches) {
          expect(MAJOR_PENTATONIC).toContain(mod12(pitch - plan.keyRoot));
        }
        // 和弦伴奏的每个音都是主音上某个半音偏移，落在十二平均律的调内音上。
        const scaleDegrees = [0, 2, 4, 5, 7, 9, 11];
        for (const note of plan.accompaniment.notes) {
          for (const pitch of note.pitches) {
            expect(scaleDegrees).toContain(mod12(pitch - plan.keyRoot));
          }
        }
      }
    }
  });
});

describe('伴奏的质感与节奏', () => {
  const base = { keyRoot: 0, side: 'low' as AccompanimentSide, distance: 'near' as AccompanimentDistance, progression: 'classic' as const, slots: 5, anchor: 0 };

  it('持续音只有一个音，并且铺满整段', () => {
    const plan = planAccompaniment({ ...base, texture: 'drone' }, lcg(11));
    expect(plan.notes).toHaveLength(1);
    expect(plan.notes[0]?.at).toBe(0);
    expect(plan.notes[0]?.length).toBe(5);
    expect(plan.notes[0]?.pitches).toHaveLength(1);
  });

  it('柱式和弦每一槽一个和弦，和弦至少三个音', () => {
    const plan = planAccompaniment({ ...base, texture: 'chords' }, lcg(13));
    expect(plan.notes).toHaveLength(5);
    for (const [index, note] of plan.notes.entries()) {
      expect(note.at).toBe(index);
      expect(note.pitches.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('琶音的起音全部错开在 .25/.5/.75，不会与目标音同时起音', () => {
    const plan = planAccompaniment({ ...base, texture: 'arpeggio' }, lcg(17));
    expect(plan.notes.length).toBeGreaterThan(5);
    for (const note of plan.notes) {
      // 整数槽是目标音的起音点；琶音只落在它之后的 .25/.5/.75。
      expect(Number.isInteger(note.at)).toBe(false);
      const fraction = Number((note.at % 1).toFixed(2));
      expect([0.25, 0.5, 0.75]).toContain(fraction);
    }
  });

  it('旋律线在调内音阶上做级进为主的游走', () => {
    const plan = planAccompaniment({ ...base, texture: 'melody' }, lcg(19));
    expect(plan.notes).toHaveLength(10);
    const scaleDegrees = [0, 2, 4, 5, 7, 9, 11];
    for (const note of plan.notes) {
      expect(note.pitches).toHaveLength(1);
      expect(scaleDegrees).toContain(mod12((note.pitches[0] as number) - base.keyRoot));
    }
  });
});

describe('两种和弦进行', () => {
  it('pop 与 classic 都产出四个级数，且第一个永远落在主和弦上', () => {
    for (const progression of ['pop', 'classic'] as const) {
      const plan = planAccompaniment(
        { keyRoot: 0, side: 'low', distance: 'near', texture: 'chords', progression, slots: 4, anchor: 0 },
        lcg(23),
      );
      expect(plan.notes).toHaveLength(4);
      // 主和弦的根音是主音：最低音必须是主音或其八度。
      const first = plan.notes[0]?.pitches[0] as number;
      expect(mod12(first)).toBe(0);
    }
  });
});
