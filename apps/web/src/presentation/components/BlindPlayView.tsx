/**
 * 盲听盲弹（blindplay）作答与复盘视图：
 *   - 曲目与歌词分句导航（如周杰伦《青花瓷》第 1..N 句），不漏音名/简谱；
 *   - 顶部控制台：罗兰电钢琴 MIDI 连接、L1/L2/L3 渐隐、L3 错音模式与实时指标；
 *   - 流式盲盒槽（dazidazi 游标风格）：答题期绝不标音名；
 *   - 琴上动态双手 SVG 舞台：播题实时同步演奏示范 + 跟弹平滑移位与下压脉冲；
 *   - 免离手控制：真琴 MIDI + 踏板、直接点击半透明手指下方的无字琴键、双排电脑键盘盲打；
 *   - 答后复盘：揭晓音名、指法、速度/准确率与「再练本句」/「慢速回放指法与键盘」。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
} from 'react';
import {
  analyzePhraseHarmony,
  describeAnchorTopography,
  describeBlindStepCoaching,
  dominantMissedInterval,
  effectiveBlindErrorMode,
  midiToSolfegeDegree,
  planChordTransitionDrill,
  voiceNumeral,
  type BlindErrorMode,
  type BlindGuidanceTier,
  type BlindHandFocus,
  type BlindMissHint,
  type BlindStep,
  type BlindStepCoaching,
  type BlindTimingTag,
  type BlindVoicingBalance,
  type HandStepActionInfo,
  type RepertoireBarsPerPhrase,
  type RepertoireTextureMode,
  type StepChordDegreeInfo,
} from '@yuegan/core';
import { moduleById } from '../../course/curriculum';
import {
  computeWhiteKeyTranspose,
  matchActiveBlindStage,
  recommendedNextStage,
  stagesForBlindQuestion,
} from '../../course/blind-progression';
import { useT } from '../../i18n';
import { intervalNameKey, midiName } from '../../i18n/domain-labels';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import { createPedalGestureController } from '../../infrastructure/midi/pedal-gestures';
import * as Progress from '../../infrastructure/progress';
import {
  setSongChordDrillBridge,
  transposeRawChordSymbol,
} from '../../questions';
import {
  evaluateFingeringMetricsBridge,
  getBlindFingeringEnginePref,
  getBlindHandSizePref,
  getLumikeyLastErrorBridge,
  getLumikeyLoadStateBridge,
  setBlindFingeringEnginePref,
  setBlindHandSizePref,
  solveWithAcKitBridge,
  solveWithLumikeyAiBridge,
  type FingeringEngineId,
  type HandSize,
  type LumikeyLoadState,
} from '../../questions/blindplay';
import type { BlindPlayQuestion, BlindPracticeScope } from '../../questions/types';
import { go } from '../hooks';
import type { Session } from '../useSession';
import { BlindRhythmRibbon } from './BlindRhythmRibbon';
import {
  FingeringCompareDrawer,
  type EngineComparisonEntry,
} from './FingeringCompareDrawer';
import { HandFingeringDiagram, type FlashKeyFeedback } from './HandFingeringDiagram';
import { MidiConnectControls } from './MidiConnectControls';
import { Piano, type PianoHandle } from './Piano';
import '../styles/app.css';

const TIERS: readonly { id: BlindGuidanceTier; labelKey: string }[] = [
  { id: 'guided', labelKey: 'blindplay.tier.guided' },
  { id: 'anchor', labelKey: 'blindplay.tier.anchor' },
  { id: 'fingering', labelKey: 'blindplay.tier.fingering' },
  { id: 'blind', labelKey: 'blindplay.tier.blind' },
];

const HAND_FOCUS_OPTIONS: readonly { id: BlindHandFocus; labelKey: string }[] = [
  { id: 'lh', labelKey: 'blindplay.handFocus.lh' },
  { id: 'both', labelKey: 'blindplay.handFocus.both' },
  { id: 'rh', labelKey: 'blindplay.handFocus.rh' },
];

const BARS_PER_PHRASE_OPTIONS: readonly RepertoireBarsPerPhrase[] = [1, 2, 4, 8];

const TEXTURE_MODE_OPTIONS: readonly {
  readonly id: RepertoireTextureMode;
  readonly labelKey: string;
}[] = [
  { id: 'melody', labelKey: 'blindplay.texture.melody' },
  { id: 'chords', labelKey: 'blindplay.texture.chords' },
  { id: 'full', labelKey: 'blindplay.texture.full' },
];

const TEMPO_OPTIONS: readonly Progress.BlindTempoScale[] = [0.6, 0.75, 0.9, 1, 1.15];

const TRANSPOSE_OFFSETS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6] as const;

const DEGREE_SEMITONES: Readonly<Record<number, number>> = {
  1: 0,
  2: 2,
  3: 4,
  4: 5,
  5: 7,
  6: 9,
  7: 11,
};

const ASCII_PC_FOR_BRIDGE: readonly string[] = [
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

/** Shared bounded cache so BlindPlayFeedback sees the exact active engine/handSize steps (including async Lumikey AI). */
const SHARED_ENGINE_CACHE = new Map<string, EngineComparisonEntry>();
const MAX_SHARED_ENGINE_CACHE = 64;

function putSharedEngineCache(key: string, entry: EngineComparisonEntry): void {
  if (SHARED_ENGINE_CACHE.size >= MAX_SHARED_ENGINE_CACHE && !SHARED_ENGINE_CACHE.has(key)) {
    const firstKey = SHARED_ENGINE_CACHE.keys().next().value;
    if (firstKey !== undefined) SHARED_ENGINE_CACHE.delete(firstKey);
  }
  SHARED_ENGINE_CACHE.set(key, entry);
}

function buildBlindPhraseKey(question: BlindPlayQuestion): string {
  return [
    question.pieceId,
    question.scope,
    question.phraseIndex,
    question.transposeSemitones,
    question.handFocus,
    question.textureMode ?? '',
    question.barsPerPhrase ?? '',
    question.phraseRange ? `${question.phraseRange.start}-${question.phraseRange.end}` : '',
    question.plan.steps.length,
  ].join('|');
}

function resolveMajorRefRoot(effectiveKeyRoot: number, keySignature?: string): number {
  const isMinorSig = keySignature !== undefined && keySignature.toLowerCase().includes('min');
  return isMinorSig ? effectiveKeyRoot + 3 : effectiveKeyRoot;
}

function formatRelativeDegreeValue(
  midi: number,
  majorRefRoot: number,
  degreeLabels: 'solfege' | 'number',
): string {
  const info = midiToSolfegeDegree(midi, majorRefRoot);
  return degreeLabels === 'number' ? info.number : `${info.number} (${info.solfege})`;
}

interface BlindStitchCta {
  readonly kind: 'stitch-4bar' | 'stitch-chorus' | 'stitch-full';
  readonly labelKey:
    | 'blindplay.stage.stitch4Bar'
    | 'blindplay.stage.stitchChorus'
    | 'blindplay.stage.stitchFull';
  readonly action:
    | { readonly kind: 'stitch-4bar'; readonly barsPerPhrase: 4 }
    | { readonly kind: 'stitch-chorus'; readonly rangeStart: number; readonly rangeEnd: number }
    | { readonly kind: 'stitch-full'; readonly scope: 'follow' };
}

function computeInlineStitchCta(
  question: BlindPlayQuestion,
  phraseMastery: Readonly<Record<string, 0 | 1>>,
): BlindStitchCta | null {
  if (question.barsPerPhrase === undefined || question.totalPhrases <= 1) {
    return null;
  }
  const masteredIndices = Object.entries(phraseMastery)
    .filter(([, v]) => v === 1)
    .map(([k]) => Number(k))
    .filter((n) => Number.isFinite(n));
  if (question.scope === 'phrase' && question.barsPerPhrase === 2 && masteredIndices.length >= 2) {
    const chorusSegs = question.segments.filter(
      (s) => s.isChorusHighlight === true || s.musicalSection === 'chorus',
    );
    if (chorusSegs.length >= 2) {
      const masteredChorus = chorusSegs.filter(
        (s) => phraseMastery[String(s.phraseIndex)] === 1,
      );
      if (masteredChorus.length >= 2) {
        const start = chorusSegs[0]!.phraseIndex;
        const end = chorusSegs[chorusSegs.length - 1]!.phraseIndex;
        return {
          kind: 'stitch-chorus',
          labelKey: 'blindplay.stage.stitchChorus',
          action: { kind: 'stitch-chorus', rangeStart: start, rangeEnd: end },
        };
      }
    }
    return {
      kind: 'stitch-4bar',
      labelKey: 'blindplay.stage.stitch4Bar',
      action: { kind: 'stitch-4bar', barsPerPhrase: 4 },
    };
  }
  if (question.scope === 'phrase' && question.barsPerPhrase === 4 && masteredIndices.length >= 2) {
    return {
      kind: 'stitch-full',
      labelKey: 'blindplay.stage.stitchFull',
      action: { kind: 'stitch-full', scope: 'follow' },
    };
  }
  return null;
}

function timingTagKey(tag: BlindTimingTag): string {
  return `blindplay.timing.${tag}`;
}

function voicingBalanceKey(balance: BlindVoicingBalance): string {
  return `blindplay.voicing.${balance}`;
}

function formatMissDirection(
  hint: BlindMissHint,
  t: ReturnType<typeof useT>,
): string {
  if (hint.targetIsBlack && !hint.playedIsBlack && Math.abs(hint.semitoneDelta) <= 2) {
    return t('blindplay.miss.needBlack');
  }
  if (!hint.targetIsBlack && hint.playedIsBlack && Math.abs(hint.semitoneDelta) <= 2) {
    return t('blindplay.miss.needWhite');
  }
  const absWhite = Math.max(1, Math.abs(hint.whiteKeyDelta));
  if (hint.semitoneDelta < 0) {
    return t('blindplay.miss.tooLow', { n: absWhite });
  }
  return t('blindplay.miss.tooHigh', { n: absWhite });
}

/** 下排 17 半音钢琴键盘映射（Z S X D C V G B H N J M , L . ; /）。 */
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

/** 上排 19 半音钢琴键盘映射（Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P [ =）。 */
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

type ShortcutAction = 'hearNote' | 'hearPhrase' | 'nextPhrase' | 'resetPhrase';

function normalizeKeyToken(key: string): string {
  return key === ' ' ? ' ' : key.toLowerCase();
}

function matchesShortcutKey(eventKey: string, boundKey: string): boolean {
  return normalizeKeyToken(eventKey) === normalizeKeyToken(boundKey);
}

function formatKeyLabel(key: string, spaceLabel: string, enterLabel: string): string {
  if (key === ' ') return spaceLabel;
  if (key === 'Enter') return enterLabel;
  if (key === 'ArrowUp') return '↑';
  if (key === 'ArrowDown') return '↓';
  if (key === 'ArrowLeft') return '←';
  if (key === 'ArrowRight') return '→';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

function stepLabel(step: BlindStep, handLeftShort: string, handRightShort: string): string {
  return step.notes
    .map((n) => `${n.hand === 'L' ? handLeftShort : handRightShort}${n.finger}`)
    .join('+');
}

function formatDegreeToken(chord: StepChordDegreeInfo): string {
  const acc = chord.accidental === 'b' ? '♭' : chord.accidental === '#' ? '♯' : '';
  return `${acc}${chord.degree}`;
}

function formatChordBadgeText(
  chord: StepChordDegreeInfo,
  t: ReturnType<typeof useT>,
): string {
  const deg = formatDegreeToken(chord);
  const qualKey =
    chord.quality === 'maj' && chord.functionTag === 'dominant'
      ? 'blindplay.coach.quality.domMaj'
      : `blindplay.coach.quality.${chord.quality}`;
  const quality = t(qualKey);
  return t(
    chord.isInversion ? 'blindplay.coach.chordBadgeInv' : 'blindplay.coach.chordBadge',
    { deg, quality, numeral: chord.numeral },
  );
}

function formatHandCoachText(
  info: HandStepActionInfo,
  chordDeg: string,
  t: ReturnType<typeof useT>,
): string {
  if (!info.active || info.fingers.length === 0) {
    return t(info.hand === 'L' ? 'blindplay.coach.lhHold' : 'blindplay.coach.rhHold');
  }

  // 多指双音 / 柱式和弦
  if (info.fingers.length >= 2) {
    const fingersStr = info.fingers
      .map((f) => t('blindplay.coach.fingerUnit', { f }))
      .join(' + ');
    let surfaceText: string;
    if (info.blackFingers.length === 0) {
      surfaceText = t('blindplay.coach.surfaceAllWhite', { fingers: fingersStr });
    } else if (info.whiteFingers.length === 0) {
      surfaceText = t('blindplay.coach.surfaceAllBlack', { fingers: fingersStr });
    } else {
      const blackStr = info.blackFingers
        .map((f) => t('blindplay.coach.fingerUnit', { f }))
        .join('+');
      surfaceText = t('blindplay.coach.surfaceMixed', {
        fingers: fingersStr,
        black: blackStr,
      });
    }

    const shapeKey =
      info.shape === 'fifth' && info.hand === 'L'
        ? 'blindplay.coach.shape.lhFifth'
        : info.shape !== 'none' && info.shape !== 'single'
          ? `blindplay.coach.shape.${info.shape}`
          : null;
    const detailParts: string[] = [];
    if (shapeKey !== null) {
      detailParts.push(t(shapeKey));
    }
    if (info.whiteKeySpan >= 2) {
      detailParts.push(t('blindplay.coach.keySpan', { n: info.whiteKeySpan }));
    }
    if (info.motion === 'chord-same-shape') {
      if (info.direction === 'up') detailParts.push(t('blindplay.coach.chordShiftRight'));
      else if (info.direction === 'down') detailParts.push(t('blindplay.coach.chordShiftLeft'));
      else if (info.direction === 'same') detailParts.push(t('blindplay.coach.chordRepeatSame'));
    }
    const rolePrefix =
      info.hand === 'L'
        ? t('blindplay.coach.lhChordRole', { deg: chordDeg })
        : t('blindplay.coach.rhChordRole');
    const paren = detailParts.length > 0 ? `（${detailParts.join(' · ')}）` : '';
    return `${rolePrefix}${surfaceText}${paren}`;
  }

  // 单指触键：给出具体指号 + 白键/黑键 + 相对上一拍的手部动作
  const f = info.fingers[0]!;
  const isBlack = info.blackFingers.length > 0;
  const target = t(isBlack ? 'blindplay.coach.singleBlack' : 'blindplay.coach.singleWhite', {
    f,
  });
  const dir =
    info.direction === 'down' ? t('blindplay.coach.dirDown') : t('blindplay.coach.dirUp');
  const absKeys = Math.max(2, Math.abs(info.whiteKeyDelta));

  switch (info.motion) {
    case 'opening':
      return info.hand === 'L'
        ? t('blindplay.coach.lhOpeningSingle', { deg: chordDeg, target })
        : t('blindplay.coach.rhOpeningSingle', { target });
    case 'repeat-same-finger':
      return t('blindplay.coach.repeatSameFinger', { target });
    case 'repeat-swap-finger':
      return t('blindplay.coach.repeatSwapFinger', { target });
    case 'step-in-hand':
      return t('blindplay.coach.stepInHand', { dir, target });
    case 'skip-in-hand':
      return t('blindplay.coach.skipInHand', { dir, n: absKeys, target });
    case 'thumb-under':
      return t('blindplay.coach.thumbUnder', { dir, target });
    case 'finger-over':
      return t('blindplay.coach.fingerOver', { dir, target });
    case 'stretch':
      return t('blindplay.coach.stretch', { dir, n: Math.max(3, absKeys), target });
    case 'hand-shift':
      return t('blindplay.coach.handShift', { dir, n: absKeys, target });
    default:
      return target;
  }
}

export function BlindPlayAnswer({
  session,
  question,
}: {
  session: Session;
  question: BlindPlayQuestion;
}): JSX.Element {
  const t = useT();
  const midiSnapshot = useSyncExternalStore(
    midiEngine.subscribeSnapshot,
    midiEngine.getSnapshot,
  );
  const settings = Progress.getState().settings;
  const tier = settings.blindTier;
  const l3Mode = settings.blindL3ErrorMode;
  const errorMode = effectiveBlindErrorMode(tier, l3Mode);
  const stream = session.state.blindStream;
  const answered = session.state.answered;

  const [shakeSeq, setShakeSeq] = useState(0);
  const [combo, setCombo] = useState(0);
  const [flashKey, setFlashKey] = useState<FlashKeyFeedback | null>(null);
  const [demoStepIdx, setDemoStepIdx] = useState<number | null>(null);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [rhythmOnly, setRhythmOnly] = useState(false);
  const [fillInMode, setFillInMode] = useState(false);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [rangeStart, setRangeStart] = useState(() => question.phraseRange?.start ?? 0);
  const [rangeEnd, setRangeEnd] = useState(
    () => question.phraseRange?.end ?? Math.max(0, question.totalPhrases - 1),
  );
  const [cmdToast, setCmdToast] = useState<string | null>(null);
  const [customControlsOpen, setCustomControlsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [fingeringEngine, setFingeringEngine] = useState<FingeringEngineId>(
    () => question.initialFingeringEngine ?? getBlindFingeringEnginePref(),
  );
  const [handSize, setHandSize] = useState<HandSize>(
    () => question.initialHandSize ?? getBlindHandSizePref(),
  );

  useEffect(() => {
    setFingeringEngine(settings.blindFingeringEngine);
  }, [settings.blindFingeringEngine]);

  useEffect(() => {
    setHandSize(settings.blindHandSize);
  }, [settings.blindHandSize]);
  const [previewStepIdx, setPreviewStepIdx] = useState<number | null>(null);
  const [lumikeyLoadState, setLumikeyLoadState] = useState<LumikeyLoadState>(
    () => getLumikeyLoadStateBridge(),
  );
  const [lumikeyError, setLumikeyError] = useState<string | null>(
    () => getLumikeyLastErrorBridge(),
  );
  const [engineCacheVersion, setEngineCacheVersion] = useState(0);
  const [playWindowToken, setPlayWindowToken] = useState<number>(
    () => question.getPlayWindow()?.startedAtPerfMs ?? 0,
  );
  const cmdToastTimerRef = useRef<number | null>(null);
  const flashSeqRef = useRef(0);
  const pedalHeldRef = useRef(false);
  const pressedKeysRef = useRef(new Map<string, number>());
  const activeBarChipRef = useRef<HTMLButtonElement | null>(null);

  const phraseKey = useMemo(() => buildBlindPhraseKey(question), [question]);

  const ensureSyncEngine = useCallback(
    (engine: 'classic-v2' | 'ergonomic-v3' | 'ackit-beam', size: HandSize): EngineComparisonEntry => {
      const cacheKey = `${phraseKey}|${size}|${engine}`;
      const hit = SHARED_ENGINE_CACHE.get(cacheKey);
      if (hit !== undefined) {
        return hit;
      }
      let entry: EngineComparisonEntry;
      if (engine === 'ackit-beam') {
        const baseForAckit = ensureSyncEngine('ergonomic-v3', size).steps;
        const out = solveWithAcKitBridge(baseForAckit, question.stepTimingsMs, size);
        entry = {
          steps: out.steps,
          metrics: out.metrics,
          elapsedMs: out.elapsedMs,
          repairedCount: out.repairedCount,
        };
      } else {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const steps = question.computeCoreFingeringVariant(engine, size);
        const metrics = evaluateFingeringMetricsBridge(steps, size);
        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        entry = {
          steps,
          metrics,
          elapsedMs: Math.round((t1 - t0) * 10) / 10,
          repairedCount: 0,
        };
      }
      putSharedEngineCache(cacheKey, entry);
      return entry;
    },
    [phraseKey, question],
  );

  const triggerLumikeyInference = useCallback(
    (size: HandSize) => {
      const cacheKey = `${phraseKey}|${size}|lumikey-ai`;
      if (SHARED_ENGINE_CACHE.has(cacheKey)) {
        setLumikeyLoadState('ready');
        setLumikeyError(null);
        return;
      }
      const baseForAi = ensureSyncEngine('ergonomic-v3', size).steps;
      setLumikeyLoadState('loading');
      setLumikeyError(null);
      void solveWithLumikeyAiBridge(baseForAi, question.stepTimingsMs, size)
        .then((out) => {
          putSharedEngineCache(cacheKey, {
            steps: out.steps,
            metrics: out.metrics,
            elapsedMs: out.elapsedMs,
            repairedCount: out.repairedCount,
          });
          setLumikeyLoadState(getLumikeyLoadStateBridge() === 'error' ? 'error' : 'ready');
          setLumikeyError(getLumikeyLastErrorBridge());
          setEngineCacheVersion((v) => v + 1);
        })
        .catch((err: unknown) => {
          setLumikeyLoadState('error');
          setLumikeyError(err instanceof Error ? err.message : String(err));
        });
    },
    [ensureSyncEngine, phraseKey, question.stepTimingsMs],
  );

  // Sync active engine & compute cached sync outputs when drawer opens or phrase/handSize changes
  const engineOutputs = useMemo(() => {
    void engineCacheVersion;
    const out: Partial<Record<FingeringEngineId, EngineComparisonEntry>> = {};
    if (compareOpen) {
      out['classic-v2'] = ensureSyncEngine('classic-v2', handSize);
      out['ergonomic-v3'] = ensureSyncEngine('ergonomic-v3', handSize);
      out['ackit-beam'] = ensureSyncEngine('ackit-beam', handSize);
    } else if (fingeringEngine === 'ackit-beam') {
      out['ackit-beam'] = ensureSyncEngine('ackit-beam', handSize);
    } else if (fingeringEngine === 'classic-v2' || fingeringEngine === 'ergonomic-v3') {
      out[fingeringEngine] = ensureSyncEngine(fingeringEngine, handSize);
    } else {
      out['ergonomic-v3'] = ensureSyncEngine('ergonomic-v3', handSize);
    }
    const aiCached = SHARED_ENGINE_CACHE.get(`${phraseKey}|${handSize}|lumikey-ai`);
    if (aiCached !== undefined) {
      out['lumikey-ai'] = aiCached;
    }
    return out;
  }, [compareOpen, engineCacheVersion, ensureSyncEngine, fingeringEngine, handSize, phraseKey]);

  const activeSteps: readonly BlindStep[] = useMemo(() => {
    const selected = engineOutputs[fingeringEngine];
    if (selected !== undefined) {
      return selected.steps;
    }
    if (fingeringEngine === 'lumikey-ai' && engineOutputs['ergonomic-v3'] !== undefined) {
      return engineOutputs['ergonomic-v3'].steps;
    }
    return question.plan.steps;
  }, [engineOutputs, fingeringEngine, question.plan.steps]);

  useEffect(() => {
    setPreviewStepIdx(null);
  }, [phraseKey]);

  useEffect(() => {
    if (
      fingeringEngine === 'lumikey-ai' &&
      !SHARED_ENGINE_CACHE.has(`${phraseKey}|${handSize}|lumikey-ai`) &&
      lumikeyLoadState !== 'loading' &&
      lumikeyLoadState !== 'error'
    ) {
      triggerLumikeyInference(handSize);
    }
  }, [fingeringEngine, handSize, lumikeyLoadState, phraseKey, triggerLumikeyInference]);

  const handleSelectEngine = useCallback(
    (engine: FingeringEngineId) => {
      setFingeringEngine(engine);
      setBlindFingeringEnginePref(engine);
      if (engine === 'lumikey-ai') {
        const cacheKey = `${phraseKey}|${handSize}|lumikey-ai`;
        if (!SHARED_ENGINE_CACHE.has(cacheKey)) {
          triggerLumikeyInference(handSize);
        }
      }
      setEngineCacheVersion((v) => v + 1);
    },
    [handSize, phraseKey, triggerLumikeyInference],
  );

  const handleChangeHandSize = useCallback(
    (size: HandSize) => {
      setHandSize(size);
      setBlindHandSizePref(size);
      (session as unknown as { setBlindHandSize?: (s: HandSize) => void }).setBlindHandSize?.(size);
      if (fingeringEngine === 'lumikey-ai') {
        const cacheKey = `${phraseKey}|${size}|lumikey-ai`;
        if (!SHARED_ENGINE_CACHE.has(cacheKey)) {
          triggerLumikeyInference(size);
        }
      }
      setEngineCacheVersion((v) => v + 1);
    },
    [fingeringEngine, phraseKey, session, triggerLumikeyInference],
  );

  const handlePreviewStep = useCallback(
    (stepIndex: number) => {
      setPreviewStepIdx(stepIndex);
      void question.playStepAudio(stepIndex);
    },
    [question],
  );

  const handleDemoActiveEngine = useCallback(() => {
    setPreviewStepIdx(null);
    session.replayBlindCurrentPhrase();
  }, [session]);

  const currentPlayWindowStartedAt = question.getPlayWindow()?.startedAtPerfMs ?? 0;

  const effectiveDemoFrames = useMemo(() => {
    void playWindowToken;
    void currentPlayWindowStartedAt;
    void demoStepIdx;
    const raw = question.getDemoFrames?.();
    if (raw === undefined || raw.length === 0 || activeSteps === question.plan.steps) {
      return raw;
    }
    const win = question.getPlayWindow();
    const sliceSteps =
      win !== null ? activeSteps.slice(win.fromStep, win.toStepExclusive) : activeSteps;
    if (raw.length === sliceSteps.length) {
      return raw.map((frame, idx) => {
        const matchedStep = sliceSteps[idx];
        return matchedStep === undefined ? frame : { ...frame, notes: matchedStep.notes };
      });
    }
    const timings = question.stepTimingsMs;
    const baseOffsetMs = win !== null ? win.baseStartMs : 0;
    return raw.map((frame) => {
      // Match frame onset to nearest step within 25ms to re-tag fingers cleanly
      let matchedStep: BlindStep | undefined;
      let bestDelta = 26;
      for (let i = 0; i < timings.length; i += 1) {
        const tm = timings[i];
        if (tm === undefined) continue;
        const delta = Math.abs(tm.startMs - frame.startMs);
        const relDelta = Math.abs(tm.startMs - baseOffsetMs - frame.startMs);
        const bestLocal = Math.min(delta, relDelta);
        if (bestLocal < bestDelta) {
          bestDelta = bestLocal;
          matchedStep = activeSteps[i];
        }
      }
      if (matchedStep === undefined) return frame;
      const lookup = new Map<string, BlindStep['notes'][number]>();
      for (const n of matchedStep.notes) {
        lookup.set(`${n.hand}:${n.midi}`, n);
      }
      return {
        ...frame,
        notes: frame.notes.map((n) => lookup.get(`${n.hand}:${n.midi}`) ?? n),
      };
    });
  }, [
    activeSteps,
    currentPlayWindowStartedAt,
    demoStepIdx,
    playWindowToken,
    question,
    session.state.playing,
  ]);

  const isMidiConnected = midiSnapshot.status === 'connected';
  const isFullStream = question.scope === 'follow' || question.scope === 'full';
  const pieceRecord = Progress.getBlindPieceRecord(question.pieceId);

  const showToast = useCallback((msg: string) => {
    setCmdToast(msg);
    if (cmdToastTimerRef.current !== null) {
      window.clearTimeout(cmdToastTimerRef.current);
    }
    cmdToastTimerRef.current = window.setTimeout(() => {
      cmdToastTimerRef.current = null;
      setCmdToast(null);
    }, 1500);
  }, []);

  useEffect(
    () => () => {
      if (cmdToastTimerRef.current !== null) {
        window.clearTimeout(cmdToastTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    void midiEngine.reconnectIfGranted();
  }, []);

  useEffect(() => () => pianoEngine.stopMetronome(), []);

  // 切句、重弹或切换梯度时清掉上一句遗留的按键闪光
  useEffect(() => {
    setFlashKey(null);
  }, [question, tier, l3Mode]);

  useEffect(() => {
    setRangeOpen(false);
    setFillInMode(false);
    setRangeStart(question.phraseRange?.start ?? 0);
    setRangeEnd(question.phraseRange?.end ?? Math.max(0, question.totalPhrases - 1));
  }, [phraseKey, question]);

  // 播题音频期间用 RAF 同步驱动琴上双手与歌词提词器高亮（直接锚定硬件音频时钟 + 仅在步号真正变化时更新 state）
  useEffect(() => {
    if (!session.state.playing || answered) {
      setDemoStepIdx(null);
      return;
    }
    let rafId = 0;
    let lastActive: number | null = undefined as unknown as number | null;
    let lastWinStartedAt = question.getPlayWindow()?.startedAtPerfMs ?? 0;
    const setIfChanged = (next: number | null): void => {
      if (next !== lastActive) {
        lastActive = next;
        setDemoStepIdx(next);
      }
    };

    const tick = (): void => {
      const win = question.getPlayWindow();
      if (win === null) {
        setIfChanged(null);
        return;
      }
      if (win.startedAtPerfMs !== lastWinStartedAt) {
        lastWinStartedAt = win.startedAtPerfMs;
        setPlayWindowToken(win.startedAtPerfMs);
      }
      const hwElapsed =
        pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
      const elapsedSincePlay =
        hwElapsed !== null ? hwElapsed : performance.now() - win.startedAtPerfMs;
      const songRelMs = elapsedSincePlay - win.phraseStartOffsetMs + win.baseStartMs;
      const firstStepStartMs = question.stepTimingsMs[win.fromStep]?.startMs ?? 0;
      if (songRelMs < firstStepStartMs - 20) {
        // 基准前导音或引子伴奏期间保持 demoStepIdx = null，避免把第 0 步提前按下
        setIfChanged(null);
      } else {
        // 二分查找最后一个 startMs <= songRelMs 的步，即便经过休止符间隙也不掉回 null，彻底杜绝双手闪回第 0 步
        let lo = win.fromStep;
        let hi = Math.min(win.toStepExclusive, question.stepTimingsMs.length) - 1;
        let active: number | null = lo <= hi ? lo : null;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const timing = question.stepTimingsMs[mid];
          if (timing === undefined) break;
          if (timing.startMs <= songRelMs) {
            active = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        setIfChanged(active);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      setDemoStepIdx(null);
    };
  }, [answered, question, session.state.playing]);

  // 错音触发槽位抖动 & 游戏连击计数
  useEffect(() => {
    if (stream === null || session.state.blindEventSeq === 0) {
      return;
    }
    if (stream.lastOutcome === 'miss') {
      setShakeSeq((s) => s + 1);
      setCombo(0);
    } else if (stream.lastOutcome === 'hit') {
      setCombo((c) => c + 1);
    } else if (stream.lastOutcome === null) {
      setCombo(0);
    }
  }, [session.state.blindEventSeq, stream]);

  const handleKeyInput = useCallback(
    (midi: number, fromHardwareMidi: boolean, velocity = 80) => {
      if (answered) return;
      const currStep =
        stream !== null && !stream.completed ? question.plan.steps[stream.cursor] : undefined;
      if (rhythmOnly && currStep !== undefined) {
        const remaining = currStep.notes
          .map((n) => n.midi)
          .filter((m) => !(stream?.currentMatchedMidis.includes(m) ?? false));
        const targets = remaining.length > 0 ? remaining : currStep.notes.map((n) => n.midi);
        if (!fromHardwareMidi || Progress.getState().settings.midiSoundMode === 'web-echo') {
          const velNorm = Math.max(0.28, Math.min(1, velocity / 110));
          pianoEngine.triggerNotes(targets, 0.58, velNorm);
        }
        flashSeqRef.current += 1;
        setFlashKey({ midi: targets[0] ?? midi, ok: true, seq: flashSeqRef.current, velocity });
        for (const m of targets) {
          session.pressBlindNote(m, velocity);
        }
        return;
      }
      if (!fromHardwareMidi || Progress.getState().settings.midiSoundMode === 'web-echo') {
        const velNorm = Math.max(0.28, Math.min(1, velocity / 110));
        pianoEngine.triggerNotes([midi], 0.65, velNorm);
      }
      const ok =
        errorMode === 'flow' ||
        (currStep !== undefined && currStep.notes.some((n) => n.midi === midi));
      flashSeqRef.current += 1;
      setFlashKey({ midi, ok, seq: flashSeqRef.current, velocity });
      session.pressBlindNote(midi, velocity);
    },
    [answered, errorMode, question.plan.steps, rhythmOnly, session, stream],
  );

  const playFillInPrompt = useCallback(() => {
    session.stopPlayback();
    const steps = activeSteps;
    const cutCount = Math.max(2, steps.length - 2);
    const timings = question.stepTimingsMs;
    const baseMs = timings[0]?.startMs ?? 0;
    const events: { midi: number; at: number; dur: number }[] = [];
    let tCursor = 0;
    for (let i = 0; i < cutCount; i += 1) {
      const step = steps[i];
      if (step === undefined) continue;
      const tm = timings[i];
      const atSec =
        tm !== undefined && Number.isFinite(tm.startMs)
          ? Math.max(0, (tm.startMs - baseMs) / 1000)
          : tCursor;
      const durSec =
        tm !== undefined && Number.isFinite(tm.durMs)
          ? Math.max(0.18, tm.durMs / 1000)
          : Math.max(0.24, (step.durBeats ?? 1) * question.beatSec);
      for (const n of step.notes) {
        events.push({ midi: n.midi, at: atSec, dur: Math.max(0.22, durSec * 0.92) });
      }
      tCursor = Math.max(tCursor + durSec, atSec + durSec);
    }
    pianoEngine.unlock();
    void pianoEngine.playEvents(events);
  }, [activeSteps, question.beatSec, question.stepTimingsMs, session]);

  const answeredRef = useRef(answered);
  answeredRef.current = answered;
  const overlayRef = useRef(session.state.overlay);
  overlayRef.current = session.state.overlay;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const handleKeyInputRef = useRef(handleKeyInput);
  handleKeyInputRef.current = handleKeyInput;
  const liveCtxRef = useRef({
    tier,
    scope: question.scope,
    pieceHands: question.pieceHands,
    handFocus: question.handFocus,
    tempoScale: question.tempoScale,
    autoRamp: question.autoRamp,
    t,
    showToast,
  });
  liveCtxRef.current = {
    tier,
    scope: question.scope,
    pieceHands: question.pieceHands,
    handFocus: question.handFocus,
    tempoScale: question.tempoScale,
    autoRamp: question.autoRamp,
    t,
    showToast,
  };

  // 监听罗兰电钢琴 MIDI 输入（单例持久踏板手势控制器 + 踏板按住+A0区组合命令 + 轻触防蹭滤波）
  useEffect(() => {
    const runAction = (action: ShortcutAction): void => {
      const s = sessionRef.current;
      if (action === 'hearNote') s.hearBlindCurrentNote();
      else if (action === 'hearPhrase') s.replayBlindCurrentPhrase();
      else if (action === 'nextPhrase') s.advanceBlindNextPhrase();
      else s.resetBlindCurrentSegment();
    };

    const pedalCtrl = createPedalGestureController({
      getMode: () => Progress.getState().settings.blindPedalMode,
      onAction: runAction,
    });

    const unsub = midiEngine.subscribeEvents((event) => {
      if (overlayRef.current !== 'none') return;
      const curSettings = Progress.getState().settings;

      if (event.type === 'pedal-down') {
        pedalHeldRef.current = true;
        pedalCtrl.onPedalDown(answeredRef.current);
        return;
      }
      if (event.type === 'pedal-up') {
        pedalHeldRef.current = false;
        pedalCtrl.onPedalUp(answeredRef.current);
        return;
      }
      if (event.type === 'noteoff') {
        sessionRef.current.releaseBlindNote(event.midi, pedalHeldRef.current);
        return;
      }
      if (event.type !== 'noteon') return;

      // 踏板组合指令：边踩住延音踏板边轻点极低音区 A0..C#1，全程免摸鼠标切换模式
      if (pedalHeldRef.current && event.midi >= 21 && event.midi <= 25) {
        pedalCtrl.onNoteOn();
        const lc = liveCtxRef.current;
        const s = sessionRef.current;
        if (event.midi === 21) {
          const tiers: readonly BlindGuidanceTier[] = ['guided', 'anchor', 'fingering', 'blind'];
          const next = tiers[(tiers.indexOf(lc.tier) + 1) % tiers.length]!;
          s.setBlindGuidance(next);
          lc.showToast(lc.t('blindplay.toastCmd', { label: lc.t(`blindplay.tier.${next}`) }));
        } else if (event.midi === 22) {
          setMetronomeOn((prev) => {
            const nextVal = !prev;
            lc.showToast(
              lc.t('blindplay.toastCmd', {
                label: `${lc.t('blindplay.metronome')} ${lc.t(nextVal ? 'blindplay.tuner.on' : 'blindplay.tuner.off')}`,
              }),
            );
            return nextVal;
          });
        } else if (event.midi === 23) {
          const idx = TEMPO_OPTIONS.findIndex((v) => Math.abs(v - lc.tempoScale) < 0.02);
          const nextTempo = TEMPO_OPTIONS[(idx + 1) % TEMPO_OPTIONS.length] ?? 1;
          s.setBlindTempo(nextTempo, lc.autoRamp);
          lc.showToast(lc.t('blindplay.toastCmd', { label: `${nextTempo}×` }));
        } else if (event.midi === 24) {
          const scopes: readonly BlindPracticeScope[] = ['phrase', 'follow', 'full'];
          const nextScope = scopes[(scopes.indexOf(lc.scope) + 1) % scopes.length]!;
          s.setBlindScope(nextScope);
          lc.showToast(lc.t('blindplay.toastCmd', { label: lc.t(`blindplay.scope.${nextScope}`) }));
        } else if (event.midi === 25 && lc.pieceHands === 'both') {
          const focuses: readonly BlindHandFocus[] = ['both', 'rh', 'lh'];
          const nextFocus = focuses[(focuses.indexOf(lc.handFocus) + 1) % focuses.length]!;
          s.setBlindHandFocus(nextFocus);
          lc.showToast(
            lc.t('blindplay.toastCmd', { label: lc.t(`blindplay.handFocus.${nextFocus}`) }),
          );
        }
        return;
      }

      if (event.midi === curSettings.blindMidiHearNote) {
        runAction('hearNote');
        return;
      }
      if (event.midi === curSettings.blindMidiHearPhrase) {
        runAction('hearPhrase');
        return;
      }
      if (
        event.midi === curSettings.blindMidiNextPhrase ||
        (event.midi === 108 &&
          curSettings.blindMidiHearPhrase !== 108 &&
          curSettings.blindMidiHearNote !== 108)
      ) {
        runAction('nextPhrase');
        return;
      }
      if (event.midi === curSettings.blindMidiResetPhrase) {
        runAction('resetPhrase');
        return;
      }

      // 防蹭键幽灵音过滤：极轻力度（velocity <= 14）误擦到非目标邻键时忽略，保护真实盲摸手感与连击
      const st = sessionRef.current.state.blindStream;
      if (event.velocity > 0 && event.velocity <= 14 && st !== null && !st.completed) {
        const curTargets = st.steps[st.cursor]?.notes ?? [];
        if (!curTargets.some((n) => n.midi === event.midi)) {
          return;
        }
      }

      pedalCtrl.onNoteOn();
      handleKeyInputRef.current(event.midi, true, event.velocity);
    });

    return () => {
      unsub();
      pedalCtrl.dispose();
    };
  }, []);

  const handleCanvasPress = useCallback(
    (midi: number) => handleKeyInputRef.current(midi, false),
    [],
  );

  const handleCanvasRelease = useCallback(
    (midi: number) => {
      sessionRef.current.releaseBlindNote(midi, false);
    },
    [],
  );

  const segmentCueMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const seg of question.segments) {
      m.set(seg.phraseIndex, seg.cue);
    }
    return m;
  }, [question.segments]);

  const currentStep =
    stream !== null && !stream.completed
      ? (activeSteps[stream.cursor] ?? null)
      : null;

  const isAnyDemoPlaying = session.state.playing && !answered;
  const isDemoPlaying = isAnyDemoPlaying && demoStepIdx !== null;
  const hasPolyDemoFrames =
    effectiveDemoFrames !== undefined && effectiveDemoFrames.length > 0;
  const isPreviewingStep = compareOpen && previewStepIdx !== null && !isDemoPlaying;
  const visualStepIndex = isDemoPlaying
    ? demoStepIdx
    : isPreviewingStep
      ? previewStepIdx
      : (stream?.cursor ?? null);
  const visualStep = isDemoPlaying
    ? (activeSteps[demoStepIdx] ?? null)
    : isPreviewingStep
      ? (activeSteps[previewStepIdx] ?? null)
      : currentStep;

  const activeSegmentIndex = useMemo(() => {
    if (!isFullStream || question.segments.length === 0) {
      return 0;
    }
    const focusIdx = isDemoPlaying && demoStepIdx !== null ? demoStepIdx : (stream?.cursor ?? 0);
    for (let i = 0; i < question.segments.length; i += 1) {
      const seg = question.segments[i]!;
      if (focusIdx >= seg.startStep && focusIdx < seg.endStep) {
        return i;
      }
    }
    return question.segments.length - 1;
  }, [demoStepIdx, isDemoPlaying, isFullStream, question.segments, stream?.cursor]);

  const currentSegment =
    isFullStream ? (question.segments[activeSegmentIndex] ?? null) : null;
  const activeSegmentMeta = isFullStream
    ? currentSegment
    : (question.segments.find((s) => s.phraseIndex === question.phraseIndex) ??
        question.segments[0] ??
        null);
  const activeSegmentBarOffsetMs = (
    activeSegmentMeta as unknown as { barOffsetMs?: number } | null
  )?.barOffsetMs;
  const effectiveFirstDownbeatOffsetMs =
    activeSegmentBarOffsetMs ?? question.firstDownbeatOffsetMs;

  // 柔和木鱼节拍器：跟随当前分句真实拍号强弱拍与弱起相位；作答结算或离开时自动停拍
  useEffect(() => {
    if (metronomeOn && !answered) {
      pianoEngine.startMetronome(question.beatSec * 2, {
        ...(question.beatsPerBar === undefined ? {} : { beatsPerBar: question.beatsPerBar }),
        ...(effectiveFirstDownbeatOffsetMs === undefined
          ? {}
          : { firstBeatOffsetSec: effectiveFirstDownbeatOffsetMs / 1000 }),
      });
    } else {
      pianoEngine.stopMetronome();
    }
  }, [answered, effectiveFirstDownbeatOffsetMs, metronomeOn, question.beatSec, question.beatsPerBar]);
  const nextSegment =
    isFullStream ? (question.segments[activeSegmentIndex + 1] ?? null) : null;

  const visibleStartStep = currentSegment !== null ? currentSegment.startStep : 0;
  const visibleEndStep =
    currentSegment !== null ? currentSegment.endStep : activeSteps.length;
  const visibleSteps = useMemo(
    () => activeSteps.slice(visibleStartStep, visibleEndStep),
    [activeSteps, visibleEndStep, visibleStartStep],
  );

  const visibleTimingsMs = useMemo(
    () => question.stepTimingsMs.slice(visibleStartStep, visibleEndStep),
    [question.stepTimingsMs, visibleEndStep, visibleStartStep],
  );

  const getDemoSongRelMs = useCallback((): number | null => {
    const win = question.getPlayWindow();
    if (win === null) return null;
    const hwElapsed =
      pianoEngine.getPlaybackElapsedMs() ?? midiEngine.getPlaybackElapsedMs();
    const elapsedSincePlay =
      hwElapsed !== null ? hwElapsed : performance.now() - win.startedAtPerfMs;
    return elapsedSincePlay - win.phraseStartOffsetMs + win.baseStartMs;
  }, [question]);

  const getDemoPhraseStartMs = useCallback(
    (): number | null => question.getPlayWindow()?.baseStartMs ?? null,
    [question],
  );

  const activeMissHintText =
    !answered &&
    !isDemoPlaying &&
    stream !== null &&
    stream.lastOutcome === 'miss' &&
    stream.lastMissHint !== null
      ? formatMissDirection(stream.lastMissHint, t)
      : null;

  // 单行滑动盲盒窗口：仅用于答题后复盘揭晓（答题期已升级为 60fps 节奏时间轴 BlindRhythmRibbon）
  const MAX_STREAM_SLOTS = 14;
  const streamWindow = useMemo(() => {
    const total = visibleSteps.length;
    if (answered || total <= MAX_STREAM_SLOTS) {
      return {
        localStart: 0,
        localEnd: total,
        hiddenBefore: 0,
        hiddenAfter: 0,
        steps: visibleSteps,
      };
    }
    const focusGlobal =
      isDemoPlaying && demoStepIdx !== null ? demoStepIdx : (stream?.cursor ?? visibleStartStep);
    const activeLocal = Math.max(0, Math.min(total - 1, focusGlobal - visibleStartStep));
    const leadContext = 4;
    let localStart = Math.max(0, activeLocal - leadContext);
    let localEnd = localStart + MAX_STREAM_SLOTS;
    if (localEnd > total) {
      localEnd = total;
      localStart = Math.max(0, localEnd - MAX_STREAM_SLOTS);
    }
    return {
      localStart,
      localEnd,
      hiddenBefore: localStart,
      hiddenAfter: total - localEnd,
      steps: visibleSteps.slice(localStart, localEnd),
    };
  }, [answered, demoStepIdx, isDemoPlaying, stream?.cursor, visibleStartStep, visibleSteps]);

  const activeAnchors = useMemo(
    () =>
      question.plan.anchors.filter(
        (a) =>
          question.hands === 'both' ||
          (question.hands === 'rh' ? a.hand === 'R' : a.hand === 'L'),
      ),
    [question.hands, question.plan.anchors],
  );

  const cursorStep = stream?.cursor ?? 0;
  const cursorMistakes = stream?.mistakesByStep[cursorStep]?.length ?? 0;
  const rawConsecutiveMisses = (
    stream as unknown as { consecutiveMissesOnStep?: number } | null
  )?.consecutiveMissesOnStep;
  const consecutiveMisses =
    typeof rawConsecutiveMisses === 'number' ? rawConsecutiveMisses : cursorMistakes;
  const isSegmentStartStep = cursorStep === visibleStartStep;
  const isEarRescueTier = tier === 'anchor' || tier === 'blind';
  const rescueRevealTarget =
    !answered && !isAnyDemoPlaying && isEarRescueTier && consecutiveMisses >= 3;
  const revealAnchorTarget = tier !== 'anchor' || isAnyDemoPlaying || isSegmentStartStep;

  const majorRefRoot = useMemo(
    () => resolveMajorRefRoot(question.effectiveKeyRoot, question.keySignature),
    [question.effectiveKeyRoot, question.keySignature],
  );

  // Ear-first relative scale-degree contour (tier === 'anchor') & progressive miss-rescue degree cue (never shows absolute note names!)
  const earDegreeInfo = useMemo(() => {
    if (answered || currentStep === null || currentStep.notes.length === 0) {
      return null;
    }
    const prevVisibleStep =
      cursorStep > visibleStartStep ? (activeSteps[cursorStep - 1] ?? null) : null;
    const rhNotes = currentStep.notes.filter((n) => n.hand === 'R');
    const lhNotes = currentStep.notes.filter((n) => n.hand === 'L');

    let rhCue: string | null = null;
    if (rhNotes.length > 0) {
      const topRh = Math.max(...rhNotes.map((n) => n.midi));
      const prevRhNotes = prevVisibleStep?.notes.filter((n) => n.hand === 'R') ?? [];
      const arrow =
        prevRhNotes.length > 0
          ? topRh > Math.max(...prevRhNotes.map((n) => n.midi))
            ? ' ↗'
            : topRh < Math.max(...prevRhNotes.map((n) => n.midi))
              ? ' ↘'
              : ' →'
          : '';
      rhCue = `${formatRelativeDegreeValue(topRh, majorRefRoot, settings.degreeLabels)}${arrow}`;
    }

    let lhCue: string | null = null;
    if (lhNotes.length > 0) {
      const lowLh = Math.min(...lhNotes.map((n) => n.midi));
      const prevLhNotes = prevVisibleStep?.notes.filter((n) => n.hand === 'L') ?? [];
      const arrow =
        prevLhNotes.length > 0
          ? lowLh > Math.min(...prevLhNotes.map((n) => n.midi))
            ? ' ↗'
            : lowLh < Math.min(...prevLhNotes.map((n) => n.midi))
              ? ' ↘'
              : ' →'
          : '';
      lhCue = `${formatRelativeDegreeValue(lowLh, majorRefRoot, settings.degreeLabels)}${arrow}`;
    }

    // Build concise target degree string for progressive rescue (prefers remaining unmatched notes)
    const matched = stream?.currentMatchedMidis ?? [];
    const remaining = currentStep.notes.filter((n) => !matched.includes(n.midi));
    const rescueNotes = remaining.length > 0 ? remaining : currentStep.notes;
    const rescueParts: string[] = [];
    const rescueLh = rescueNotes.filter((n) => n.hand === 'L');
    const rescueRh = rescueNotes.filter((n) => n.hand === 'R');
    if (rescueLh.length > 0) {
      const lowLh = Math.min(...rescueLh.map((n) => n.midi));
      const deg = formatRelativeDegreeValue(lowLh, majorRefRoot, settings.degreeLabels);
      rescueParts.push(
        question.hands === 'both' ? `${t('blindplay.handLeft')} ${deg}` : deg,
      );
    }
    if (rescueRh.length > 0) {
      const topRh = Math.max(...rescueRh.map((n) => n.midi));
      const deg = formatRelativeDegreeValue(topRh, majorRefRoot, settings.degreeLabels);
      rescueParts.push(
        question.hands === 'both' ? `${t('blindplay.handRight')} ${deg}` : deg,
      );
    }

    return {
      rhCue,
      lhCue,
      rescueDegreeText: rescueParts.join(' · '),
    };
  }, [
    activeSteps,
    answered,
    currentStep,
    cursorStep,
    majorRefRoot,
    question.hands,
    settings.degreeLabels,
    stream?.currentMatchedMidis,
    t,
    visibleStartStep,
  ]);

  const activeCoaching = useMemo((): BlindStepCoaching | null => {
    if (
      answered ||
      (tier !== 'guided' && tier !== 'anchor') ||
      activeSteps.length === 0
    ) {
      return null;
    }
    const targetIdx =
      visualStepIndex !== null
        ? Math.max(0, Math.min(activeSteps.length - 1, visualStepIndex))
        : Math.max(0, Math.min(activeSteps.length - 1, cursorStep));
    return describeBlindStepCoaching({
      steps: activeSteps,
      stepIndex: targetIdx,
      effectiveKeyRoot: question.effectiveKeyRoot,
      rawKeyRoot: question.rawKeyRoot ?? question.effectiveKeyRoot - question.transposeSemitones,
      transposeSemitones: question.transposeSemitones,
      keySignature: question.keySignature,
      stepChords: question.stepChords,
      phraseStartStep: visibleStartStep,
      phraseEndStep: visibleEndStep,
    });
  }, [
    activeSteps,
    answered,
    cursorStep,
    question.effectiveKeyRoot,
    question.keySignature,
    question.rawKeyRoot,
    question.stepChords,
    question.transposeSemitones,
    tier,
    visibleEndStep,
    visibleStartStep,
    visualStepIndex,
  ]);

  const phraseBridgeSpec = useMemo(() => {
    const isMinorSig =
      question.keySignature !== undefined && question.keySignature.includes(':min');
    const bridgeKeyRoot =
      60 + ((((question.effectiveKeyRoot + (isMinorSig ? 3 : 0)) % 12) + 12) % 12);
    const list: string[] = [];
    if (question.stepChords !== undefined) {
      for (let i = visibleStartStep; i < visibleEndStep; i += 1) {
        const raw = question.stepChords[i];
        if (raw === null || raw === undefined) continue;
        const trimmed = raw.trim();
        if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') continue;
        const shifted = transposeRawChordSymbol(trimmed, question.transposeSemitones);
        if (list[list.length - 1] !== shifted) {
          list.push(shifted);
        }
      }
    }
    if (list.length < 2 && activeCoaching !== null && activeCoaching.phraseProgression.length >= 2) {
      list.length = 0;
      const tonicPc = bridgeKeyRoot % 12;
      for (const item of activeCoaching.phraseProgression) {
        const baseSemi = DEGREE_SEMITONES[item.degree] ?? 0;
        const accDelta = item.accidental === 'b' ? -1 : item.accidental === '#' ? 1 : 0;
        const pc = (((tonicPc + baseSemi + accDelta) % 12) + 12) % 12;
        const sym = `${ASCII_PC_FOR_BRIDGE[pc]!}:${item.quality}`;
        if (list[list.length - 1] !== sym) {
          list.push(sym);
        }
      }
    }
    if (list.length < 2 && activeSegmentMeta?.shortChords !== undefined) {
      const rawTokens = activeSegmentMeta.shortChords
        .split(/\s*(?:→|->)\s*/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== 'N' && s !== 'X');
      if (rawTokens.length >= 2) {
        list.length = 0;
        for (const token of rawTokens) {
          const shifted = transposeRawChordSymbol(token, question.transposeSemitones);
          if (list[list.length - 1] !== shifted) {
            list.push(shifted);
          }
        }
      }
    }
    return { keyRoot: bridgeKeyRoot, chords: list };
  }, [
    activeCoaching,
    activeSegmentMeta?.shortChords,
    question.effectiveKeyRoot,
    question.keySignature,
    question.stepChords,
    question.transposeSemitones,
    visibleEndStep,
    visibleStartStep,
  ]);

  const fallbackDegreeProgression = useMemo(() => {
    if (
      (activeCoaching !== null && activeCoaching.phraseProgression.length > 1) ||
      phraseBridgeSpec.chords.length < 2
    ) {
      return [];
    }
    const plan = planChordTransitionDrill({
      rawChordSymbols: phraseBridgeSpec.chords,
      keyRoot: phraseBridgeSpec.keyRoot,
      voicingStyle: 'smooth',
      handsMode: 'both-pop',
      loops: 1,
    });
    return plan.chords.map((node) => ({
      degree: node.degree,
      accidental: node.accidental,
      numeral: node.numeral,
    }));
  }, [activeCoaching, phraseBridgeSpec.chords, phraseBridgeSpec.keyRoot]);

  const launchPhraseChordDrill = useCallback(() => {
    if (phraseBridgeSpec.chords.length < 2) return;
    setSongChordDrillBridge({
      songTitle: question.songTitle,
      backHash: window.location.hash || '#/module/blindplay',
      keyRoot: phraseBridgeSpec.keyRoot,
      rawChordSymbols: phraseBridgeSpec.chords,
    });
    go('#/practice/chordtransitions/song-drill');
  }, [phraseBridgeSpec.chords, phraseBridgeSpec.keyRoot, question.songTitle]);

  const stageCoachingNode = useMemo(() => {
    if (activeCoaching === null) {
      return null;
    }
    const chordDeg = formatDegreeToken(activeCoaching.chord);
    const chordBadge = revealAnchorTarget
      ? formatChordBadgeText(activeCoaching.chord, t)
      : t('blindplay.coach.anchorMaskedBadge');
    const chordFn = revealAnchorTarget
      ? t(`blindplay.coach.fn.${activeCoaching.chord.functionTag}`)
      : t('blindplay.coach.anchorMaskedTip');
    const showLh = question.hands === 'both' || question.hands === 'lh';
    const showRh = question.hands === 'both' || question.hands === 'rh';
    const progressionItems =
      activeCoaching.phraseProgression.length > 1
        ? activeCoaching.phraseProgression
        : fallbackDegreeProgression;
    return (
      <div className="blind-coach-bar" role="region" aria-label={t('blindplay.coach.aria')}>
        <div className="bcb-harmony-row">
          <div className="bcb-chord-main">
            <span className="bcb-chord-badge">🎵 {chordBadge}</span>
            <span className="bcb-chord-fn">{chordFn}</span>
          </div>
          {revealAnchorTarget && progressionItems.length > 1 ? (
            <div className="bcb-prog-strip">
              {progressionItems.slice(0, 8).map((item, idx) => (
                <span key={`${idx}-${item.numeral}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.22rem' }}>
                  {idx > 0 ? <span className="bcb-prog-arrow">→</span> : null}
                  <span
                    className={
                      activeCoaching.phraseProgression.length > 1 &&
                      idx === activeCoaching.activeProgressionIndex
                        ? 'bcb-prog-pill is-active'
                        : 'bcb-prog-pill'
                    }
                  >
                    {t('blindplay.coach.progChip', {
                      deg: `${item.accidental === 'b' ? '♭' : item.accidental === '#' ? '♯' : ''}${item.degree}`,
                      numeral: item.numeral,
                    })}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
          {phraseBridgeSpec.chords.length >= 2 ? (
            <button
              type="button"
              className="bcb-drill-chords-btn"
              onClick={launchPhraseChordDrill}
            >
              🎹 {t('blindplay.coach.practicePhraseChords')}
            </button>
          ) : null}
        </div>
        <div className="bcb-hands-grid">
          {showLh ? (
            <div
              className={
                !revealAnchorTarget || activeCoaching.leftHand.active
                  ? 'bcb-hand is-lh'
                  : 'bcb-hand is-lh is-resting'
              }
            >
              <span className="bcb-hand-tag">{t('blindplay.handLeft')}</span>
              <span className="bcb-hand-text">
                {revealAnchorTarget
                  ? formatHandCoachText(activeCoaching.leftHand, chordDeg, t)
                  : t('blindplay.coach.anchorMaskedHand')}
              </span>
            </div>
          ) : null}
          {showRh ? (
            <div
              className={
                !revealAnchorTarget || activeCoaching.rightHand.active
                  ? 'bcb-hand is-rh'
                  : 'bcb-hand is-rh is-resting'
              }
            >
              <span className="bcb-hand-tag">{t('blindplay.handRight')}</span>
              <span className="bcb-hand-text">
                {revealAnchorTarget
                  ? formatHandCoachText(activeCoaching.rightHand, chordDeg, t)
                  : t('blindplay.coach.anchorMaskedHand')}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    );
  }, [
    activeCoaching,
    fallbackDegreeProgression,
    launchPhraseChordDrill,
    phraseBridgeSpec.chords.length,
    question.hands,
    revealAnchorTarget,
    t,
  ]);

  // 电脑键盘快捷键与（未接电钢琴时的）双排虚拟琴键盲打映射
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent): void => {
      if (session.state.overlay !== 'none' || compareOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }

      const curSettings = Progress.getState().settings;
      if (event.key === 'Backspace') {
        event.preventDefault();
        if (answered) {
          session.resetBlindCurrentSegment();
        } else {
          session.undoBlindNote();
        }
        return;
      }

      if (
        matchesShortcutKey(event.key, curSettings.blindKeyNextPhrase) ||
        event.key === 'ArrowRight'
      ) {
        event.preventDefault();
        session.advanceBlindNextPhrase();
        return;
      }
      if (
        matchesShortcutKey(event.key, curSettings.blindKeyHearPhrase) ||
        event.key === 'ArrowDown' ||
        ((isMidiConnected && !curSettings.blindQwertyPianoWhenMidi || answered) &&
          event.key.toLowerCase() === 'r')
      ) {
        event.preventDefault();
        session.replayBlindCurrentPhrase();
        return;
      }
      if (
        matchesShortcutKey(event.key, curSettings.blindKeyHearNote) ||
        event.key === 'ArrowUp'
      ) {
        event.preventDefault();
        session.hearBlindCurrentNote();
        return;
      }
      if (matchesShortcutKey(event.key, curSettings.blindKeyResetPhrase)) {
        event.preventDefault();
        session.resetBlindCurrentSegment();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        session.goBlindPrevPhrase();
        return;
      }

      if (answered) return;
      if (isMidiConnected && !curSettings.blindQwertyPianoWhenMidi) {
        return;
      }

      const key = event.key.toLowerCase();
      const triggerQwertyMidi = (midi: number): void => {
        pressedKeysRef.current.set(key, midi);
        handleKeyInput(midi, false);
      };
      const windowSteps =
        isFullStream && currentSegment !== null
          ? question.plan.steps.slice(currentSegment.startStep, currentSegment.endStep)
          : question.plan.steps;

      if (question.hands === 'both') {
        const lhMidis = windowSteps
          .flatMap((s) => s.notes)
          .filter((n) => n.hand === 'L')
          .map((n) => n.midi);
        const rhMidis = windowSteps
          .flatMap((s) => s.notes)
          .filter((n) => n.hand === 'R')
          .map((n) => n.midi);

        const lhMin = lhMidis.length > 0 ? Math.min(...lhMidis) : 48;
        const lhMax = lhMidis.length > 0 ? Math.max(...lhMidis) : 60;
        const lhOctC = Math.floor(lhMin / 12) * 12;
        const lhBase = lhMax - lhOctC <= 16 ? lhOctC : Math.min(lhMin, lhMax - 16);

        const rhMin = rhMidis.length > 0 ? Math.min(...rhMidis) : 60;
        const rhMax = rhMidis.length > 0 ? Math.max(...rhMidis) : 72;
        const rhOctC = Math.floor(rhMin / 12) * 12;
        const rhBase = rhMax - rhOctC <= 18 ? rhOctC : Math.min(rhMin, rhMax - 18);

        const lhOffset = LOWER_ROW_OFFSETS[key];
        if (lhOffset !== undefined) {
          event.preventDefault();
          triggerQwertyMidi(lhBase + lhOffset);
          return;
        }
        const rhOffset = UPPER_ROW_OFFSETS[key];
        if (rhOffset !== undefined) {
          event.preventDefault();
          triggerQwertyMidi(rhBase + rhOffset);
        }
        return;
      }

      const singleMidis = windowSteps.flatMap((s) => s.notes).map((n) => n.midi);
      const minMidi =
        singleMidis.length > 0 ? Math.min(...singleMidis) : question.plan.keyRange[0] + 1;
      const baseC = Math.floor(minMidi / 12) * 12;
      const lowerOffset = LOWER_ROW_OFFSETS[key];
      if (lowerOffset !== undefined) {
        event.preventDefault();
        triggerQwertyMidi(baseC + lowerOffset);
        return;
      }
      const upperOffset = UPPER_ROW_OFFSETS[key];
      if (upperOffset !== undefined) {
        event.preventDefault();
        triggerQwertyMidi(baseC + 12 + upperOffset);
      }
    };

    const onKeyup = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase();
      const midi = pressedKeysRef.current.get(key);
      if (midi !== undefined) {
        pressedKeysRef.current.delete(key);
        sessionRef.current.releaseBlindNote(midi, false);
      }
    };

    document.addEventListener('keydown', onKeydown);
    document.addEventListener('keyup', onKeyup);
    return () => {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('keyup', onKeyup);
    };
  }, [answered, compareOpen, currentSegment, handleKeyInput, isFullStream, isMidiConnected, question, session]);

  // 切窗口/切标签页/卸载时强制释放所有残留 QWERTY 按键，避免按住状态泄漏
  useEffect(() => {
    const releaseAllQwertyKeys = (): void => {
      if (pressedKeysRef.current.size === 0) return;
      const midis = Array.from(pressedKeysRef.current.values());
      pressedKeysRef.current.clear();
      for (const midi of midis) {
        sessionRef.current.releaseBlindNote(midi, false);
      }
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        releaseAllQwertyKeys();
      }
    };
    window.addEventListener('blur', releaseAllQwertyKeys);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', releaseAllQwertyKeys);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      releaseAllQwertyKeys();
    };
  }, []);

  const liveStats = useMemo(() => {
    if (stream === null) return null;
    const done = stream.cursor;
    const total = stream.steps.length;
    const elapsed =
      session.state.blindFirstPressAt !== null && session.state.blindLastPressAt !== null
        ? session.state.blindLastPressAt - session.state.blindFirstPressAt
        : 0;
    const playedNotes = stream.steps
      .slice(0, done)
      .reduce((sum, s) => sum + s.notes.length, 0);
    const speed =
      elapsed >= 400 && playedNotes >= 2
        ? Math.min(600, Math.round((playedNotes / (elapsed / 1000)) * 60))
        : null;
    return { done, total, mistakes: stream.totalMistakes, speed };
  }, [session.state.blindFirstPressAt, session.state.blindLastPressAt, stream]);

  const displayPhraseIdx = isFullStream
    ? (currentSegment?.phraseIndex ?? activeSegmentIndex) + 1
    : question.phraseIndex + 1;
  const activeBarPhraseIndex = isFullStream
    ? (currentSegment?.phraseIndex ?? activeSegmentIndex)
    : question.phraseIndex;
  const hasBarSlices = useMemo(
    () => question.segments.some((s) => s.startBar !== undefined),
    [question.segments],
  );
  const chorusIndices = useMemo(
    () =>
      question.segments
        .filter((s) => s.isChorusHighlight === true || s.musicalSection === 'chorus')
        .map((s) => s.phraseIndex),
    [question.segments],
  );

  useEffect(() => {
    if (!hasBarSlices) return;
    activeBarChipRef.current?.scrollIntoView({
      block: 'nearest',
      inline: 'center',
      behavior: 'smooth',
    });
  }, [activeBarPhraseIndex, hasBarSlices, question.barsPerPhrase]);

  const jumpToChorusSlice = useCallback(() => {
    if (chorusIndices.length === 0) return;
    const nextChorus =
      chorusIndices.find((idx) => idx > activeBarPhraseIndex) ?? chorusIndices[0]!;
    session.jumpBlindToPhrase(nextChorus);
  }, [activeBarPhraseIndex, chorusIndices, session]);

  const jumpToRandomSlice = useCallback(() => {
    if (question.totalPhrases <= 1) return;
    const allOther = Array.from({ length: question.totalPhrases }, (_, i) => i).filter(
      (i) => i !== activeBarPhraseIndex,
    );
    const unmastered = allOther.filter((i) => pieceRecord.phraseMastery[String(i)] !== 1);
    const pool = unmastered.length > 0 ? unmastered : allOther;
    const picked = pool[Math.floor(Math.random() * pool.length)] ?? 0;
    session.jumpBlindToPhrase(picked);
  }, [activeBarPhraseIndex, pieceRecord.phraseMastery, question.totalPhrases, session]);
  const displayCue = isFullStream
    ? (currentSegment?.cue ?? question.phraseCue)
    : question.phraseCue;
  const songProgressPct =
    question.plan.steps.length > 0
      ? Math.round(((stream?.cursor ?? 0) / question.plan.steps.length) * 100)
      : 0;
  const originalKeyRoot = question.effectiveKeyRoot - question.transposeSemitones;
  const stageMastery = pieceRecord.stageMastery ?? {};
  const stages = useMemo(
    () =>
      stagesForBlindQuestion({
        pieceHands: question.pieceHands,
        hasTexture: question.textureMode !== undefined,
        hasBars: question.barsPerPhrase !== undefined,
      }),
    [question.barsPerPhrase, question.pieceHands, question.textureMode],
  );
  const activeStage = useMemo(
    () =>
      matchActiveBlindStage(
        {
          scope: question.scope,
          ...(question.barsPerPhrase !== undefined
            ? { barsPerPhrase: question.barsPerPhrase }
            : {}),
          ...(question.textureMode !== undefined ? { textureMode: question.textureMode } : {}),
          handFocus: question.handFocus,
          tempoScale: question.tempoScale,
          tier,
        },
        stages,
      ),
    [
      question.barsPerPhrase,
      question.handFocus,
      question.scope,
      question.tempoScale,
      question.textureMode,
      stages,
      tier,
    ],
  );
  const recommendedStage = useMemo(
    () => recommendedNextStage(stages, activeStage?.id ?? null, stageMastery),
    [activeStage?.id, stageMastery, stages],
  );
  const whiteKeyInfo = useMemo(
    () => computeWhiteKeyTranspose(originalKeyRoot, question.keySignature),
    [originalKeyRoot, question.keySignature],
  );
  const isWhiteKeyActive =
    whiteKeyInfo.needsFriendlyKey &&
    question.transposeSemitones === whiteKeyInfo.semitones;
  const showWhiteKeyPill =
    whiteKeyInfo.needsFriendlyKey &&
    (question.transposeSemitones === 0 || isWhiteKeyActive);
  const rangeLabel = question.isSubsetDrill
    ? t('blindplay.subsetTag', { n: question.segments.length })
    : question.phraseRange !== null
      ? t('blindplay.rangeTag', {
          start: question.phraseRange.start + 1,
          end: question.phraseRange.end + 1,
        })
      : t('blindplay.rangeTag', { start: 1, end: question.totalPhrases });

  return (
    <div className="blind-wrap">
      {/* 极简一屏 HUD：左侧 MIDI 状态 + 当前句歌词，右侧 篇幅/梯度 切换 */}
      <div className="blind-hud-card">
        <div className="blind-hud-top">
          <div className="blind-hud-left">
            <MidiConnectControls compact />

            <div className="blind-song-title">
              <span>
                {t('blindplay.phraseCounter', {
                  n: displayPhraseIdx,
                  total: question.totalPhrases,
                })}
              </span>
              <strong className="blind-song-cue">「{displayCue}」</strong>
              {question.totalPhrases > 1 ? (
                <button
                  type="button"
                  className={
                    rangeOpen || question.phraseRange !== null || question.isSubsetDrill
                      ? 'blind-range-btn active'
                      : 'blind-range-btn'
                  }
                  onClick={() => setRangeOpen((v) => !v)}
                  aria-label={t('blindplay.rangePicker')}
                >
                  {rangeLabel} ▾
                </button>
              ) : null}
              {!answered && activeAnchors.length > 0 ? (
                <button
                  type="button"
                  className={
                    cursorStep === visibleStartStep
                      ? 'blind-topo-pill'
                      : 'blind-topo-pill is-dim'
                  }
                  title={t('blindplay.topoTooltip')}
                  onClick={() => void question.playAnchorOnly()}
                >
                  <span>🖐 {t('blindplay.topoPrefix')}</span>
                  <span>
                    {activeAnchors
                      .map((anchor) => {
                        const topo = describeAnchorTopography(anchor);
                        const handName =
                          topo.hand === 'L' ? t('blindplay.handLeft') : t('blindplay.handRight');
                        return topo.rootIsBlack
                          ? t('blindplay.topoBlackHuman', {
                              hand: handName,
                              group: topo.blackGroup,
                            })
                          : t('blindplay.topoWhiteHuman', {
                              hand: handName,
                              group: topo.blackGroup,
                              pos: topo.groupOffset + 1,
                            });
                      })
                      .join(' · ')}
                  </span>
                </button>
              ) : null}
              {isFullStream && nextSegment !== null ? (
                <span className="blind-hud-next">
                  {t('blindplay.nextPhrasePreview', { cue: nextSegment.cue })}
                </span>
              ) : null}
            </div>
          </div>

          <div className="blind-stage-bar">
            <div
              className="blind-stage-stepper"
              role="group"
              aria-label={t('blindplay.stage.aria')}
            >
              {stages.map((stage) => {
                const isActive = activeStage?.id === stage.id;
                const isMastered = stageMastery[stage.id] === 1;
                return (
                  <button
                    key={stage.id}
                    type="button"
                    className={`blind-stage-btn${isActive ? ' active' : ''}${isMastered ? ' mastered' : ''}`}
                    title={t(stage.goalKey)}
                    onClick={() => {
                      setCustomControlsOpen(false);
                      session.applyBlindStagePreset(stage.params);
                    }}
                  >
                    <span className="blind-stage-num">
                      {isMastered ? '✓' : stage.order}
                    </span>
                    <span>{t(stage.shortLabelKey)}</span>
                  </button>
                );
              })}
            </div>

            <div className="blind-stage-utils">
              <button
                type="button"
                className={`blind-custom-pill${customControlsOpen ? ' active' : ''}${activeStage === null ? ' is-customized' : ''}`}
                aria-expanded={customControlsOpen}
                onClick={() => setCustomControlsOpen((v) => !v)}
              >
                <span aria-hidden="true">⚙</span>
                <span>{t('blindplay.stage.customToggle')}</span>
                {activeStage === null ? <span className="blind-custom-dot" aria-hidden="true" /> : null}
              </button>

              <button
                type="button"
                className={`blind-engine-pill${compareOpen ? ' active' : ''}${lumikeyLoadState === 'loading' && fingeringEngine === 'lumikey-ai' ? ' is-loading' : ''}`}
                aria-label={t('blindplay.fingering.triggerLabel')}
                title={t('blindplay.fingering.triggerLabel')}
                onClick={() => setCompareOpen((v) => !v)}
              >
                <span>⇄</span>
                <span>{t(`blindplay.fingering.short.${fingeringEngine}`)}</span>
                <span className="blind-engine-pill-sep">·</span>
                <span className="blind-engine-pill-size">
                  {t(`blindplay.fingering.handSizeShort.${handSize}`)}
                </span>
              </button>
              {fingeringEngine === 'lumikey-ai' && lumikeyLoadState === 'error' ? (
                <button
                  type="button"
                  className="blind-stage-snap-btn"
                  title={lumikeyError ?? undefined}
                  onClick={() => triggerLumikeyInference(handSize)}
                >
                  ↻ {t('blindplay.repertoire.retry')}
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="blind-stage-guide">
          <div className="blind-stage-goal">
            {activeStage !== null ? (
              <>
                <span aria-hidden="true">🎯</span>
                <span>{t(activeStage.goalKey)}</span>
                <span className="blind-stage-goal-tag">{t(activeStage.summaryKey)}</span>
              </>
            ) : (
              <>
                <span aria-hidden="true">🛠</span>
                <span>{t('blindplay.stage.customHint')}</span>
                {recommendedStage !== null ? (
                  <button
                    type="button"
                    className="blind-stage-snap-btn"
                    onClick={() => {
                      setCustomControlsOpen(false);
                      session.applyBlindStagePreset(recommendedStage.params);
                    }}
                  >
                    {t('blindplay.stage.snapBack', {
                      name: t(recommendedStage.shortLabelKey),
                    })}
                  </button>
                ) : null}
              </>
            )}
          </div>

          {showWhiteKeyPill ? (
            <button
              type="button"
              className={`blind-whitekey-pill${isWhiteKeyActive ? ' is-active' : ''}`}
              onClick={() =>
                session.setBlindTranspose(isWhiteKeyActive ? 0 : whiteKeyInfo.semitones)
              }
            >
              <span aria-hidden="true">{isWhiteKeyActive ? '✓' : '🎹'}</span>
              <span>
                {isWhiteKeyActive
                  ? t('blindplay.stage.whiteKeyActive')
                  : t('blindplay.stage.whiteKeySuggest', {
                      n: whiteKeyInfo.sharpFlatCount,
                    })}
              </span>
            </button>
          ) : null}
        </div>

        {customControlsOpen ? (
          <div className="blind-custom-panel">
            <div className="blind-custom-group">
              <span className="blind-custom-label">{t('blindplay.stage.groupScope')}</span>
              <div className="blind-seg" role="group" aria-label={t('blindplay.scopeLabel')}>
                {(['phrase', 'follow', 'full'] as readonly BlindPracticeScope[]).map((scopeOption) => (
                  <button
                    key={scopeOption}
                    type="button"
                    className={question.scope === scopeOption ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => session.setBlindScope(scopeOption)}
                  >
                    {t(`blindplay.scope.${scopeOption}`)}
                  </button>
                ))}
              </div>
            </div>

            {question.barsPerPhrase !== undefined ? (
              <div className="blind-custom-group">
                <span className="blind-custom-label">{t('blindplay.stage.groupBars')}</span>
                <div className="blind-seg" role="group" aria-label={t('blindplay.barsPerPhraseLabel')}>
                  {BARS_PER_PHRASE_OPTIONS.map((bars) => (
                    <button
                      key={bars}
                      type="button"
                      className={
                        question.barsPerPhrase === bars ? 'blind-seg-btn active' : 'blind-seg-btn'
                      }
                      onClick={() => session.setBlindBarsPerPhrase(bars)}
                    >
                      {t('blindplay.barsPerPhraseShort', { n: bars })}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {question.textureMode !== undefined ? (
              <div className="blind-custom-group">
                <span className="blind-custom-label">{t('blindplay.stage.groupTexture')}</span>
                <div className="blind-seg" role="group" aria-label={t('blindplay.textureLabel')}>
                  {TEXTURE_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={
                        question.textureMode === opt.id ? 'blind-seg-btn active' : 'blind-seg-btn'
                      }
                      onClick={() => session.setBlindTextureMode(opt.id)}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {question.pieceHands === 'both' ? (
              <div className="blind-custom-group">
                <span className="blind-custom-label">{t('blindplay.stage.groupHands')}</span>
                <div className="blind-seg" role="group" aria-label={t('blindplay.handFocusLabel')}>
                  {HAND_FOCUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={question.handFocus === opt.id ? 'blind-seg-btn active' : 'blind-seg-btn'}
                      onClick={() => session.setBlindHandFocus(opt.id)}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="blind-custom-group">
              <span className="blind-custom-label">{t('blindplay.stage.groupKeySpeed')}</span>
              <select
                className="blind-select-key"
                aria-label={t('blindplay.transposeLabel')}
                value={question.transposeSemitones}
                onChange={(e) => session.setBlindTranspose(Number(e.target.value))}
              >
                {TRANSPOSE_OFFSETS.map((semi) => {
                  const keyName = midiName(originalKeyRoot + semi).replace(/\d+$/, '');
                  const suffix =
                    semi === 0
                      ? t('blindplay.transposeOriginal')
                      : semi > 0
                        ? `+${semi}`
                        : String(semi);
                  return (
                    <option key={semi} value={semi}>
                      {keyName} ({suffix})
                    </option>
                  );
                })}
              </select>

              <select
                className="blind-select-key"
                aria-label={t('blindplay.tempoLabel')}
                value={String(question.tempoScale)}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === 'toggle-ramp') {
                    const setAutoRamp = (
                      session as unknown as { setBlindAutoRamp?: (enabled: boolean) => void }
                    ).setBlindAutoRamp;
                    if (setAutoRamp !== undefined) {
                      setAutoRamp(!question.autoRamp);
                    } else {
                      session.setBlindTempo(
                        question.tempoScale as Progress.BlindTempoScale,
                        !question.autoRamp,
                      );
                    }
                  } else {
                    session.setBlindTempo(
                      Number(raw) as Progress.BlindTempoScale,
                      question.autoRamp,
                    );
                  }
                }}
              >
                {TEMPO_OPTIONS.map((spd) => (
                  <option key={spd} value={String(spd)}>
                    {question.autoRamp ? `⚡${spd}×` : `${spd}×`}
                  </option>
                ))}
                <option value="toggle-ramp">
                  {question.autoRamp ? t('blindplay.tempoRampOn') : t('blindplay.tempoRampOff')}
                </option>
              </select>
            </div>

            <div className="blind-custom-group">
              <span className="blind-custom-label">{t('blindplay.stage.groupGuide')}</span>
              <div className="blind-seg" role="group" aria-label={t('blindplay.tierLabel')}>
                {TIERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={tier === item.id ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => session.setBlindGuidance(item.id)}
                  >
                    {t(item.labelKey)}
                  </button>
                ))}
              </div>

              {tier === 'blind' ? (
                <div className="blind-seg" role="group" aria-label={t('blindplay.errorModeLabel')}>
                  {(['gate', 'flow'] as readonly BlindErrorMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={l3Mode === mode ? 'blind-seg-btn active' : 'blind-seg-btn'}
                      onClick={() => session.setBlindGuidance('blind', mode)}
                    >
                      {t(mode === 'gate' ? 'blindplay.errorMode.gate' : 'blindplay.errorMode.flow')}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {rangeOpen && question.totalPhrases > 1 ? (
          <div className="blind-range-pop">
            <span className="muted tiny">{t('blindplay.rangePicker')}</span>
            <select
              className="blind-phrase-select"
              aria-label={t('blindplay.rangeStart')}
              value={rangeStart}
              onChange={(e) => setRangeStart(Number(e.target.value))}
            >
              {Array.from({ length: question.totalPhrases }, (_, idx) => (
                <option key={idx} value={idx}>
                  {idx + 1}
                </option>
              ))}
            </select>
            <span>–</span>
            <select
              className="blind-phrase-select"
              aria-label={t('blindplay.rangeEnd')}
              value={rangeEnd}
              onChange={(e) => setRangeEnd(Number(e.target.value))}
            >
              {Array.from({ length: question.totalPhrases }, (_, idx) => (
                <option key={idx} value={idx}>
                  {idx + 1}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn small"
              onClick={() => session.setBlindPhraseRange(rangeStart, rangeEnd)}
            >
              {t('blindplay.applyRange')}
            </button>
            {question.phraseRange !== null || question.isSubsetDrill ? (
              <button
                type="button"
                className="btn small"
                onClick={session.clearBlindPhraseRange}
              >
                {t('blindplay.clearRange')}
              </button>
            ) : null}
          </div>
        ) : null}

        {hasBarSlices && question.totalPhrases > 1 ? (
          <div className="blind-barmap-row" role="region" aria-label={t('blindplay.barMap.label')}>
            <div className="blind-barmap-actions">
              {chorusIndices.length > 0 ? (
                <button
                  type="button"
                  className="blind-barmap-jump chorus"
                  onClick={jumpToChorusSlice}
                >
                  ★ {t('blindplay.barMap.jumpChorus')}
                </button>
              ) : null}
              <button
                type="button"
                className="blind-barmap-jump"
                onClick={jumpToRandomSlice}
              >
                🎲 {t('blindplay.barMap.randomBar')}
              </button>
            </div>
            <div className="blind-barmap-strip" role="group" aria-label={t('blindplay.phrasePicker')}>
              {question.segments.map((seg) => {
                const idx = seg.phraseIndex;
                const isActive = idx === activeBarPhraseIndex;
                const mastery = pieceRecord.phraseMastery[String(idx)];
                const isChorus =
                  seg.isChorusHighlight === true || seg.musicalSection === 'chorus';
                const barText =
                  seg.startBar !== undefined && seg.endBar !== undefined
                    ? seg.startBar === seg.endBar
                      ? String(seg.startBar)
                      : `${seg.startBar}–${seg.endBar}`
                    : String(idx + 1);
                const secLabel = isChorus
                  ? `★${t('blindplay.section.chorus')}`
                  : seg.musicalSection !== undefined
                    ? t(`blindplay.section.${seg.musicalSection}`)
                    : '';
                const cls = ['blind-barmap-chip'];
                if (isActive) cls.push('is-active');
                if (isChorus) cls.push('is-chorus');
                if (mastery === 1) cls.push('is-clean');
                else if (mastery === 0) cls.push('is-missed');
                return (
                  <button
                    key={`${idx}-${seg.phraseId}`}
                    ref={isActive ? activeBarChipRef : null}
                    type="button"
                    className={cls.join(' ')}
                    title={seg.cue}
                    onClick={() => session.jumpBlindToPhrase(idx)}
                  >
                    <span className="bbc-bars">{barText}</span>
                    {secLabel.length > 0 ? <span className="bbc-sec">{secLabel}</span> : null}
                    {mastery === 1 ? <span className="bbc-ok">✓</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : question.scope === 'phrase' && question.totalPhrases <= 12 ? (
          <div className="blind-phrase-pills" role="group" aria-label={t('blindplay.phrasePicker')}>
            {Array.from({ length: question.totalPhrases }, (_, idx) => {
              const mastery = pieceRecord.phraseMastery[String(idx)];
              const masteryCls =
                mastery === 1 ? ' is-clean' : mastery === 0 ? ' is-missed' : '';
              return (
                <button
                  key={idx}
                  type="button"
                  className={
                    (idx === question.phraseIndex ? 'blind-phrase-pill active' : 'blind-phrase-pill') +
                    masteryCls
                  }
                  onClick={() => session.jumpBlindToPhrase(idx)}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        ) : question.totalPhrases > 1 ? (
          <div className="blind-heatmap-bar" role="group" aria-label={t('blindplay.heatmapLabel')}>
            {Array.from({ length: question.totalPhrases }, (_, idx) => {
              const mastery = pieceRecord.phraseMastery[String(idx)];
              const activeIdx = isFullStream
                ? (currentSegment?.phraseIndex ?? activeSegmentIndex)
                : question.phraseIndex;
              const cls = ['blind-heatmap-cell'];
              if (idx === activeIdx) cls.push('is-active');
              if (mastery === 1) cls.push('is-clean');
              else if (mastery === 0) cls.push('is-missed');
              const cue =
                segmentCueMap.get(idx) ??
                t('blindplay.phraseCounter', { n: idx + 1, total: question.totalPhrases });
              return (
                <button
                  key={idx}
                  type="button"
                  className={cls.join(' ')}
                  title={`${idx + 1}/${question.totalPhrases} · ${cue}`}
                  aria-label={`${idx + 1}/${question.totalPhrases}`}
                  onClick={() => session.jumpBlindToPhrase(idx)}
                />
              );
            })}
          </div>
        ) : (
          <div className="blind-song-progress" aria-hidden="true">
            <div className="blind-song-progress-bar" style={{ width: `${songProgressPct}%` }} />
          </div>
        )}
      </div>

      {/* 答题期：60fps 紧凑节奏与音符时值时间轴（长短条 + 休止间隔 + 实时按住注满） */}
      {!answered ? (
        <BlindRhythmRibbon
          steps={visibleSteps}
          stepTimingsMs={visibleTimingsMs}
          visibleStartStep={visibleStartStep}
          beatSec={question.beatSec}
          beatsPerBar={question.beatsPerBar}
          firstDownbeatOffsetMs={effectiveFirstDownbeatOffsetMs}
          hands={question.hands}
          tier={tier}
          errorMode={errorMode}
          stream={stream}
          isDemoPlaying={isAnyDemoPlaying}
          demoStepIdx={demoStepIdx}
          getDemoSongRelMs={getDemoSongRelMs}
          getDemoPhraseStartMs={getDemoPhraseStartMs}
          liveStats={liveStats}
          combo={combo}
          missHintText={activeMissHintText}
          shakeSeq={shakeSeq}
        />
      ) : !isFullStream ? (
        <div className="blind-stream-row">
          <div className="blind-stream is-answered">
            {streamWindow.hiddenBefore > 0 ? (
              <span className="blind-window-pill" aria-hidden="true">
                ‹ {streamWindow.hiddenBefore}
              </span>
            ) : null}
            {streamWindow.steps.map((step, winOffset) => {
              const localIdx = streamWindow.localStart + winOffset;
              const index = visibleStartStep + localIdx;
              const stepResult = session.state.blindSummary?.stepResults[index];
              const classes = ['blind-slot'];
              if (stepResult !== undefined) {
                classes.push(stepResult.clean ? 'is-good' : 'is-bad');
              }

              return (
                <div key={index} className={classes.join(' ')}>
                  <span className="bs-note-truth">
                    {step.notes.map((n) => midiName(n.midi)).join('+')}
                  </span>
                  <span className="bs-finger-truth">
                    {stepLabel(step, t('blindplay.handLeftShort'), t('blindplay.handRightShort'))}
                  </span>
                </div>
              );
            })}
            {streamWindow.hiddenAfter > 0 ? (
              <span className="blind-window-pill" aria-hidden="true">
                +{streamWindow.hiddenAfter} ›
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 耳朵优先：L1+ 首音定调期间的相对音级轮廓条 + 渐进错音救济徽章（2次提示音级，3次柔和亮键，绝不泄露绝对音名） */}
      {!answered &&
      earDegreeInfo !== null &&
      (tier === 'anchor' || (tier === 'blind' && !isAnyDemoPlaying && consecutiveMisses >= 2)) ? (
        <div
          className="blind-ear-strip"
          role="status"
          aria-live="polite"
          aria-label={t('blindplay.ear.aria')}
        >
          {tier === 'anchor' ? (
            <div className="blind-ear-degrees">
              {earDegreeInfo.rhCue !== null ? (
                <span className="blind-ear-pill is-rh">
                  🎵 {t('blindplay.ear.melodyDegree', { degree: earDegreeInfo.rhCue })}
                </span>
              ) : null}
              {earDegreeInfo.lhCue !== null ? (
                <span className="blind-ear-pill is-lh">
                  🎹 {t('blindplay.ear.bassDegree', { degree: earDegreeInfo.lhCue })}
                </span>
              ) : null}
            </div>
          ) : null}
          {!isAnyDemoPlaying && isEarRescueTier && consecutiveMisses >= 2 ? (
            <div className="blind-rescue-group">
              {earDegreeInfo.rescueDegreeText.length > 0 ? (
                <span className="blind-rescue-badge">
                  {t('blindplay.rescue.degreeHint', {
                    degree: earDegreeInfo.rescueDegreeText,
                  })}
                </span>
              ) : null}
              {consecutiveMisses >= 3 ? (
                <span className="blind-rescue-flash-badge">
                  {t('blindplay.rescue.keyFlashHint')}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 琴上全息半透明动态双手舞台（L1：琴键+双手；L2：磨砂垫+动态手指；L3：隐藏，连错3次柔和亮键救济） */}
      {!answered ? (
        <HandFingeringDiagram
          anchors={question.plan.anchors}
          keyRange={question.plan.keyRange}
          handsMode={question.hands}
          activeStep={visualStep}
          phraseSteps={activeSteps}
          activeStepIndex={visualStepIndex}
          isDemoPlaying={hasPolyDemoFrames ? isAnyDemoPlaying : isDemoPlaying}
          matchedMidis={stream?.currentMatchedMidis ?? []}
          flashKey={flashKey}
          tier={tier}
          handStyle={settings.handStyle}
          handOpacity={settings.handOpacity}
          handScale={settings.handScale}
          fingerSpread={settings.fingerSpread}
          stageZoom={settings.stageZoom}
          blindNextPreview={settings.blindNextPreview}
          handSize={handSize}
          revealTarget={revealAnchorTarget}
          rescueRevealTarget={rescueRevealTarget}
          stageHeader={stageCoachingNode}
          demoFrames={effectiveDemoFrames}
          getDemoTimeMs={question.getDemoElapsedMs}
          onPressKey={handleCanvasPress}
          onReleaseKey={handleCanvasRelease}
        />
      ) : null}

      {/* 底部单行高频操作栏 */}
      {!answered ? (
        <div className="blind-actions-row">
          <button
            type="button"
            className="btn small"
            onClick={session.hearBlindCurrentNote}
          >
            <span>🔊 {t('blindplay.hearCurrentNote')}</span>
            <kbd className="blind-kbd">
              {settings.blindPedalMode === 'smart'
                ? `${t('blindplay.pedalBadge.single')}/${formatKeyLabel(
                    settings.blindKeyHearNote,
                    t('blindplay.key.space'),
                    t('blindplay.key.enter'),
                  )}`
                : settings.blindPedalMode === 'phrase-first'
                  ? `${t('blindplay.pedalBadge.double')}/${formatKeyLabel(
                      settings.blindKeyHearNote,
                      t('blindplay.key.space'),
                      t('blindplay.key.enter'),
                    )}`
                  : `${t('blindplay.pedalBadge.triple')}/${formatKeyLabel(
                      settings.blindKeyHearNote,
                      t('blindplay.key.space'),
                      t('blindplay.key.enter'),
                    )}`}
            </kbd>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={session.replayBlindCurrentPhrase}
          >
            <span>🎵 {t('blindplay.hearCurrentSegment')}</span>
            <kbd className="blind-kbd">
              {settings.blindPedalMode === 'phrase-first'
                ? `${t('blindplay.pedalBadge.single')}/${formatKeyLabel(
                    settings.blindKeyHearPhrase,
                    t('blindplay.key.space'),
                    t('blindplay.key.enter'),
                  )}`
                : `${t('blindplay.pedalBadge.double')}/${formatKeyLabel(
                    settings.blindKeyHearPhrase,
                    t('blindplay.key.space'),
                    t('blindplay.key.enter'),
                  )}`}
            </kbd>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={session.resetBlindCurrentSegment}
          >
            <span>↺ {t('blindplay.resetPhrase')}</span>
            <kbd className="blind-kbd">
              {settings.blindPedalMode === 'sustain-only'
                ? formatKeyLabel(
                    settings.blindKeyResetPhrase,
                    t('blindplay.key.space'),
                    t('blindplay.key.enter'),
                  )
                : `${t('blindplay.pedalBadge.hold')}/${formatKeyLabel(
                    settings.blindKeyResetPhrase,
                    t('blindplay.key.space'),
                    t('blindplay.key.enter'),
                  )}`}
            </kbd>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={session.goBlindPrevPhrase}
          >
            <span>⏮ {t('blindplay.prevPhrase')}</span>
            <kbd className="blind-kbd">←</kbd>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={session.advanceBlindNextPhrase}
          >
            <span>⏭ {t('blindplay.nextPhrase')}</span>
            <kbd className="blind-kbd">
              {formatKeyLabel(
                settings.blindKeyNextPhrase,
                t('blindplay.key.space'),
                t('blindplay.key.enter'),
              )}
            </kbd>
          </button>

          <button
            type="button"
            className={metronomeOn ? 'btn small active' : 'btn small'}
            onClick={() => setMetronomeOn((v) => !v)}
          >
            ⏱ {t('blindplay.metronome')}
          </button>

          <button
            type="button"
            className={rhythmOnly ? 'btn small active' : 'btn small'}
            onClick={() => {
              setRhythmOnly((v) => {
                const next = !v;
                showToast(t(next ? 'blindplay.rhythmOnlyOn' : 'blindplay.rhythmOnlyOff'));
                return next;
              });
            }}
          >
            🥁 {t('blindplay.rhythmOnly')}
          </button>

          {!isFullStream && activeSteps.length >= 5 ? (
            <button
              type="button"
              className={fillInMode ? 'btn small active' : 'btn small'}
              onClick={() => {
                const next = !fillInMode;
                setFillInMode(next);
                if (next) {
                  showToast(t('blindplay.fillInTip'));
                  playFillInPrompt();
                } else {
                  session.stopPlayback();
                }
              }}
            >
              🧩 {t('blindplay.fillIn')}
            </button>
          ) : null}

          {isFullStream ? (
            <button
              type="button"
              className={`btn small ${session.state.fullDemoPlaying ? 'active' : ''}`}
              onClick={() => session.playFullBlindDemo(stream?.cursor ?? 0)}
            >
              {session.state.fullDemoPlaying
                ? `⏹ ${t('blindplay.stopDemo')}`
                : `▶ ${t('blindplay.playFullDemo')}`}
            </button>
          ) : null}

          {errorMode === 'flow' ? (
            <button
              type="button"
              className="btn small"
              onClick={session.undoBlindNote}
              disabled={
                stream === null ||
                (stream.cursor === 0 && stream.currentPickedMidis.length === 0)
              }
            >
              ⌫ {t('practice.undo')}
            </button>
          ) : null}
        </div>
      ) : null}

      {cmdToast !== null ? (
        <div className="blind-cmd-toast" role="status" aria-live="polite">
          {cmdToast}
        </div>
      ) : null}

      <FingeringCompareDrawer
        open={compareOpen}
        activeEngine={fingeringEngine}
        handSize={handSize}
        engineOutputs={engineOutputs}
        lumikeyLoadState={lumikeyLoadState}
        lumikeyError={lumikeyError}
        selectedStepIndex={previewStepIdx}
        onClose={() => {
          setCompareOpen(false);
          setPreviewStepIdx(null);
        }}
        onSelectEngine={handleSelectEngine}
        onChangeHandSize={handleChangeHandSize}
        onDemoActive={handleDemoActiveEngine}
        onPreviewStep={handlePreviewStep}
      />
    </div>
  );
}

export function BlindPlayFeedback({
  session,
  question,
  activeSteps: activeStepsProp,
}: {
  session: Session;
  question: BlindPlayQuestion;
  activeSteps?: readonly BlindStep[];
}): JSX.Element {
  const t = useT();
  const settings = Progress.getState().settings;
  const summary = session.state.blindSummary;
  const pianoRef = useRef<PianoHandle>(null);
  const timersRef = useRef<number[]>([]);
  const [reviewStepIdx, setReviewStepIdx] = useState<number | null>(null);
  const [showReviewBoard, setShowReviewBoard] = useState(false);

  const clearReviewTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => () => clearReviewTimers(), [clearReviewTimers]);

  const activeEngine = settings.blindFingeringEngine;
  const activeHandSize = settings.blindHandSize;
  const phraseKey = useMemo(() => buildBlindPhraseKey(question), [question]);

  const activeSteps: readonly BlindStep[] = useMemo(() => {
    if (activeStepsProp !== undefined && activeStepsProp.length > 0) {
      return activeStepsProp;
    }
    const cached = SHARED_ENGINE_CACHE.get(`${phraseKey}|${activeHandSize}|${activeEngine}`);
    if (cached !== undefined) {
      return cached.steps;
    }
    if (activeEngine === 'ackit-beam') {
      const base = question.computeCoreFingeringVariant('ergonomic-v3', activeHandSize);
      return solveWithAcKitBridge(base, question.stepTimingsMs, activeHandSize).steps;
    }
    if (activeEngine === 'classic-v2' || activeEngine === 'ergonomic-v3') {
      return question.computeCoreFingeringVariant(activeEngine, activeHandSize);
    }
    return question.plan.steps;
  }, [activeEngine, activeHandSize, activeStepsProp, phraseKey, question]);

  const xray = useMemo(
    () => analyzePhraseHarmony(activeSteps, question.effectiveKeyRoot),
    [activeSteps, question.effectiveKeyRoot],
  );
  const weakIntervalId = useMemo(
    () => (summary === null ? null : dominantMissedInterval(activeSteps, summary.stepResults)),
    [activeSteps, summary],
  );
  const weakIntervalLevelIdx = useMemo(() => {
    if (weakIntervalId === null) return null;
    const ivMod = moduleById('intervals');
    if (ivMod === undefined) return null;
    const found = ivMod.levels.findIndex(
      (lv) => lv.kind === 'intervals' && lv.items.includes(weakIntervalId),
    );
    return found >= 0 ? found : 0;
  }, [weakIntervalId]);
  const playXRayChord = useCallback(
    (numeral: string) => {
      const midis = voiceNumeral(question.effectiveKeyRoot, numeral);
      pianoEngine.unlock();
      void pianoEngine.playEvents(midis.map((midi) => ({ midi, at: 0, dur: 1.1 })));
    },
    [question.effectiveKeyRoot],
  );

  const startSlowReplay = (): void => {
    clearReviewTimers();
    setShowReviewBoard(true);
    pianoRef.current?.clear();
    void question.playPhraseOnly();
    question.stepTimingsMs.forEach((timing, idx) => {
      const step = activeSteps[idx];
      if (step === undefined) return;
      const timer = window.setTimeout(() => {
        setReviewStepIdx(idx);
        for (const note of step.notes) {
          pianoRef.current?.flash(note.midi, 'hl-good', Math.max(250, timing.durMs * 0.9));
        }
      }, timing.startMs);
      timersRef.current.push(timer);
    });
    const last = question.stepTimingsMs[question.stepTimingsMs.length - 1];
    if (last !== undefined) {
      const endTimer = window.setTimeout(() => {
        setReviewStepIdx(null);
      }, last.startMs + last.durMs + 200);
      timersRef.current.push(endTimer);
    }
  };

  if (summary === null) {
    return <></>;
  }

  const isFullStream = question.scope === 'follow' || question.scope === 'full';
  const pieceRecord = Progress.getBlindPieceRecord(question.pieceId);
  const wrongPhraseIndices = isFullStream
    ? question.segments
        .filter((seg) => {
          for (let i = seg.startStep; i < seg.endStep; i += 1) {
            if (summary.stepResults[i]?.clean !== true) {
              return true;
            }
          }
          return false;
        })
        .map((seg) => seg.phraseIndex)
    : [];
  const fbStages = stagesForBlindQuestion({
    pieceHands: question.pieceHands,
    hasTexture: question.textureMode !== undefined,
    hasBars: question.barsPerPhrase !== undefined,
  });
  const fbActiveStage = matchActiveBlindStage(
    {
      scope: question.scope,
      ...(question.barsPerPhrase !== undefined ? { barsPerPhrase: question.barsPerPhrase } : {}),
      ...(question.textureMode !== undefined ? { textureMode: question.textureMode } : {}),
      handFocus: question.handFocus,
      tempoScale: question.tempoScale,
      tier: settings.blindTier,
    },
    fbStages,
  );
  const fbStageMastery = pieceRecord.stageMastery ?? {};
  const fbNextStage = recommendedNextStage(
    fbStages,
    fbActiveStage?.id ?? null,
    fbStageMastery,
  );
  const canAdvanceStage =
    fbActiveStage !== null &&
    summary.firstTryAccuracyPct >= fbActiveStage.passAccuracyPct &&
    fbNextStage !== null;
  const stitchCta =
    summary.firstTryAccuracyPct >= 85
      ? computeInlineStitchCta(question, pieceRecord.phraseMastery)
      : null;

  const hearPhraseBadge = formatKeyLabel(
    settings.blindKeyHearPhrase,
    t('blindplay.key.space'),
    t('blindplay.key.enter'),
  );
  const repeatPhraseBadge = `${t('blindplay.pedalBadge.double')} / ${formatKeyLabel(
    settings.blindKeyResetPhrase,
    t('blindplay.key.space'),
    t('blindplay.key.enter'),
  )}`;

  return (
    <div className="blind-feedback">
      <div className="fb-detail">
        {summary.notesPerMinute !== null
          ? t('blindplay.summaryWithSpeed', {
              speed: summary.notesPerMinute,
              acc: summary.firstTryAccuracyPct,
              mistakes: summary.totalMistakes,
            })
          : t('blindplay.summaryNoSpeed', {
              acc: summary.firstTryAccuracyPct,
              mistakes: summary.totalMistakes,
            })}
        {summary.rhythmScorePct !== null
          ? ` · ${t('blindplay.rhythmSummary', { pct: summary.rhythmScorePct })}`
          : ''}
        {summary.voicingBalance !== null ? ` · ${t(voicingBalanceKey(summary.voicingBalance))}` : ''}
      </div>

      {xray.chords.length > 0 ? (
        <div className="blind-xray-chords">
          <span className="muted tiny">{t('blindplay.xrayTitle')}</span>
          {xray.chords.slice(0, 12).map((ch, idx) => (
            <button
              key={`${ch.startStep}-${ch.numeral}-${idx}`}
              type="button"
              className="blind-xray-pill"
              onClick={() => playXRayChord(ch.numeral)}
              title={t('blindplay.xrayChordHint')}
            >
              {ch.numeral}
            </button>
          ))}
        </div>
      ) : null}

      {isFullStream ? (
        <div className="blind-full-review-list">
          {question.segments.map((seg) => {
            const segSteps = activeSteps.slice(seg.startStep, seg.endStep);
            const segClean = segSteps.every(
              (_, i) => summary.stepResults[seg.startStep + i]?.clean === true,
            );
            return (
              <div
                key={`${seg.phraseIndex}-${seg.phraseId}`}
                className={`blind-full-review-seg ${segClean ? 'good' : 'bad'}`}
              >
                <div className="bfr-head">
                  <span className="bfr-title">
                    {seg.phraseIndex + 1}/{question.totalPhrases} · 「{seg.cue}」
                  </span>
                  <button
                    type="button"
                    className="blind-tuner-btn"
                    onClick={() => session.drillBlindPhrase(seg.phraseIndex)}
                  >
                    🎯 {t('blindplay.drillThisPhrase')}
                  </button>
                </div>
                <div className="blind-review-chips">
                  {segSteps.map((step, localIdx) => {
                    const globalIdx = seg.startStep + localIdx;
                    const stepRes = summary.stepResults[globalIdx];
                    const clean = stepRes?.clean === true;
                    const tag = stepRes?.timingTag ?? null;
                    const names = step.notes.map((n) => midiName(n.midi)).join('+');
                    const degs = (xray.stepDegrees[globalIdx] ?? [])
                      .map((d) => (settings.degreeLabels === 'number' ? d.number : d.solfege))
                      .join('+');
                    const fingers = stepLabel(
                      step,
                      t('blindplay.handLeftShort'),
                      t('blindplay.handRightShort'),
                    );
                    return (
                      <span key={globalIdx} className={`blind-review-chip ${clean ? 'good' : 'bad'}`}>
                        <strong>{names}</strong>
                        {degs.length > 0 ? <span className="brc-deg">{degs}</span> : null}
                        <span className="muted">({fingers})</span>
                        {tag !== null ? (
                          <span className={`bs-rhythm-tag tag-${tag}`}>{t(timingTagKey(tag))}</span>
                        ) : null}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="blind-review-chips">
          {activeSteps.map((step, idx) => {
            const stepRes = summary.stepResults[idx];
            const clean = stepRes?.clean === true;
            const tag = stepRes?.timingTag ?? null;
            const names = step.notes.map((n) => midiName(n.midi)).join('+');
            const degs = (xray.stepDegrees[idx] ?? [])
              .map((d) => (settings.degreeLabels === 'number' ? d.number : d.solfege))
              .join('+');
            const fingers = stepLabel(
              step,
              t('blindplay.handLeftShort'),
              t('blindplay.handRightShort'),
            );
            return (
              <span
                key={idx}
                className={`blind-review-chip ${clean ? 'good' : 'bad'} ${reviewStepIdx === idx ? 'active' : ''}`}
              >
                <strong>{names}</strong>
                {degs.length > 0 ? <span className="brc-deg">{degs}</span> : null}
                <span className="muted">({fingers})</span>
                {tag !== null ? (
                  <span className={`bs-rhythm-tag tag-${tag}`}>{t(timingTagKey(tag))}</span>
                ) : null}
              </span>
            );
          })}
        </div>
      )}

      <div className="fb-compare">
        {canAdvanceStage && fbNextStage !== null ? (
          <button
            type="button"
            className="btn small blind-next-stage-btn"
            onClick={() => session.applyBlindStagePreset(fbNextStage.params)}
          >
            {t('blindplay.stage.advanceCta', { name: t(fbNextStage.shortLabelKey) })}
          </button>
        ) : null}
        {stitchCta !== null ? (
          <button
            type="button"
            className="btn small blind-stitch-cta-btn"
            onClick={() => {
              const applyStitch = (
                session as unknown as {
                  applyBlindStitchAction?: (action: BlindStitchCta['action']) => void;
                }
              ).applyBlindStitchAction;
              if (applyStitch !== undefined) {
                applyStitch(stitchCta.action);
              } else if (stitchCta.action.kind === 'stitch-4bar') {
                session.setBlindBarsPerPhrase(4);
              } else if (stitchCta.action.kind === 'stitch-chorus') {
                session.setBlindPhraseRange(
                  stitchCta.action.rangeStart,
                  stitchCta.action.rangeEnd,
                );
                session.setBlindScope('follow');
              } else {
                session.setBlindScope('follow');
              }
            }}
          >
            🔗 {t(stitchCta.labelKey)}
          </button>
        ) : null}
        {isFullStream ? (
          <>
            <button type="button" className="btn small" onClick={() => session.playFullBlindDemo(0)}>
              {session.state.fullDemoPlaying
                ? `⏹ ${t('blindplay.stopDemo')}`
                : `▶ ${t('blindplay.playFullDemo')}`}
            </button>
            {wrongPhraseIndices.length > 0 && wrongPhraseIndices.length < question.segments.length ? (
              <button
                type="button"
                className="btn small"
                onClick={() => session.drillWeakBlindPhrases(wrongPhraseIndices)}
              >
                🔥 {t('blindplay.drillWeakPhrases', { n: wrongPhraseIndices.length })}
              </button>
            ) : null}
            {question.phraseRange !== null || question.isSubsetDrill ? (
              <button type="button" className="btn small" onClick={session.clearBlindPhraseRange}>
                🌐 {t('blindplay.clearRange')}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <button type="button" className="btn small" onClick={() => void question.playPhraseOnly()}>
              <span>▶ {t('blindplay.playPhrase')}</span>
              <kbd className="blind-kbd">{hearPhraseBadge}</kbd>
            </button>
            <button type="button" className="btn small" onClick={startSlowReplay}>
              👆 {t('blindplay.replayWithFingers')}
            </button>
          </>
        )}
        <button type="button" className="btn small" onClick={session.repeatBlindPhrase}>
          <span>↺ {t(isFullStream ? 'blindplay.repeatFullSong' : 'blindplay.repeatPhrase')}</span>
          <kbd className="blind-kbd">{repeatPhraseBadge}</kbd>
        </button>
        {weakIntervalId !== null && weakIntervalLevelIdx !== null ? (
          <button
            type="button"
            className="btn small"
            onClick={() => go(`#/practice/intervals/${weakIntervalLevelIdx}`)}
          >
            🎯 {t('blindplay.bridgeInterval', { name: t(intervalNameKey(weakIntervalId)) })}
          </button>
        ) : null}
      </div>

      {showReviewBoard ? (
        <div className="blind-review-stage">
          <HandFingeringDiagram
            anchors={question.plan.anchors}
            keyRange={question.plan.keyRange}
            handsMode={question.hands}
            activeStep={
              reviewStepIdx !== null ? (activeSteps[reviewStepIdx] ?? null) : null
            }
            phraseSteps={activeSteps}
            activeStepIndex={reviewStepIdx}
            isDemoPlaying={reviewStepIdx !== null}
            tier="guided"
            handStyle={settings.handStyle}
            handOpacity={settings.handOpacity}
            handScale={settings.handScale}
            fingerSpread={settings.fingerSpread}
            stageZoom="fit"
            blindNextPreview={false}
            handSize={activeHandSize}
            reviewMode
          />
          <div className="piano-wrap" style={{ marginTop: '0.6rem' }}>
            <Piano
              ref={pianoRef}
              lo={question.plan.keyRange[0]}
              hi={question.plan.keyRange[1]}
              tonic={question.plan.keyRoot}
              enabled={false}
              onKey={() => {}}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
