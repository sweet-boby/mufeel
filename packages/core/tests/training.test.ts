import { describe, expect, it } from 'vitest';
import { planContourStream, singingPattern, type RandomSource } from '../src/index';

const MOD = 2147483647;
function lcg(seed: number): RandomSource {
  let state = seed;
  return { next() { state = (state * 48271) % MOD; return state / MOD; } };
}

const direction = (pitches: readonly number[]): number[] =>
  pitches.slice(1).map((value, index) => Math.sign(value - (pitches[index] as number)));

describe('模唱材料的纯规则', () => {
  it('随机游走从 0 起步、始终在 ±12 内、允许重复音', () => {
    let sawRepeat = false;
    for (let round = 0; round < 200; round += 1) {
      const stream = planContourStream(lcg(round + 1), 10);
      expect(stream).toHaveLength(10);
      expect(stream[0]).toBe(0);
      expect(stream.every((p) => p >= -12 && p <= 12)).toBe(true);
      if (direction(stream).includes(0)) sawRepeat = true;
    }
    expect(sawRepeat).toBe(true);
  });

  it('移调不改变走向，首音就是起始音', () => {
    for (let round = 0; round < 200; round += 1) {
      const stream = planContourStream(lcg(round + 7), 8);
      for (let root = -12; root < 0; root += 1) {
        const transposed = singingPattern(root, stream);
        expect(transposed[0]).toBe(root);
        expect(direction(transposed)).toEqual(direction(stream));
      }
    }
  });

  it('singingPattern 只做 root + offsets', () => {
    expect(singingPattern(0, [0, 2, 4, 7])).toEqual([0, 2, 4, 7]);
    expect(singingPattern(-12, [0, 7, 12])).toEqual([-12, -5, 0]);
  });

  it('拒绝非法音数', () => {
    expect(() => planContourStream(lcg(1), 0)).toThrow();
    expect(() => planContourStream(lcg(1), 1.5)).toThrow();
  });
});
