import { describe, expect, it } from 'vitest';
import type { BlindStep } from '@yuegan/core';
import {
  buildBlindRhythmTimeline,
  computeBarlineTicks,
  computeDemoCameraPosition,
  formatQuarterBeatDuration,
  formatRestBeatsValue,
  isClippedShortRelease,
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

  it('derives independent per-hand IOI caps when lhDurMs/rhDurMs are omitted', () => {
    const steps: BlindStep[] = [
      {
        notes: [
          { midi: 48, hand: 'L', finger: 5, gesture: 'home' },
          { midi: 64, hand: 'R', finger: 3, gesture: 'home' },
        ],
        durBeats: 4,
      },
      {
        notes: [{ midi: 65, hand: 'R', finger: 4, gesture: 'home' }],
        durBeats: 1,
      },
      {
        notes: [{ midi: 67, hand: 'R', finger: 5, gesture: 'home' }],
        durBeats: 1,
      },
      {
        notes: [
          { midi: 50, hand: 'L', finger: 4, gesture: 'home' },
          { midi: 69, hand: 'R', finger: 5, gesture: 'home' },
        ],
        durBeats: 2,
      },
    ];
    const timings = [
      { startMs: 0, durMs: 1200 },
      { startMs: 300, durMs: 300 },
      { startMs: 600, durMs: 300 },
      { startMs: 1200, durMs: 400 },
    ];

    const data = buildBlindRhythmTimeline(steps, timings, 0, 0.25);
    // Step 0 overall durSec is capped by step 1 onset (300ms)
    expect(data.items[0]!.durSec).toBeCloseTo(0.3, 3);
    // LH scans forward past RH-only steps 1 & 2 to step 3 (1200ms)
    expect(data.items[0]!.lhDurSec).toBeCloseTo(1.2, 3);
    // RH caps at step 1 onset (300ms)
    expect(data.items[0]!.rhDurSec).toBeCloseTo(0.3, 3);
    // RH-only steps have lhDurSec === 0
    expect(data.items[1]!.lhDurSec).toBe(0);
    expect(data.items[1]!.rhDurSec).toBeCloseTo(0.3, 3);
    expect(data.items[2]!.rhDurSec).toBeCloseTo(0.3, 3);
    expect(data.items[3]!.lhDurSec).toBeCloseTo(0.4, 3);
    expect(data.items[3]!.rhDurSec).toBeCloseTo(0.4, 3);
  });

  it('honors explicit lhDurMs/rhDurMs while clamping to same-hand next onset and preserving trailing sustain', () => {
    const steps: BlindStep[] = [
      {
        notes: [
          { midi: 48, hand: 'L', finger: 5, gesture: 'home' },
          { midi: 64, hand: 'R', finger: 3, gesture: 'home' },
        ],
        durBeats: 1,
      },
      {
        notes: [{ midi: 67, hand: 'R', finger: 5, gesture: 'home' }],
        durBeats: 1,
      },
      {
        notes: [
          { midi: 55, hand: 'L', finger: 1, gesture: 'home' },
          { midi: 72, hand: 'R', finger: 5, gesture: 'home' },
        ],
        durBeats: 1,
      },
    ];
    const timings = [
      { startMs: 0, durMs: 250, lhDurMs: 1800, rhDurMs: 220 }, // LH clamped to step 2 (1000ms)
      { startMs: 300, durMs: 250, rhDurMs: 900 }, // RH clamped to step 2 (700ms)
      { startMs: 1000, durMs: 300, lhDurMs: 1500, rhDurMs: 400 }, // trailing LH extends totalSec
    ];

    const data = buildBlindRhythmTimeline(steps, timings, 0, 0.25);
    expect(data.items[0]!.lhDurSec).toBeCloseTo(1.0, 3);
    expect(data.items[0]!.rhDurSec).toBeCloseTo(0.22, 3);
    expect(data.items[1]!.lhDurSec).toBe(0);
    expect(data.items[1]!.rhDurSec).toBeCloseTo(0.7, 3);
    expect(data.items[2]!.lhDurSec).toBeCloseTo(1.5, 3);
    expect(data.items[2]!.rhDurSec).toBeCloseTo(0.4, 3);
    expect(data.totalSec).toBeCloseTo(2.5, 3);
  });

  it('aligns barlines and accented downbeats with pickup offsets and meter', () => {
    // 4/4 with 1-beat (500ms) pickup: barline 1 lands at 0.5s, barline 2 at 2.5s
    const pickupTicks = computeBarlineTicks(-0.5, 3.0, 0.5, 4, 500);
    const downbeats = pickupTicks.filter((tick) => tick.isDownbeat).map((tick) => tick.timeSec);
    expect(downbeats).toEqual([0.5, 2.5]);
    expect(pickupTicks.find((tick) => Math.abs(tick.timeSec) < 0.001)?.isDownbeat).toBe(false);

    // 3/4 waltz starting on downbeat 0
    const waltzTicks = computeBarlineTicks(0, 3.5, 0.5, 3, 0);
    const waltzDownbeats = waltzTicks.filter((tick) => tick.isDownbeat).map((tick) => tick.timeSec);
    expect(waltzDownbeats).toEqual([0, 1.5, 3]);
  });

  it('computes anchor lead-in camera position cleanly before baseOffsetMs', () => {
    expect(computeDemoCameraPosition(9200, 10000, 0)).toEqual({
      cameraSec: -0.8,
      isAnchorLeadIn: true,
    });
    // Clamped to -1.5s for long pre-roll
    expect(computeDemoCameraPosition(7000, 10000, 0)).toEqual({
      cameraSec: -1.5,
      isAnchorLeadIn: true,
    });
    expect(computeDemoCameraPosition(10000, 10000, 0)).toEqual({
      cameraSec: 0,
      isAnchorLeadIn: false,
    });
    expect(computeDemoCameraPosition(10650, 10000, 0)).toEqual({
      cameraSec: 0.65,
      isAnchorLeadIn: false,
    });
    expect(computeDemoCameraPosition(null, 10000, 1.2)).toEqual({
      cameraSec: 1.2,
      isAnchorLeadIn: false,
    });
  });

  it('flags clipped early releases only on long notes held under 45%', () => {
    const q = 0.5;
    // Short note (< 1.2 * q = 0.6s) is never flagged
    expect(isClippedShortRelease(100, 0.5, q)).toBe(false);
    // Long note (1.0s) held 300ms (< 450ms) is flagged
    expect(isClippedShortRelease(300, 1.0, q)).toBe(true);
    // Long note (1.0s) held 500ms (>= 450ms) is not flagged
    expect(isClippedShortRelease(500, 1.0, q)).toBe(false);
    expect(isClippedShortRelease(null, 1.0, q)).toBe(false);
    expect(isClippedShortRelease(0, 1.0, q)).toBe(false);
  });
});
