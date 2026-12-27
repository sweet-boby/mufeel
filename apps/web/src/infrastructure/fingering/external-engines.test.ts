import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BlindStep, Finger, Hand } from '@yuegan/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Progress from '../progress';
import type { HandSize } from './external-engines';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '../../..');

function makeStep(
  notes: readonly { midi: number; hand: Hand; finger?: Finger }[],
  durBeats = 1,
): BlindStep {
  return {
    durBeats,
    notes: notes.map((n) => ({
      midi: n.midi,
      hand: n.hand,
      finger: n.finger ?? 1,
      gesture: 'home',
    })),
  };
}

function makeTimings(count: number, stepMs = 400, durMs = 350) {
  return Array.from({ length: count }, (_, i) => ({
    startMs: i * stepMs,
    durMs,
  }));
}

function assertMonotonicChords(steps: readonly BlindStep[]) {
  for (const step of steps) {
    for (const hand of ['L', 'R'] as const) {
      const handNotes = step.notes
        .filter((n) => n.hand === hand)
        .sort((a, b) => a.midi - b.midi);
      for (let i = 1; i < handNotes.length; i += 1) {
        const prev = handNotes[i - 1]!;
        const curr = handNotes[i]!;
        if (curr.midi === prev.midi) continue;
        if (hand === 'R') {
          expect(curr.finger).toBeGreaterThan(prev.finger);
        } else {
          expect(curr.finger).toBeLessThan(prev.finger);
        }
      }
    }
  }
}

describe('external-engines: asset presence', () => {
  it('lumikey ONNX models and minimal ORT WASM runtime files exist in node_modules', () => {
    const modelsDir = path.join(webRoot, 'node_modules/@lumikey/piano-fingering-model/models');
    const ortDir = path.join(webRoot, 'node_modules/onnxruntime-web/dist');

    for (const file of [
      'fingering_transformer_left.onnx',
      'fingering_transformer_right.onnx',
    ]) {
      const p = path.join(modelsDir, file);
      expect(existsSync(p), `Missing ${p}`).toBe(true);
      expect(statSync(p).size).toBeGreaterThan(100_000);
    }

    for (const file of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
      const p = path.join(ortDir, file);
      expect(existsSync(p), `Missing ${p}`).toBe(true);
      expect(statSync(p).size).toBeGreaterThan(10_000);
    }
  });
});

describe('external-engines: solveWithAcKit', () => {
  it('returns empty output cleanly for empty input', async () => {
    const { solveWithAcKit } = await import('./external-engines');
    const out = solveWithAcKit([], [], 'medium');
    expect(out.engine).toBe('ackit-beam');
    expect(out.steps).toEqual([]);
    expect(out.repairedCount).toBe(0);
    expect(out.metrics.totalNotes).toBe(0);
    expect(out.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('solves monophonic melody across small, medium, and large hand sizes', async () => {
    const { solveWithAcKit } = await import('./external-engines');
    const steps: BlindStep[] = [60, 62, 64, 65, 67, 69, 71, 72].map((midi) =>
      makeStep([{ midi, hand: 'R', finger: 1 }]),
    );
    const timings = makeTimings(steps.length, 300, 260);

    for (const handSize of ['small', 'medium', 'large'] as const satisfies readonly HandSize[]) {
      const out = solveWithAcKit(steps, timings, handSize);
      expect(out.engine).toBe('ackit-beam');
      expect(out.steps).toHaveLength(steps.length);
      expect(out.metrics.totalNotes).toBe(steps.length);
      expect(out.metrics.ergonomicScore).toBeGreaterThanOrEqual(0);
      expect(out.metrics.ergonomicScore).toBeLessThanOrEqual(100);
      expect(out.elapsedMs).toBeGreaterThanOrEqual(0);
      for (let i = 0; i < steps.length; i += 1) {
        const note = out.steps[i]!.notes[0]!;
        expect(note.midi).toBe(steps[i]!.notes[0]!.midi);
        expect(note.hand).toBe('R');
        expect(note.finger).toBeGreaterThanOrEqual(1);
        expect(note.finger).toBeLessThanOrEqual(5);
      }
    }
  });

  it('solves polyphonic two-hand chords with valid anatomical order across hand sizes', async () => {
    const { solveWithAcKit } = await import('./external-engines');
    const steps: BlindStep[] = [
      makeStep(
        [
          { midi: 48, hand: 'L' },
          { midi: 52, hand: 'L' },
          { midi: 55, hand: 'L' },
          { midi: 60, hand: 'R' },
          { midi: 64, hand: 'R' },
          { midi: 67, hand: 'R' },
        ],
        2,
      ),
      makeStep(
        [
          { midi: 45, hand: 'L' },
          { midi: 52, hand: 'L' },
          { midi: 60, hand: 'R' },
          { midi: 65, hand: 'R' },
          { midi: 69, hand: 'R' },
        ],
        2,
      ),
    ];
    const timings = [
      { startMs: 0, durMs: 700 },
      { startMs: 800, durMs: 700 },
    ];

    for (const handSize of ['small', 'medium', 'large'] as const satisfies readonly HandSize[]) {
      const out = solveWithAcKit(steps, timings, handSize);
      expect(out.steps).toHaveLength(2);
      expect(out.steps[0]!.durBeats).toBe(2);
      expect(out.metrics.totalNotes).toBe(11);
      assertMonotonicChords(out.steps);
      expect(out.metrics.anatomicalViolations).toBe(0);
    }
  });
});

describe('external-engines: solveWithLumikeyAi (mocked runtime)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('onnxruntime-web/wasm');
    vi.doUnmock('@lumikey/piano-fingering-model');
  });

  it('starts idle and skips loading on empty input', async () => {
    const createSpy = vi.fn();
    vi.doMock('onnxruntime-web/wasm', () => ({
      env: { wasm: { numThreads: 0, proxy: true, wasmPaths: '' } },
      InferenceSession: { create: createSpy },
    }));
    vi.doMock('@lumikey/piano-fingering-model', () => ({
      predictHandFingerings: vi.fn(),
    }));

    const mod = await import('./external-engines');
    expect(mod.getLumikeyLoadState()).toBe('idle');
    expect(mod.getLumikeyLastError()).toBeNull();

    const out = await mod.solveWithLumikeyAi([], [], 'medium');
    expect(out.engine).toBe('lumikey-ai');
    expect(out.steps).toEqual([]);
    expect(createSpy).not.toHaveBeenCalled();
    expect(mod.getLumikeyLoadState()).toBe('idle');
  });

  it('configures ORT WASM, skips empty hands, caches sessions, and repairs invalid chords', async () => {
    const wasmEnv = { numThreads: 4, proxy: true, wasmPaths: '' };
    const leftSession = { id: 'left' };
    const rightSession = { id: 'right' };
    const createSpy = vi
      .fn()
      .mockResolvedValueOnce(leftSession)
      .mockResolvedValueOnce(rightSession);

    const predictSpy = vi.fn(
      async (
        notes: readonly { left: boolean; note: number; time: number; duration: number }[],
        isLeft: boolean,
        session: unknown,
      ) => {
        if (isLeft) {
          expect(session).toBe(leftSession);
        } else {
          expect(session).toBe(rightSession);
        }
        // Intentionally return inverted fingers on chords to verify repair & repairedCount.
        return notes.map((n, idx) => ({
          ...n,
          finger: isLeft ? (idx === 0 ? 1 : 5) : idx === 0 ? 5 : 1,
        }));
      },
    );

    vi.doMock('onnxruntime-web/wasm', () => ({
      env: { wasm: wasmEnv },
      InferenceSession: { create: createSpy },
    }));
    vi.doMock('@lumikey/piano-fingering-model', () => ({
      predictHandFingerings: predictSpy,
    }));

    const mod = await import('./external-engines');

    // 1. Right-hand only: empty left hand should NOT call predictHandFingerings.
    const rhOnly = [makeStep([{ midi: 60, hand: 'R' }]), makeStep([{ midi: 64, hand: 'R' }])];
    const rhOut = await mod.solveWithLumikeyAi(rhOnly, makeTimings(2, 250, 200), 'medium');

    expect(mod.getLumikeyLoadState()).toBe('ready');
    expect(mod.getLumikeyLastError()).toBeNull();
    expect(wasmEnv.numThreads).toBe(1);
    expect(wasmEnv.proxy).toBe(false);
    expect(wasmEnv.wasmPaths.endsWith('ort/')).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(createSpy.mock.calls[0]?.[0]).toMatch(/models\/fingering_transformer_left\.onnx$/);
    expect(createSpy.mock.calls[1]?.[0]).toMatch(/models\/fingering_transformer_right\.onnx$/);
    expect(createSpy.mock.calls[0]?.[1]).toEqual({ executionProviders: ['wasm'] });
    expect(predictSpy).toHaveBeenCalledTimes(1);
    expect(predictSpy.mock.calls[0]?.[1]).toBe(false);
    expect(rhOut.engine).toBe('lumikey-ai');
    expect(rhOut.steps).toHaveLength(2);

    // 2. Left-hand only: caches sessions (createSpy still 2) and skips right hand.
    predictSpy.mockClear();
    const lhOnly = [makeStep([{ midi: 15, hand: 'L' }]), makeStep([{ midi: 120, hand: 'L' }])];
    await mod.solveWithLumikeyAi(lhOnly, [{ startMs: 10.4, durMs: 10 }], 'medium');
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(predictSpy).toHaveBeenCalledTimes(1);
    expect(predictSpy.mock.calls[0]?.[1]).toBe(true);
    // Verifies MIDI clamping (21..108), time rounding, and minimum duration (60ms).
    expect(predictSpy.mock.calls[0]?.[0]).toEqual([
      { left: true, note: 21, time: 10, duration: 60 },
      { left: true, note: 108, time: 400, duration: 350 },
    ]);

    // 3. Two-hand chord with inverted mock fingers -> repaired cleanly.
    predictSpy.mockClear();
    const chordSteps = [
      makeStep([
        { midi: 48, hand: 'L' },
        { midi: 55, hand: 'L' },
        { midi: 60, hand: 'R' },
        { midi: 67, hand: 'R' },
      ]),
    ];
    const chordOut = await mod.solveWithLumikeyAi(chordSteps, [{ startMs: 0, durMs: 500 }], 'small');
    expect(predictSpy).toHaveBeenCalledTimes(2);
    expect(predictSpy.mock.calls[0]?.[1]).toBe(true);
    expect(predictSpy.mock.calls[1]?.[1]).toBe(false);
    expect(chordOut.repairedCount).toBeGreaterThan(0);
    assertMonotonicChords(chordOut.steps);
    expect(chordOut.metrics.anatomicalViolations).toBe(0);
  });

  it('transitions to error state on load failure and allows retry', async () => {
    const createSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error('wasm fetch 404'))
      .mockResolvedValueOnce({ id: 'left' })
      .mockResolvedValueOnce({ id: 'right' });

    vi.doMock('onnxruntime-web/wasm', () => ({
      env: { wasm: { numThreads: 0, proxy: true, wasmPaths: '' } },
      InferenceSession: { create: createSpy },
    }));
    vi.doMock('@lumikey/piano-fingering-model', () => ({
      predictHandFingerings: vi.fn(async (notes: readonly { left: boolean; note: number; time: number; duration: number }[]) =>
        notes.map((n) => ({ ...n, finger: 2 })),
      ),
    }));

    const mod = await import('./external-engines');
    const sample = [makeStep([{ midi: 60, hand: 'R' }])];

    await expect(mod.solveWithLumikeyAi(sample, makeTimings(1), 'medium')).rejects.toThrow(
      'wasm fetch 404',
    );
    expect(mod.getLumikeyLoadState()).toBe('error');
    expect(mod.getLumikeyLastError()).toBe('wasm fetch 404');

    const retryOut = await mod.solveWithLumikeyAi(sample, makeTimings(1), 'medium');
    expect(mod.getLumikeyLoadState()).toBe('ready');
    expect(mod.getLumikeyLastError()).toBeNull();
    expect(retryOut.steps[0]!.notes[0]!.finger).toBe(2);
  });
});

describe('progress settings: blindFingeringEngine & blindHandSize', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    Progress.resetAll();
  });

  it('defaults to ergonomic-v3 and medium', () => {
    expect(Progress.getState().settings.blindFingeringEngine).toBe('ergonomic-v3');
    expect(Progress.getState().settings.blindHandSize).toBe('medium');
  });

  it('persists valid engine and handSize changes across load()', () => {
    Progress.setBlindFingeringEngine('lumikey-ai');
    Progress.setBlindHandSize('large');
    expect(Progress.getState().settings.blindFingeringEngine).toBe('lumikey-ai');
    expect(Progress.getState().settings.blindHandSize).toBe('large');

    Progress.load();
    expect(Progress.getState().settings.blindFingeringEngine).toBe('lumikey-ai');
    expect(Progress.getState().settings.blindHandSize).toBe('large');
  });

  it('sanitizes invalid or legacy saved values gracefully', () => {
    storage.set(
      'yuegan.progress.v1',
      JSON.stringify({
        version: 1,
        settings: {
          blindFingeringEngine: 'unknown-engine',
          blindHandSize: 'gigantic',
        },
      }),
    );
    Progress.load();
    expect(Progress.getState().settings.blindFingeringEngine).toBe('ergonomic-v3');
    expect(Progress.getState().settings.blindHandSize).toBe('medium');

    // Also sanitizes invalid runtime casts through setters
    Progress.setBlindFingeringEngine('bad' as never);
    Progress.setBlindHandSize('tiny' as never);
    expect(Progress.getState().settings.blindFingeringEngine).toBe('ergonomic-v3');
    expect(Progress.getState().settings.blindHandSize).toBe('medium');
  });
});
