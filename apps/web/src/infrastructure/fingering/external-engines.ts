import {
  estimatePianoFingering,
  type PianoFingeringNote,
} from '@ac-kit/media-piano-fingering';
import type { Note as LumikeyNote } from '@lumikey/piano-fingering-model';
import {
  solveAnatomicalChordFingering,
  type BlindStep,
  type Finger,
  type FingerNoteTarget,
  type Hand,
} from '@yuegan/core';

// TODO-MERGE: delegate to @yuegan/core retagBlindStepsWithFingers & evaluateFingeringMetrics
export type HandSize = 'small' | 'medium' | 'large';
export type CoreFingeringEngineId = 'classic-v2' | 'ergonomic-v3';
export type FingeringEngineId = CoreFingeringEngineId | 'ackit-beam' | 'lumikey-ai';

export interface FingeringMetrics {
  readonly totalNotes: number;
  readonly crossings: number;
  readonly stretches: number;
  readonly blackShortFingers: number;
  readonly weakFingerAlternations: number;
  readonly maxSpanCm: number;
  readonly avgSpanCm: number;
  readonly handShifts: number;
  readonly anatomicalViolations: number;
  readonly ergonomicScore: number; // 0..100, higher is smoother
}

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

const FINGERS: readonly Finger[] = [1, 2, 3, 4, 5];
const BLACK_CHROMAS = new Set([1, 3, 6, 8, 10]);

// Approximate comfortable/maximum spans between fingers (in semitones)
// scaled by player hand size (small ≈ octave, medium ≈ ninth, large ≈ tenth).
const HAND_SIZE_SCALE: Record<HandSize, number> = {
  small: 0.9,
  medium: 1.0,
  large: 1.12,
};

const BASE_PAIR_COMF: Record<string, number> = {
  '1-2': 5,
  '1-3': 7,
  '1-4': 8,
  '1-5': 10,
  '2-3': 3,
  '2-4': 5,
  '2-5': 7,
  '3-4': 2,
  '3-5': 5,
  '4-5': 3,
};

const BASE_PAIR_MAX: Record<string, number> = {
  '1-2': 7,
  '1-3': 9,
  '1-4': 10,
  '1-5': 12,
  '2-3': 5,
  '2-4': 7,
  '2-5': 9,
  '3-4': 4,
  '3-5': 6,
  '4-5': 4,
};

// Average piano keyboard horizontal distance per white key ≈ 2.35 cm.
const WHITE_KEY_CM = 2.35;
const SEMITONE_TO_WHITE_POS = [0, 0.5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6] as const;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isBlackMidi(midi: number): boolean {
  return BLACK_CHROMAS.has(((midi % 12) + 12) % 12);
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

function midiToKeyCm(midi: number): number {
  const octave = Math.floor(midi / 12);
  const chroma = ((midi % 12) + 12) % 12;
  return (octave * 7 + (SEMITONE_TO_WHITE_POS[chroma] ?? 0)) * WHITE_KEY_CM;
}

function pairKey(f1: Finger, f2: Finger): string {
  return f1 < f2 ? `${f1}-${f2}` : `${f2}-${f1}`;
}

function maxSpanSemitones(f1: Finger, f2: Finger, handSize: HandSize): number {
  if (f1 === f2) return 0;
  const base = BASE_PAIR_MAX[pairKey(f1, f2)] ?? 12;
  return Math.max(1, Math.round(base * HAND_SIZE_SCALE[handSize]));
}

function comfSpanSemitones(f1: Finger, f2: Finger, handSize: HandSize): number {
  if (f1 === f2) return 0;
  const base = BASE_PAIR_COMF[pairKey(f1, f2)] ?? 10;
  return base * HAND_SIZE_SCALE[handSize];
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

function hasHandChordViolation(
  hand: Hand,
  notes: readonly FingerNoteTarget[],
  handSize: HandSize,
): boolean {
  if (notes.length < 2) return false;
  const sorted = [...notes].sort((a, b) => a.midi - b.midi);
  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j += 1) {
      const b = sorted[j]!;
      if (a.midi === b.midi) continue;
      const monotonicOk = hand === 'R' ? a.finger < b.finger : a.finger > b.finger;
      if (!monotonicOk) return true;
      const dist = Math.abs(b.midi - a.midi);
      if (dist > maxSpanSemitones(a.finger, b.finger, handSize)) return true;
    }
  }
  return false;
}

function assignFallbackDistinctFingers(
  hand: Hand,
  sortedMidis: readonly number[],
  presetByMidi: ReadonlyMap<number, Finger>,
): Finger[] {
  const result = sortedMidis.map((midi) => presetByMidi.get(midi));
  const used = new Set<Finger>();
  for (const f of result) {
    if (f !== undefined) used.add(f);
  }
  const available = FINGERS.filter((f) => !used.has(f));
  const ordered = hand === 'R' ? available : [...available].reverse();
  let availIdx = 0;
  return result.map((f, idx) => {
    if (f !== undefined) return f;
    const next = ordered[availIdx];
    if (next !== undefined) {
      availIdx += 1;
      return next;
    }
    const fallback = hand === 'R' ? Math.min(5, idx + 1) : Math.max(1, 5 - idx);
    return fallback as Finger;
  });
}

function repairHandChord(
  hand: Hand,
  notes: readonly FingerNoteTarget[],
  handSize: HandSize,
): { readonly notes: readonly FingerNoteTarget[]; readonly repaired: number } {
  if (!hasHandChordViolation(hand, notes, handSize)) {
    return { notes, repaired: 0 };
  }
  const uniqueSortedMidis = Array.from(new Set(notes.map((n) => n.midi))).sort((a, b) => a - b);
  const solved = solveAnatomicalChordFingering(hand, uniqueSortedMidis);
  const solvedByMidi = new Map<number, Finger>();
  for (const t of solved) {
    solvedByMidi.set(t.midi, t.finger);
  }
  const fullFingers = assignFallbackDistinctFingers(hand, uniqueSortedMidis, solvedByMidi);
  const repairedByMidi = new Map<number, Finger>();
  for (let i = 0; i < uniqueSortedMidis.length; i += 1) {
    repairedByMidi.set(uniqueSortedMidis[i]!, fullFingers[i]!);
  }

  let repaired = 0;
  const nextNotes = notes.map((note) => {
    const targetFinger = repairedByMidi.get(note.midi) ?? note.finger;
    if (targetFinger !== note.finger) {
      repaired += 1;
      return {
        ...note,
        finger: targetFinger,
        gesture: isBlackMidi(note.midi) ? ('black' as const) : ('home' as const),
      };
    }
    return note;
  });

  return { notes: nextNotes, repaired };
}

// TODO-MERGE: delegate to @yuegan/core retagBlindStepsWithFingers & evaluateFingeringMetrics
function retagBlindStepsWithFingersFallback(
  baseSteps: readonly BlindStep[],
  fingersByStep: readonly (readonly Finger[])[],
  handSize: HandSize,
): { readonly steps: readonly BlindStep[]; readonly repairedCount: number } {
  let repairedCount = 0;

  const steps = baseSteps.map((step, stepIdx) => {
    const assigned = fingersByStep[stepIdx] ?? [];
    const tagged = step.notes.map((note, noteIdx) => {
      const finger = assigned[noteIdx] ?? note.finger;
      return {
        ...note,
        finger,
        gesture: isBlackMidi(note.midi) ? ('black' as const) : ('home' as const),
      };
    });

    const lh = tagged.filter((n) => n.hand === 'L');
    const rh = tagged.filter((n) => n.hand === 'R');
    const fixedLh = repairHandChord('L', lh, handSize);
    const fixedRh = repairHandChord('R', rh, handSize);
    repairedCount += fixedLh.repaired + fixedRh.repaired;

    if (fixedLh.repaired === 0 && fixedRh.repaired === 0) {
      return { ...step, notes: tagged };
    }

    const lhQueue = [...fixedLh.notes];
    const rhQueue = [...fixedRh.notes];
    const merged = tagged.map((note) =>
      note.hand === 'L' ? (lhQueue.shift() ?? note) : (rhQueue.shift() ?? note),
    );
    return { ...step, notes: merged };
  });

  return { steps, repairedCount };
}

// TODO-MERGE: delegate to @yuegan/core retagBlindStepsWithFingers & evaluateFingeringMetrics
function evaluateFingeringMetricsFallback(
  steps: readonly BlindStep[],
  handSize: HandSize,
): FingeringMetrics {
  let totalNotes = 0;
  let crossings = 0;
  let stretches = 0;
  let blackShortFingers = 0;
  let weakFingerAlternations = 0;
  let maxSpanCm = 0;
  let spanSumCm = 0;
  let spanCount = 0;
  let handShifts = 0;
  let anatomicalViolations = 0;

  for (const step of steps) {
    totalNotes += step.notes.length;
    for (const note of step.notes) {
      if (isBlackMidi(note.midi) && (note.finger === 1 || note.finger === 5)) {
        blackShortFingers += 1;
      }
    }
    for (const hand of ['L', 'R'] as const) {
      const handNotes = step.notes.filter((n) => n.hand === hand);
      if (handNotes.length >= 2) {
        const sorted = [...handNotes].sort((a, b) => a.midi - b.midi);
        for (let i = 0; i < sorted.length; i += 1) {
          for (let j = i + 1; j < sorted.length; j += 1) {
            const a = sorted[i]!;
            const b = sorted[j]!;
            if (a.midi === b.midi) continue;
            const monotonicOk = hand === 'R' ? a.finger < b.finger : a.finger > b.finger;
            const distSemis = Math.abs(b.midi - a.midi);
            if (!monotonicOk || distSemis > maxSpanSemitones(a.finger, b.finger, handSize)) {
              anatomicalViolations += 1;
            }
            const spanCm = Math.abs(midiToKeyCm(b.midi) - midiToKeyCm(a.midi));
            if (spanCm > maxSpanCm) maxSpanCm = spanCm;
            spanSumCm += spanCm;
            spanCount += 1;
            if (distSemis > comfSpanSemitones(a.finger, b.finger, handSize)) {
              stretches += 1;
            }
          }
        }
      }
    }
  }

  for (const hand of ['L', 'R'] as const) {
    const seq: FingerNoteTarget[] = [];
    for (const step of steps) {
      const handNotes = step.notes.filter((n) => n.hand === hand);
      if (handNotes.length === 0) continue;
      // Follow outer melody/bass voice for sequential ergonomics
      const sorted = [...handNotes].sort((a, b) => a.midi - b.midi);
      seq.push(hand === 'R' ? sorted[sorted.length - 1]! : sorted[0]!);
    }
    for (let i = 1; i < seq.length; i += 1) {
      const prev = seq[i - 1]!;
      const curr = seq[i]!;
      const ds = curr.midi - prev.midi;
      const df = hand === 'R' ? curr.finger - prev.finger : prev.finger - curr.finger;
      const absDs = Math.abs(ds);
      if (absDs > 0) {
        const spanCm = Math.abs(midiToKeyCm(curr.midi) - midiToKeyCm(prev.midi));
        if (spanCm > maxSpanCm) maxSpanCm = spanCm;
        spanSumCm += spanCm;
        spanCount += 1;

        const sameDir = (ds > 0 && df > 0) || (ds < 0 && df < 0);
        if (!sameDir) {
          crossings += 1;
          if (
            !(
              ((prev.finger === 1 && curr.finger >= 2 && curr.finger <= 4) ||
                (curr.finger === 1 && prev.finger >= 2 && prev.finger <= 4)) &&
              absDs <= 5
            )
          ) {
            anatomicalViolations += 1;
          }
        } else {
          if (absDs > comfSpanSemitones(prev.finger, curr.finger, handSize)) {
            stretches += 1;
          }
          if (absDs > maxSpanSemitones(prev.finger, curr.finger, handSize)) {
            handShifts += 1;
          }
        }
        if (absDs >= 7) {
          handShifts += 1;
        }
      }
      if (i >= 2) {
        const prev2 = seq[i - 2]!;
        if (
          (prev2.finger === 4 && prev.finger === 5 && curr.finger === 4) ||
          (prev2.finger === 5 && prev.finger === 4 && curr.finger === 5)
        ) {
          weakFingerAlternations += 1;
        }
      }
    }
  }

  const avgSpanCm = spanCount > 0 ? spanSumCm / spanCount : 0;
  const denom = Math.max(1, totalNotes);
  const penalty =
    (crossings * 4 +
      stretches * 5 +
      blackShortFingers * 6 +
      weakFingerAlternations * 7 +
      handShifts * 4 +
      anatomicalViolations * 18) /
    denom;
  const ergonomicScore = Math.max(0, Math.min(100, Math.round(100 - penalty * 10)));

  return {
    totalNotes,
    crossings,
    stretches,
    blackShortFingers,
    weakFingerAlternations,
    maxSpanCm: Math.round(maxSpanCm * 100) / 100,
    avgSpanCm: Math.round(avgSpanCm * 100) / 100,
    handShifts,
    anatomicalViolations,
    ergonomicScore,
  };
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
    metrics: evaluateFingeringMetricsFallback(baseSteps, handSize),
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
  const fingersByStep: Finger[][] = baseSteps.map((s) => s.notes.map((n) => n.finger));

  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]!;
    const pred = predictions[i];
    if (pred !== undefined) {
      fingersByStep[ref.stepIdx]![ref.noteIdx] = clampFinger(pred.finger);
    }
  }

  const { steps, repairedCount } = retagBlindStepsWithFingersFallback(
    baseSteps,
    fingersByStep,
    handSize,
  );

  return {
    engine: 'ackit-beam',
    steps,
    repairedCount,
    elapsedMs: nowMs() - startedAt,
    metrics: evaluateFingeringMetricsFallback(steps, handSize),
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
  const fingersByStep: Finger[][] = baseSteps.map((s) => s.notes.map((n) => n.finger));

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
        fingersByStep[entry.stepIdx]![entry.noteIdx] = finger;
      }
    }
  };

  // Run sequentially — onnxruntime-web's WASM backend does not support concurrent session.run().
  await applyHandPredictions(leftEntries, true, runtime.left);
  await applyHandPredictions(rightEntries, false, runtime.right);

  const { steps, repairedCount } = retagBlindStepsWithFingersFallback(
    baseSteps,
    fingersByStep,
    handSize,
  );

  return {
    engine: 'lumikey-ai',
    steps,
    repairedCount,
    elapsedMs: nowMs() - startedAt,
    metrics: evaluateFingeringMetricsFallback(steps, handSize),
  };
}
