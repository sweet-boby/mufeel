import './compat-float16';
import {
  estimatePianoFingering,
  type PianoFingeringNote,
} from '@ac-kit/media-piano-fingering';
import type { Note as LumikeyNote } from '@lumikey/piano-fingering-model';
import {
  evaluateFingeringMetrics,
  retagBlindStepsWithFingers,
  type BlindStep,
  type CoreFingeringEngineId,
  type Finger,
  type FingerOverrideInput,
  type FingeringEngineId,
  type FingeringMetrics,
  type HandSize,
} from '@yuegan/core';

export type { CoreFingeringEngineId, FingeringEngineId, FingeringMetrics, HandSize };

export type LumikeyLoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface ExternalFingeringOutput {
  readonly engine: 'ackit-beam' | 'lumikey-ai';
  readonly steps: readonly BlindStep[];
  readonly repairedCount: number;
  readonly elapsedMs: number;
  readonly metrics: FingeringMetrics;
}

export interface StepTimingMs {
  readonly startMs: number;
  readonly durMs: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clampMidi(midi: number): number {
  return Math.max(21, Math.min(108, Math.round(midi)));
}

function clampFinger(value: number | undefined): Finger {
  if (value === 1 || value === 2 || value === 3 || value === 4 || value === 5) {
    return value;
  }
  const rounded = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 3;
  if (rounded <= 1) return 1;
  if (rounded >= 5) return 5;
  return rounded as Finger;
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function timingForStep(
  stepTimingsMs: readonly StepTimingMs[],
  stepIdx: number,
): StepTimingMs {
  const t = stepTimingsMs[stepIdx];
  if (t !== undefined && Number.isFinite(t.startMs) && Number.isFinite(t.durMs)) {
    return t;
  }
  return { startMs: stepIdx * 400, durMs: 350 };
}

function emptyOutput(
  engine: 'ackit-beam' | 'lumikey-ai',
  baseSteps: readonly BlindStep[],
  handSize: HandSize,
  elapsedMs: number,
): ExternalFingeringOutput {
  return {
    engine,
    steps: baseSteps,
    repairedCount: 0,
    elapsedMs,
    metrics: evaluateFingeringMetrics(baseSteps, handSize),
  };
}

export function solveWithAcKit(
  baseSteps: readonly BlindStep[],
  stepTimingsMs: readonly StepTimingMs[],
  handSize: HandSize,
): ExternalFingeringOutput {
  const startedAt = nowMs();
  const notes: PianoFingeringNote[] = [];
  const refs: { stepIdx: number; noteIdx: number }[] = [];

  for (let stepIdx = 0; stepIdx < baseSteps.length; stepIdx += 1) {
    const step = baseSteps[stepIdx]!;
    const timing = timingForStep(stepTimingsMs, stepIdx);
    const startSeconds = timing.startMs / 1000;
    const endSeconds = (timing.startMs + Math.max(80, timing.durMs)) / 1000;
    for (let noteIdx = 0; noteIdx < step.notes.length; noteIdx += 1) {
      const note = step.notes[noteIdx]!;
      notes.push({
        pitch: note.midi,
        startSeconds,
        endSeconds,
        hand: note.hand === 'L' ? 'left' : 'right',
      });
      refs.push({ stepIdx, noteIdx });
    }
  }

  if (notes.length === 0) {
    return emptyOutput('ackit-beam', baseSteps, handSize, nowMs() - startedAt);
  }

  const predictions = estimatePianoFingering(notes, { handSize });
  const overrides: FingerOverrideInput[] = [];

  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]!;
    const pred = predictions[i];
    if (pred !== undefined) {
      const target = baseSteps[ref.stepIdx]!.notes[ref.noteIdx]!;
      overrides.push({
        stepIndex: ref.stepIdx,
        hand: target.hand,
        midi: target.midi,
        finger: clampFinger(pred.finger),
      });
    }
  }

  const { steps, repairedCount } = retagBlindStepsWithFingers(baseSteps, overrides, handSize);

  return {
    engine: 'ackit-beam',
    steps,
    repairedCount,
    elapsedMs: nowMs() - startedAt,
    metrics: evaluateFingeringMetrics(steps, handSize),
  };
}

interface LumikeyRuntime {
  readonly left: import('onnxruntime-web/wasm').InferenceSession;
  readonly right: import('onnxruntime-web/wasm').InferenceSession;
  readonly predictHandFingerings: typeof import('@lumikey/piano-fingering-model').predictHandFingerings;
}

let lumikeyLoadState: LumikeyLoadState = 'idle';
let lumikeyLastError: string | null = null;
let lumikeyRuntime: LumikeyRuntime | null = null;
let lumikeyLoadPromise: Promise<LumikeyRuntime> | null = null;

export function getLumikeyLoadState(): LumikeyLoadState {
  return lumikeyLoadState;
}

export function getLumikeyLastError(): string | null {
  return lumikeyLastError;
}

async function ensureLumikeyRuntime(): Promise<LumikeyRuntime> {
  if (lumikeyRuntime !== null) {
    return lumikeyRuntime;
  }
  if (lumikeyLoadPromise !== null) {
    return lumikeyLoadPromise;
  }

  lumikeyLoadState = 'loading';
  lumikeyLastError = null;

  lumikeyLoadPromise = (async () => {
    try {
      const [ort, lumikeyMod] = await Promise.all([
        import('onnxruntime-web/wasm'),
        import('@lumikey/piano-fingering-model'),
      ]);

      const predictHandFingerings =
        lumikeyMod.predictHandFingerings ?? lumikeyMod.default?.predictHandFingerings;
      if (typeof predictHandFingerings !== 'function') {
        throw new Error('Failed to load @lumikey/piano-fingering-model predictHandFingerings');
      }

      const baseUrl = normalizeBaseUrl(import.meta.env?.BASE_URL);
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = `${baseUrl}ort/`;

      // Load sequentially to avoid concurrent WASM runtime initialization.
      const left = await ort.InferenceSession.create(
        `${baseUrl}models/fingering_transformer_left.onnx`,
        { executionProviders: ['wasm'] },
      );
      const right = await ort.InferenceSession.create(
        `${baseUrl}models/fingering_transformer_right.onnx`,
        { executionProviders: ['wasm'] },
      );

      lumikeyRuntime = { left, right, predictHandFingerings };
      lumikeyLoadState = 'ready';
      return lumikeyRuntime;
    } catch (error) {
      lumikeyLoadPromise = null;
      lumikeyLoadState = 'error';
      lumikeyLastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  })();

  return lumikeyLoadPromise;
}

function noteMatchKey(time: number, midi: number): string {
  return `${time}:${midi}`;
}

export async function solveWithLumikeyAi(
  baseSteps: readonly BlindStep[],
  stepTimingsMs: readonly StepTimingMs[],
  handSize: HandSize,
): Promise<ExternalFingeringOutput> {
  const startedAt = nowMs();

  interface NoteEntry {
    readonly stepIdx: number;
    readonly noteIdx: number;
    readonly note: LumikeyNote;
  }

  const leftEntries: NoteEntry[] = [];
  const rightEntries: NoteEntry[] = [];

  for (let stepIdx = 0; stepIdx < baseSteps.length; stepIdx += 1) {
    const step = baseSteps[stepIdx]!;
    const timing = timingForStep(stepTimingsMs, stepIdx);
    const time = Math.round(timing.startMs);
    const duration = Math.max(60, Math.round(timing.durMs));

    for (let noteIdx = 0; noteIdx < step.notes.length; noteIdx += 1) {
      const target = step.notes[noteIdx]!;
      const isLeft = target.hand === 'L';
      const entry: NoteEntry = {
        stepIdx,
        noteIdx,
        note: {
          left: isLeft,
          note: clampMidi(target.midi),
          time,
          duration,
        },
      };
      if (isLeft) {
        leftEntries.push(entry);
      } else {
        rightEntries.push(entry);
      }
    }
  }

  if (leftEntries.length === 0 && rightEntries.length === 0) {
    return emptyOutput('lumikey-ai', baseSteps, handSize, nowMs() - startedAt);
  }

  const runtime = await ensureLumikeyRuntime();
  const overrides: FingerOverrideInput[] = [];

  const applyHandPredictions = async (
    entries: readonly NoteEntry[],
    isLeft: boolean,
    session: import('onnxruntime-web/wasm').InferenceSession,
  ) => {
    if (entries.length === 0) return;
    const predicted = await runtime.predictHandFingerings(
      entries.map((e) => e.note),
      isLeft,
      session,
    );
    const queues = new Map<string, Finger[]>();
    for (const item of predicted) {
      const key = noteMatchKey(item.time, item.note);
      const q = queues.get(key) ?? [];
      q.push(clampFinger(item.finger));
      queues.set(key, q);
    }
    for (const entry of entries) {
      const key = noteMatchKey(entry.note.time, entry.note.note);
      const finger = queues.get(key)?.shift();
      if (finger !== undefined) {
        const target = baseSteps[entry.stepIdx]!.notes[entry.noteIdx]!;
        overrides.push({
          stepIndex: entry.stepIdx,
          hand: target.hand,
          midi: target.midi,
          finger,
        });
      }
    }
  };

  // Run sequentially — onnxruntime-web's WASM backend does not support concurrent session.run().
  await applyHandPredictions(leftEntries, true, runtime.left);
  await applyHandPredictions(rightEntries, false, runtime.right);

  const { steps, repairedCount } = retagBlindStepsWithFingers(baseSteps, overrides, handSize);

  return {
    engine: 'lumikey-ai',
    steps,
    repairedCount,
    elapsedMs: nowMs() - startedAt,
    metrics: evaluateFingeringMetrics(steps, handSize),
  };
}
