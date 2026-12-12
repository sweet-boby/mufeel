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
  compileSongPack,
  planFullSong,
  planParsedPieceFull,
  planParsedPiecePhrase,
  planSongPhrase,
  resolveLocalizedText,
  summarizeBlindStream,
  type AccompanyNoteEvent,
  type BlindHandFocus,
  type BlindPhrasePlan,
  type BlindStreamState,
  type CompiledAudioEvent,
  type FullSongPlan,
  type SongPackSpec,
  type SongPhrasePlan,
  type SongPlanOptions,
} from '@yuegan/core';
import type { BlindPlayLevel, ModuleDef } from '../course/curriculum';
import { songPhraseCueKey, songTitleKey } from '../i18n/domain-labels';
import { pianoEngine } from '../infrastructure/audio/piano-engine';
import type { CustomMidiEntry } from '../infrastructure/midi/custom-midi-store';
import * as Progress from '../infrastructure/progress';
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

const pieceCursors = new Map<string, number>();
const levelScopeOverrides = new Map<string, BlindPracticeScope>();
const levelTranspose = new Map<string, number>();
const levelPhraseRange = new Map<string, BlindPhraseRange>();
const levelPhraseSubset = new Map<string, readonly number[]>();
const levelHandFocus = new Map<string, BlindHandFocus>();
const levelTempo = new Map<string, { tempoScale: Progress.BlindTempoScale; autoRamp: boolean }>();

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
}

function buildTimedEventsForSteps(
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
      const dur = Math.max(0.2, acc.durBeats * beatSec * 0.9);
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
    const rhDur = Math.max(0.16, stepSec * 0.99);
    if (rhMidis.length > 0) {
      events.push(
        rhMidis.length === 1
          ? { midi: rhMidis[0] as number, at: cursorSec, dur: rhDur, vel }
          : { midis: rhMidis, at: cursorSec, dur: rhDur, vel },
      );
    }
    if (lhMidis.length > 0) {
      // 左手低音/琶音保持共鸣至下一个左手音出现（上限 6 个八分拍），还原真实钢琴半踏板温暖托底
      let lhHoldBeats = beats;
      for (let j = i + 1; j < steps.length && lhHoldBeats < 6; j += 1) {
        if (steps[j]!.notes.some((n) => n.hand === 'L')) {
          break;
        }
        lhHoldBeats += steps[j]!.durBeats ?? 1;
      }
      const lhDur = Math.max(rhDur, Math.min(6, lhHoldBeats) * beatSec * 0.98);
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
          dur: Math.max(0.24, acc.durBeats * beatSec * 0.98),
          vel: 0.54,
        });
      }
    }
    timingsMs.push({
      startMs: Math.round(cursorSec * 1000),
      durMs: Math.round(stepSec * 1000),
    });
    cursorSec += stepSec;
  }

  return { events, timingsMs };
}

function anchorEventsFromPlan(plan: BlindPhrasePlan): PlaybackEvent[] {
  const midis = plan.anchors.map((a) => a.rootMidi);
  return midis.length === 1
    ? [{ midi: midis[0] as number, at: 0, dur: 0.45, vel: 0.7 }]
    : [{ midis, at: 0, dur: 0.5, vel: 0.65 }];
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
  readonly defaultScope: BlindPracticeScope;
  readonly songTitle: string;
  readonly prompt: string;
  readonly howTo: string;
  readonly totalPhrases: number;
  readonly cueForPhrase: (phraseId: string, phraseIndex: number) => string;
  readonly beatSec: number;
  readonly planSingle: (phraseIndex: number, semitones: number, handFocus: BlindHandFocus) => SongPhrasePlan;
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
    input.hands === 'both' ? (levelHandFocus.get(input.levelId) ?? saved.handFocus) : 'both';
  const effectiveHands: 'rh' | 'lh' | 'both' =
    input.hands === 'both' ? handFocus : input.hands;
  const tempoPref = levelTempo.get(input.levelId);
  const tempoScale = tempoPref?.tempoScale ?? saved.tempoScale;
  const autoRamp = tempoPref?.autoRamp ?? saved.autoRamp;
  const effectiveBeatSec = input.beatSec / tempoScale;

  if (scope === 'follow' || scope === 'full') {
    const planOptions: SongPlanOptions = {
      transposeSemitones,
      handFocus,
      ...(activeSubset !== null && activeSubset.length > 0
        ? { phraseIndices: activeSubset }
        : activeRange !== null
          ? { startPhrase: activeRange.start, endPhrase: activeRange.end }
          : {}),
    };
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
    const anchorEvents = anchorEventsFromPlan(plan);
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
    const timingsMs: BlindStepTiming[] =
      compiled !== null
        ? compiled.animationFrames.map((f) => ({ startMs: f.startMs, durMs: f.durMs }))
        : buildTimedEventsForSteps(plan.steps, effectiveBeatSec, plan.leadInAccompany).timingsMs;
    const compiledFullEvents = compiled !== null ? compiledAudioToPlayback(compiled.audioEvents) : null;

    let activeWindow: BlindPlayWindow | null = null;

    const sliceEventsFrom = (
      fromStep: number,
      toStepExclusive: number,
      includeAnchor: boolean,
    ): PlaybackEvent[] => {
      let events: PlaybackEvent[];
      if (compiled !== null && compiledFullEvents !== null) {
        const baseSec = (timingsMs[fromStep]?.startMs ?? 0) / 1000;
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
      const baseStartMs = timingsMs[fromStep]?.startMs ?? 0;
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
      phraseRange: activeRange,
      isSubsetDrill: activeSubset !== null && activeSubset.length > 0,
      beatSec: effectiveBeatSec,
      getPlayWindow: () => activeWindow,
      play: () => {
        if (scope === 'full') {
          activeWindow = null;
          return playFresh(ctx, anchorEvents);
        }
        const firstSeg = segments[0];
        return launchRange(0, firstSeg?.endStep ?? plan.steps.length, true);
      },
      playAtStep: (stepIndex: number) => {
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
        const summary = summarizeBlindStream(stream, elapsedMs);
        const itemResults: ItemResult[] = [{ key: `bp:L${input.levelIdx}`, correct: summary.isCorrect }];
        const phraseCleanMap = new Map<string, boolean>();
        const phraseResults: { phraseIndex: number; clean: boolean }[] = [];
        for (const seg of segments) {
          let segClean = true;
          for (let i = seg.startStep; i < seg.endStep; i += 1) {
            if (summary.stepResults[i]?.clean !== true) {
              segClean = false;
              break;
            }
          }
          phraseCleanMap.set(seg.phraseId, (phraseCleanMap.get(seg.phraseId) ?? true) && segClean);
          phraseResults.push({ phraseIndex: seg.phraseIndex, clean: segClean });
        }
        for (const [phraseId, clean] of phraseCleanMap) {
          itemResults.push({ key: `bp:p:${phraseId}`, correct: clean });
        }
        const fingerMap = new Map<string, boolean>();
        plan.steps.forEach((step, idx) => {
          const clean = summary.stepResults[idx]?.clean === true;
          for (const note of step.notes) {
            const fk = `bp:f:${note.hand}${note.finger}`;
            fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
          }
        });
        for (const [key, correct] of fingerMap) {
          itemResults.push({ key, correct });
        }
        Progress.recordBlindAttempt(fullPlan.pieceId, {
          tier: Progress.getState().settings.blindTier,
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
  const plan: SongPhrasePlan = input.planSingle(currentIdx, transposeSemitones, handFocus);
  pieceCursors.set(input.pieceId, (plan.phraseIndex + 1) % plan.totalPhrases);
  Progress.updateBlindPiecePrefs(plan.pieceId, { lastPhraseIndex: plan.phraseIndex });

  const anchorEvents = anchorEventsFromPlan(plan);
  const compiledSingle =
    input.songPack !== undefined
      ? compileSongPack(input.songPack, {
          transposeSemitones,
          handFocus,
          tempoScale,
          phraseIndices: [plan.phraseIndex],
        })
      : null;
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
    phraseRange: null,
    isSubsetDrill: false,
    beatSec: effectiveBeatSec,
    getPlayWindow: () => activeWindow,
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
      const summary = summarizeBlindStream(stream, elapsedMs);
      const itemResults: ItemResult[] = [
        { key: `bp:L${input.levelIdx}`, correct: summary.isCorrect },
        { key: `bp:p:${plan.phraseId}`, correct: summary.isCorrect },
      ];
      const fingerMap = new Map<string, boolean>();
      plan.steps.forEach((step, idx) => {
        const clean = summary.stepResults[idx]?.clean === true;
        for (const note of step.notes) {
          const fk = `bp:f:${note.hand}${note.finger}`;
          fingerMap.set(fk, (fingerMap.get(fk) ?? true) && clean);
        }
      });
      for (const [key, correct] of fingerMap) {
        itemResults.push({ key, correct });
      }
      Progress.recordBlindAttempt(plan.pieceId, {
        tier: Progress.getState().settings.blindTier,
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

export function generateBlindPlay(
  mod: ModuleDef,
  level: BlindPlayLevel,
  levelIdx: number,
  ctx: GenerateContext,
): BlindPlayQuestion {
  const piece = BLIND_PIECES[level.pieceId];
  const songId = piece?.songId ?? 'qinghuaci';
  const phraseIds = piece?.phraseIds ?? [];
  const songBpm = SONGS[songId]?.defaultBpm ?? 94;
  const userTempoScale = ctx.settings.melodyTempo / 0.55;
  const eighthBeatSec = Math.max(0.22, Math.min(0.56, (60 / songBpm / 2) * userTempoScale));
  return buildBlindQuestion(
    {
      levelId: level.id,
      pieceId: level.pieceId,
      moduleId: mod.id,
      levelIdx,
      hands: level.hands,
      defaultScope: level.defaultScope ?? 'phrase',
      songTitle: ctx.t(songTitleKey(songId)),
      prompt: ctx.t(level.promptKey ?? mod.promptKey),
      howTo: ctx.t(level.howToKey ?? mod.howToKey ?? mod.tipKey),
      totalPhrases: phraseIds.length,
      phraseIds,
      cueForPhrase: (phraseId) => ctx.t(songPhraseCueKey(phraseId)),
      beatSec: eighthBeatSec,
      planSingle: (phraseIndex, semitones, focus) =>
        planSongPhrase(level.pieceId, phraseIndex, {
          transposeSemitones: semitones,
          handFocus: focus,
        }),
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
  const tempoScale = ctx.settings.melodyTempo / 0.55;
  const rawEighthSec = (60 / Math.max(40, entry.piece.estimatedBpm)) * 0.5 * tempoScale;
  const beatSec = Math.max(0.24, Math.min(0.6, rawEighthSec));

  const lang = Progress.getState().settings.language;
  return buildBlindQuestion(
    {
      levelId: `custom-${entry.id}`,
      pieceId: entry.piece.id,
      moduleId: mod.id,
      levelIdx: -1,
      hands: entry.piece.hands,
      defaultScope: entry.piece.phrases.length > 1 ? 'follow' : 'phrase',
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
      planSingle: (phraseIndex, semitones, focus) =>
        planParsedPiecePhrase(entry.piece, phraseIndex, {
          transposeSemitones: semitones,
          handFocus: focus,
        }),
      planSequence: (opts) => planParsedPieceFull(entry.piece, opts),
    },
    ctx,
  );
}
