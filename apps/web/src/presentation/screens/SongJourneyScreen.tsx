/**
 * SongJourneyScreen — 流行歌曲五步通关弹唱与即兴工作台（`#/song/:id` & `#/song/:id/:step`）。
 *
 * 严格遵循平台边界：所有音乐事实与评判规则（蓝图构建、律动编排、不断拍流式打分、即兴安全区、LRC 解析、推荐算法）
 * 均来自 `@yuegan/core` 包入口，本文件只负责状态协调、音频/MIDI 接线与界面展示。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from 'react';
import {
  advanceFlowClock,
  arrangeSongGroove,
  buildHandAnchor,
  buildSongBlueprint,
  chordIndexForDrillStep,
  computeImprovSafeZone,
  createFlowSession,
  evaluateImprovTake,
  generateCallResponseMotif,
  parseLrc,
  planChordTransitionDrill,
  recommendNextSongs,
  recordFlowNoteOn,
  summarizeFlowSession,
  type ChordTransitionDrillPlan,
  type ChordVoicingStyle,
  type FlowHitFeedback,
  type FlowSessionState,
  type FlowSummary,
  type GrooveArrangement,
  type GroovePatternId,
  type ImprovBadgeTag,
  type ImprovTakeEvaluation,
  type ImprovWindow,
  type PlannedChordNode,
  type RepertoireMusicalSection,
  type SongBlock,
} from '@yuegan/core';
import { useT } from '../../i18n';
import { midiName } from '../../i18n/domain-labels';
import { pianoEngine, type DrumHitScheduleItem } from '../../infrastructure/audio/piano-engine';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import * as Progress from '../../infrastructure/progress';
import {
  normalizePop909Id,
  prefetchPop909Song,
  usePop909Catalog,
  usePop909Song,
} from '../../infrastructure/repertoire/open-repertoire-store';
import { formatChordNodeSymbol, pitchClassLabel } from '../../questions';
import type { PlaybackEvent } from '../../questions/playback';
import {
  FlowTimelineRibbon,
  type FlowRibbonMode,
} from '../components/FlowTimelineRibbon';
import {
  HandFingeringDiagram,
  type FlashKeyFeedback,
  type PolyphonicDemoFrame,
} from '../components/HandFingeringDiagram';
import { TopBar } from '../components/Chrome';
import { MidiConnectControls } from '../components/MidiConnectControls';
import { go, useProgressVersion } from '../hooks';
import '../styles.css';

export type SongJourneyStep = 1 | 2 | 3 | 4 | 5;

const STEPS: readonly SongJourneyStep[] = [1, 2, 3, 4, 5];

const STEP_TITLE_KEYS: Readonly<Record<SongJourneyStep, string>> = {
  1: 'songJourney.stepShort.1',
  2: 'songJourney.stepShort.2',
  3: 'songJourney.stepShort.3',
  4: 'songJourney.stepShort.4',
  5: 'songJourney.stepShort.5',
};

const STEP2_GROOVES: readonly { readonly id: GroovePatternId; readonly labelKey: string }[] = [
  { id: 'step2-quarter', labelKey: 'songJourney.groove.step2Quarter' },
  { id: 'step2-whole', labelKey: 'songJourney.groove.step2Whole' },
];

const STEP3_GROOVES: readonly { readonly id: GroovePatternId; readonly labelKey: string }[] = [
  { id: 'section-dynamic', labelKey: 'songJourney.groove.sectionDynamic' },
  { id: 'ballad-arp-158', labelKey: 'songJourney.groove.balladArp' },
  { id: 'pop-syncopated', labelKey: 'songJourney.groove.popSyncopated' },
  { id: 'waltz-34', labelKey: 'songJourney.groove.waltz34' },
  { id: 'step2-quarter', labelKey: 'songJourney.groove.step2Quarter' },
];

const TEMPO_OPTIONS: readonly number[] = [0.6, 0.75, 0.9, 1];

const SECTION_LABEL_KEYS: Readonly<Record<RepertoireMusicalSection, string>> = {
  intro: 'blindplay.section.intro',
  verse: 'blindplay.section.verse',
  chorus: 'blindplay.section.chorus',
  interlude: 'blindplay.section.interlude',
  outro: 'blindplay.section.outro',
};

const WINDOW_KIND_KEYS: Readonly<Record<ImprovWindow['kind'], string>> = {
  interlude: 'songJourney.windowKind.interlude',
  'phrase-tail': 'songJourney.windowKind.phraseTail',
  outro: 'songJourney.windowKind.outro',
};

const IMPROV_BADGE_KEYS: Readonly<Record<ImprovBadgeTag, string>> = {
  'harmonic-explorer': 'songJourney.improvBadge.harmonicExplorer',
  'pentatonic-flow': 'songJourney.improvBadge.pentatonicFlow',
  'groove-responder': 'songJourney.improvBadge.grooveResponder',
  'first-spark': 'songJourney.improvBadge.firstSpark',
};

const LOWER_ROW_OFFSETS: Readonly<Record<string, number>> = {
  z: 0,
  s: 1,
  x: 2,
  d: 3,
  c: 4,
  v: 5,
  g: 6,
  b: 7,
  h: 8,
  n: 9,
  j: 10,
  m: 11,
  ',': 12,
  l: 13,
  '.': 14,
  ';': 15,
  '/': 16,
};

const UPPER_ROW_OFFSETS: Readonly<Record<string, number>> = {
  q: 0,
  '2': 1,
  w: 2,
  '3': 3,
  e: 4,
  r: 5,
  '5': 6,
  t: 7,
  '6': 8,
  y: 9,
  '7': 10,
  u: 11,
  i: 12,
  '9': 13,
  o: 14,
  '0': 15,
  p: 16,
  '[': 17,
  '=': 18,
};

function isValidGrooveId(raw: string | undefined): raw is GroovePatternId {
  return (
    raw === 'step2-whole' ||
    raw === 'step2-quarter' ||
    raw === 'ballad-arp-158' ||
    raw === 'pop-syncopated' ||
    raw === 'waltz-34' ||
    raw === 'section-dynamic'
  );
}

function buildStep1DemoFrames(
  plan: ChordTransitionDrillPlan,
): { readonly frames: readonly PolyphonicDemoFrame[]; readonly events: readonly PlaybackEvent[] } {
  const frames: PolyphonicDemoFrame[] = [];
  const events: PlaybackEvent[] = [];
  const stepDurSec = 1.05;
  let cursorSec = 0;

  for (const step of plan.steps) {
    const startMs = Math.round(cursorSec * 1000);
    const durMs = Math.round(stepDurSec * 1000);
    const midis = step.notes.map((n) => n.midi);
    frames.push({
      startMs,
      durMs,
      notes: step.notes,
      heldMidis: midis,
    });
    if (midis.length > 0) {
      events.push({
        midis,
        at: cursorSec,
        dur: stepDurSec * 0.85,
        vel: 0.78,
      });
    }
    cursorSec += stepDurSec;
  }

  return { frames, events };
}

function formatTransposeSigned(semi: number): string {
  if (semi === 0) return '0';
  return semi > 0 ? `+${semi}` : `${semi}`;
}

function formatChordListForDisplay(
  symbols: readonly string[],
  effectiveKeyRoot: number,
): readonly string[] {
  if (symbols.length === 0) return [];
  const plan = planChordTransitionDrill({
    rawChordSymbols: symbols,
    keyRoot: effectiveKeyRoot,
    voicingStyle: 'smooth',
    handsMode: 'both-pop',
    loops: 1,
  });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const node of plan.chords) {
    const sym = formatChordNodeSymbol({ ...node, inversion: 'root', bassPc: node.rootPc }, effectiveKeyRoot);
    if (!seen.has(sym)) {
      seen.add(sym);
      out.push(sym);
    }
  }
  return out;
}

interface ImprovLoopBundle {
  readonly accompEvents: readonly PlaybackEvent[];
  readonly melodyEvents: readonly PlaybackEvent[];
  readonly drumHits: readonly DrumHitScheduleItem[];
  readonly totalDurationSec: number;
  readonly chordSpansRel: readonly {
    readonly startSec: number;
    readonly endSec: number;
    readonly rootPc: number;
    readonly quality: ImprovWindow['chordSpans'][number]['quality'];
  }[];
  readonly callBeats: number;
  readonly beatDur: number;
}

export function SongJourneyScreen({
  songId,
  initialStep,
}: {
  readonly songId: string;
  readonly initialStep?: SongJourneyStep | undefined;
}): JSX.Element {
  const t = useT();
  useProgressVersion();
  const settings = Progress.getState().settings;
  const normalizedId = normalizePop909Id(songId);
  const catalog = usePop909Catalog();
  const songSnap = usePop909Song(normalizedId);

  const savedJourney = Progress.getSongJourney(normalizedId);

  const [currentStep, setCurrentStep] = useState<SongJourneyStep>(
    () => initialStep ?? savedJourney?.currentStep ?? 1,
  );
  const [keyMode, setKeyMode] = useState<'beginner-white' | 'original' | 'custom'>(
    () => savedJourney?.keyMode ?? 'beginner-white',
  );
  const [customTranspose, setCustomTranspose] = useState<number>(
    () => savedJourney?.customTranspose ?? 0,
  );

  // Audio controls
  const [melodyVolume, setMelodyVolume] = useState<number>(() => savedJourney?.melodyVolume ?? 0.75);
  const [drumEnabled, setDrumEnabled] = useState<boolean>(() => savedJourney?.drumEnabled ?? true);
  const [accompEnabled, setAccompEnabled] = useState<boolean>(false);
  const [tempoScale, setTempoScale] = useState<number>(1);
  const [audioLoading, setAudioLoading] = useState<boolean>(false);

  // Step 1 state
  const [step1Voicing, setStep1Voicing] = useState<ChordVoicingStyle>('smooth');
  const [step1Cursor, setStep1Cursor] = useState<number>(0);
  const [step1MatchedMidis, setStep1MatchedMidis] = useState<readonly number[]>([]);
  const [step1DemoPlaying, setStep1DemoPlaying] = useState<boolean>(false);
  const [step1Done, setStep1Done] = useState<boolean>(
    () => savedJourney?.stepCompleted[0] ?? false,
  );

  // Step 2 / 3 / 4 Flow state
  const [selectedBlockIds, setSelectedBlockIds] = useState<readonly string[]>([]);
  const [step2Groove, setStep2Groove] = useState<GroovePatternId>('step2-quarter');
  const [step3Groove, setStep3Groove] = useState<GroovePatternId>(() =>
    isValidGrooveId(savedJourney?.selectedGroove) ? savedJourney.selectedGroove : 'section-dynamic',
  );
  const [gateFallback, setGateFallback] = useState<boolean>(false);
  const [gateSlotIdx, setGateSlotIdx] = useState<number>(0);
  const [gateMatchedMidis, setGateMatchedMidis] = useState<readonly number[]>([]);

  const [isFlowPlaying, setIsFlowPlaying] = useState<boolean>(false);
  const [flowActiveSlotIdx, setFlowActiveSlotIdx] = useState<number>(0);
  const [flowMatchedMidis, setFlowMatchedMidis] = useState<readonly number[]>([]);
  const [flowLastVerdict, setFlowLastVerdict] = useState<{
    readonly verdict: FlowHitFeedback['verdict'];
    readonly seq: number;
  } | null>(null);
  const [flowStreakBars, setFlowStreakBars] = useState<number>(0);
  const [flowSummary, setFlowSummary] = useState<FlowSummary | null>(null);
  const [pedalHintState, setPedalHintState] = useState<'idle' | 'cue' | 'good' | 'offbeat'>('idle');

  // Step 4 pure-ear toggle
  const [pureEarHide, setPureEarHide] = useState<boolean>(false);

  // LRC modal
  const [lrcModalOpen, setLrcModalOpen] = useState<boolean>(false);
  const [lrcDraft, setLrcDraft] = useState<string>(() => Progress.getSongLrc(normalizedId));

  // Step 5 improv state
  const [improvWindowIdx, setImprovWindowIdx] = useState<number>(0);
  const [improvSubMode, setImprovSubMode] = useState<'free' | 'call-response'>('free');
  const [motifSeed, setMotifSeed] = useState<number>(1);
  const [isImprovPlaying, setIsImprovPlaying] = useState<boolean>(false);
  const [isRecordingTake, setIsRecordingTake] = useState<boolean>(false);
  const [recordedNoteCount, setRecordedNoteCount] = useState<number>(0);
  const [improvEval, setImprovEval] = useState<ImprovTakeEvaluation | null>(null);
  const [improvPhase, setImprovPhase] = useState<'listen' | 'respond'>('listen');
  const [improvActiveSpanIdx, setImprovActiveSpanIdx] = useState<number>(0);
  const [lastTakeEvents, setLastTakeEvents] = useState<readonly PlaybackEvent[]>([]);

  // Shared key flash
  const [flashKey, setFlashKey] = useState<FlashKeyFeedback | null>(null);
  const flashSeqRef = useRef(0);
  const verdictSeqRef = useRef(0);
  const playRunIdRef = useRef(0);
  const flowStateRef = useRef<FlowSessionState | null>(null);
  const lastPedalGoodUntilRef = useRef<number>(0);
  const lastRecordedNotesRef = useRef<
    { readonly midi: number; readonly loopAtSec: number; readonly atSec: number }[]
  >([]);
  const pressedKeysRef = useRef<Map<string, number>>(new Map());

  // Sync route initialStep changes
  useEffect(() => {
    if (initialStep !== undefined) {
      playRunIdRef.current += 1;
      pianoEngine.stopNow();
      setIsFlowPlaying(false);
      setIsImprovPlaying(false);
      setStep1DemoPlaying(false);
      setFlowActiveSlotIdx(0);
      setFlowMatchedMidis([]);
      setCurrentStep(initialStep);
    }
  }, [initialStep]);

  // Sync MIDI & audio warmup on mount, stop audio cleanly on unmount
  useEffect(() => {
    pianoEngine.warmup();
    void midiEngine.reconnectIfGranted();
    return () => {
      playRunIdRef.current += 1;
      pianoEngine.stopNow();
    };
  }, [normalizedId]);

  // Sync LRC draft when songId changes
  useEffect(() => {
    setLrcDraft(Progress.getSongLrc(normalizedId));
  }, [normalizedId]);

  // Apply mixer volumes whenever changed
  useEffect(() => {
    pianoEngine.setMelodyGuideVolume(melodyVolume);
  }, [melodyVolume]);

  useEffect(() => {
    pianoEngine.setDrumVolume(drumEnabled ? 0.65 : 0);
  }, [drumEnabled]);

  useEffect(() => {
    pianoEngine.setAccompGuideVolume(currentStep === 5 ? 0.45 : accompEnabled ? 0.42 : 0);
  }, [accompEnabled, currentStep]);

  const stopAllPlayback = useCallback(() => {
    playRunIdRef.current += 1;
    pianoEngine.stopNow();
    setStep1DemoPlaying(false);
    setIsFlowPlaying(false);
    setIsImprovPlaying(false);
    setIsRecordingTake(false);
  }, []);

  const ensureAudioReady = useCallback(async () => {
    pianoEngine.warmup();
    if (!pianoEngine.isReady()) {
      setAudioLoading(true);
      try {
        await pianoEngine.load();
      } finally {
        setAudioLoading(false);
      }
    }
    pianoEngine.setMelodyGuideVolume(melodyVolume);
    pianoEngine.setDrumVolume(drumEnabled ? 0.65 : 0);
    pianoEngine.setAccompGuideVolume(currentStep === 5 ? 0.45 : accompEnabled ? 0.42 : 0);
  }, [accompEnabled, currentStep, drumEnabled, melodyVolume]);

  const song = songSnap.song;

  const blueprint = useMemo(() => {
    if (song === undefined) return null;
    return buildSongBlueprint(song.meta, song.performance, song.annotation, {
      keyMode,
      customTranspose,
      simplifyMode: 'beginner',
    });
  }, [customTranspose, keyMode, song]);

  const lrcLines = useMemo(
    () => parseLrc(Progress.getSongLrc(normalizedId)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedId, lrcModalOpen],
  );

  // Align minor-key degree reference with song-blueprint's relative major (e.g. A minor -> C major, so Am = 6级/vi across Steps 1–4)
  const degreeRefKeyRoot = useMemo(() => {
    if (blueprint === null) return 60;
    return blueprint.effectiveMode === 'minor'
      ? 60 + ((((blueprint.effectiveKeyRoot + 3) % 12) + 12) % 12)
      : blueprint.effectiveKeyRoot;
  }, [blueprint]);

  // Step 1 Plan
  const step1Plan = useMemo(() => {
    if (blueprint === null) return null;
    const rawSyms =
      blueprint.coreChordSymbols.length > 0
        ? blueprint.coreChordSymbols
        : ['C', 'G', 'Am', 'F'];
    return planChordTransitionDrill({
      rawChordSymbols: rawSyms,
      keyRoot: degreeRefKeyRoot,
      voicingStyle: step1Voicing,
      handsMode: 'both-pop',
      loops: 1,
    });
  }, [blueprint, degreeRefKeyRoot, step1Voicing]);

  const step1Demo = useMemo(
    () => (step1Plan !== null ? buildStep1DemoFrames(step1Plan) : null),
    [step1Plan],
  );

  // Active groove for Steps 2/3/4
  const activeGroove: GroovePatternId =
    currentStep === 2 ? step2Groove : step3Groove;

  const flowArrangement: GrooveArrangement | null = useMemo(() => {
    if (blueprint === null || (currentStep !== 2 && currentStep !== 3 && currentStep !== 4)) {
      return null;
    }
    return arrangeSongGroove(blueprint, {
      grooveId: activeGroove,
      blockIds: selectedBlockIds.length > 0 ? selectedBlockIds : undefined,
      tempoScale,
      includeCountIn: true,
      handsMode: 'both',
    });
  }, [activeGroove, blueprint, currentStep, selectedBlockIds, tempoScale]);

  const flowDemoFrames = useMemo<readonly PolyphonicDemoFrame[]>(() => {
    if (flowArrangement === null) return [];
    return flowArrangement.slots.map((sl) => ({
      startMs: sl.startMs,
      durMs: sl.durMs,
      notes: sl.step.notes,
      heldMidis: sl.allMidis,
    }));
  }, [flowArrangement]);

  // Step 5 active window + loop bundle
  const activeImprovWindow: ImprovWindow | null = useMemo(() => {
    if (blueprint === null || blueprint.improvWindows.length === 0) return null;
    const safeIdx = Math.max(0, Math.min(blueprint.improvWindows.length - 1, improvWindowIdx));
    return blueprint.improvWindows[safeIdx] ?? null;
  }, [blueprint, improvWindowIdx]);

  const improvMotif = useMemo(() => {
    if (blueprint === null || activeImprovWindow === null) return null;
    return generateCallResponseMotif(
      activeImprovWindow,
      blueprint.effectiveKeyRoot,
      blueprint.effectiveMode,
      motifSeed,
    );
  }, [activeImprovWindow, blueprint, motifSeed]);

  const improvLoopBundle = useMemo<ImprovLoopBundle | null>(() => {
    if (blueprint === null || activeImprovWindow === null) return null;
    const arr = arrangeSongGroove(blueprint, {
      grooveId: 'ballad-arp-158',
      blockIds: [activeImprovWindow.blockId],
      tempoScale,
      includeCountIn: false,
      handsMode: 'both',
    });

    const minBar = activeImprovWindow.startBar - 1;
    const maxBar = activeImprovWindow.endBar - 1;
    const winSlots = arr.slots.filter((s) => s.barIndex >= minBar && s.barIndex <= maxBar);
    const baseOffsetSec =
      winSlots.length > 0
        ? winSlots[0]!.startSec
        : 0;
    const totalDurationSec = Math.max(
      1.5,
      winSlots.length > 0
        ? winSlots[winSlots.length - 1]!.startSec + winSlots[winSlots.length - 1]!.durSec - baseOffsetSec
        : (activeImprovWindow.endSec - activeImprovWindow.startSec) / tempoScale,
    );

    const accompEvents: PlaybackEvent[] = winSlots
      .filter((sl) => sl.allMidis.length > 0)
      .map((sl) => ({
        midis: sl.allMidis,
        at: Math.max(0, sl.startSec - baseOffsetSec),
        dur: Math.max(0.12, sl.durSec * 0.92),
        vel: sl.isDownbeat ? 0.68 : 0.5,
        bus: 'accompaniment',
      }));

    const drumHits: DrumHitScheduleItem[] = arr.drumHits
      .filter((d) => d.atSec >= baseOffsetSec - 0.02 && d.atSec < baseOffsetSec + totalDurationSec - 0.02)
      .map((d) => ({
        ...d,
        atSec: Math.max(0, d.atSec - baseOffsetSec),
      }));

    const melodyEvents: PlaybackEvent[] = [];
    const beatDur = Math.max(1, activeImprovWindow.beatDur);
    const beatSec = totalDurationSec / beatDur;
    if (improvSubMode === 'call-response' && improvMotif !== null) {
      for (const note of improvMotif.callNotes) {
        melodyEvents.push({
          midi: note.midi,
          at: note.beatOffset * beatSec,
          dur: Math.max(0.12, note.durBeats * beatSec * 0.92),
          vel: note.vel,
          bus: 'melody',
        });
      }
    }

    const rawWinSpanSec = Math.max(0.5, activeImprovWindow.endSec - activeImprovWindow.startSec);
    const chordSpansRel = activeImprovWindow.chordSpans.map((sp) => ({
      startSec: ((sp.startSec - activeImprovWindow.startSec) / rawWinSpanSec) * totalDurationSec,
      endSec: ((sp.endSec - activeImprovWindow.startSec) / rawWinSpanSec) * totalDurationSec,
      rootPc: sp.rootPc,
      quality: sp.quality,
    }));

    return {
      accompEvents,
      melodyEvents,
      drumHits,
      totalDurationSec,
      chordSpansRel,
      callBeats: improvMotif?.callBeats ?? beatDur / 2,
      beatDur,
    };
  }, [activeImprovWindow, blueprint, improvMotif, improvSubMode, tempoScale]);

  const scaledImprovWindow = useMemo<ImprovWindow | null>(() => {
    if (activeImprovWindow === null) return null;
    if (improvLoopBundle === null) return activeImprovWindow;
    return {
      ...activeImprovWindow,
      startSec: 0,
      endSec: improvLoopBundle.totalDurationSec,
      chordSpans: activeImprovWindow.chordSpans.map((sp, idx) => {
        const rel = improvLoopBundle.chordSpansRel[idx];
        return rel !== undefined
          ? { ...sp, startSec: rel.startSec, endSec: rel.endSec }
          : sp;
      }),
    };
  }, [activeImprovWindow, improvLoopBundle]);

  const getImprovElapsedMs = useCallback((): number | null => {
    const raw = pianoEngine.getPlaybackElapsedMs();
    if (raw === null || improvLoopBundle === null || improvLoopBundle.totalDurationSec <= 0) {
      return raw;
    }
    const loopMs = improvLoopBundle.totalDurationSec * 1000;
    return ((raw % loopMs) + loopMs) % loopMs;
  }, [improvLoopBundle]);

  const activeImprovSpan = useMemo(() => {
    if (improvLoopBundle === null || improvLoopBundle.chordSpansRel.length === 0) return null;
    const idx = Math.max(0, Math.min(improvLoopBundle.chordSpansRel.length - 1, improvActiveSpanIdx));
    return improvLoopBundle.chordSpansRel[idx] ?? null;
  }, [improvActiveSpanIdx, improvLoopBundle]);

  const improvSafeZone = useMemo(() => {
    if (blueprint === null) return null;
    return computeImprovSafeZone(
      blueprint.effectiveKeyRoot,
      blueprint.effectiveMode,
      activeImprovSpan,
      [55, 84],
    );
  }, [activeImprovSpan, blueprint]);

  // Step 5 anchors for piano range
  const improvAnchors = useMemo(() => {
    if (blueprint === null) return [];
    const root = blueprint.effectiveKeyRoot;
    return [
      buildHandAnchor('L', Math.max(36, root - 12), 7),
      buildHandAnchor('R', root, 12),
    ];
  }, [blueprint]);

  // Step switch helper
  const selectStep = useCallback(
    (step: SongJourneyStep) => {
      stopAllPlayback();
      setFlowSummary(null);
      setFlowActiveSlotIdx(0);
      setFlowMatchedMidis([]);
      setPedalHintState('idle');
      setCurrentStep(step);
      Progress.updateSongJourney(normalizedId, { currentStep: step });
      go(`#/song/${normalizedId}/${step}`);
    },
    [normalizedId, stopAllPlayback],
  );

  // Key mode switchers
  const switchKeyMode = useCallback(
    (nextMode: 'beginner-white' | 'original' | 'custom', nextCustom?: number) => {
      stopAllPlayback();
      setStep1Cursor(0);
      setStep1MatchedMidis([]);
      setGateSlotIdx(0);
      setGateMatchedMidis([]);
      setFlowActiveSlotIdx(0);
      setFlowMatchedMidis([]);
      setFlowSummary(null);
      setKeyMode(nextMode);
      const customVal = nextCustom ?? customTranspose;
      if (nextCustom !== undefined) {
        setCustomTranspose(customVal);
      }
      Progress.updateSongJourney(normalizedId, {
        keyMode: nextMode,
        customTranspose: customVal,
      });
    },
    [customTranspose, normalizedId, stopAllPlayback],
  );

  const shiftTranspose = useCallback(
    (delta: number) => {
      const base = blueprint?.transposeSemitones ?? 0;
      const next = Math.max(-11, Math.min(11, base + delta));
      switchKeyMode('custom', next);
    },
    [blueprint?.transposeSemitones, switchKeyMode],
  );

  // Step 1 interactions
  const hearStep1Chord = useCallback(
    async (chordIdx?: number) => {
      if (step1Plan === null) return;
      await ensureAudioReady();
      const idx =
        chordIdx ??
        chordIndexForDrillStep(step1Plan, Math.min(step1Cursor, Math.max(0, step1Plan.steps.length - 1)));
      const node = step1Plan.chords[idx];
      if (node === undefined) return;
      const midis = [
        ...node.lhAssignments.map((a) => a.midi),
        ...node.rhAssignments.map((a) => a.midi),
      ];
      if (midis.length > 0) {
        pianoEngine.triggerNotes(midis, 0.9, 0.8);
      }
    },
    [ensureAudioReady, step1Cursor, step1Plan],
  );

  const toggleStep1Demo = useCallback(async () => {
    if (step1DemoPlaying) {
      stopAllPlayback();
      return;
    }
    if (step1Demo === null || step1Demo.events.length === 0) return;
    await ensureAudioReady();
    const runId = ++playRunIdRef.current;
    setStep1DemoPlaying(true);
    try {
      await pianoEngine.playEvents(step1Demo.events);
    } finally {
      if (playRunIdRef.current === runId) {
        setStep1DemoPlaying(false);
      }
    }
  }, [ensureAudioReady, step1Demo, step1DemoPlaying, stopAllPlayback]);

  // Step 2/3/4 Flow Playback
  const finishFlowRun = useCallback(
    (arr: GrooveArrangement) => {
      const state = flowStateRef.current;
      if (state === null) return;
      const finalized = advanceFlowClock(state, arr, arr.totalDurationMs + 600);
      flowStateRef.current = finalized;
      const summary = summarizeFlowSession(finalized, arr);
      setFlowSummary(summary);
      setFlowStreakBars(summary.streakBars);

      if (currentStep === 2) {
        for (const [blkId, pct] of Object.entries(summary.blockAccuracy)) {
          if (pct >= 60) {
            Progress.markSongBlockMastered(normalizedId, blkId);
          }
        }
        Progress.completeSongJourneyStep(normalizedId, 2);
        if (blueprint !== null) {
          Progress.recordUnlockedChordsAndGroove(blueprint.coreChordMask, step2Groove);
        }
      } else if (currentStep === 3) {
        const prevBest = Progress.getSongJourney(normalizedId)?.bestFlowAccuracyPct ?? 0;
        Progress.updateSongJourney(normalizedId, {
          bestFlowAccuracyPct: Math.max(prevBest, summary.accuracyPct),
          selectedGroove: step3Groove,
        });
        Progress.completeSongJourneyStep(normalizedId, 3);
        if (blueprint !== null) {
          Progress.recordUnlockedChordsAndGroove(blueprint.coreChordMask, step3Groove);
        }
      } else if (currentStep === 4) {
        const prevBest = Progress.getSongJourney(normalizedId)?.bestBlindAccuracyPct ?? 0;
        Progress.updateSongJourney(normalizedId, {
          bestBlindAccuracyPct: Math.max(prevBest, summary.accuracyPct),
        });
        Progress.completeSongJourneyStep(normalizedId, 4);
        if (blueprint !== null) {
          Progress.recordUnlockedChordsAndGroove(blueprint.coreChordMask, step3Groove);
        }
      }
    },
    [blueprint, currentStep, normalizedId, step2Groove, step3Groove],
  );

  const startFlowPlayback = useCallback(
    async (overrideBlockIds?: readonly string[]) => {
      if (blueprint === null) return;
      if (isFlowPlaying) {
        stopAllPlayback();
        if (flowArrangement !== null) {
          finishFlowRun(flowArrangement);
        }
        return;
      }

      if (gateFallback && currentStep === 2 && flowArrangement !== null) {
        await ensureAudioReady();
        const sl = flowArrangement.slots[gateSlotIdx];
        if (sl !== undefined && sl.allMidis.length > 0) {
          pianoEngine.triggerNotes(sl.allMidis, 0.85, 0.78);
        }
        return;
      }

      const targetBlocks = overrideBlockIds ?? selectedBlockIds;
      const arr =
        overrideBlockIds !== undefined
          ? arrangeSongGroove(blueprint, {
              grooveId: activeGroove,
              blockIds: targetBlocks.length > 0 ? targetBlocks : undefined,
              tempoScale,
              includeCountIn: true,
              handsMode: 'both',
            })
          : flowArrangement;

      if (arr === null) return;

      await ensureAudioReady();
      const runId = ++playRunIdRef.current;

      flowStateRef.current = createFlowSession(arr);
      setFlowSummary(null);
      setFlowActiveSlotIdx(0);
      setFlowMatchedMidis([]);
      setFlowStreakBars(0);
      setFlowLastVerdict(null);
      setPedalHintState('idle');
      setIsFlowPlaying(true);

      const melodyEvents: PlaybackEvent[] = arr.melodyEvents.map((m) => ({
        midi: m.midi,
        at: m.atSec,
        dur: m.durSec,
        vel: m.vel,
        bus: 'melody',
      }));
      const accompEvents: PlaybackEvent[] = arr.slots
        .filter((sl) => sl.allMidis.length > 0)
        .map((sl) => ({
          midis: sl.allMidis,
          at: sl.startSec,
          dur: Math.max(0.1, sl.durSec * 0.92),
          vel: sl.isDownbeat ? 0.72 : 0.56,
          bus: 'accompaniment',
        }));

      try {
        await pianoEngine.playSongBacking({
          melodyEvents,
          accompEvents,
          drumHits: arr.drumHits,
          totalDurationSec: arr.totalDurationSec,
          loop: false,
        });
        if (playRunIdRef.current === runId) {
          setIsFlowPlaying(false);
          finishFlowRun(arr);
        }
      } catch {
        if (playRunIdRef.current === runId) {
          setIsFlowPlaying(false);
        }
      }
    },
    [
      activeGroove,
      blueprint,
      currentStep,
      ensureAudioReady,
      finishFlowRun,
      flowArrangement,
      gateFallback,
      gateSlotIdx,
      isFlowPlaying,
      selectedBlockIds,
      stopAllPlayback,
      tempoScale,
    ],
  );

  // rAF clock tracker for Flow Mode (updates React ONLY when active slot / streak / pedal cue changes)
  useEffect(() => {
    if (!isFlowPlaying || flowArrangement === null) return;
    let raf = 0;

    const tick = (): void => {
      const elapsedMs = pianoEngine.getPlaybackElapsedMs();
      if (elapsedMs !== null) {
        if (flowStateRef.current !== null) {
          const prevStreak = flowStateRef.current.currentStreakBars;
          const nextState = advanceFlowClock(flowStateRef.current, flowArrangement, elapsedMs);
          if (nextState !== flowStateRef.current) {
            flowStateRef.current = nextState;
            if (nextState.currentStreakBars !== prevStreak) {
              setFlowStreakBars(nextState.currentStreakBars);
            }
          }
        }

        // Locate active slot index cleanly
        let foundIdx = 0;
        const slots = flowArrangement.slots;
        for (let i = 0; i < slots.length; i += 1) {
          const sl = slots[i]!;
          if (elapsedMs >= sl.startMs - 80) {
            foundIdx = i;
          } else {
            break;
          }
        }
        setFlowActiveSlotIdx((prev) => {
          if (prev !== foundIdx) {
            setFlowMatchedMidis(flowStateRef.current?.slots[foundIdx]?.matchedMidis ?? []);
          }
          return prev === foundIdx ? prev : foundIdx;
        });

        // Step 3 pedal coaching window
        if (currentStep === 3) {
          const nowPerf = performance.now();
          if (nowPerf < lastPedalGoodUntilRef.current) {
            setPedalHintState((prev) => (prev === 'good' ? prev : 'good'));
          } else {
            const nearChange = flowArrangement.pedalChangeTimesMs.some(
              (tMs) => elapsedMs >= tMs - 360 && elapsedMs <= tMs + 240,
            );
            const target: 'cue' | 'idle' = nearChange ? 'cue' : 'idle';
            setPedalHintState((prev) => (prev === target ? prev : target));
          }
        }
      }
      raf = window.requestAnimationFrame(tick);
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [currentStep, flowArrangement, isFlowPlaying]);

  // Step 5 Improv loop playback & rAF tracker
  const startImprovLoop = useCallback(async () => {
    if (isImprovPlaying) {
      stopAllPlayback();
      return;
    }
    if (improvLoopBundle === null) return;
    await ensureAudioReady();
    pianoEngine.setAccompGuideVolume(0.45);
    const runId = ++playRunIdRef.current;
    setIsImprovPlaying(true);
    try {
      await pianoEngine.playSongBacking({
        melodyEvents: improvLoopBundle.melodyEvents,
        accompEvents: improvLoopBundle.accompEvents,
        drumHits: improvLoopBundle.drumHits,
        totalDurationSec: improvLoopBundle.totalDurationSec,
        loop: true,
      });
    } finally {
      if (playRunIdRef.current === runId) {
        setIsImprovPlaying(false);
      }
    }
  }, [ensureAudioReady, improvLoopBundle, isImprovPlaying, stopAllPlayback]);

  // Restart Step 5 loop seamlessly when switching motif while playing
  const swapMotifAndReplay = useCallback(async () => {
    const nextSeed = motifSeed + 1;
    setMotifSeed(nextSeed);
    if (!isImprovPlaying || blueprint === null || activeImprovWindow === null || improvLoopBundle === null) {
      return;
    }
    stopAllPlayback();
    await ensureAudioReady();
    pianoEngine.setAccompGuideVolume(0.45);
    const nextMotif = generateCallResponseMotif(
      activeImprovWindow,
      blueprint.effectiveKeyRoot,
      blueprint.effectiveMode,
      nextSeed,
    );
    const beatDur = Math.max(1, activeImprovWindow.beatDur);
    const beatSec = improvLoopBundle.totalDurationSec / beatDur;
    const nextMelodyEvents: PlaybackEvent[] = nextMotif.callNotes.map((note) => ({
      midi: note.midi,
      at: note.beatOffset * beatSec,
      dur: Math.max(0.12, note.durBeats * beatSec * 0.92),
      vel: note.vel,
      bus: 'melody',
    }));
    const runId = ++playRunIdRef.current;
    setIsImprovPlaying(true);
    try {
      await pianoEngine.playSongBacking({
        melodyEvents: nextMelodyEvents,
        accompEvents: improvLoopBundle.accompEvents,
        drumHits: improvLoopBundle.drumHits,
        totalDurationSec: improvLoopBundle.totalDurationSec,
        loop: true,
      });
    } finally {
      if (playRunIdRef.current === runId) {
        setIsImprovPlaying(false);
      }
    }
  }, [
    activeImprovWindow,
    blueprint,
    ensureAudioReady,
    improvLoopBundle,
    isImprovPlaying,
    motifSeed,
    stopAllPlayback,
  ]);

  useEffect(() => {
    if (!isImprovPlaying || improvLoopBundle === null) return;
    let raf = 0;

    const tick = (): void => {
      const elapsedMs = pianoEngine.getPlaybackElapsedMs();
      if (elapsedMs !== null) {
        const loopSec = (elapsedMs / 1000) % improvLoopBundle.totalDurationSec;
        const beatSec = improvLoopBundle.totalDurationSec / improvLoopBundle.beatDur;
        const curBeat = loopSec / Math.max(0.05, beatSec);
        const phase: 'listen' | 'respond' =
          curBeat < improvLoopBundle.callBeats ? 'listen' : 'respond';
        setImprovPhase((prev) => (prev === phase ? prev : phase));

        let spanIdx = 0;
        for (let i = 0; i < improvLoopBundle.chordSpansRel.length; i += 1) {
          const sp = improvLoopBundle.chordSpansRel[i]!;
          if (loopSec >= sp.startSec) {
            spanIdx = i;
          }
        }
        setImprovActiveSpanIdx((prev) => (prev === spanIdx ? prev : spanIdx));
      }
      raf = window.requestAnimationFrame(tick);
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [improvLoopBundle, isImprovPlaying]);

  // Step 5 Recording Toggle
  const toggleImprovRecord = useCallback(async () => {
    if (!isRecordingTake) {
      lastRecordedNotesRef.current = [];
      setRecordedNoteCount(0);
      setImprovEval(null);
      setIsRecordingTake(true);
      if (!isImprovPlaying) {
        await startImprovLoop();
      }
      return;
    }

    setIsRecordingTake(false);
    const notes = lastRecordedNotesRef.current;
    if (blueprint !== null && activeImprovWindow !== null) {
      const evaluation = evaluateImprovTake(
        notes.map((n) => ({ midi: n.midi, atSec: n.atSec })),
        activeImprovWindow,
        blueprint.effectiveKeyRoot,
        blueprint.effectiveMode,
      );
      setImprovEval(evaluation);
    }

    if (notes.length > 0 && isImprovPlaying) {
      const overlay: PlaybackEvent[] = notes.map((n) => ({
        midi: n.midi,
        at: n.loopAtSec,
        dur: 0.45,
        vel: 0.85,
        bus: 'user',
      }));
      setLastTakeEvents(overlay);
      pianoEngine.playTimedOverlay(overlay);
    }
  }, [activeImprovWindow, blueprint, isImprovPlaying, isRecordingTake, startImprovLoop]);

  // Unified Note Input Handler (MIDI, QWERTY, Canvas click)
  const handleNoteInput = useCallback(
    (midi: number, fromMidiDevice: boolean, velocity = 92) => {
      const settings = Progress.getState().settings;
      if (!fromMidiDevice || settings.midiSoundMode === 'web-echo') {
        const gain = Math.max(0.28, Math.min(0.95, (velocity / 127) * 0.85));
        if (pianoEngine.isReady()) {
          pianoEngine.unlock();
          pianoEngine.triggerNotes([midi], 0.65, gain);
        } else {
          void ensureAudioReady().then(() => {
            pianoEngine.triggerNotes([midi], 0.65, gain);
          });
        }
      }

      // Step 1 Input
      if (currentStep === 1 && step1Plan !== null) {
        if (step1DemoPlaying) {
          stopAllPlayback();
        }
        const curStep = step1Plan.steps[step1Cursor];
        if (curStep === undefined) return;
        const isHit = curStep.notes.some((n) => n.midi === midi);
        flashSeqRef.current += 1;
        setFlashKey({ midi, ok: isHit, seq: flashSeqRef.current, velocity });

        if (!isHit) return;
        setStep1MatchedMidis((prev) => {
          if (prev.includes(midi)) return prev;
          const nextMatched = [...prev, midi];
          const allHit = curStep.notes.every((n) => nextMatched.includes(n.midi));
          if (allHit) {
            if (step1Cursor + 1 >= step1Plan.steps.length) {
              setStep1Done(true);
              Progress.completeSongJourneyStep(normalizedId, 1);
            } else {
              setStep1Cursor((c) => c + 1);
            }
            return [];
          }
          return nextMatched;
        });
        return;
      }

      // Step 2 Gate Fallback Input
      if (currentStep === 2 && gateFallback && flowArrangement !== null) {
        const sl = flowArrangement.slots[gateSlotIdx];
        if (sl === undefined) return;
        const expected = sl.allMidis;
        const match = expected.find(
          (m) => !gateMatchedMidis.includes(m) && (m === midi || ((m % 12) + 12) % 12 === ((midi % 12) + 12) % 12),
        );
        const ok = match !== undefined;
        flashSeqRef.current += 1;
        setFlashKey({ midi, ok, seq: flashSeqRef.current, velocity });
        if (!ok) return;

        const nextMatched = [...gateMatchedMidis, match];
        if (nextMatched.length >= expected.length) {
          setGateMatchedMidis([]);
          if (gateSlotIdx + 1 >= flowArrangement.slots.length) {
            setGateSlotIdx(0);
            Progress.completeSongJourneyStep(normalizedId, 2);
            if (blueprint !== null) {
              Progress.recordUnlockedChordsAndGroove(blueprint.coreChordMask, step2Groove);
            }
          } else {
            setGateSlotIdx((i) => i + 1);
          }
        } else {
          setGateMatchedMidis(nextMatched);
        }
        return;
      }

      // Steps 2, 3, 4 Flow Mode Input
      if (
        (currentStep === 2 || currentStep === 3 || currentStep === 4) &&
        isFlowPlaying &&
        flowArrangement !== null &&
        flowStateRef.current !== null
      ) {
        const elapsedMs = pianoEngine.getPlaybackElapsedMs() ?? 0;
        const res = recordFlowNoteOn(flowStateRef.current, flowArrangement, midi, elapsedMs, {
          forgiving: true,
        });
        flowStateRef.current = res.state;
        const ok = res.feedback.verdict !== 'wrong-note' && res.feedback.verdict !== 'miss';
        flashSeqRef.current += 1;
        setFlashKey({ midi, ok, seq: flashSeqRef.current, velocity });
        verdictSeqRef.current += 1;
        setFlowLastVerdict({ verdict: res.feedback.verdict, seq: verdictSeqRef.current });
        setFlowStreakBars(res.state.currentStreakBars);
        if (res.feedback.slotIndex !== null) {
          setFlowMatchedMidis(res.state.slots[res.feedback.slotIndex]?.matchedMidis ?? []);
        }
        return;
      }

      // Steps 2, 3, 4 idle key feedback (light up keys even before pressing Play)
      if ((currentStep === 2 || currentStep === 3 || currentStep === 4) && !isFlowPlaying) {
        flashSeqRef.current += 1;
        setFlashKey({ midi, ok: true, seq: flashSeqRef.current, velocity });
        return;
      }

      // Step 5 Improv Input
      if (currentStep === 5) {
        const safeSet = new Set(improvSafeZone?.safeMidis ?? []);
        const isSafe = safeSet.size === 0 || safeSet.has(midi) || (improvSafeZone?.pentatonicPcs.includes(((midi % 12) + 12) % 12) ?? false);
        flashSeqRef.current += 1;
        setFlashKey({ midi, ok: isSafe, seq: flashSeqRef.current, velocity });

        if (blueprint !== null && activeImprovWindow !== null && improvLoopBundle !== null) {
          const rawMs = pianoEngine.getPlaybackElapsedMs() ?? 0;
          const loopAtSec = (rawMs / 1000) % improvLoopBundle.totalDurationSec;
          const winDur = Math.max(0.5, activeImprovWindow.endSec - activeImprovWindow.startSec);
          const atSec =
            activeImprovWindow.startSec + (loopAtSec / improvLoopBundle.totalDurationSec) * winDur;
          if (isRecordingTake || improvSubMode === 'call-response') {
            lastRecordedNotesRef.current.push({ midi, loopAtSec, atSec });
            setRecordedNoteCount(lastRecordedNotesRef.current.length);
            if (improvSubMode === 'call-response') {
              const evaluation = evaluateImprovTake(
                lastRecordedNotesRef.current.map((n) => ({ midi: n.midi, atSec: n.atSec })),
                activeImprovWindow,
                blueprint.effectiveKeyRoot,
                blueprint.effectiveMode,
              );
              setImprovEval(evaluation);
            }
          }
        }
      }
    },
    [
      activeImprovWindow,
      blueprint,
      currentStep,
      ensureAudioReady,
      flowArrangement,
      gateFallback,
      gateMatchedMidis,
      gateSlotIdx,
      improvLoopBundle,
      improvSafeZone,
      improvSubMode,
      isFlowPlaying,
      isRecordingTake,
      normalizedId,
      step1Cursor,
      step1DemoPlaying,
      step1Plan,
      step2Groove,
      stopAllPlayback,
    ],
  );

  const handleNoteInputRef = useRef(handleNoteInput);
  handleNoteInputRef.current = handleNoteInput;

  const currentStepRef = useRef(currentStep);
  currentStepRef.current = currentStep;
  const flowArrRef = useRef(flowArrangement);
  flowArrRef.current = flowArrangement;
  const isFlowPlayingRef = useRef(isFlowPlaying);
  isFlowPlayingRef.current = isFlowPlaying;

  // Web MIDI listener (noteon + CC64 sustain pedal coaching in Step 3)
  useEffect(() => {
    const unsub = midiEngine.subscribeEvents((ev) => {
      if (ev.type === 'noteon') {
        const velByte = Math.max(1, Math.min(127, Math.round(ev.velocity * 127)));
        handleNoteInputRef.current(ev.midi, true, velByte);
        return;
      }
      if ((ev.type === 'pedal-down' || ev.type === 'pedal-up') && ev.cc === 64) {
        if (currentStepRef.current === 3 && isFlowPlayingRef.current && flowArrRef.current !== null) {
          const elapsedMs = pianoEngine.getPlaybackElapsedMs();
          if (elapsedMs !== null) {
            const onBeat = flowArrRef.current.pedalChangeTimesMs.some(
              (tMs) => Math.abs(elapsedMs - tMs) <= 380,
            );
            if (onBeat) {
              lastPedalGoodUntilRef.current = performance.now() + 1100;
              setPedalHintState('good');
            } else if (ev.type === 'pedal-down') {
              setPedalHintState('offbeat');
            }
          }
        }
      }
    });
    return unsub;
  }, []);

  // QWERTY Dual-Row Piano Bindings
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent): void => {
      if (lrcModalOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      const anchors =
        currentStep === 1
          ? step1Plan?.anchors ?? []
          : currentStep === 5
            ? improvAnchors
            : flowArrangement?.anchors ?? [];
      const lhAnchor = anchors.find((a) => a.hand === 'L');
      const rhAnchor = anchors.find((a) => a.hand === 'R');
      const lowerBaseC = lhAnchor !== undefined ? Math.floor(lhAnchor.rootMidi / 12) * 12 : 48;
      const upperBaseC = rhAnchor !== undefined ? Math.floor(rhAnchor.rootMidi / 12) * 12 : 60;

      const lowerOffset = LOWER_ROW_OFFSETS[key];
      if (lowerOffset !== undefined) {
        event.preventDefault();
        const midi = lowerBaseC + lowerOffset;
        pressedKeysRef.current.set(key, midi);
        handleNoteInputRef.current(midi, false, 90);
        return;
      }
      const upperOffset = UPPER_ROW_OFFSETS[key];
      if (upperOffset !== undefined) {
        event.preventDefault();
        const midi = upperBaseC + upperOffset;
        pressedKeysRef.current.set(key, midi);
        handleNoteInputRef.current(midi, false, 90);
      }
    };

    const onKeyup = (event: KeyboardEvent): void => {
      pressedKeysRef.current.delete(event.key.toLowerCase());
    };

    document.addEventListener('keydown', onKeydown);
    document.addEventListener('keyup', onKeyup);
    return () => {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('keyup', onKeyup);
    };
  }, [currentStep, flowArrangement?.anchors, improvAnchors, lrcModalOpen, step1Plan?.anchors]);

  const handleCanvasPress = useCallback((midi: number) => {
    handleNoteInputRef.current(midi, false, 92);
  }, []);

  const getPlaybackElapsedMs = useCallback(() => pianoEngine.getPlaybackElapsedMs(), []);

  // Snowball Next-Song Recommendations
  const recommendations = useMemo(() => {
    if (catalog.status !== 'ready' || blueprint === null) return [];
    const mask = Math.max(Progress.getUnlockedChordMask(), blueprint.coreChordMask);
    return recommendNextSongs(catalog.songs, mask, [normalizedId], 4);
  }, [blueprint, catalog.songs, catalog.status, normalizedId]);

  if (songSnap.status === 'loading' || songSnap.status === 'idle') {
    return (
      <div className="sj-page">
        <TopBar />
        <div className="sj-xray-card">
          <div className="sj-header-top">
            <a className="btn small" href="#/">
              {t('songJourney.backHome')}
            </a>
            <span>{t('songJourney.loading')}</span>
          </div>
        </div>
      </div>
    );
  }

  if (songSnap.status === 'error' || blueprint === null || song === undefined) {
    return (
      <div className="sj-page">
        <TopBar />
        <div className="sj-xray-card">
          <div className="sj-header-top">
            <a className="btn small" href="#/">
              {t('songJourney.backHome')}
            </a>
            <span>{t('songJourney.loadError')}</span>
            <button type="button" className="btn small" onClick={songSnap.retry}>
              {t('blindplay.repertoire.retry')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const keyDisplay = pitchClassLabel(blueprint.effectiveKeyRoot % 12, blueprint.effectiveKeyRoot);
  const modeDisplay =
    blueprint.effectiveMode === 'minor' ? t('songJourney.modeMinor') : t('songJourney.modeMajor');
  const coreChordsList = formatChordListForDisplay(
    blueprint.coreChordSymbols,
    degreeRefKeyRoot,
  );
  const coreChordsText = coreChordsList.length > 0 ? coreChordsList.join(' · ') : '—';
  const stepCompleted = savedJourney?.stepCompleted ?? [false, false, false, false, false];
  const masteredBlocks = new Set(savedJourney?.masteredBlockIds ?? []);

  // Step 1 active chord info
  const step1VisualIdx = Math.min(step1Cursor, Math.max(0, (step1Plan?.steps.length ?? 1) - 1));
  const step1ActiveChordIdx =
    step1Plan !== null ? chordIndexForDrillStep(step1Plan, step1VisualIdx) : 0;
  const step1ActiveNode: PlannedChordNode | null =
    step1Plan?.chords[step1ActiveChordIdx] ?? null;
  const step1SavingsPct =
    step1Plan !== null &&
    step1Plan.rootOnlyVoiceDistance > 0 &&
    step1Plan.totalVoiceDistance < step1Plan.rootOnlyVoiceDistance
      ? Math.round(
          ((step1Plan.rootOnlyVoiceDistance - step1Plan.totalVoiceDistance) /
            step1Plan.rootOnlyVoiceDistance) *
            100,
        )
      : 0;

  const step1StageHeader =
    step1ActiveNode !== null ? (
      <div className="chord-anatomy-card">
        <div className="cac-top-row">
          <div className="cac-identity">
            <span className="cac-symbol">
              {formatChordNodeSymbol(step1ActiveNode, degreeRefKeyRoot)}
            </span>
            <span className="cac-degree-pill">
              {t('chordtransition.degreeBadge', {
                deg: `${step1ActiveNode.accidental === 'b' ? '♭' : step1ActiveNode.accidental === '#' ? '♯' : ''}${step1ActiveNode.degree}`,
                numeral: step1ActiveNode.numeral,
                fn: t(`blindplay.coach.fn.${step1ActiveNode.functionTag}`),
              })}
            </span>
          </div>
          <div className="cac-notes-summary">
            <span className="cac-notes-label">{t('chordtransition.constituentNotes')}</span>
            <strong className="cac-notes-list">
              {(step1ActiveNode.rhAssignments.length > 0
                ? step1ActiveNode.rhAssignments.map((a) => midiName(a.midi))
                : step1ActiveNode.shapeMidis.map((m) => midiName(m))
              ).join(' · ')}
            </strong>
          </div>
        </div>
        <div className="cac-transition-row">
          {step1ActiveChordIdx === 0 ? (
            <span className="cac-trans-opening">{t('songJourney.step1.anchorFirst')}</span>
          ) : step1ActiveNode.commonToneMidis.length > 0 ? (
            <>
              <span className="cac-trans-anchor">
                {t('songJourney.step1.anchorKeep', {
                  list: [...step1ActiveNode.lhAssignments, ...step1ActiveNode.rhAssignments]
                    .filter((a) => a.isCommonTone)
                    .map((a) => `${a.hand === 'L' ? t('blindplay.handLeftShort') : t('blindplay.handRightShort')}${a.finger} (${midiName(a.midi)})`)
                    .join(' · '),
                })}
              </span>
              <span className="cac-trans-move">
                {t('songJourney.step1.moveHint', {
                  list: [...step1ActiveNode.lhAssignments, ...step1ActiveNode.rhAssignments]
                    .filter((a) => !a.isCommonTone)
                    .map((a) => `${a.hand === 'L' ? t('blindplay.handLeftShort') : t('blindplay.handRightShort')}${a.finger}→${midiName(a.midi)}`)
                    .join(' · '),
                })}
              </span>
            </>
          ) : (
            <span className="cac-trans-no-anchor">{t('songJourney.step1.anchorShift')}</span>
          )}
        </div>
      </div>
    ) : undefined;

  // Flow active step & matched midis for Steps 2/3/4
  const flowCurrentSlot =
    flowArrangement !== null
      ? currentStep === 2 && gateFallback
        ? flowArrangement.slots[gateSlotIdx] ?? null
        : flowArrangement.slots[flowActiveSlotIdx] ?? null
      : null;

  const ribbonMode: FlowRibbonMode =
    currentStep === 4 ? 'degree-only' : currentStep === 5 ? 'improv' : 'guided';

  const blockLabel = (blk: SongBlock): string => {
    const secName = t(SECTION_LABEL_KEYS[blk.section]);
    return `${secName} · ${t('songJourney.blockBars', { start: blk.startBar, end: blk.endBar })}`;
  };

  const toggleBlockSelection = (blockId: string): void => {
    stopAllPlayback();
    setFlowSummary(null);
    setFlowActiveSlotIdx(0);
    setFlowMatchedMidis([]);
    setGateSlotIdx(0);
    setGateMatchedMidis([]);
    setSelectedBlockIds((prev) =>
      prev.includes(blockId) ? prev.filter((id) => id !== blockId) : [...prev, blockId],
    );
  };

  const renderControlsBar = (): JSX.Element => (
    <div className="sj-controls-bar">
      <button
        type="button"
        className={`sj-play-btn ${isFlowPlaying ? 'is-playing' : ''}`}
        disabled={audioLoading}
        onClick={() => void startFlowPlayback()}
      >
        {audioLoading
          ? t('songJourney.loadingAudio')
          : isFlowPlaying
            ? t('songJourney.stop')
            : t('songJourney.play')}
      </button>

      <label className="sj-slider-group">
        <span>{t('songJourney.melodyVol')}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(melodyVolume * 100)}
          onChange={(e) => {
            const val = Number(e.target.value) / 100;
            setMelodyVolume(val);
            Progress.updateSongJourney(normalizedId, { melodyVolume: val });
          }}
        />
        <span>{Math.round(melodyVolume * 100)}%</span>
      </label>

      <button
        type="button"
        className={`blind-seg-btn ${drumEnabled ? 'active' : ''}`}
        onClick={() => {
          const next = !drumEnabled;
          setDrumEnabled(next);
          Progress.updateSongJourney(normalizedId, { drumEnabled: next });
        }}
      >
        🥁 {t('songJourney.drumToggle')}
      </button>

      <button
        type="button"
        className={`blind-seg-btn ${accompEnabled ? 'active' : ''}`}
        onClick={() => setAccompEnabled((v) => !v)}
      >
        🎹 {t('songJourney.accompToggle')}
      </button>

      <div className="blind-seg" role="group" aria-label={t('songJourney.tempoLabel')}>
        {TEMPO_OPTIONS.map((scale) => (
          <button
            key={scale}
            type="button"
            className={Math.abs(tempoScale - scale) < 0.02 ? 'blind-seg-btn active' : 'blind-seg-btn'}
            onClick={() => {
              stopAllPlayback();
              setFlowActiveSlotIdx(0);
              setFlowMatchedMidis([]);
              setTempoScale(scale);
            }}
          >
            {scale}x
          </button>
        ))}
      </div>

      <button
        type="button"
        className="btn small"
        onClick={() => setLrcModalOpen(true)}
      >
        {t('songJourney.lrcOpenBtn')}
      </button>
    </div>
  );

  const renderBlockPills = (): JSX.Element => (
    <div className="sj-block-row">
      <button
        type="button"
        className={`sj-block-pill ${selectedBlockIds.length === 0 ? 'is-active' : ''}`}
        onClick={() => {
          stopAllPlayback();
          setFlowSummary(null);
          setFlowActiveSlotIdx(0);
          setFlowMatchedMidis([]);
          setGateSlotIdx(0);
          setGateMatchedMidis([]);
          setSelectedBlockIds([]);
        }}
      >
        {t('songJourney.fullSongMode')}
      </button>
      {blueprint.blocks.map((blk) => {
        const isSelected = selectedBlockIds.includes(blk.blockId);
        const isMastered = masteredBlocks.has(blk.blockId);
        return (
          <button
            key={blk.blockId}
            type="button"
            className={`sj-block-pill ${isSelected ? 'is-active' : ''} ${isMastered ? 'is-mastered' : ''}`}
            onClick={() => toggleBlockSelection(blk.blockId)}
          >
            <span>{blockLabel(blk)}</span>
            {blk.duplicateOfBlockId !== null ? (
              <span className="sj-block-tag">{t('songJourney.blockReuse')}</span>
            ) : null}
            {isMastered ? <span className="sj-step-check">✓</span> : null}
          </button>
        );
      })}
    </div>
  );

  const renderFlowSummaryCard = (): JSX.Element | null => {
    if (flowSummary === null) return null;
    const weakestBlock =
      flowSummary.weakestBlockId !== null
        ? blueprint.blocks.find((b) => b.blockId === flowSummary.weakestBlockId) ?? null
        : null;
    const weakestPct =
      flowSummary.weakestBlockId !== null
        ? (flowSummary.blockAccuracy[flowSummary.weakestBlockId] ?? 0)
        : 100;

    const biasText =
      Math.abs(flowSummary.avgTimingBiasMs) <= 25
        ? t('songJourney.summaryBiasOnTime', { ms: flowSummary.avgTimingBiasMs })
        : flowSummary.avgTimingBiasMs < 0
          ? t('songJourney.summaryBiasEarly', { ms: flowSummary.avgTimingBiasMs })
          : t('songJourney.summaryBiasLate', { ms: flowSummary.avgTimingBiasMs });

    return (
      <div className="sj-summary-card">
        <div className="sj-summary-metrics">
          <strong>{t('songJourney.summaryTitle')}</strong>
          <span>{t('songJourney.summaryAcc', { pct: flowSummary.accuracyPct })}</span>
          <span>{t('songJourney.summaryRhythm', { pct: flowSummary.rhythmPct })}</span>
          <span>🔥 {t('songJourney.summaryStreak', { n: flowSummary.streakBars })}</span>
          <span className="muted">{biasText}</span>
        </div>
        <div className="sj-summary-actions">
          {weakestBlock !== null && weakestPct < 90 ? (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setSelectedBlockIds([weakestBlock.blockId]);
                void startFlowPlayback([weakestBlock.blockId]);
              }}
            >
              {t('songJourney.retryWeakest', {
                name: t(SECTION_LABEL_KEYS[weakestBlock.section]),
                pct: weakestPct,
              })}
            </button>
          ) : null}
          {currentStep < 5 ? (
            <button
              type="button"
              className="sj-play-btn"
              onClick={() => selectStep((currentStep + 1) as SongJourneyStep)}
            >
              {t('songJourney.completeStepBtn')}
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="sj-page">
      <TopBar />

      {/* Compact X-Ray Header */}
      <section className="sj-xray-card">
        <div className="sj-header-top">
          <div className="sj-title-group">
            <a
              className="btn small"
              href="#/"
              onClick={() => stopAllPlayback()}
            >
              {t('songJourney.backHome')}
            </a>
            <h1 className="sj-song-title">
              {blueprint.title} <span className="muted">#{normalizedId}</span>
            </h1>
            <span className="sj-song-artist">{blueprint.artist}</span>
            <MidiConnectControls compact />
          </div>

          <div className="sj-key-controls">
            <div className="blind-seg">
              <button
                type="button"
                className={keyMode === 'beginner-white' ? 'blind-seg-btn active' : 'blind-seg-btn'}
                onClick={() => switchKeyMode('beginner-white')}
              >
                {t('songJourney.keyMode.beginnerWhite')}
              </button>
              <button
                type="button"
                className={keyMode === 'original' ? 'blind-seg-btn active' : 'blind-seg-btn'}
                onClick={() => switchKeyMode('original')}
              >
                {t('songJourney.keyMode.original')}
              </button>
            </div>
            <button
              type="button"
              className="btn small"
              onClick={() => shiftTranspose(-1)}
            >
              {t('songJourney.transposeMinus')}
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => shiftTranspose(1)}
            >
              {t('songJourney.transposePlus')}
            </button>
            <span className="song-chip is-teal">
              {t('songJourney.transposeLabel', {
                key: keyDisplay,
                mode: modeDisplay,
                semi: formatTransposeSigned(blueprint.transposeSemitones),
              })}
            </span>
          </div>
        </div>

        <div className="sj-xray-strip">
          <span>
            {t('songJourney.xrayChords', {
              list: coreChordsText,
              n: coreChordsList.length,
            })}
          </span>
          <span>
            {t('songJourney.xrayBars', {
              total: blueprint.totalBars,
              learn: blueprint.newLearnBars,
            })}
          </span>
        </div>

        <div className="sj-stepper" role="tablist">
          {STEPS.map((step) => {
            const done = stepCompleted[step - 1] === true;
            const active = currentStep === step;
            return (
              <button
                key={step}
                type="button"
                role="tab"
                aria-selected={active}
                className={`sj-step-tab ${active ? 'is-active' : ''} ${done ? 'is-done' : ''}`}
                onClick={() => selectStep(step)}
              >
                <span>{t(STEP_TITLE_KEYS[step])}</span>
                {done ? <span className="sj-step-check">✓</span> : null}
              </button>
            );
          })}
        </div>
      </section>

      {/* Main Step Workspace */}
      <section className="sj-workspace">
        {currentStep === 1 && step1Plan !== null ? (
          <>
            <div className="sj-step-head">
              <div>
                <h2 className="sj-step-title">{t('songJourney.step1.title')}</h2>
                <p className="sj-step-sub">
                  {t('songJourney.step1.sub', { n: step1Plan.chords.length })}
                </p>
              </div>
              <div className="sj-key-controls">
                {step1SavingsPct > 0 ? (
                  <span className="chord-savings-badge">
                    ✨ {t('songJourney.step1.savings', { pct: step1SavingsPct })}
                  </span>
                ) : null}
                <div className="blind-seg">
                  <button
                    type="button"
                    className={step1Voicing === 'smooth' ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => {
                      stopAllPlayback();
                      setStep1MatchedMidis([]);
                      setStep1Voicing('smooth');
                    }}
                  >
                    {t('songJourney.step1.voicingSmooth')}
                  </button>
                  <button
                    type="button"
                    className={step1Voicing === 'root-only' ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => {
                      stopAllPlayback();
                      setStep1MatchedMidis([]);
                      setStep1Voicing('root-only');
                    }}
                  >
                    {t('songJourney.step1.voicingRoot')}
                  </button>
                </div>
              </div>
            </div>

            <div className="chord-flow-ribbon">
              {step1Plan.chords.map((node, idx) => {
                const isDone = step1Done || step1Cursor >= node.endStep;
                const isActive = idx === step1ActiveChordIdx;
                const sym = formatChordNodeSymbol(node, degreeRefKeyRoot);
                return (
                  <div key={`${idx}-${sym}`} className="chord-flow-item">
                    {idx > 0 ? <span className="chord-flow-arrow">→</span> : null}
                    <button
                      type="button"
                      className={`chord-flow-card ${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''}`}
                      onClick={() => {
                        setStep1Cursor(node.startStep);
                        setStep1MatchedMidis([]);
                        void hearStep1Chord(idx);
                      }}
                    >
                      <div className="cfc-top">
                        <span className="cfc-idx">{idx + 1}</span>
                        <strong className="cfc-sym">{sym}</strong>
                        {isDone ? <span className="cfc-check">✓</span> : null}
                      </div>
                      <div className="cfc-sub">
                        <span>{t(`chordtransition.invShort.${node.inversion}`)}</span>
                        {idx > 0 && node.commonToneMidis.length > 0 ? (
                          <span className="cfc-anchor-count">⚓×{node.commonToneMidis.length}</span>
                        ) : null}
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>

            <HandFingeringDiagram
              anchors={step1Plan.anchors}
              keyRange={step1Plan.keyRange}
              handsMode="both"
              activeStep={step1Plan.steps[step1VisualIdx] ?? null}
              phraseSteps={step1Plan.steps}
              activeStepIndex={step1VisualIdx}
              isDemoPlaying={step1DemoPlaying}
              demoFrames={step1Demo?.frames}
              getDemoTimeMs={getPlaybackElapsedMs}
              matchedMidis={step1MatchedMidis}
              flashKey={flashKey}
              tier="guided"
              handStyle={settings.handStyle}
              handOpacity={settings.handOpacity}
              handScale={settings.handScale}
              fingerSpread={settings.fingerSpread}
              stageZoom={settings.stageZoom}
              blindNextPreview={settings.blindNextPreview}
              handSize={settings.blindHandSize}
              stageHeader={step1StageHeader}
              commonToneMidis={
                step1ActiveChordIdx > 0 && step1ActiveNode !== null
                  ? step1ActiveNode.commonToneMidis
                  : undefined
              }
              onPressKey={handleCanvasPress}
            />

            {step1Done ? (
              <div className="sj-fixed-hud-slot is-good">
                <span>{t('songJourney.step1.doneBanner')}</span>
              </div>
            ) : null}

            <div className="sj-controls-bar">
              <button
                type="button"
                className="btn small"
                onClick={() => void hearStep1Chord()}
              >
                {t('songJourney.step1.hearChord')}
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => void toggleStep1Demo()}
              >
                {step1DemoPlaying ? t('songJourney.stop') : t('songJourney.step1.demoAll')}
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setStep1Cursor(0);
                  setStep1MatchedMidis([]);
                  setStep1Done(false);
                }}
              >
                {t('songJourney.step1.reset')}
              </button>
              <button
                type="button"
                className="sj-play-btn"
                onClick={() => {
                  Progress.completeSongJourneyStep(normalizedId, 1);
                  selectStep(2);
                }}
              >
                {t('songJourney.step1.completeBtn')}
              </button>
            </div>
          </>
        ) : null}

        {currentStep === 2 || currentStep === 3 || currentStep === 4 ? (
          <>
            <div className="sj-step-head">
              <div>
                <h2 className="sj-step-title">
                  {currentStep === 2
                    ? t('songJourney.step2.title')
                    : currentStep === 3
                      ? t('songJourney.step3.title')
                      : t('songJourney.step4.title')}
                </h2>
                <p className="sj-step-sub">
                  {currentStep === 2
                    ? t('songJourney.step2.sub')
                    : currentStep === 3
                      ? t('songJourney.step3.sub')
                      : t('songJourney.step4.sub')}
                </p>
              </div>

              {currentStep === 2 ? (
                <div className="sj-key-controls">
                  <div className="blind-seg">
                    {STEP2_GROOVES.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        className={step2Groove === g.id ? 'blind-seg-btn active' : 'blind-seg-btn'}
                        onClick={() => {
                          stopAllPlayback();
                          setStep2Groove(g.id);
                        }}
                      >
                        {t(g.labelKey)}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={`song-filter-toggle ${gateFallback ? 'is-active' : ''}`}
                    onClick={() => {
                      stopAllPlayback();
                      setGateFallback((v) => !v);
                      setGateSlotIdx(0);
                      setGateMatchedMidis([]);
                    }}
                  >
                    {t('songJourney.gateFallback')}
                  </button>
                </div>
              ) : null}

              {currentStep === 3 ? (
                <div className="blind-seg">
                  {STEP3_GROOVES.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className={step3Groove === g.id ? 'blind-seg-btn active' : 'blind-seg-btn'}
                      onClick={() => {
                        stopAllPlayback();
                        setStep3Groove(g.id);
                        Progress.updateSongJourney(normalizedId, { selectedGroove: g.id });
                      }}
                    >
                      {t(g.labelKey)}
                    </button>
                  ))}
                </div>
              ) : null}

              {currentStep === 4 ? (
                <div className="sj-key-controls">
                  <button
                    type="button"
                    className={`song-filter-toggle ${pureEarHide ? 'is-active' : ''}`}
                    onClick={() => setPureEarHide((v) => !v)}
                  >
                    {t('songJourney.pureEarToggle')}
                  </button>
                  {(savedJourney?.bestBlindAccuracyPct ?? 0) > 0 ? (
                    <span className="song-chip is-done">
                      {t('songJourney.bestBlind', {
                        pct: savedJourney?.bestBlindAccuracyPct ?? 0,
                      })}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            {renderBlockPills()}

            <FlowTimelineRibbon
              blueprint={blueprint}
              arrangement={flowArrangement}
              mode={ribbonMode}
              isPlaying={isFlowPlaying}
              getElapsedMs={getPlaybackElapsedMs}
              lrcLines={lrcLines}
              pureEarHide={pureEarHide}
              lastVerdict={flowLastVerdict}
              streakBars={flowStreakBars}
            />

            {currentStep === 3 ? (
              <div
                className={`sj-fixed-hud-slot ${
                  pedalHintState === 'good'
                    ? 'is-good'
                    : pedalHintState === 'cue'
                      ? 'is-cue'
                      : ''
                }`}
              >
                <span>
                  {pedalHintState === 'good'
                    ? t('songJourney.pedalGood')
                    : pedalHintState === 'cue'
                      ? t('songJourney.pedalCue')
                      : pedalHintState === 'offbeat'
                        ? t('songJourney.pedalOffBeat')
                        : t('songJourney.pedalIdle')}
                </span>
              </div>
            ) : null}

            {currentStep === 2 && gateFallback && flowArrangement !== null ? (
              <div className="sj-fixed-hud-slot is-cue">
                <span>
                  {t('songJourney.gateHint', {
                    cur: Math.min(flowArrangement.slots.length, gateSlotIdx + 1),
                    total: flowArrangement.slots.length,
                  })}
                </span>
              </div>
            ) : null}

            {flowArrangement !== null ? (
              <HandFingeringDiagram
                anchors={flowArrangement.anchors}
                keyRange={flowArrangement.keyRange}
                handsMode="both"
                activeStep={flowCurrentSlot?.step ?? null}
                isDemoPlaying={isFlowPlaying}
                demoFrames={flowDemoFrames}
                getDemoTimeMs={getPlaybackElapsedMs}
                matchedMidis={
                  currentStep === 2 && gateFallback ? gateMatchedMidis : flowMatchedMidis
                }
                flashKey={flashKey}
                tier={currentStep === 4 ? 'blind' : 'guided'}
                handStyle={settings.handStyle}
                handOpacity={settings.handOpacity}
                handScale={settings.handScale}
                fingerSpread={settings.fingerSpread}
                stageZoom={settings.stageZoom}
                blindNextPreview={settings.blindNextPreview}
                handSize={settings.blindHandSize}
                onPressKey={handleCanvasPress}
              />
            ) : null}

            {renderControlsBar()}
            {renderFlowSummaryCard()}
          </>
        ) : null}

        {currentStep === 5 ? (
          <>
            <div className="sj-step-head">
              <div>
                <h2 className="sj-step-title">{t('songJourney.step5.title')}</h2>
                <p className="sj-step-sub">{t('songJourney.step5.sub')}</p>
              </div>
              <div className="blind-seg">
                <button
                  type="button"
                  className={improvSubMode === 'free' ? 'blind-seg-btn active' : 'blind-seg-btn'}
                  onClick={() => {
                    stopAllPlayback();
                    setImprovSubMode('free');
                    setImprovEval(null);
                  }}
                >
                  {t('songJourney.improvModeFree')}
                </button>
                <button
                  type="button"
                  className={
                    improvSubMode === 'call-response' ? 'blind-seg-btn active' : 'blind-seg-btn'
                  }
                  onClick={() => {
                    stopAllPlayback();
                    lastRecordedNotesRef.current = [];
                    setRecordedNoteCount(0);
                    setImprovSubMode('call-response');
                    setImprovEval(null);
                  }}
                >
                  {t('songJourney.improvModeCallResp')}
                </button>
              </div>
            </div>

            {/* Improv Window Selector */}
            <div className="sj-block-row">
              <span className="tiny muted">{t('songJourney.improvWindowLabel')}:</span>
              {blueprint.improvWindows.map((win, idx) => (
                <button
                  key={win.windowId}
                  type="button"
                  className={`sj-block-pill ${idx === improvWindowIdx ? 'is-active' : ''}`}
                  onClick={() => {
                    stopAllPlayback();
                    setImprovWindowIdx(idx);
                    setImprovActiveSpanIdx(0);
                    setImprovEval(null);
                  }}
                >
                  {t(WINDOW_KIND_KEYS[win.kind])} ·{' '}
                  {t('songJourney.blockBars', { start: win.startBar, end: win.endBar })}
                </button>
              ))}
            </div>

            <FlowTimelineRibbon
              blueprint={blueprint}
              arrangement={null}
              mode="improv"
              isPlaying={isImprovPlaying}
              getElapsedMs={getImprovElapsedMs}
              activeImprovWindow={scaledImprovWindow}
              improvSafeZone={improvSafeZone}
            />

            <div
              className={`sj-fixed-hud-slot ${
                improvSubMode === 'call-response'
                  ? improvPhase === 'respond'
                    ? 'is-good'
                    : 'is-cue'
                  : ''
              }`}
            >
              <span>
                {improvSubMode === 'call-response'
                  ? improvPhase === 'listen'
                    ? t('songJourney.callPhaseListen')
                    : t('songJourney.callPhaseRespond')
                  : t('songJourney.qwertyHint')}
              </span>
              {improvEval !== null ? (
                <span className="sj-improv-badge">
                  {t(IMPROV_BADGE_KEYS[improvEval.badgeTag])} ·{' '}
                  {t('songJourney.improvStats', {
                    safe: improvEval.safeRatioPct,
                    hits: improvEval.chordToneDownbeatHits,
                    variety: improvEval.pitchVariety,
                  })}
                </span>
              ) : null}
            </div>

            <HandFingeringDiagram
              anchors={improvAnchors}
              keyRange={[48, 84]}
              handsMode="both"
              activeStep={null}
              flashKey={flashKey}
              tier="anchor"
              handStyle={settings.handStyle}
              handOpacity={settings.handOpacity}
              handScale={settings.handScale}
              fingerSpread={settings.fingerSpread}
              stageZoom={settings.stageZoom}
              blindNextPreview={settings.blindNextPreview}
              handSize={settings.blindHandSize}
              safeScaleMidis={improvSafeZone?.safeMidis}
              improvTargetMidis={improvSafeZone?.landingMidis}
              onPressKey={handleCanvasPress}
            />

            <div className="sj-controls-bar">
              <button
                type="button"
                className={`sj-play-btn ${isImprovPlaying ? 'is-playing' : ''}`}
                disabled={audioLoading}
                onClick={() => void startImprovLoop()}
              >
                {audioLoading
                  ? t('songJourney.loadingAudio')
                  : isImprovPlaying
                    ? t('songJourney.improvLoopStop')
                    : t('songJourney.improvLoopStart')}
              </button>

              {improvSubMode === 'free' ? (
                <>
                  <button
                    type="button"
                    className={`btn small ${isRecordingTake ? 'active' : ''}`}
                    onClick={() => void toggleImprovRecord()}
                  >
                    {isRecordingTake
                      ? t('songJourney.improvRecordStop', { n: recordedNoteCount })
                      : t('songJourney.improvRecordStart')}
                  </button>
                  {lastTakeEvents.length > 0 && !isRecordingTake ? (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        if (pianoEngine.isReady()) {
                          pianoEngine.playTimedOverlay(lastTakeEvents);
                        }
                      }}
                    >
                      {t('songJourney.improvReplayLast')}
                    </button>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void swapMotifAndReplay()}
                >
                  {t('songJourney.improvSwapMotif')}
                </button>
              )}

              <button
                type="button"
                className="sj-play-btn"
                onClick={() => {
                  Progress.completeSongJourneyStep(normalizedId, 5);
                  Progress.recordUnlockedChordsAndGroove(blueprint.coreChordMask, step3Groove);
                }}
              >
                {t('songJourney.step5CompleteBtn')}
              </button>
            </div>

            {stepCompleted[4] ? (
              <div className="sj-summary-card">
                <div className="sj-summary-metrics">
                  <strong>{t('songJourney.step5DoneMsg')}</strong>
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        <div className="tiny muted">{t('songJourney.qwertyHint')}</div>
      </section>

      {/* Snowball Next-Song Footer */}
      {recommendations.length > 0 ? (
        <section className="sj-snowball">
          <div className="song-shelf-head">
            <span className="song-shelf-title">{t('songJourney.snowballTitle')}</span>
            <span className="song-shelf-sub">{t('songJourney.snowballSub')}</span>
          </div>
          <div className="sj-snowball-grid">
            {recommendations.map((rec) => (
              <button
                key={rec.song.id}
                type="button"
                className="song-card"
                onMouseEnter={() => prefetchPop909Song(rec.song.id)}
                onClick={() => {
                  stopAllPlayback();
                  go(`#/song/${rec.song.id}`);
                }}
              >
                <div className="song-card-top">
                  <span className="song-card-title">{rec.song.title}</span>
                  <span className="song-card-id">#{rec.song.id}</span>
                </div>
                <div className="song-card-artist">{rec.song.artist}</div>
                <div className="song-card-chips">
                  <span className="song-chip is-teal">
                    {t('songJourney.snowballMeta', {
                      n: rec.newChordCount,
                      pct: rec.overlapPct,
                    })}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* LRC Paste & Import Modal */}
      {lrcModalOpen ? (
        <div
          className="sj-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('songJourney.lrcTitle')}
        >
          <div className="sj-modal">
            <h3>{t('songJourney.lrcTitle')}</h3>
            <textarea
              value={lrcDraft}
              placeholder={t('songJourney.lrcPlaceholder')}
              onChange={(e) => setLrcDraft(e.target.value)}
            />
            <div className="sj-modal-actions">
              <span className="tiny muted">
                {t('songJourney.lrcParsed', { n: parseLrc(lrcDraft).length })}
              </span>
              <div className="sj-key-controls">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setLrcDraft('')}
                >
                  {t('songJourney.lrcClear')}
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setLrcModalOpen(false)}
                >
                  {t('songJourney.lrcClose')}
                </button>
                <button
                  type="button"
                  className="sj-play-btn"
                  onClick={() => {
                    Progress.setSongLrc(normalizedId, lrcDraft);
                    setLrcModalOpen(false);
                  }}
                >
                  {t('songJourney.lrcSave')}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
