import { describe, expect, it } from 'vitest';
import type { BlindStep } from '@yuegan/core';
import {
  buildBlindRhythmTimeline,
  formatQuarterBeatDuration,
  formatRestBeatsValue,
} from './BlindRhythmRibbon';

describe('BlindRhythmRibbon helpers', () => {
  it('formats quarter-beat durations cleanly into i18n key specs', () => {
    const q = 0.5; // 120 BPM quarter beat
    expect(formatQuarterBeatDuration(0.125, q)).toEqual({ key: 'blindplay.ribbon.beatQuarter' });
    expect(formatQuarterBeatDuration(0.25, q)).toEqual({ key: 'blindplay.ribbon.beatHalf' });
    expect(formatQuarterBeatDuration(0.375, q)).toEqual({ key: 'blindplay.ribbon.beatThreeQuarter' });
    expect(formatQuarterBeatDuration(0.5, q)).toEqual({ key: 'blindplay.ribbon.beatOne' });
    expect(formatQuarterBeatDuration(0.75, q)).toEqual({ key: 'blindplay.ribbon.beatCount', n: '1.5' });
    expect(formatQuarterBeatDuration(1.0, q)).toEqual({ key: 'blindplay.ribbon.beatCount', n: '2' });
  });

  it('reports rest labels only for clear gaps >= 0.75 quarter beats', () => {
    expect(formatRestBeatsValue(0.1, 0.5)).toBeNull();
    expect(formatRestBeatsValue(0.3, 0.5)).toBeNull();
    expect(formatRestBeatsValue(0.4, 0.5)).toBe('1');
    expect(formatRestBeatsValue(0.75, 0.5)).toBe('1.5');
    expect(formatRestBeatsValue(1.0, 0.5)).toBe('2');
  });

  it('normalizes timeline items, preserves rest gaps, splits hands, and survives empty/mismatched timings', () => {
    const empty = buildBlindRhythmTimeline([], [], 0, 0.25);
    expect(empty.items).toHaveLength(0);
    expect(empty.quarterBeatSec).toBe(0.5);

    const steps: BlindStep[] = [
      {
        notes: [
          { midi: 48, hand: 'L', finger: 5, gesture: 'home' },
          { midi: 64, hand: 'R', finger: 3, gesture: 'home' },
          { midi: 67, hand: 'R', finger: 5, gesture: 'home' },
        ],
        durBeats: 2,
      },
      {
        notes: [{ midi: 72, hand: 'R', finger: 5, gesture: 'home' }],
        durBeats: 4,
      },
    ];
    const timings = [
      { startMs: 10000, durMs: 500 },
      { startMs: 11000, durMs: 1000 }, // 500ms rest gap between step 0 and step 1
    ];

    const data = buildBlindRhythmTimeline(steps, timings, 12, 0.25);
    expect(data.baseOffsetMs).toBe(10000);
    expect(data.items).toHaveLength(2);
    expect(data.items[0]).toMatchObject({
      localIndex: 0,
      globalIndex: 12,
      startSec: 0,
      durSec: 0.5,
      restAfterSec: 0.5,
      hasL: true,
      hasR: true,
      lCount: 1,
      rCount: 2,
      totalNotes: 3,
      topMidi: 67,
    });
    expect(data.items[1]).toMatchObject({
      localIndex: 1,
      globalIndex: 13,
      startSec: 1,
      durSec: 1,
      restAfterSec: 0,
      hasL: false,
      hasR: true,
      lCount: 0,
      rCount: 1,
      totalNotes: 1,
      topMidi: 72,
    });
    expect(data.totalSec).toBe(2);

    // Mismatched timings fallback safely without throwing
    const fallback = buildBlindRhythmTimeline(steps, [], 0, 0.25);
    expect(fallback.items).toHaveLength(2);
    expect(fallback.items[1]!.startSec).toBeCloseTo(0.5, 4);
  });

  it('clamps inflated sustained pedal durations to step IOI while preserving real rest gaps', () => {
    const steps: BlindStep[] = [
      { notes: [{ midi: 66, hand: 'R', finger: 2, gesture: 'black' }], durBeats: 1 },
      { notes: [{ midi: 68, hand: 'R', finger: 3, gesture: 'black' }], durBeats: 2 },
      { notes: [{ midi: 71, hand: 'R', finger: 4, gesture: 'home' }], durBeats: 2 },
    ];
    const timings = [
      { startMs: 0, durMs: 3800 }, // inflated CC64 tail, next onset is 260ms later
      { startMs: 260, durMs: 500 }, // real 500ms note followed by 500ms rest before 1260ms
      { startMs: 1260, durMs: 500 },
    ];

    const data = buildBlindRhythmTimeline(steps, timings, 0, 0.25);
    expect(data.items[0]!.durSec).toBeCloseTo(0.26, 3);
    expect(data.items[0]!.restAfterSec).toBeCloseTo(0, 3);
    expect(data.items[1]!.durSec).toBeCloseTo(0.5, 3);
    expect(data.items[1]!.restAfterSec).toBeCloseTo(0.5, 3);
  });
});
