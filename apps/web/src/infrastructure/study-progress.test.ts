import { describe, expect, it } from 'vitest';
import { recordTake } from './study-progress';
import { studyPatterns } from '@yuegan/core';
import { zh } from '../i18n/zh';
import { en } from '../i18n/en';

describe('study reviews', () => {
  it('uses the latest weakness without erasing the best take', () => {
    const day = 86400000;
    const guided = recordTake(undefined, 'none', 0, false, 0);
    expect(guided).toMatchObject({ stars: 2, due: 3 * day, weak: null });
    const blind = recordTake(guided, 'none', 0, true, day);
    expect(blind).toMatchObject({ stars: 3, due: 8 * day });
    expect(recordTake(blind, 'missing', 2, false, 2 * day)).toEqual({
      stars: 3, due: 3 * day, weak: 2, attempts: 3,
    });
  });
  it('separates correct notes from a stable performance', () => {
    expect(recordTake(undefined, 'sync', 1, true, 0).stars).toBe(1);
    expect(recordTake(undefined, 'extra', 0, true, 0).stars).toBe(0);
  });
  it('has bilingual technique prompts for every lesson', () => {
    for (const dict of [zh,en]) for (const p of studyPatterns) {
      expect(dict['studio.' + p.id]).toBeTruthy();
      expect(dict['studio.tip.' + p.id]).toBeTruthy();
    }
  });
});
