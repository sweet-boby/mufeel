/**
 * 音频输出延迟补偿、锁相重拍节拍器、MIDI 播放时钟与盲弹时序对齐测试。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccompanyNoteEvent, BlindPhrasePlan } from '@yuegan/core';
import {
  computeLatencyCompensatedElapsedMs,
  getOutputLatencySec,
  MAX_OUTPUT_LATENCY_SEC,
  planMetronomeClicks,
} from '../infrastructure/audio/piano-engine';
import { MidiEngine } from '../infrastructure/midi/midi-engine';
import { buildTimedEventsForSteps } from './blindplay';

describe('Web Audio 输出延迟补偿', () => {
  it('累加 baseLatency 与 outputLatency 并安全钳制到 0..0.15s', () => {
    expect(getOutputLatencySec({ currentTime: 1 })).toBe(0);
    expect(getOutputLatencySec({ currentTime: 1, baseLatency: 0.005, outputLatency: 0.012 })).toBeCloseTo(
      0.017,
      6,
    );
    expect(getOutputLatencySec({ currentTime: 1, baseLatency: 0.01, outputLatency: 0.045 })).toBeCloseTo(
      0.055,
      6,
    );
    expect(getOutputLatencySec({ currentTime: 1, baseLatency: -0.02, outputLatency: Number.NaN })).toBe(0);
    expect(getOutputLatencySec({ currentTime: 1, baseLatency: 0.12, outputLatency: 0.09 })).toBe(
      MAX_OUTPUT_LATENCY_SEC,
    );
  });

  it('computeLatencyCompensatedElapsedMs 正确扣除延迟并在循环边界无缝回环', () => {
    const startCtxSec = 10.04;
    // 起播瞬间（前导 + 延迟尚未到达耳朵）应返回精确负毫秒数
    expect(
      computeLatencyCompensatedElapsedMs(
        { currentTime: 10.0, baseLatency: 0.005, outputLatency: 0.02 },
        startCtxSec,
      ),
    ).toBeCloseTo(-65, 6);

    // 听觉第 1 音抵达耳朵的瞬间恰好归零
    expect(
      computeLatencyCompensatedElapsedMs(
        { currentTime: 10.065, baseLatency: 0.005, outputLatency: 0.02 },
        startCtxSec,
      ),
    ).toBeCloseTo(0, 6);

    // 4 秒循环回环前后保持连续，不产生向后跳变
    const beforeWrap = computeLatencyCompensatedElapsedMs(
      { currentTime: 14.064, baseLatency: 0.005, outputLatency: 0.02 },
      startCtxSec,
      4.0,
    );
    const afterWrap = computeLatencyCompensatedElapsedMs(
      { currentTime: 14.066, baseLatency: 0.005, outputLatency: 0.02 },
      startCtxSec,
      4.0,
    );
    expect(beforeWrap).toBeCloseTo(3999, 3);
    expect(afterWrap).toBeCloseTo(1, 3);
  });
});

describe('锁相重拍节拍器调度规划（planMetronomeClicks）', () => {
  it('默认 4/4 每 4 拍重音，3/4 华尔兹每 3 拍重音', () => {
    const c44 = planMetronomeClicks(10, 0.5, {}, 10, 12.1);
    expect(c44.map((c) => c.isAccent)).toEqual([true, false, false, false, true]);
    expect(c44.map((c) => Number(c.atCtxSec.toFixed(3)))).toEqual([10, 10.5, 11, 11.5, 12]);

    const c34 = planMetronomeClicks(10, 0.5, { beatsPerBar: 3 }, 10, 12.1);
    expect(c34.map((c) => c.isAccent)).toEqual([true, false, false, true, false]);
  });

  it('存在弱起小节（firstBeatOffsetSec）时重音锁相到真实第 1 拍', () => {
    // 1 拍弱起：t=10.0 为弱音第 4 拍，t=10.5 为强音第 1 拍，t=12.5 为下一小节强音
    const pickup = planMetronomeClicks(
      10,
      0.5,
      { beatsPerBar: 4, firstBeatOffsetSec: 0.5 },
      10,
      13.0,
    );
    expect(pickup.map((c) => c.beatIndex)).toEqual([-1, 0, 1, 2, 3, 4, 5]);
    expect(pickup.map((c) => c.isAccent)).toEqual([false, true, false, false, false, true, false]);
    expect(pickup[1]!.atCtxSec).toBeCloseTo(10.5, 6);

    // 不足 1 拍的偏移（0.25s）：首拍直接对齐真实第 1 拍
    const frac = planMetronomeClicks(
      10,
      0.5,
      { beatsPerBar: 4, firstBeatOffsetSec: 0.25 },
      10,
      12.3,
    );
    expect(frac[0]!.atCtxSec).toBeCloseTo(10.25, 6);
    expect(frac[0]!.isAccent).toBe(true);
    expect(frac[4]!.atCtxSec).toBeCloseTo(12.25, 6);
    expect(frac[4]!.isAccent).toBe(true);
  });

  it('多窗口前瞻推进不重复、不漏拍，并安全钳制非法参数', () => {
    const win1 = planMetronomeClicks(0, 0.5, { beatsPerBar: 4 }, 0, 1.2);
    const nextIdx = win1[win1.length - 1]!.beatIndex + 1;
    const win2 = planMetronomeClicks(0, 0.5, { beatsPerBar: 4 }, 0.9, 2.6, nextIdx);
    const combined = [...win1, ...win2];
    expect(combined.map((c) => c.beatIndex)).toEqual([0, 1, 2, 3, 4, 5]);

    const clamped = planMetronomeClicks(0, 0.05, { beatsPerBar: 0 }, 0, 0.6);
    expect(clamped[1]!.atCtxSec - clamped[0]!.atCtxSec).toBeCloseTo(0.25, 6);
    expect(clamped.every((c) => c.isAccent)).toBe(true);
  });
});

describe('buildTimedEventsForSteps 跨速度时序一致性（<= 1ms）', () => {
  const sampleSteps: BlindPhrasePlan['steps'] = [
    {
      notes: [
        { midi: 48, hand: 'L', finger: 5, gesture: 'home' },
        { midi: 64, hand: 'R', finger: 1, gesture: 'home' },
      ],
      durBeats: 1,
    },
    {
      notes: [{ midi: 67, hand: 'R', finger: 3, gesture: 'home' }],
      durBeats: 0.5,
    },
    {
      // 纯休止步：保留间隔但不得发射音符事件
      notes: [],
      durBeats: 0.5,
    },
    {
      notes: [{ midi: 69, hand: 'R', finger: 4, gesture: 'home' }],
      durBeats: 1,
    },
    {
      notes: [
        { midi: 43, hand: 'L', finger: 5, gesture: 'home' },
        { midi: 67, hand: 'R', finger: 3, gesture: 'home' },
      ],
      durBeats: 2,
    },
  ];

  const leadIn: AccompanyNoteEvent[] = [
    { target: { midi: 48, hand: 'L', finger: 5, gesture: 'home' }, offsetBeats: 0, durBeats: 1 },
  ];

  it.each([0.6, 0.75, 0.9, 1.0, 1.15])(
    'tempoScale=%s 时音频事件与 stepTimingsMs 误差 <= 1ms，双手时长独立准确',
    (tempoScale) => {
      const eighthBeatSec = 0.24 / tempoScale;
      const { events, timingsMs } = buildTimedEventsForSteps(sampleSteps, eighthBeatSec, leadIn);

      expect(timingsMs).toHaveLength(sampleSteps.length);
      // lead-in 位于 0..startMs[0]，第 0 步紧接在 lead-in 之后
      expect(events[0]!.at).toBeCloseTo(0, 6);
      expect(timingsMs[0]!.startMs).toBe(Math.round(eighthBeatSec * 1000));

      // 校验每个有音符步骤的音频事件起点与 timingsMs[i].startMs 误差 <= 1ms
      const rhStep0 = events.find((e) => e.midi === 64)!;
      const lhStep0 = events.find((e) => e.midi === 48 && e.at > 0)!;
      const rhStep1 = events.find((e) => e.midi === 67 && Math.abs(e.at - timingsMs[1]!.startMs / 1000) < 0.01)!;
      const rhStep3 = events.find((e) => e.midi === 69)!;
      const lhStep4 = events.find((e) => e.midi === 43)!;

      expect(Math.abs(rhStep0.at * 1000 - timingsMs[0]!.startMs)).toBeLessThanOrEqual(1);
      expect(Math.abs(lhStep0.at * 1000 - timingsMs[0]!.startMs)).toBeLessThanOrEqual(1);
      expect(Math.abs(rhStep1.at * 1000 - timingsMs[1]!.startMs)).toBeLessThanOrEqual(1);
      expect(Math.abs(rhStep3.at * 1000 - timingsMs[3]!.startMs)).toBeLessThanOrEqual(1);
      expect(Math.abs(lhStep4.at * 1000 - timingsMs[4]!.startMs)).toBeLessThanOrEqual(1);

      // 休止步（index 2）不发声且不含 lhDurMs / rhDurMs
      expect(timingsMs[2]!.rhDurMs).toBeUndefined();
      expect(timingsMs[2]!.lhDurMs).toBeUndefined();
      const eventsInRest = events.filter(
        (e) =>
          e.at * 1000 >= timingsMs[2]!.startMs + 2 &&
          e.at * 1000 < timingsMs[3]!.startMs - 2,
      );
      expect(eventsInRest).toHaveLength(0);

      // 右手短步长即使在 tempoScale=1.15 下也不超越自身步长
      expect(timingsMs[1]!.rhDurMs!).toBeLessThanOrEqual(timingsMs[1]!.durMs + 1);
      expect(Math.abs(rhStep1.dur * 1000 - timingsMs[1]!.rhDurMs!)).toBeLessThanOrEqual(1);

      // 第 0 步左手跨越第 0+1+2+3 步共 3 个八分拍，独立时长严格匹配左手音频事件
      expect(timingsMs[0]!.lhDurMs!).toBeGreaterThan(timingsMs[0]!.rhDurMs! * 2);
      expect(Math.abs(lhStep0.dur * 1000 - timingsMs[0]!.lhDurMs!)).toBeLessThanOrEqual(1);
    },
  );
});

describe('MidiEngine 播放时钟与停止清理', () => {
  const origNavigator = globalThis.navigator;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, 'navigator', {
      value: origNavigator,
      configurable: true,
    });
  });

  it('播放期间追踪 elapsedMs，re-trigger 与 stopNow 清理全部挂起定时器并发送 All Notes Off', async () => {
    const sent: { bytes: number[]; ts?: number }[] = [];
    let cleared = 0;
    const fakeOutput = {
      id: 'out-1',
      name: 'Fake Piano',
      state: 'connected',
      send: (bytes: number[], ts?: number) => {
        sent.push(ts === undefined ? { bytes } : { bytes, ts });
      },
      clear: () => {
        cleared += 1;
      },
    };
    const fakeAccess = {
      inputs: new Map(),
      outputs: new Map([['out-1', fakeOutput]]),
      onstatechange: null,
    };

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        requestMIDIAccess: vi.fn().mockResolvedValue(fakeAccess),
      },
      configurable: true,
    });

    const engine = new MidiEngine();
    await engine.connect();
    expect(engine.getPlaybackElapsedMs()).toBeNull();

    // 播放极短音符（dur=0.01，内部钳制到 55ms）后立即重触发再停止
    const p1 = engine.playEvents([{ midi: 60, at: 0, dur: 0.01 }]);
    const elapsedAtStart = engine.getPlaybackElapsedMs();
    expect(elapsedAtStart).not.toBeNull();
    expect(elapsedAtStart!).toBeLessThanOrEqual(0);
    expect(elapsedAtStart!).toBeGreaterThanOrEqual(-30);

    vi.advanceTimersByTime(100);
    expect(engine.getPlaybackElapsedMs()!).toBeCloseTo(75, 1);

    const p2 = engine.playEvents([{ midi: 64, at: 0, dur: 2.0 }]);
    await p1;

    engine.stopNow();
    await p2;
    expect(engine.getPlaybackElapsedMs()).toBeNull();
    expect(cleared).toBeGreaterThanOrEqual(1);
    expect(sent.some((m) => m.bytes[0] === 0xb0 && m.bytes[1] === 123)).toBe(true);
    expect(sent.some((m) => m.bytes[0] === 0x80 && m.bytes[1] === 64)).toBe(true);
  });
});
