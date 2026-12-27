/**
 * 盲听盲弹（blindplay）出题器：
 *   1. 统一支持「分句精练（phrase）」、「跟弹全曲（follow）」与「独奏全曲（full）」三态模式；
 *      - 分句：专攻 1 句；
 *      - 跟弹：全曲或 A-B 区间，弹完一句后自动呼吸并示范下一句；
 *      - 独奏：背谱通弹，开局只给基准音而不泄旋律示范；
 *   2. 支持 12 调实时移调（自动重算黑键指法）、A-B 区间循环、错句特训，以及外部导入 `.mid` 曲谱；
 *   3. 判分全部交给 core 的 `summarizeBlindStream`（含音准 + 自适应节奏稳度），回传进度存档。
 */

import {
  BLIND_PIECES,
  SONGS,
  buildCadenceAnchorMidis,
  buildRepertoirePracticeSession,
  compareFingeringSteps,
  compileSongPack,
  evaluateFingeringMetrics,
  planFullSong,
  planParsedPieceFull,
  planParsedPiecePhrase,
  planSongPhrase,
  resolveLocalizedText,
  summarizeBlindStream,
  type AccompanyNoteEvent,
  type BlindHandFocus,
  type BlindPhrasePlan,
  type BlindStep,
  type BlindStepResult,
  type BlindStreamState,
  type CompiledAudioEvent,
  type CoreFingeringEngineId,
  type FingeringDiffSummary,
  type FingeringEngineId,
  type FingeringMetrics,
  type FullSongPlan,
  type HandSize,
  type RepertoireAudioSliceEvent,
  type RepertoireBarPhraseSlice,
  type RepertoireBarsPerPhrase,
  type RepertoireDemoFrame,
  type RepertoireTextureMode,
  type SongPackSpec,
  type SongPhrasePlan,
  type SongPlanOptions,
} from '@yuegan/core';
import { computeWhiteKeyTranspose } from '../course/blind-progression';
import type { BlindPlayLevel, ModuleDef } from '../course/curriculum';
import { songPhraseCueKey, songTitleKey } from '../i18n/domain-labels';
import type { TFunc } from '../i18n/types';
import { pianoEngine } from '../infrastructure/audio/piano-engine';
import {
  getLumikeyLastError,
  getLumikeyLoadState,
  solveWithAcKit,
  solveWithLumikeyAi,
  type ExternalFingeringOutput,
  type LumikeyLoadState,
} from '../infrastructure/fingering/external-engines';
import type { CustomMidiEntry } from '../infrastructure/midi/custom-midi-store';
import { midiEngine } from '../infrastructure/midi/midi-engine';
import * as Progress from '../infrastructure/progress';
import {
  getLoadedPop909Song,
  type LoadedOpenRepertoireSong,
} from '../infrastructure/repertoire/open-repertoire-store';
import { eventsDuration, shiftEvents, type PlaybackEvent } from './playback';
import { playFresh } from './shared';
import type {
  BlindPhraseRange,
  BlindPlayQuestion,
  BlindPlayWindow,
  BlindPracticeScope,
  BlindSongSegmentView,
  BlindStepTiming,
  GenerateContext,
  ItemResult,
} from './types';

// ── Shared Fingering Comparison Bridge ──────────────────────────────────────
export type {
  CoreFingeringEngineId,
  ExternalFingeringOutput,
  FingeringDiffSummary,
  FingeringEngineId,
  FingeringMetrics,
  HandSize,
  LumikeyLoadState,
};

export function getBlindFingeringEnginePref(): FingeringEngineId {
  return Progress.getState().settings.blindFingeringEngine;
}

export function setBlindFingeringEnginePref(engine: FingeringEngineId): void {
  Progress.setBlindFingeringEngine(engine);
}

export function getBlindHandSizePref(): HandSize {
  return Progress.getState().settings.blindHandSize;
}

export function setBlindHandSizePref(handSize: HandSize): void {
  Progress.setBlindHandSize(handSize);
}

function withCoreFingeringOptions<T extends object>(
  options: T,
  fingeringEngine: CoreFingeringEngineId,
  handSize: HandSize,
): T {
  return { ...options, fingeringEngine, handSize };
}

export const evaluateFingeringMetricsBridge = evaluateFingeringMetrics;
export const compareFingeringStepsBridge = compareFingeringSteps;
export const solveWithAcKitBridge = solveWithAcKit;
export const getLumikeyLoadStateBridge = getLumikeyLoadState;
export const getLumikeyLastErrorBridge = getLumikeyLastError;
export const solveWithLumikeyAiBridge = solveWithLumikeyAi;
// ── End Shared Fingering Comparison Bridge ──────────────────────────────────

const pieceCursors = new Map<string, number>();
const levelScopeOverrides = new Map<string, BlindPracticeScope>();
const levelTranspose = new Map<string, number>();
const levelPhraseRange = new Map<string, BlindPhraseRange>();
const levelPhraseSubset = new Map<string, readonly number[]>();
const levelHandFocus = new Map<string, BlindHandFocus>();
const levelTempo = new Map<string, { tempoScale: Progress.BlindTempoScale; autoRamp: boolean }>();
const levelBarsPerPhrase = new Map<string, RepertoireBarsPerPhrase>();
const levelTextureMode = new Map<string, RepertoireTextureMode>();

export function setBlindPieceCursor(pieceId: string, phraseIndex: number): void {
  pieceCursors.set(pieceId, phraseIndex);
}

export function getBlindPieceCursor(pieceId: string): number {
  return pieceCursors.get(pieceId) ?? Progress.getBlindPieceRecord(pieceId).lastPhraseIndex;
}

export function setBlindLevelScope(levelId: string, scope: BlindPracticeScope): void {
  levelScopeOverrides.set(levelId, scope);
}

export function setBlindLevelTranspose(levelId: string, semitones: number): void {
  const clamped = Math.max(-5, Math.min(6, Math.trunc(semitones)));
  levelTranspose.set(levelId, clamped);
}

export function setBlindLevelHandFocus(levelId: string, handFocus: BlindHandFocus): void {
  levelHandFocus.set(levelId, handFocus);
}

export function setBlindLevelTempo(
  levelId: string,
  tempoScale: Progress.BlindTempoScale,
  autoRamp: boolean,
): void {
  levelTempo.set(levelId, { tempoScale, autoRamp });
}

export function setBlindLevelBarsPerPhrase(
  levelId: string,
  bars: RepertoireBarsPerPhrase,
): void {
  levelBarsPerPhrase.set(levelId, bars);
  levelPhraseRange.delete(levelId);
  levelPhraseSubset.delete(levelId);
}

export function setBlindLevelTextureMode(
  levelId: string,
  textureMode: RepertoireTextureMode,
): void {
  levelTextureMode.set(levelId, textureMode);
}

export function setBlindLevelRange(levelId: string, range: BlindPhraseRange | null): void {
  if (range === null) {
    levelPhraseRange.delete(levelId);
  } else {
    levelPhraseRange.set(levelId, range);
  }
  levelPhraseSubset.delete(levelId);
}

export function setBlindLevelSubset(levelId: string, indices: readonly number[] | null): void {
  if (indices === null || indices.length === 0) {
    levelPhraseSubset.delete(levelId);
  } else {
    levelPhraseSubset.set(levelId, [...new Set(indices)].sort((a, b) => a - b));
  }
}

export function clearBlindLevelScopes(): void {
  levelScopeOverrides.clear();
  levelTranspose.clear();
  levelPhraseRange.clear();
  levelPhraseSubset.clear();
  levelHandFocus.clear();
  levelTempo.clear();
  levelBarsPerPhrase.clear();
  levelTextureMode.clear();
}

export function buildTimedEventsForSteps(
  steps: BlindPhrasePlan['steps'],
  beatSec: number,
  leadInAccompany?: readonly AccompanyNoteEvent[],
): { events: PlaybackEvent[]; timingsMs: BlindStepTiming[] } {
  const events: PlaybackEvent[] = [];
  const timingsMs: BlindStepTiming[] = [];
  let cursorSec = 0;

  if (leadInAccompany !== undefined && leadInAccompany.length > 0) {
    let leadMax = 0;
    for (const acc of leadInAccompany) {
      const at = acc.offsetBeats * beatSec;
      const dur = Math.max(0.08, acc.durBeats * beatSec * 0.9);
      events.push({ midi: acc.target.midi, at, dur, vel: 0.55 });
      leadMax = Math.max(leadMax, at + acc.durBeats * beatSec);
    }
    cursorSec = leadMax;
  }

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    const beats = step.durBeats ?? 1;
    const stepSec = beats * beatSec;
    const rhMidis = step.notes.filter((n) => n.hand === 'R').map((n) => n.midi);
    const lhMidis = step.notes.filter((n) => n.hand === 'L').map((n) => n.midi);
    // 赋予真实钢琴强弱起伏：句首与长切分音突出歌唱性，短十六分经过音轻快灵巧
    const isLast = i === steps.length - 1;
    const vel =
      i === 0
        ? 0.9
        : isLast
          ? 0.8
          : beats >= 1.5
            ? 0.94
            : beats <= 0.6
              ? 0.74
              : 0.85;
    // 右手时长严格受自身步长约束（即使 tempoScale = 1.15 也不与下一步重叠）
    const rhDur = Math.max(0.06, stepSec * 0.98);
    let rhDurMs: number | undefined;
    if (rhMidis.length > 0) {
      rhDurMs = Math.round(rhDur * 1000);
      events.push(
        rhMidis.length === 1
          ? { midi: rhMidis[0] as number, at: cursorSec, dur: rhDur, vel }
          : { midis: rhMidis, at: cursorSec, dur: rhDur, vel },
      );
    }
    let lhDurMs: number | undefined;
    if (lhMidis.length > 0) {
      // 左手低音/琶音保持共鸣至下一个左手音出现（上限 6 个八分拍），还原真实钢琴半踏板温暖托底
      let lhHoldBeats = beats;
      for (let j = i + 1; j < steps.length && lhHoldBeats < 6; j += 1) {
        if (steps[j]!.notes.some((n) => n.hand === 'L')) {
          break;
        }
        lhHoldBeats += steps[j]!.durBeats ?? 1;
      }
      const lhDur = Math.max(0.06, Math.min(6, lhHoldBeats) * beatSec * 0.98);
      lhDurMs = Math.round(lhDur * 1000);
      const lhVel = rhMidis.length > 0 ? vel * 0.78 : vel;
      events.push(
        lhMidis.length === 1
          ? { midi: lhMidis[0] as number, at: cursorSec, dur: lhDur, vel: lhVel }
          : { midis: lhMidis, at: cursorSec, dur: lhDur, vel: lhVel },
      );
    }
    if (step.accompany !== undefined && step.accompany.length > 0) {
      for (const acc of step.accompany) {
        events.push({
          midi: acc.target.midi,
          at: cursorSec + acc.offsetBeats * beatSec,
          dur: Math.max(0.08, acc.durBeats * beatSec * 0.98),
          vel: 0.54,
        });
      }
    }
    timingsMs.push({
      startMs: Math.round(cursorSec * 1000),
      durMs: Math.round(stepSec * 1000),
      ...(rhDurMs !== undefined ? { rhDurMs } : {}),
      ...(lhDurMs !== undefined ? { lhDurMs } : {}),
    });
    cursorSec += stepSec;
  }

  return { events, timingsMs };
}

const KEY_SIG_PITCH_CLASS: Readonly<Record<string, number>> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
  CB: 11,
};

const KEY_SIG_PC_NAMES: readonly string[] = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
];

const BUILTIN_MINOR_SONG_IDS = new Set<string>(['fur_elise', 'greensleeves']);

function parseKeySignatureRootMidi(rawKey: string | undefined): number {
  if (rawKey === undefined) return 60;
  const trimmed = rawKey.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') return 60;
  const head = (trimmed.split(':')[0] ?? trimmed).trim();
  const match = /^([A-Ga-g])([#b♯♭]?)/.exec(head);
  if (match === null) return 60;
  const letter = (match[1] ?? 'C').toUpperCase();
  const accRaw = match[2] ?? '';
  const acc = accRaw === '♯' ? '#' : accRaw === '♭' ? 'B' : accRaw.toUpperCase();
  const pc = KEY_SIG_PITCH_CLASS[`${letter}${acc}`];
  return pc === undefined ? 60 : 60 + pc;
}

function keySignatureFromRootAndMode(keyRoot: number, isMinor: boolean): string {
  const pc = (((Math.round(keyRoot) % 12) + 12) % 12);
  const name = KEY_SIG_PC_NAMES[pc] ?? 'C';
  return `${name}:${isMinor ? 'min' : 'maj'}`;
}

function isMinorBuiltInPiece(pieceId: string, songId: string): boolean {
  if (BUILTIN_MINOR_SONG_IDS.has(songId)) return true;
  return /-([a-g](?:#|b)?)m$/i.test(pieceId);
}

function isStepSkipped(stepResult: BlindStepResult | undefined): boolean {
  return stepResult?.skipped === true;
}

/**
 * 构造约 0.86 秒的 I–V–I（或小调 i–V–i）温暖立调终止式，帮助听觉先锚定调性中心。
 * 和弦声部音高由 `@yuegan/core` 的 `buildCadenceAnchorMidis` 给出，本层只负责播放时序与力度。
 */
export function cadenceAnchorEvents(keyRoot: number, isMinor = false): PlaybackEvent[] {
  const [tonic, dominant, resolve] = buildCadenceAnchorMidis(keyRoot, isMinor);
  if (tonic === undefined || dominant === undefined || resolve === undefined) {
    return [];
  }
  return [
    { midis: tonic, at: 0, dur: 0.24, vel: 0.44 },
    { midis: dominant, at: 0.26, dur: 0.24, vel: 0.48 },
    { midis: resolve, at: 0.52, dur: 0.34, vel: 0.52 },
  ];
}

function anchorEventsFromPlan(plan: BlindPhrasePlan, isMinor = false): PlaybackEvent[] {
  return cadenceAnchorEvents(plan.keyRoot, isMinor);
}

function segmentIndexForStep(
  segments: readonly BlindSongSegmentView[],
  stepIndex: number,
): number {
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (stepIndex >= seg.startStep && stepIndex < seg.endStep) {
      return i;
    }
  }
  return Math.max(0, segments.length - 1);
}

interface UnifiedBlindPieceInput {
  readonly levelId: string;
  readonly pieceId: string;
  readonly moduleId: string;
  readonly levelIdx: number;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly defaultHandFocus?: BlindHandFocus;
  readonly defaultScope: BlindPracticeScope;
  readonly rawKeyRoot?: number;
  readonly keySignature?: string;
  readonly songTitle: string;
  readonly prompt: string;
  readonly howTo: string;
  readonly totalPhrases: number;
  readonly cueForPhrase: (phraseId: string, phraseIndex: number) => string;
  readonly beatSec: number;
  readonly planSingle: (
    phraseIndex: number,
    semitones: number,
    handFocus: BlindHandFocus,
    fingeringEngine?: CoreFingeringEngineId,
    handSize?: HandSize,
  ) => SongPhrasePlan;
  readonly planSequence: (options: SongPlanOptions) => FullSongPlan;
  readonly phraseIds: readonly string[];
  readonly songPack?: SongPackSpec;
}

function compiledAudioToPlayback(events: readonly CompiledAudioEvent[]): PlaybackEvent[] {
  return events.map((ev) =>
    ev.midis.length === 1
      ? { midi: ev.midis[0] as number, at: ev.atSec, dur: ev.durSec, vel: ev.vel }
      : { midis: ev.midis, at: ev.atSec, dur: ev.durSec, vel: ev.vel },
  );
}

function buildBlindQuestion(
  input: UnifiedBlindPieceInput,
  ctx: GenerateContext,
): BlindPlayQuestion {
  const saved = Progress.getBlindPieceRecord(input.pieceId);
  const scope: BlindPracticeScope =
    levelScopeOverrides.get(input.levelId) ?? saved.scope ?? input.defaultScope;
  const transposeSemitones = levelTranspose.get(input.levelId) ?? saved.transposeSemitones;
  const activeRange = levelPhraseRange.get(input.levelId) ?? null;
  const activeSubset = levelPhraseSubset.get(input.levelId) ?? null;
  const handFocus: BlindHandFocus =
    input.hands === 'both'
      ? (levelHandFocus.get(input.levelId) ?? saved.handFocus ?? input.defaultHandFocus ?? 'rh')
      : input.hands;
  const effectiveHands: 'rh' | 'lh' | 'both' =
    input.hands === 'both' ? handFocus : input.hands;
  const isMinor = (input.keySignature ?? '').toLowerCase().includes('min');
  const tempoPref = levelTempo.get(input.levelId);
  const tempoScale =
    tempoPref?.tempoScale ?? Progress.getEffectiveBlindTempoScale(input.pieceId, input.hands);
  const autoRamp = tempoPref?.autoRamp ?? saved.autoRamp;
  const baseEffectiveBeatSec = input.beatSec / tempoScale;
  const initialFingeringEngine = getBlindFingeringEnginePref();
  const initialHandSize = getBlindHandSizePref();
  const initialCoreEngine: CoreFingeringEngineId =
    initialFingeringEngine === 'classic-v2' ? 'classic-v2' : 'ergonomic-v3';

  if (scope === 'follow' || scope === 'full') {
    const planOptions: SongPlanOptions = withCoreFingeringOptions(
      {
        transposeSemitones,
        handFocus,
        ...(activeSubset !== null && activeSubset.length > 0
          ? { phraseIndices: activeSubset }
          : activeRange !== null
            ? { startPhrase: activeRange.start, endPhrase: activeRange.end }
            : {}),
      },
      initialCoreEngine,
      initialHandSize,
    );
    const fullPlan = input.planSequence(planOptions);
    const plan: BlindPhrasePlan = {
      keyRoot: fullPlan.keyRoot,
      anchors: fullPlan.anchors,
      steps: fullPlan.steps,
      keyRange: fullPlan.keyRange,
      ...(fullPlan.leadInAccompany === undefined ? {} : { leadInAccompany: fullPlan.leadInAccompany }),
      pieceHands: input.hands,
    };
    const segments: BlindSongSegmentView[] = fullPlan.segments.map((seg) => ({
      phraseIndex: seg.phraseIndex,
      phraseId: seg.phraseId,
      cue: input.cueForPhrase(seg.phraseId, seg.phraseIndex),
      startStep: seg.startStep,
      endStep: seg.endStep,
    }));
    const anchorEvents = anchorEventsFromPlan(plan, isMinor);
    const anchorLeadSec = eventsDuration(anchorEvents) + 0.35;
    const compiled =
      input.songPack !== undefined
        ? compileSongPack(input.songPack, {
            transposeSemitones,
            handFocus,
            tempoScale,
            phraseIndices: fullPlan.segments.map((s) => s.phraseIndex),
          })
        : null;
    const effectiveBeatSec = compiled !== null ? compiled.beatSec : baseEffectiveBeatSec;
    const timingsMs: BlindStepTiming[] =
      compiled !== null
        ? compiled.animationFrames.map((f) => ({ startMs: f.startMs, durMs: f.durMs }))
        : buildTimedEventsForSteps(plan.steps, effectiveBeatSec, plan.leadInAccompany).timingsMs;
    const compiledFullEvents = compiled !== null ? compiledAudioToPlayback(compiled.audioEvents) : null;

    const hasLeadIn =
      (plan.leadInAccompany?.length ?? 0) > 0 ||
      (compiled !== null && compiled.audioEvents.some((ev) => ev.stepIndex === -1));
    let activeWindow: BlindPlayWindow | null = null;

    const readDemoElapsedMs = (): number | null => {
      if (activeWindow === null) return null;
      const hwElapsed =
        pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
      const elapsed =
        hwElapsed !== null
          ? hwElapsed
          : (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
            activeWindow.startedAtPerfMs;
      return elapsed - activeWindow.phraseStartOffsetMs + activeWindow.baseStartMs;
    };

    const sliceEventsFrom = (
      fromStep: number,
      toStepExclusive: number,
      includeAnchor: boolean,
    ): PlaybackEvent[] => {
      let events: PlaybackEvent[];
      if (compiled !== null && compiledFullEvents !== null) {
        const baseSec =
          fromStep === 0 && hasLeadIn ? 0 : (timingsMs[fromStep]?.startMs ?? 0) / 1000;
        events = compiled.audioEvents
          .filter(
            (ev) =>
              (ev.stepIndex >= fromStep && ev.stepIndex < toStepExclusive) ||
              (fromStep === 0 && ev.stepIndex === -1),
          )
          .map((ev) => {
            const shiftedAt = Math.max(0, ev.atSec - baseSec);
            return ev.midis.length === 1
              ? { midi: ev.midis[0] as number, at: shiftedAt, dur: ev.durSec, vel: ev.vel }
              : { midis: ev.midis, at: shiftedAt, dur: ev.durSec, vel: ev.vel };
          });
      } else {
        const slicedSteps = plan.steps.slice(fromStep, toStepExclusive);
        events = buildTimedEventsForSteps(
          slicedSteps,
          effectiveBeatSec,
          fromStep === 0 ? plan.leadInAccompany : undefined,
        ).events;
      }
      const leadSec = includeAnchor ? anchorLeadSec : 0;
      return includeAnchor ? [...anchorEvents, ...shiftEvents(events, leadSec)] : events;
    };

    const launchRange = (
      fromStep: number,
      toStepExclusive: number,
      includeAnchor: boolean,
    ): Promise<void> => {
      const leadSec = includeAnchor ? anchorLeadSec : 0;
      const baseStartMs =
        fromStep === 0 && hasLeadIn ? 0 : (timingsMs[fromStep]?.startMs ?? 0);
      activeWindow = {
        fromStep,
        toStepExclusive,
        phraseStartOffsetMs: Math.round(leadSec * 1000),
        baseStartMs,
        startedAtPerfMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      };
      return playFresh(ctx, sliceEventsFrom(fromStep, toStepExclusive, includeAnchor));
    };

    return {
      kind: 'blindplay',
      levelId: input.levelId,
      pieceId: fullPlan.pieceId,
      scope,
      moduleId: input.moduleId,
      levelIdx: input.levelIdx,
      songTitle: input.songTitle,
      phraseCue: segments[0]?.cue ?? '',
      phraseIndex: 0,
      totalPhrases: fullPlan.totalPhrases,
      segments,
      phraseStartOffsetMs: Math.round(anchorLeadSec * 1000),
      stepTimingsMs: timingsMs,
      prompt: input.prompt,
      howTo: input.howTo,
      plan,
      hands: effectiveHands,
      pieceHands: input.hands,
      handFocus,
      tempoScale,
      autoRamp,
      transposeSemitones,
      effectiveKeyRoot: fullPlan.keyRoot,
      rawKeyRoot: input.rawKeyRoot ?? fullPlan.keyRoot - transposeSemitones,
      ...(input.keySignature === undefined ? {} : { keySignature: input.keySignature }),
      phraseRange: activeRange,
      isSubsetDrill: activeSubset !== null && activeSubset.length > 0,
      initialFingeringEngine,
      initialHandSize,
      computeCoreFingeringVariant: (engine, handSize) => {
        const variantOptions = withCoreFingeringOptions(
          {
            transposeSemitones,
            handFocus,
            ...(activeSubset !== null && activeSubset.length > 0
              ? { phraseIndices: activeSubset }
              : activeRange !== null
                ? { startPhrase: activeRange.start, endPhrase: activeRange.end }
                : {}),
          },
          engine,
          handSize,
        );
        return input.planSequence(variantOptions).steps;
      },
      beatSec: effectiveBeatSec,
      getPlayWindow: () => activeWindow,
      getDemoElapsedMs: readDemoElapsedMs,
      play: () => {
        if (scope === 'full') {
          activeWindow = null;
          return playFresh(ctx, anchorEvents);
        }
        const firstSeg = segments[0];
        return launchRange(0, firstSeg?.endStep ?? plan.steps.length, true);
      },
      playAtStep: (stepIndex: number) => {
        if (scope === 'full') {
          activeWindow = null;
          return playFresh(ctx, anchorEvents);
        }
        const segIdx = segmentIndexForStep(segments, stepIndex);
        const seg = segments[segIdx];
        if (seg === undefined) return Promise.resolve();
        return launchRange(seg.startStep, seg.endStep, stepIndex === 0);
      },
      playCurrentSegmentOnly: (stepIndex: number) => {
        const segIdx = segmentIndexForStep(segments, stepIndex);
        const seg = segments[segIdx];
        if (seg === undefined) return Promise.resolve();
        return launchRange(seg.startStep, seg.endStep, false);
      },
      playFullDemo: (fromStep = 0) => {
        const clampedFrom = Math.max(0, Math.min(plan.steps.length - 1, fromStep));
        return launchRange(clampedFrom, plan.steps.length, clampedFrom === 0);
      },
      playPhraseOnly: () => launchRange(0, plan.steps.length, false),
      playAnchorOnly: () => playFresh(ctx, anchorEvents),
      playStepAudio: (stepIndex: number) => {
        const step = plan.steps[stepIndex];
        if (step === undefined) return Promise.resolve();
        const midis = step.notes.map((n) => n.midi);
        return playFresh(ctx, [{ midis, at: 0, dur: 0.7 }]);
      },
      playStepAccompany: (stepIndex: number) => {
        const step = plan.steps[stepIndex];
        const acc = step?.accompany;
        if (acc === undefined || acc.length === 0) return;
        pianoEngine.overlayEvents(
          acc.map((a) => ({
            midi: a.target.midi,
            at: a.offsetBeats * effectiveBeatSec,
            dur: Math.max(0.24, a.durBeats * effectiveBeatSec * 0.92),
            vel: 0.52,
          })),
        );
      },
      grade(stream: BlindStreamState, elapsedMs?: number) {
        const summary = summarizeBlindStream(stream, elapsedMs, {
          expectedEighthBeatMs: effectiveBeatSec * 1000,
          expectedHoldMsByStep: timingsMs.map((tm) => tm.durMs),
        });
        const itemResults: ItemResult[] = [{ key: `bp:L${input.levelIdx}`, correct: summary.isCorrect }];
        const phraseCleanMap = new Map<string, boolean>();
        const phraseResults: { phraseIndex: number; clean: boolean }[] = [];
        for (const seg of segments) {
          let anyEvaluated = false;
          let segClean = true;
          for (let i = seg.startStep; i < seg.endStep; i += 1) {
            const stepRes = summary.stepResults[i];
            if (isStepSkipped(stepRes)) continue;
            anyEvaluated = true;
            if (stepRes?.clean !== true) {
              segClean = false;
              break;
            }
          }
          if (!anyEvaluated) continue;
          phraseCleanMap.set(seg.phraseId, (phraseCleanMap.get(seg.phraseId) ?? true) && segClean);
          phraseResults.push({ phraseIndex: seg.phraseIndex, clean: segClean });
        }
        for (const [phraseId, clean] of phraseCleanMap) {
          itemResults.push({ key: `bp:p:${phraseId}`, correct: clean });
        }
        const fingerMap = new Map<string, boolean>();
        plan.steps.forEach((step, idx) => {
          const stepRes = summary.stepResults[idx];
          if (isStepSkipped(stepRes)) return;
          const clean = stepRes?.clean === true;
          for (const note of step.notes) {
            const fk = `bp:f:${note.hand}${note.finger}`;
            fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
          }
        });
        for (const [key, correct] of fingerMap) {
          itemResults.push({ key, correct });
        }
        Progress.recordBlindAttempt(fullPlan.pieceId, {
          tier: Progress.getEffectiveBlindTier(fullPlan.pieceId, input.hands),
          accuracyPct: summary.firstTryAccuracyPct,
          speedNpm: summary.notesPerMinute,
          rhythmPct: summary.rhythmScorePct,
          phraseResults,
        });
        if (activeRange === null && (activeSubset === null || activeSubset.length === 0)) {
          Progress.updateBlindPiecePrefs(fullPlan.pieceId, { lastPhraseIndex: 0 });
        }
        return {
          result: {
            correct: summary.isCorrect,
            itemResults,
            confusion: null,
          },
          summary,
        };
      },
    };
  }

  // 分句精练模式
  const currentIdx = getBlindPieceCursor(input.pieceId);
  const plan: SongPhrasePlan = input.planSingle(
    currentIdx,
    transposeSemitones,
    handFocus,
    initialCoreEngine,
    initialHandSize,
  );
  pieceCursors.set(input.pieceId, plan.phraseIndex);
  Progress.updateBlindPiecePrefs(plan.pieceId, { lastPhraseIndex: plan.phraseIndex });

  const anchorEvents = anchorEventsFromPlan(plan, isMinor);
  const compiledSingle =
    input.songPack !== undefined
      ? compileSongPack(input.songPack, {
          transposeSemitones,
          handFocus,
          tempoScale,
          phraseIndices: [plan.phraseIndex],
        })
      : null;
  const effectiveBeatSec = compiledSingle !== null ? compiledSingle.beatSec : baseEffectiveBeatSec;
  const builtSingle =
    compiledSingle !== null
      ? {
          events: compiledAudioToPlayback(compiledSingle.audioEvents),
          timingsMs: compiledSingle.animationFrames.map((f) => ({ startMs: f.startMs, durMs: f.durMs })),
        }
      : buildTimedEventsForSteps(plan.steps, effectiveBeatSec, plan.leadInAccompany);
  const { events: phraseEvents, timingsMs } = builtSingle;
  const phraseStartSec = eventsDuration(anchorEvents) + 0.35;
  const fullEvents: PlaybackEvent[] = [
    ...anchorEvents,
    ...shiftEvents(phraseEvents, phraseStartSec),
  ];
  const segments: BlindSongSegmentView[] = input.phraseIds.map((phraseId, idx) => ({
    phraseIndex: idx,
    phraseId,
    cue: input.cueForPhrase(phraseId, idx),
    startStep: idx === plan.phraseIndex ? 0 : -1,
    endStep: idx === plan.phraseIndex ? plan.steps.length : -1,
  }));

  let activeWindow: BlindPlayWindow | null = null;
  const readSingleDemoElapsedMs = (): number | null => {
    if (activeWindow === null) return null;
    const hwElapsed =
      pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
    const elapsed =
      hwElapsed !== null
        ? hwElapsed
        : (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
          activeWindow.startedAtPerfMs;
    return elapsed - activeWindow.phraseStartOffsetMs;
  };
  const launchSingle = (withAnchor: boolean): Promise<void> => {
    activeWindow = {
      fromStep: 0,
      toStepExclusive: plan.steps.length,
      phraseStartOffsetMs: withAnchor ? Math.round(phraseStartSec * 1000) : 0,
      baseStartMs: 0,
      startedAtPerfMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    return playFresh(ctx, withAnchor ? fullEvents : phraseEvents);
  };

  return {
    kind: 'blindplay',
    levelId: input.levelId,
    pieceId: plan.pieceId,
    scope: 'phrase',
    moduleId: input.moduleId,
    levelIdx: input.levelIdx,
    songTitle: input.songTitle,
    phraseCue: input.cueForPhrase(plan.phraseId, plan.phraseIndex),
    phraseIndex: plan.phraseIndex,
    totalPhrases: plan.totalPhrases,
    segments,
    phraseStartOffsetMs: Math.round(phraseStartSec * 1000),
    stepTimingsMs: timingsMs,
    prompt: input.prompt,
    howTo: input.howTo,
    plan,
    hands: effectiveHands,
    pieceHands: input.hands,
    handFocus,
    tempoScale,
    autoRamp,
    transposeSemitones,
    effectiveKeyRoot: plan.keyRoot,
    rawKeyRoot: input.rawKeyRoot ?? plan.keyRoot - transposeSemitones,
    ...(input.keySignature === undefined ? {} : { keySignature: input.keySignature }),
    phraseRange: null,
    isSubsetDrill: false,
    initialFingeringEngine,
    initialHandSize,
    computeCoreFingeringVariant: (engine, handSize) =>
      input.planSingle(plan.phraseIndex, transposeSemitones, handFocus, engine, handSize).steps,
    beatSec: effectiveBeatSec,
    getPlayWindow: () => activeWindow,
    getDemoElapsedMs: readSingleDemoElapsedMs,
    play: () => launchSingle(true),
    playAtStep: () => launchSingle(true),
    playCurrentSegmentOnly: () => launchSingle(false),
    playFullDemo: () => launchSingle(false),
    playPhraseOnly: () => launchSingle(false),
    playAnchorOnly: () => playFresh(ctx, anchorEvents),
    playStepAudio: (stepIndex: number) => {
      const step = plan.steps[stepIndex];
      if (step === undefined) return Promise.resolve();
      const midis = step.notes.map((n) => n.midi);
      return playFresh(ctx, [{ midis, at: 0, dur: 0.7 }]);
    },
    playStepAccompany: (stepIndex: number) => {
      const step = plan.steps[stepIndex];
      const acc = step?.accompany;
      if (acc === undefined || acc.length === 0) return;
      pianoEngine.overlayEvents(
        acc.map((a) => ({
          midi: a.target.midi,
          at: a.offsetBeats * effectiveBeatSec,
          dur: Math.max(0.24, a.durBeats * effectiveBeatSec * 0.92),
          vel: 0.52,
        })),
      );
    },
    grade(stream: BlindStreamState, elapsedMs?: number) {
      const summary = summarizeBlindStream(stream, elapsedMs, {
        expectedEighthBeatMs: effectiveBeatSec * 1000,
        expectedHoldMsByStep: timingsMs.map((tm) => tm.durMs),
      });
      const itemResults: ItemResult[] = [
        { key: `bp:L${input.levelIdx}`, correct: summary.isCorrect },
        { key: `bp:p:${plan.phraseId}`, correct: summary.isCorrect },
      ];
      const fingerMap = new Map<string, boolean>();
      plan.steps.forEach((step, idx) => {
        const stepRes = summary.stepResults[idx];
        if (isStepSkipped(stepRes)) return;
        const clean = stepRes?.clean === true;
        for (const note of step.notes) {
          const fk = `bp:f:${note.hand}${note.finger}`;
          fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
        }
      });
      for (const [key, correct] of fingerMap) {
        itemResults.push({ key, correct });
      }
      Progress.recordBlindAttempt(plan.pieceId, {
        tier: Progress.getEffectiveBlindTier(plan.pieceId, input.hands),
        accuracyPct: summary.firstTryAccuracyPct,
        speedNpm: summary.notesPerMinute,
        rhythmPct: summary.rhythmScorePct,
        phraseResults: [{ phraseIndex: plan.phraseIndex, clean: summary.isCorrect }],
      });
      return {
        result: {
          correct: summary.isCorrect,
          itemResults,
          confusion: null,
        },
        summary,
      };
    },
  };
}

export interface OpenRepertoireQuestionOptions {
  readonly levelId?: string;
  readonly pieceId?: string;
  readonly levelIdx?: number;
  readonly defaultHands?: BlindHandFocus;
  readonly defaultScope?: BlindPracticeScope;
  readonly defaultBarsPerPhrase?: RepertoireBarsPerPhrase;
  readonly defaultTextureMode?: RepertoireTextureMode;
  readonly promptKey?: string;
  readonly howToKey?: string;
}

export function simplifyPop909Chord(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') {
    return '';
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx < 0) {
    return trimmed;
  }
  const root = trimmed.slice(0, colonIdx);
  const tail = trimmed.slice(colonIdx + 1);
  const slashIdx = tail.indexOf('/');
  const qualRaw = slashIdx >= 0 ? tail.slice(0, slashIdx) : tail;
  const bassPart = slashIdx >= 0 ? tail.slice(slashIdx) : '';
  const parenIdx = qualRaw.indexOf('(');
  const baseQual = parenIdx >= 0 ? qualRaw.slice(0, parenIdx) : qualRaw;
  const extPart = parenIdx >= 0 ? qualRaw.slice(parenIdx) : '';

  let shortQual: string;
  switch (baseQual) {
    case 'maj':
      shortQual = '';
      break;
    case 'min':
      shortQual = 'm';
      break;
    case 'hdim7':
      shortQual = 'm7b5';
      break;
    case 'minmaj7':
      shortQual = 'mM7';
      break;
    default:
      shortQual = baseQual;
      break;
  }
  return `${root}${shortQual}${extPart}${bassPart}`;
}

export function formatChordProgressionShort(
  chords: readonly string[],
  maxCount = 4,
): string {
  const simplified: string[] = [];
  for (const ch of chords) {
    const clean = simplifyPop909Chord(ch);
    if (clean.length > 0 && simplified[simplified.length - 1] !== clean) {
      simplified.push(clean);
    }
  }
  return simplified.slice(0, maxCount).join(' → ');
}

function formatRepertoireSliceCue(
  slice: Omit<RepertoireBarPhraseSlice, 'startStep' | 'endStep'>,
  t: TFunc,
): string {
  const barLabel =
    slice.startBar === slice.endBar
      ? t('blindplay.repertoire.barSingle', { bar: slice.startBar })
      : t('blindplay.repertoire.barRange', { start: slice.startBar, end: slice.endBar });
  const isChorus = slice.isChorusHighlight || slice.musicalSection === 'chorus';
  const roleTag = isChorus
    ? `★${t('blindplay.section.chorus')}`
    : slice.musicalSection !== undefined
      ? t(`blindplay.section.${slice.musicalSection}`)
      : slice.sectionRole === 'intro-bridge'
        ? t('blindplay.repertoire.roleBridge')
        : slice.sectionRole === 'accompaniment'
          ? t('blindplay.repertoire.roleAccomp')
          : null;
  return [barLabel, ...(roleTag === null ? [] : [roleTag])].join(' · ');
}

function repertoireAudioToPlayback(
  events: readonly RepertoireAudioSliceEvent[],
): PlaybackEvent[] {
  return events.map((ev) => ({
    midi: ev.midi,
    at: ev.atSec,
    dur: ev.durSec,
    vel: ev.vel,
  }));
}

/**
 * 简版单音模式（melody）下平衡演示音频：保留原曲伴奏音高作为低音量背景铺底（vel ≤ 0.16），
 * 同时把当前阶段实际要弹的练习音拉到前景（vel ≥ 0.92），确保听感清晰不喧宾夺主；
 * 若某个练习音在 ±60ms 内未命中原始事件，则补发一条干净的前景事件。
 */
function balanceMelodyDemoAudio(
  rawEvents: readonly PlaybackEvent[],
  steps: readonly BlindStep[],
  stepStartSecList: readonly number[],
  stepDurSecList: readonly number[],
  stepLhDurSecList: readonly (number | undefined)[],
  stepRhDurSecList: readonly (number | undefined)[],
): PlaybackEvent[] {
  const out: PlaybackEvent[] = rawEvents.map((ev) => ({
    ...ev,
    vel: Math.min(ev.vel ?? 0.5, 0.16),
  }));
  const MATCH_WINDOW_SEC = 0.06;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const startSec = stepStartSecList[i];
    if (step === undefined || startSec === undefined) continue;
    const defaultDur = stepDurSecList[i] ?? 0.25;
    for (const n of step.notes) {
      let bestIdx = -1;
      let bestDelta = MATCH_WINDOW_SEC + 1e-6;
      for (let j = 0; j < rawEvents.length; j += 1) {
        const ev = out[j]!;
        if (ev.midi !== n.midi) continue;
        const delta = Math.abs(ev.at - startSec);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIdx = j;
        }
      }
      if (bestIdx >= 0) {
        const rawMatch = rawEvents[bestIdx]!;
        out[bestIdx] = {
          ...out[bestIdx]!,
          vel: Math.max(rawMatch.vel ?? 0.85, 0.92),
        };
      } else {
        const handDur =
          n.hand === 'L'
            ? (stepLhDurSecList[i] ?? defaultDur)
            : (stepRhDurSecList[i] ?? defaultDur);
        out.push({
          midi: n.midi,
          at: startSec,
          dur: Math.max(0.05, handDur),
          vel: 0.92,
        });
      }
    }
  }

  out.sort((a, b) => a.at - b.at || (a.midi ?? 0) - (b.midi ?? 0));
  return out;
}

export function generateOpenRepertoireBlindPlay(
  mod: ModuleDef,
  loaded: LoadedOpenRepertoireSong,
  options: OpenRepertoireQuestionOptions,
  ctx: GenerateContext,
): BlindPlayQuestion {
  const levelId = options.levelId ?? loaded.pieceId;
  const pieceId = options.pieceId ?? loaded.pieceId;
  const levelIdx = options.levelIdx ?? -1;
  const saved = Progress.getBlindPieceRecord(pieceId);
  const settings = Progress.getState().settings;

  const scope: BlindPracticeScope =
    levelScopeOverrides.get(levelId) ??
    saved.scope ??
    options.defaultScope ??
    settings.blindRepertoireScope;
  const barsPerPhrase: RepertoireBarsPerPhrase =
    levelBarsPerPhrase.get(levelId) ??
    saved.barsPerPhrase ??
    options.defaultBarsPerPhrase ??
    settings.blindBarsPerPhrase;
  const handFocus: BlindHandFocus =
    levelHandFocus.get(levelId) ?? saved.handFocus ?? options.defaultHands ?? 'rh';
  const defaultTexture: RepertoireTextureMode = options.defaultTextureMode ?? 'melody';
  const textureMode: RepertoireTextureMode =
    levelTextureMode.get(levelId) ?? saved.textureMode ?? defaultTexture;
  const rawKeyRoot = parseKeySignatureRootMidi(loaded.meta.key);
  const isMinor = (loaded.meta.key ?? '').toLowerCase().includes('min');
  const whiteKeyInfo = computeWhiteKeyTranspose(rawKeyRoot, loaded.meta.key);
  const explicitLevelTranspose = levelTranspose.get(levelId);
  const transposeSemitones =
    explicitLevelTranspose !== undefined
      ? explicitLevelTranspose
      : saved.transposeExplicit === true
        ? saved.transposeSemitones
        : whiteKeyInfo.needsFriendlyKey
          ? whiteKeyInfo.semitones
          : saved.transposeSemitones;
  const tempoPref = levelTempo.get(levelId);
  const tempoScale = tempoPref?.tempoScale ?? saved.tempoScale;
  const autoRamp = tempoPref?.autoRamp ?? saved.autoRamp;
  const activeRange = levelPhraseRange.get(levelId) ?? null;
  const activeSubset = levelPhraseSubset.get(levelId) ?? null;
  const initialFingeringEngine = getBlindFingeringEnginePref();
  const initialHandSize = getBlindHandSizePref();
  const initialCoreEngine: CoreFingeringEngineId =
    initialFingeringEngine === 'classic-v2' ? 'classic-v2' : 'ergonomic-v3';

  const songTitle =
    loaded.meta.artist.trim().length > 0
      ? `${loaded.meta.title} · ${loaded.meta.artist}`
      : loaded.meta.title;
  const prompt = ctx.t(options.promptKey ?? mod.promptKey);
  const howTo = ctx.t(options.howToKey ?? mod.howToKey ?? mod.tipKey);

  if (scope === 'follow' || scope === 'full') {
    const phraseIndices =
      activeSubset !== null && activeSubset.length > 0
        ? activeSubset
        : activeRange !== null
          ? Array.from(
              { length: Math.max(1, activeRange.end - activeRange.start + 1) },
              (_, i) => activeRange.start + i,
            )
          : undefined;
    const rep = buildRepertoirePracticeSession(
      loaded.performance,
      loaded.meta,
      loaded.annotation,
      withCoreFingeringOptions(
        {
          barsPerPhrase,
          handFocus,
          textureMode,
          transposeSemitones,
          tempoScale,
          ...(phraseIndices === undefined ? {} : { phraseIndices }),
        },
        initialCoreEngine,
        initialHandSize,
      ),
    );
    const fullPlan = rep.plan;
    const pieceHands: 'rh' | 'lh' | 'both' = rep.pieceHands;
    const effectiveHands: 'rh' | 'lh' | 'both' = pieceHands === 'both' ? handFocus : pieceHands;
    const plan: BlindPhrasePlan = {
      keyRoot: fullPlan.keyRoot,
      anchors: fullPlan.anchors,
      steps: fullPlan.steps,
      keyRange: fullPlan.keyRange,
      ...(fullPlan.leadInAccompany === undefined
        ? {}
        : { leadInAccompany: fullPlan.leadInAccompany }),
      pieceHands,
    };

    const cueByPhraseIdx = new Map<number, string>();
    for (const metaSlice of rep.allSlicesMeta) {
      cueByPhraseIdx.set(metaSlice.phraseIndex, formatRepertoireSliceCue(metaSlice, ctx.t));
    }
    const segments: BlindSongSegmentView[] = rep.slices.map((slice) => ({
      phraseIndex: slice.phraseIndex,
      phraseId: slice.phraseId,
      cue: cueByPhraseIdx.get(slice.phraseIndex) ?? formatRepertoireSliceCue(slice, ctx.t),
      startStep: slice.startStep,
      endStep: slice.endStep,
      startBar: slice.startBar,
      endBar: slice.endBar,
      musicalSection: slice.musicalSection,
      noteCount: slice.noteCount,
      difficulty: slice.difficulty,
      isChorusHighlight: slice.isChorusHighlight || slice.musicalSection === 'chorus',
      shortChords: formatChordProgressionShort(slice.chords, 3),
      ...(slice.barOffsetMs === undefined ? {} : { barOffsetMs: slice.barOffsetMs }),
    }));

    const timingsMs: BlindStepTiming[] = rep.stepTimings.map((st) => ({
      startMs: st.startMs,
      durMs: st.durMs,
      ...(st.lhDurMs === undefined ? {} : { lhDurMs: st.lhDurMs }),
      ...(st.rhDurMs === undefined ? {} : { rhDurMs: st.rhDurMs }),
    }));
    const anchorEvents = anchorEventsFromPlan(plan, isMinor);
    const anchorLeadSec = eventsDuration(anchorEvents) + 0.35;
    let activeWindow: BlindPlayWindow | null = null;
    let activeDemoFrames: readonly RepertoireDemoFrame[] = [];
    let activeDemoBaseMs = 0;

    const readDemoElapsedMs = (): number | null => {
      if (activeWindow === null) return null;
      const hwElapsed =
        pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
      const elapsed =
        hwElapsed !== null
          ? hwElapsed
          : (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
            activeWindow.startedAtPerfMs;
      return elapsed - activeWindow.phraseStartOffsetMs + activeDemoBaseMs;
    };

    const launchPhraseSlice = (
      slice: RepertoireBarPhraseSlice,
      includeAnchor: boolean,
    ): Promise<void> => {
      const baseRawEvents = repertoireAudioToPlayback(rep.sliceRawAudioForPhrase(slice.phraseIndex));
      const frames = rep.sliceDemoFramesForPhrase(slice.phraseIndex);
      const rawEvents =
        textureMode === 'melody'
          ? balanceMelodyDemoAudio(
              baseRawEvents,
              plan.steps.slice(slice.startStep, slice.endStep),
              rep.stepTimings
                .slice(slice.startStep, slice.endStep)
                .map((st, idx) =>
                  frames[idx] !== undefined
                    ? frames[idx]!.startMs / 1000
                    : Math.max(0, (st.rawStartSec - slice.startSec) / tempoScale),
                ),
              rep.stepTimings.slice(slice.startStep, slice.endStep).map((st) => st.durMs / 1000),
              rep.stepTimings
                .slice(slice.startStep, slice.endStep)
                .map((st) => (st.lhDurMs === undefined ? undefined : st.lhDurMs / 1000)),
              rep.stepTimings
                .slice(slice.startStep, slice.endStep)
                .map((st) => (st.rhDurMs === undefined ? undefined : st.rhDurMs / 1000)),
            )
          : baseRawEvents;
      activeDemoFrames = frames;
      activeDemoBaseMs = 0;
      const leadSec = includeAnchor ? anchorLeadSec : 0;
      const eventsToPlay = includeAnchor
        ? [...anchorEvents, ...shiftEvents(rawEvents, leadSec)]
        : rawEvents;
      const firstTiming = rep.stepTimings[slice.startStep];
      const sliceBaseStartMs =
        firstTiming !== undefined
          ? Math.max(
              0,
              Math.round(
                firstTiming.startMs -
                  ((firstTiming.rawStartSec - slice.startSec) / tempoScale) * 1000,
              ),
            )
          : 0;
      activeWindow = {
        fromStep: slice.startStep,
        toStepExclusive: slice.endStep,
        phraseStartOffsetMs: Math.round(leadSec * 1000),
        baseStartMs: sliceBaseStartMs,
        startedAtPerfMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      };
      return playFresh(ctx, eventsToPlay);
    };

    const launchRange = (
      fromStep: number,
      toStepExclusive: number,
      includeAnchor: boolean,
    ): Promise<void> => {
      const baseRawEvents = repertoireAudioToPlayback(
        rep.sliceRawAudioForSteps(fromStep, toStepExclusive),
      );
      const frames = rep.sliceDemoFramesForSteps(fromStep, toStepExclusive);
      const baseStartMs = timingsMs[fromStep]?.startMs ?? 0;
      const rawEvents =
        textureMode === 'melody'
          ? balanceMelodyDemoAudio(
              baseRawEvents,
              plan.steps.slice(fromStep, toStepExclusive),
              timingsMs
                .slice(fromStep, toStepExclusive)
                .map((st) => Math.max(0, (st.startMs - baseStartMs) / 1000)),
              timingsMs.slice(fromStep, toStepExclusive).map((st) => st.durMs / 1000),
              timingsMs
                .slice(fromStep, toStepExclusive)
                .map((st) => (st.lhDurMs === undefined ? undefined : st.lhDurMs / 1000)),
              timingsMs
                .slice(fromStep, toStepExclusive)
                .map((st) => (st.rhDurMs === undefined ? undefined : st.rhDurMs / 1000)),
            )
          : baseRawEvents;
      activeDemoFrames = frames;
      activeDemoBaseMs = baseStartMs;
      const leadSec = includeAnchor ? anchorLeadSec : 0;
      const eventsToPlay = includeAnchor
        ? [...anchorEvents, ...shiftEvents(rawEvents, leadSec)]
        : rawEvents;
      activeWindow = {
        fromStep,
        toStepExclusive,
        phraseStartOffsetMs: Math.round(leadSec * 1000),
        baseStartMs,
        startedAtPerfMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      };
      return playFresh(ctx, eventsToPlay);
    };

    return {
      kind: 'blindplay',
      levelId,
      pieceId,
      pop909Id: loaded.id,
      barsPerPhrase,
      textureMode,
      scope,
      moduleId: mod.id,
      levelIdx,
      songTitle,
      phraseCue: segments[0]?.cue ?? '',
      phraseIndex: 0,
      totalPhrases: rep.totalPhrases,
      segments,
      phraseStartOffsetMs: Math.round(anchorLeadSec * 1000),
      stepTimingsMs: timingsMs,
      prompt,
      howTo,
      plan,
      hands: effectiveHands,
      pieceHands,
      handFocus,
      tempoScale,
      autoRamp,
      transposeSemitones,
      effectiveKeyRoot: rep.keyRoot,
      rawKeyRoot: rep.keyRoot - transposeSemitones,
      ...(loaded.meta.key === undefined ? {} : { keySignature: loaded.meta.key }),
      stepChords: rep.stepChords,
      phraseRange: activeRange,
      isSubsetDrill: activeSubset !== null && activeSubset.length > 0,
      initialFingeringEngine,
      initialHandSize,
      computeCoreFingeringVariant: (engine, handSize) =>
        buildRepertoirePracticeSession(
          loaded.performance,
          loaded.meta,
          loaded.annotation,
          withCoreFingeringOptions(
            {
              barsPerPhrase,
              handFocus,
              textureMode,
              transposeSemitones,
              tempoScale,
              ...(phraseIndices === undefined ? {} : { phraseIndices }),
            },
            engine,
            handSize,
          ),
        ).plan.steps,
      beatSec: rep.beatSec,
      beatsPerBar: rep.beatsPerBar,
      firstDownbeatOffsetMs: rep.firstDownbeatOffsetMs,
      getPlayWindow: () => activeWindow,
      getDemoFrames: () => activeDemoFrames,
      getDemoElapsedMs: readDemoElapsedMs,
      play: () => {
        if (scope === 'full') {
          activeWindow = null;
          activeDemoFrames = [];
          return playFresh(ctx, anchorEvents);
        }
        const firstSlice = rep.slices[0];
        if (firstSlice !== undefined) {
          return launchPhraseSlice(firstSlice, true);
        }
        return launchRange(0, plan.steps.length, true);
      },
      playAtStep: (stepIndex: number) => {
        if (scope === 'full') {
          activeWindow = null;
          activeDemoFrames = [];
          return playFresh(ctx, anchorEvents);
        }
        const segIdx = segmentIndexForStep(segments, stepIndex);
        const slice = rep.slices[segIdx];
        if (slice === undefined) return Promise.resolve();
        return launchPhraseSlice(slice, stepIndex === 0);
      },
      playCurrentSegmentOnly: (stepIndex: number) => {
        const segIdx = segmentIndexForStep(segments, stepIndex);
        const slice = rep.slices[segIdx];
        if (slice === undefined) return Promise.resolve();
        return launchPhraseSlice(slice, false);
      },
      playFullDemo: (fromStep = 0) => {
        const clampedFrom = Math.max(0, Math.min(Math.max(0, plan.steps.length - 1), fromStep));
        return launchRange(clampedFrom, plan.steps.length, clampedFrom === 0);
      },
      playPhraseOnly: () => launchRange(0, plan.steps.length, false),
      playAnchorOnly: () => playFresh(ctx, anchorEvents),
      playStepAudio: (stepIndex: number) => {
        const step = plan.steps[stepIndex];
        if (step === undefined) return Promise.resolve();
        const midis = step.notes.map((n) => n.midi);
        return playFresh(ctx, [{ midis, at: 0, dur: 0.7 }]);
      },
      playStepAccompany: (stepIndex: number) => {
        const step = plan.steps[stepIndex];
        const acc = step?.accompany;
        if (acc === undefined || acc.length === 0) return;
        pianoEngine.overlayEvents(
          acc.map((a) => ({
            midi: a.target.midi,
            at: Math.max(0, a.offsetBeats * rep.beatSec),
            dur: Math.max(0.2, a.durBeats * rep.beatSec * 0.94),
            vel: 0.5,
          })),
        );
      },
      grade(stream: BlindStreamState, elapsedMs?: number) {
        const summary = summarizeBlindStream(stream, elapsedMs, {
          expectedEighthBeatMs: rep.beatSec * 1000,
          expectedHoldMsByStep: timingsMs.map((tm) => tm.durMs),
        });
        const itemResults: ItemResult[] =
          levelIdx >= 0 ? [{ key: `bp:L${levelIdx}`, correct: summary.isCorrect }] : [];
        const phraseCleanMap = new Map<string, boolean>();
        const phraseResults: { phraseIndex: number; clean: boolean }[] = [];
        for (const seg of segments) {
          let anyEvaluated = false;
          let segClean = true;
          for (let i = seg.startStep; i < seg.endStep; i += 1) {
            const stepRes = summary.stepResults[i];
            if (isStepSkipped(stepRes)) continue;
            anyEvaluated = true;
            if (stepRes?.clean !== true) {
              segClean = false;
              break;
            }
          }
          if (!anyEvaluated) continue;
          phraseCleanMap.set(seg.phraseId, (phraseCleanMap.get(seg.phraseId) ?? true) && segClean);
          phraseResults.push({ phraseIndex: seg.phraseIndex, clean: segClean });
        }
        for (const [phraseId, clean] of phraseCleanMap) {
          itemResults.push({ key: `bp:p:${phraseId}`, correct: clean });
        }
        const fingerMap = new Map<string, boolean>();
        plan.steps.forEach((step, idx) => {
          const stepRes = summary.stepResults[idx];
          if (isStepSkipped(stepRes)) return;
          const clean = stepRes?.clean === true;
          for (const note of step.notes) {
            const fk = `bp:f:${note.hand}${note.finger}`;
            fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
          }
        });
        for (const [key, correct] of fingerMap) {
          itemResults.push({ key, correct });
        }
        Progress.recordBlindAttempt(pieceId, {
          tier: Progress.getEffectiveBlindTier(pieceId, pieceHands),
          accuracyPct: summary.firstTryAccuracyPct,
          speedNpm: summary.notesPerMinute,
          rhythmPct: summary.rhythmScorePct,
          phraseResults,
        });
        if (activeRange === null && (activeSubset === null || activeSubset.length === 0)) {
          Progress.updateBlindPiecePrefs(pieceId, { lastPhraseIndex: 0 });
        }
        return {
          result: {
            correct: summary.isCorrect,
            itemResults,
            confusion: null,
          },
          summary,
        };
      },
    };
  }

  // 分句精练模式（单练 1 个小节切片；首次进入默认落到第一句副歌）
  const hasExplicitCursor =
    pieceCursors.get(pieceId) !== undefined || saved.phraseCursorExplicit === true;
  const rawIdx = hasExplicitCursor ? getBlindPieceCursor(pieceId) : 0;
  let rep = buildRepertoirePracticeSession(
    loaded.performance,
    loaded.meta,
    loaded.annotation,
    withCoreFingeringOptions(
      {
        barsPerPhrase,
        handFocus,
        textureMode,
        transposeSemitones,
        tempoScale,
        phraseIndices: [rawIdx],
      },
      initialCoreEngine,
      initialHandSize,
    ),
  );
  if (!hasExplicitCursor && rep.allSlicesMeta.length > 0) {
    const chorusSlice =
      rep.allSlicesMeta.find((s) => s.isChorusHighlight) ??
      rep.allSlicesMeta.find((s) => s.musicalSection === 'chorus');
    if (chorusSlice !== undefined && chorusSlice.phraseIndex !== rawIdx) {
      rep = buildRepertoirePracticeSession(
        loaded.performance,
        loaded.meta,
        loaded.annotation,
        withCoreFingeringOptions(
          {
            barsPerPhrase,
            handFocus,
            textureMode,
            transposeSemitones,
            tempoScale,
            phraseIndices: [chorusSlice.phraseIndex],
          },
          initialCoreEngine,
          initialHandSize,
        ),
      );
    }
  }
  let safeIdx = rawIdx;
  if (rep.slices.length === 0 && rep.totalPhrases > 0) {
    safeIdx = ((rawIdx % rep.totalPhrases) + rep.totalPhrases) % rep.totalPhrases;
    rep = buildRepertoirePracticeSession(
      loaded.performance,
      loaded.meta,
      loaded.annotation,
      withCoreFingeringOptions(
        {
          barsPerPhrase,
          handFocus,
          textureMode,
          transposeSemitones,
          tempoScale,
          phraseIndices: [safeIdx],
        },
        initialCoreEngine,
        initialHandSize,
      ),
    );
  }
  const activeSlice = rep.slices[0];
  const activePhraseIndex = activeSlice?.phraseIndex ?? 0;
  const totalPhrases = Math.max(1, rep.totalPhrases);

  pieceCursors.set(pieceId, activePhraseIndex);
  Progress.updateBlindPiecePrefs(pieceId, { lastPhraseIndex: activePhraseIndex });

  const pieceHands: 'rh' | 'lh' | 'both' = rep.pieceHands;
  const effectiveHands: 'rh' | 'lh' | 'both' = pieceHands === 'both' ? handFocus : pieceHands;
  const plan: BlindPhrasePlan = {
    keyRoot: rep.plan.keyRoot,
    anchors: rep.plan.anchors,
    steps: rep.plan.steps,
    keyRange: rep.plan.keyRange,
    ...(rep.plan.leadInAccompany === undefined
      ? {}
      : { leadInAccompany: rep.plan.leadInAccompany }),
    pieceHands,
  };
  const anchorEvents = anchorEventsFromPlan(plan, isMinor);
  const phraseStartSec = eventsDuration(anchorEvents) + 0.35;
  const timingsMs: BlindStepTiming[] = rep.stepTimings.map((st) => ({
    startMs: st.startMs,
    durMs: st.durMs,
    ...(st.lhDurMs === undefined ? {} : { lhDurMs: st.lhDurMs }),
    ...(st.rhDurMs === undefined ? {} : { rhDurMs: st.rhDurMs }),
  }));
  const rawPhraseAudio = rep.sliceRawAudioForPhrase(activePhraseIndex);
  const singleDemoFrames = rep.sliceDemoFramesForPhrase(activePhraseIndex);
  const basePhraseEvents = repertoireAudioToPlayback(rawPhraseAudio);
  const phraseEvents =
    textureMode === 'melody'
      ? balanceMelodyDemoAudio(
          basePhraseEvents,
          plan.steps,
          timingsMs.map((st, idx) =>
            singleDemoFrames[idx] !== undefined ? singleDemoFrames[idx]!.startMs / 1000 : st.startMs / 1000,
          ),
          timingsMs.map((st) => st.durMs / 1000),
          timingsMs.map((st) => (st.lhDurMs === undefined ? undefined : st.lhDurMs / 1000)),
          timingsMs.map((st) => (st.rhDurMs === undefined ? undefined : st.rhDurMs / 1000)),
        )
      : basePhraseEvents;
  const fullEvents: PlaybackEvent[] = [
    ...anchorEvents,
    ...shiftEvents(phraseEvents, phraseStartSec),
  ];
  const baseStartMs = 0;

  const segments: BlindSongSegmentView[] = rep.allSlicesMeta.map((metaSlice) => ({
    phraseIndex: metaSlice.phraseIndex,
    phraseId: metaSlice.phraseId,
    cue: formatRepertoireSliceCue(metaSlice, ctx.t),
    startStep: metaSlice.phraseIndex === activePhraseIndex ? 0 : -1,
    endStep: metaSlice.phraseIndex === activePhraseIndex ? plan.steps.length : -1,
    startBar: metaSlice.startBar,
    endBar: metaSlice.endBar,
    musicalSection: metaSlice.musicalSection,
    noteCount: metaSlice.noteCount,
    difficulty: metaSlice.difficulty,
    isChorusHighlight: metaSlice.isChorusHighlight || metaSlice.musicalSection === 'chorus',
    shortChords: formatChordProgressionShort(metaSlice.chords, 3),
    ...(metaSlice.barOffsetMs === undefined ? {} : { barOffsetMs: metaSlice.barOffsetMs }),
  }));
  const phraseCue =
    activeSlice !== undefined
      ? formatRepertoireSliceCue(activeSlice, ctx.t)
      : (segments[activePhraseIndex]?.cue ?? '');

  let activeWindow: BlindPlayWindow | null = null;
  const readSingleDemoElapsedMs = (): number | null => {
    if (activeWindow === null) return null;
    const hwElapsed =
      pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
    const elapsed =
      hwElapsed !== null
        ? hwElapsed
        : (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
          activeWindow.startedAtPerfMs;
    return elapsed - activeWindow.phraseStartOffsetMs;
  };
  const launchSingle = (withAnchor: boolean): Promise<void> => {
    activeWindow = {
      fromStep: 0,
      toStepExclusive: plan.steps.length,
      phraseStartOffsetMs: withAnchor ? Math.round(phraseStartSec * 1000) : 0,
      baseStartMs,
      startedAtPerfMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    return playFresh(ctx, withAnchor ? fullEvents : phraseEvents);
  };

  return {
    kind: 'blindplay',
    levelId,
    pieceId,
    pop909Id: loaded.id,
    barsPerPhrase,
    textureMode,
    scope: 'phrase',
    moduleId: mod.id,
    levelIdx,
    songTitle,
    phraseCue,
    phraseIndex: activePhraseIndex,
    totalPhrases,
    segments,
    phraseStartOffsetMs: Math.round(phraseStartSec * 1000),
    stepTimingsMs: timingsMs,
    prompt,
    howTo,
    plan,
    hands: effectiveHands,
    pieceHands,
    handFocus,
    tempoScale,
    autoRamp,
    transposeSemitones,
    effectiveKeyRoot: rep.keyRoot,
    rawKeyRoot: rep.keyRoot - transposeSemitones,
    ...(loaded.meta.key === undefined ? {} : { keySignature: loaded.meta.key }),
    stepChords: rep.stepChords,
    phraseRange: null,
    isSubsetDrill: false,
    initialFingeringEngine,
    initialHandSize,
    computeCoreFingeringVariant: (engine, handSize) =>
      buildRepertoirePracticeSession(
        loaded.performance,
        loaded.meta,
        loaded.annotation,
        withCoreFingeringOptions(
          {
            barsPerPhrase,
            handFocus,
            textureMode,
            transposeSemitones,
            tempoScale,
            phraseIndices: [activePhraseIndex],
          },
          engine,
          handSize,
        ),
      ).plan.steps,
    beatSec: rep.beatSec,
    beatsPerBar: rep.beatsPerBar,
    firstDownbeatOffsetMs: activeSlice?.barOffsetMs ?? rep.firstDownbeatOffsetMs,
    getPlayWindow: () => activeWindow,
    getDemoFrames: () => singleDemoFrames,
    getDemoElapsedMs: readSingleDemoElapsedMs,
    play: () => launchSingle(true),
    playAtStep: () => launchSingle(true),
    playCurrentSegmentOnly: () => launchSingle(false),
    playFullDemo: () => launchSingle(false),
    playPhraseOnly: () => launchSingle(false),
    playAnchorOnly: () => playFresh(ctx, anchorEvents),
    playStepAudio: (stepIndex: number) => {
      const step = plan.steps[stepIndex];
      if (step === undefined) return Promise.resolve();
      const midis = step.notes.map((n) => n.midi);
      return playFresh(ctx, [{ midis, at: 0, dur: 0.7 }]);
    },
    playStepAccompany: (stepIndex: number) => {
      const step = plan.steps[stepIndex];
      const acc = step?.accompany;
      if (acc === undefined || acc.length === 0) return;
      pianoEngine.overlayEvents(
        acc.map((a) => ({
          midi: a.target.midi,
          at: Math.max(0, a.offsetBeats * rep.beatSec),
          dur: Math.max(0.2, a.durBeats * rep.beatSec * 0.94),
          vel: 0.5,
        })),
      );
    },
    grade(stream: BlindStreamState, elapsedMs?: number) {
      const summary = summarizeBlindStream(stream, elapsedMs, {
        expectedEighthBeatMs: rep.beatSec * 1000,
        expectedHoldMsByStep: timingsMs.map((tm) => tm.durMs),
      });
      const activePhraseId = activeSlice?.phraseId ?? `${pieceId}:p${activePhraseIndex}`;
      const itemResults: ItemResult[] = [
        ...(levelIdx >= 0 ? [{ key: `bp:L${levelIdx}`, correct: summary.isCorrect }] : []),
        { key: `bp:p:${activePhraseId}`, correct: summary.isCorrect },
      ];
      const fingerMap = new Map<string, boolean>();
      plan.steps.forEach((step, idx) => {
        const stepRes = summary.stepResults[idx];
        if (isStepSkipped(stepRes)) return;
        const clean = stepRes?.clean === true;
        for (const note of step.notes) {
          const fk = `bp:f:${note.hand}${note.finger}`;
          fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
        }
      });
      for (const [key, correct] of fingerMap) {
        itemResults.push({ key, correct });
      }
      Progress.recordBlindAttempt(pieceId, {
        tier: Progress.getEffectiveBlindTier(pieceId, pieceHands),
        accuracyPct: summary.firstTryAccuracyPct,
        speedNpm: summary.notesPerMinute,
        rhythmPct: summary.rhythmScorePct,
        phraseResults: [{ phraseIndex: activePhraseIndex, clean: summary.isCorrect }],
      });
      return {
        result: {
          correct: summary.isCorrect,
          itemResults,
          confusion: null,
        },
        summary,
      };
    },
  };
}

export function generateBlindPlay(
  mod: ModuleDef,
  level: BlindPlayLevel,
  levelIdx: number,
  ctx: GenerateContext,
): BlindPlayQuestion | null {
  if (level.pop909Id !== undefined) {
    const loaded = getLoadedPop909Song(level.pop909Id);
    if (loaded === undefined) {
      return null;
    }
    return generateOpenRepertoireBlindPlay(
      mod,
      loaded,
      {
        levelId: level.id,
        pieceId: level.pieceId,
        levelIdx,
        defaultHands: level.defaultHands ?? 'rh',
        defaultScope: level.defaultScope ?? 'phrase',
        defaultBarsPerPhrase: level.barsPerPhrase ?? 2,
        defaultTextureMode: level.defaultTextureMode ?? 'melody',
        ...(level.promptKey === undefined ? {} : { promptKey: level.promptKey }),
        ...(level.howToKey === undefined ? {} : { howToKey: level.howToKey }),
      },
      ctx,
    );
  }
  const piece = BLIND_PIECES[level.pieceId];
  const songId = piece?.songId ?? 'qinghuaci';
  const phraseIds = piece?.phraseIds ?? [];
  const songBpm = SONGS[songId]?.defaultBpm ?? 94;
  const userTempoScale = ctx.settings.melodyTempo / 0.55;
  const eighthBeatSec = Math.max(0.22, Math.min(0.56, (60 / songBpm / 2) * userTempoScale));
  const pieceKeySignature =
    piece !== undefined
      ? keySignatureFromRootAndMode(piece.keyRoot, isMinorBuiltInPiece(piece.id, songId))
      : undefined;
  return buildBlindQuestion(
    {
      levelId: level.id,
      pieceId: level.pieceId,
      moduleId: mod.id,
      levelIdx,
      hands: level.hands,
      defaultHandFocus: level.defaultHands ?? (level.hands === 'both' ? 'rh' : level.hands),
      defaultScope: level.defaultScope ?? 'phrase',
      ...(piece === undefined ? {} : { rawKeyRoot: piece.keyRoot }),
      ...(pieceKeySignature === undefined ? {} : { keySignature: pieceKeySignature }),
      songTitle: ctx.t(songTitleKey(songId)),
      prompt: ctx.t(level.promptKey ?? mod.promptKey),
      howTo: ctx.t(level.howToKey ?? mod.howToKey ?? mod.tipKey),
      totalPhrases: phraseIds.length,
      phraseIds,
      cueForPhrase: (phraseId) => ctx.t(songPhraseCueKey(phraseId)),
      beatSec: eighthBeatSec,
      planSingle: (phraseIndex, semitones, focus, engine, handSize) =>
        planSongPhrase(
          level.pieceId,
          phraseIndex,
          withCoreFingeringOptions(
            {
              transposeSemitones: semitones,
              handFocus: focus,
            },
            engine ?? 'ergonomic-v3',
            handSize ?? 'medium',
          ),
        ),
      planSequence: (opts) => planFullSong(level.pieceId, opts),
    },
    ctx,
  );
}

export function generateCustomMidiBlindPlay(
  mod: ModuleDef,
  entry: CustomMidiEntry,
  ctx: GenerateContext,
): BlindPlayQuestion {
  const phraseIds = entry.piece.phrases.map((p) => p.id);
  const beatSec =
    entry.songPack !== undefined
      ? 60 / entry.songPack.meter.bpm / 2
      : 60 / Math.max(40, Math.min(240, entry.piece.estimatedBpm)) / 2;
  const packKeySignature =
    entry.songPack !== undefined
      ? keySignatureFromRootAndMode(
          entry.piece.keyRoot,
          entry.songPack.key.mode === 'minor',
        )
      : undefined;

  const lang = Progress.getState().settings.language;
  return buildBlindQuestion(
    {
      levelId: `custom-${entry.id}`,
      pieceId: entry.piece.id,
      moduleId: mod.id,
      levelIdx: -1,
      hands: entry.piece.hands,
      defaultHandFocus: entry.piece.hands === 'both' ? 'rh' : entry.piece.hands,
      defaultScope: 'phrase',
      rawKeyRoot: entry.piece.keyRoot,
      ...(packKeySignature === undefined ? {} : { keySignature: packKeySignature }),
      songTitle:
        entry.songPack !== undefined
          ? resolveLocalizedText(entry.songPack.title, lang)
          : entry.title,
      prompt: ctx.t(mod.promptKey),
      howTo: ctx.t(mod.howToKey ?? mod.tipKey),
      totalPhrases: phraseIds.length,
      phraseIds,
      cueForPhrase: (_id, idx) => {
        const packPhrase = entry.songPack?.phrases[idx];
        return packPhrase !== undefined
          ? resolveLocalizedText(packPhrase.cue, lang)
          : ctx.t('blindplay.customPhraseCue', { n: idx + 1 });
      },
      beatSec,
      ...(entry.songPack === undefined ? {} : { songPack: entry.songPack }),
      planSingle: (phraseIndex, semitones, focus, engine, handSize) =>
        planParsedPiecePhrase(
          entry.piece,
          phraseIndex,
          withCoreFingeringOptions(
            {
              transposeSemitones: semitones,
              handFocus: focus,
            },
            engine ?? 'ergonomic-v3',
            handSize ?? 'medium',
          ),
        ),
      planSequence: (opts) => planParsedPieceFull(entry.piece, opts),
    },
    ctx,
  );
}
