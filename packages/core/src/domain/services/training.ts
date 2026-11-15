/**
 * 模唱材料的纯规则：一串相对走向，以及把它移到某个起始音上。
 *
 * 带干扰的排序题不在这里——那一块是 `accompaniment.ts`（伴奏规划）。
 */
import type { RandomSource } from '../ports/random-source';
import type { Semitones } from '../value-objects/pitch';

/**
 * 生成一串从 0 起步的相对走向，用于「记忆几个音再唱出来」。
 * 每一步在 −2…+2 个半音里取，允许重复音，整体夹在 ±12 以内。
 */
export function planContourStream(random: RandomSource, count: number): Semitones[] {
  if (!Number.isInteger(count) || count < 1) throw new Error('count must be positive');
  const result: number[] = [0];
  for (let i = 1; i < count; i += 1) {
    const previous = result[i - 1] as number;
    const step = Math.floor(random.next() * 5) - 2;
    result.push(Math.max(-12, Math.min(12, previous + step)));
  }
  return result;
}

/** 把相对走向落到某个起始音上：root + 各偏移。 */
export function singingPattern(root: Semitones, offsets: readonly number[]): Semitones[] {
  return offsets.map((offset) => root + offset);
}
