/**
 * 和弦指法与平滑转换专项题生成器（`chord-transitions.ts`）。
 *
 * 音乐事实与指法/转位连接求解 100% 由 `@yuegan/core` 的 `planChordTransitionDrill` 给出，
 * 本层仅负责：
 *   1. 将 `ChordTransitionDrillPlan` 适配为平台音频时间轴（柱式微琶音/分解琶音 + 60fps 10 指示范帧）；
 *   2. 维护局内可切换的转位连接模式（`smooth` / `root-only`）、双手织体（`both-pop` / `rh-triad` / `lh-triad` / `arpeggio`）与 12 调主音；
 *   3. 提供从任意 POP909 曲目乐句或自选和弦序列一键跳转练习的内存桥接（`SongChordDrillBridge`）。
 */

import {
  chordIndexForDrillStep,
  planChordTransitionDrill,
  summarizeBlindStream,
  type BlindStreamState,
  type ChordPracticeHandsMode,
  type ChordTransitionDrillPlan,
  type ChordVoicingStyle,
  type HarmonicQualityTag,
  type PlannedChordNode,
  type RepertoireDemoFrame,
} from '@yuegan/core';
import type { ChordTransitionLevel, ModuleDef } from '../course/curriculum';
import type { PlaybackEvent } from './playback';
import type {
  BlindPlayWindow,
  BlindStepTiming,
  ChordTransitionQuestion,
  GenerateContext,
  ItemResult,
} from './types';

export interface SongChordDrillBridge {
  readonly songTitle: string;
  readonly backHash: string;
  readonly keyRoot: number;
  readonly rawChordSymbols: readonly string[];
  readonly isCustomProgression?: boolean;
}

const levelVoicingOverrides = new Map<string, ChordVoicingStyle>();
const levelHandsOverrides = new Map<string, ChordPracticeHandsMode>();
const levelKeyOverrides = new Map<string, number>();

let activeSongBridge: SongChordDrillBridge | null = null;

export function setChordDrillVoicingStyle(levelId: string, style: ChordVoicingStyle): void {
  levelVoicingOverrides.set(levelId, style);
}

export function setChordDrillHandsMode(levelId: string, mode: ChordPracticeHandsMode): void {
  levelHandsOverrides.set(levelId, mode);
}

export function setChordDrillKeyRoot(levelId: string, keyRoot: number): void {
  levelKeyOverrides.set(levelId, normalizeKeyRootMidi(keyRoot));
}

export function clearChordDrillOverrides(): void {
  levelVoicingOverrides.clear();
  levelHandsOverrides.clear();
  levelKeyOverrides.clear();
}

export function setSongChordDrillBridge(bridge: SongChordDrillBridge): void {
  activeSongBridge = {
    ...bridge,
    keyRoot: normalizeKeyRootMidi(bridge.keyRoot),
    rawChordSymbols: bridge.rawChordSymbols.filter((s) => s.trim().length > 0),
  };
  levelVoicingOverrides.delete('song-drill');
  levelHandsOverrides.delete('song-drill');
  levelKeyOverrides.delete('song-drill');
}

export function getSongChordDrillBridge(): SongChordDrillBridge | null {
  return activeSongBridge;
}

/** 归一化十二个调主音到中央八度 `60..71`（`C4..B4`）。 */
export function normalizeKeyRootMidi(midi: number): number {
  const pc = (((Math.round(midi) % 12) + 12) % 12);
  return 60 + pc;
}

const SHARP_PC_NAMES: readonly string[] = [
  'C',
  'C♯',
  'D',
  'D♯',
  'E',
  'F',
  'F♯',
  'G',
  'G♯',
  'A',
  'A♯',
  'B',
];

const FLAT_PC_NAMES: readonly string[] = [
  'C',
  'D♭',
  'D',
  'E♭',
  'E',
  'F',
  'G♭',
  'G',
  'A♭',
  'A',
  'B♭',
  'B',
];

const FLAT_KEY_PCS = new Set<number>([1, 3, 5, 8, 10]);

export function pitchClassLabel(pc: number, keyRootMidi = 60): string {
  const normPc = (((Math.round(pc) % 12) + 12) % 12);
  const tonicPc = (((Math.round(keyRootMidi) % 12) + 12) % 12);
  const table = FLAT_KEY_PCS.has(tonicPc) ? FLAT_PC_NAMES : SHARP_PC_NAMES;
  return table[normPc] ?? 'C';
}

function qualitySymbolSuffix(quality: HarmonicQualityTag): string {
  switch (quality) {
    case 'maj':
      return '';
    case 'min':
      return 'm';
    case 'dom7':
      return '7';
    case 'maj7':
      return 'maj7';
    case 'min7':
      return 'm7';
    case 'dim':
      return 'dim';
    case 'aug':
      return 'aug';
    case 'sus2':
      return 'sus2';
    case 'sus4':
      return 'sus4';
    case 'power':
      return '5';
  }
}

/** 格式化和弦节点标准记号（如 `C`、`G/B`、`Am/C`、`Dm7`、`Gsus4`）。 */
export function formatChordNodeSymbol(node: PlannedChordNode, keyRootMidi = 60): string {
  const root = pitchClassLabel(node.rootPc, keyRootMidi);
  const suffix = qualitySymbolSuffix(node.quality);
  if (node.inversion !== 'root' && node.bassPc !== node.rootPc) {
    const bass = pitchClassLabel(node.bassPc, keyRootMidi);
    return `${root}${suffix}/${bass}`;
  }
  return `${root}${suffix}`;
}

const ASCII_CHORD_ROOTS: Readonly<Record<string, number>> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const ASCII_PC_SHARP: readonly string[] = [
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

/**
 * 将原谱和弦记号（如 `'C:maj'`、`'G:maj/3'`、`'F#m7'`）整体移调 `semitones` 半音，
 * 确保用户在盲弹曲库开启移调后点击「练本句和弦」时，和弦与移调后的调号 100% 对齐。
 */
export function transposeRawChordSymbol(raw: string, semitones: number): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === 'N' || semitones === 0) {
    return trimmed;
  }
  const m = /^([A-Ga-g][#b♯♭]?)(.*)$/.exec(trimmed);
  if (m === null) return trimmed;
  const rawRoot = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).replace('♯', '#').replace('♭', 'b');
  const basePc = ASCII_CHORD_ROOTS[rawRoot];
  if (basePc === undefined) return trimmed;
  const nextPc = (((basePc + Math.round(semitones)) % 12) + 12) % 12;
  let rest = m[2] ?? '';
  // 若斜线低音是字母音名（如 G/B）而非相对度数（如 G:maj/3），一并移调斜线低音
  rest = rest.replace(/\/([A-Ga-g][#b♯♭]?)$/, (_full, bassToken: string) => {
    const normBass =
      bassToken.charAt(0).toUpperCase() + bassToken.slice(1).replace('♯', '#').replace('♭', 'b');
    const bassPc = ASCII_CHORD_ROOTS[normBass];
    if (bassPc === undefined) return _full;
    const shiftedBass = (((bassPc + Math.round(semitones)) % 12) + 12) % 12;
    return `/${ASCII_PC_SHARP[shiftedBass]!}`;
  });
  return `${ASCII_PC_SHARP[nextPc]!}${rest}`;
}

function handsFromMode(mode: ChordPracticeHandsMode): 'rh' | 'lh' | 'both' {
  if (mode === 'rh-triad') return 'rh';
  if (mode === 'lh-triad') return 'lh';
  return 'both';
}

interface ChordTimeline {
  readonly events: readonly PlaybackEvent[];
  readonly stepTimingsMs: readonly BlindStepTiming[];
  readonly demoFrames: readonly RepertoireDemoFrame[];
}

function buildChordDrillTimeline(
  plan: ChordTransitionDrillPlan,
  fromStep = 0,
  toStepExclusive = plan.steps.length,
): ChordTimeline {
  const events: PlaybackEvent[] = [];
  const stepTimingsMs: BlindStepTiming[] = [];
  const demoFrames: RepertoireDemoFrame[] = [];

  const isArp = plan.handsMode === 'arpeggio';
  const stepDurSec = isArp ? 0.34 : 1.08;
  let cursorSec = 0;

  let activeChordIdx = -1;
  let chordHeldMidis: number[] = [];

  for (let idx = fromStep; idx < toStepExclusive; idx += 1) {
    const step = plan.steps[idx];
    if (step === undefined) continue;
    const cIdx = chordIndexForDrillStep(plan, idx);
    if (cIdx !== activeChordIdx) {
      activeChordIdx = cIdx;
      chordHeldMidis = [];
    }

    const startMs = Math.round(cursorSec * 1000);
    const durMs = Math.round(stepDurSec * 1000);
    stepTimingsMs.push({ startMs, durMs });

    const sortedNotes = [...step.notes].sort((a, b) => a.midi - b.midi);
    const topMidi = sortedNotes[sortedNotes.length - 1]?.midi ?? 60;

    sortedNotes.forEach((note, voiceIdx) => {
      const rollOffset = isArp ? 0 : voiceIdx * 0.011;
      const vel =
        note.hand === 'L'
          ? 0.56
          : note.midi === topMidi
            ? 0.74
            : 0.65;
      const sustainDur = isArp ? Math.max(0.68, stepDurSec * 2.1) : stepDurSec * 0.96;
      events.push({
        midi: note.midi,
        at: cursorSec + rollOffset,
        dur: sustainDur,
        vel,
      });
    });

    demoFrames.push({
      startMs,
      durMs: Math.max(120, Math.round(durMs * 0.92)),
      notes: step.notes,
      heldMidis: isArp ? [...chordHeldMidis] : [],
    });

    if (isArp) {
      for (const n of step.notes) {
        if (!chordHeldMidis.includes(n.midi)) {
          chordHeldMidis.push(n.midi);
        }
      }
    }

    cursorSec += stepDurSec;
  }

  return { events, stepTimingsMs, demoFrames };
}

function createChordTransitionQuestion(params: {
  readonly mod: ModuleDef;
  readonly levelId: string;
  readonly levelIdx: number;
  readonly presetId?: ChordTransitionLevel['presetId'];
  readonly prompt: string;
  readonly howTo: string;
  readonly plan: ChordTransitionDrillPlan;
  readonly backBridge?: { readonly songTitle: string; readonly backHash: string };
  readonly ctx: GenerateContext;
}): ChordTransitionQuestion {
  const { mod, levelId, levelIdx, presetId, prompt, howTo, plan, backBridge, ctx } = params;
  const fullTimeline = buildChordDrillTimeline(plan, 0, plan.steps.length);
  const hands = handsFromMode(plan.handsMode);

  let activePlayWindow: BlindPlayWindow | null = null;
  let activeDemoFrames: readonly RepertoireDemoFrame[] = fullTimeline.demoFrames;

  const runPlaybackSlice = async (fromStep: number, toStepExclusive: number): Promise<void> => {
    const clampedFrom = Math.max(0, Math.min(plan.steps.length, fromStep));
    const clampedTo = Math.max(clampedFrom, Math.min(plan.steps.length, toStepExclusive));
    if (clampedTo <= clampedFrom) return;
    const slice = buildChordDrillTimeline(plan, clampedFrom, clampedTo);
    const baseStartMs = fullTimeline.stepTimingsMs[clampedFrom]?.startMs ?? 0;
    const win: BlindPlayWindow = {
      fromStep: clampedFrom,
      toStepExclusive: clampedTo,
      phraseStartOffsetMs: 0,
      baseStartMs,
      startedAtPerfMs: performance.now(),
    };
    activePlayWindow = win;
    activeDemoFrames = slice.demoFrames;
    try {
      await ctx.play(slice.events);
    } finally {
      if (activePlayWindow === win) {
        activePlayWindow = null;
      }
    }
  };

  return {
    kind: 'chordtransition',
    moduleId: mod.id,
    levelIdx,
    levelId,
    ...(presetId === undefined ? {} : { presetId }),
    prompt,
    howTo,
    plan,
    hands,
    handsMode: plan.handsMode,
    voicingStyle: plan.voicingStyle,
    keyRoot: plan.keyRoot,
    stepTimingsMs: fullTimeline.stepTimingsMs,
    phraseStartOffsetMs: 0,
    ...(backBridge === undefined ? {} : { backBridge }),
    getPlayWindow: () => activePlayWindow,
    getDemoFrames: () => activeDemoFrames,
    getDemoElapsedMs: () => {
      if (activePlayWindow === null) return null;
      return Math.max(0, performance.now() - activePlayWindow.startedAtPerfMs);
    },
    play: () => runPlaybackSlice(0, plan.steps.length),
    playFullProgression: (fromStep = 0) => runPlaybackSlice(fromStep, plan.steps.length),
    playCurrentChord: (chordIndex: number) => {
      const node = plan.chords[chordIndex];
      if (node === undefined) return Promise.resolve();
      return runPlaybackSlice(node.startStep, node.endStep);
    },
    playAnchorOnly: () => {
      const events: PlaybackEvent[] = plan.anchors
        .filter((a) => hands === 'both' || (hands === 'rh' ? a.hand === 'R' : a.hand === 'L'))
        .map((a, idx) => ({
          midi: a.rootMidi,
          at: idx * 0.14,
          dur: 0.85,
          vel: 0.68,
        }));
      return ctx.play(events);
    },
    playStepAudio: (stepIndex: number) => {
      const step = plan.steps[stepIndex];
      if (step === undefined) return Promise.resolve();
      const events: PlaybackEvent[] = [...step.notes]
        .sort((a, b) => a.midi - b.midi)
        .map((n, idx) => ({
          midi: n.midi,
          at: idx * 0.012,
          dur: 0.95,
          vel: n.hand === 'L' ? 0.58 : 0.7,
        }));
      return ctx.play(events);
    },
    grade: (stream: BlindStreamState, elapsedMs?: number) => {
      const summary = summarizeBlindStream(stream, elapsedMs);
      const correct = summary.firstTryAccuracyPct >= 75;
      const itemKey = `chordtransition:${presetId ?? levelId}:${plan.voicingStyle}`;
      const itemResults: ItemResult[] = [{ key: itemKey, correct }];
      return {
        result: {
          correct,
          itemResults,
          confusion: null,
        },
        summary,
      };
    },
  };
}

export function generateChordTransition(
  mod: ModuleDef,
  level: ChordTransitionLevel,
  levelIdx: number,
  ctx: GenerateContext,
): ChordTransitionQuestion {
  const voicingStyle =
    levelVoicingOverrides.get(level.id) ?? level.defaultVoicingStyle ?? 'smooth';
  const handsMode =
    levelHandsOverrides.get(level.id) ?? level.defaultHandsMode ?? 'both-pop';
  const keyRoot =
    levelKeyOverrides.get(level.id) ?? normalizeKeyRootMidi(level.defaultKeyRoot ?? 60);

  const plan = planChordTransitionDrill({
    presetId: level.presetId,
    voicingStyle,
    handsMode,
    keyRoot,
  });

  return createChordTransitionQuestion({
    mod,
    levelId: level.id,
    levelIdx,
    presetId: level.presetId,
    prompt: ctx.t(level.promptKey ?? mod.promptKey ?? 'module.chordtransitions.prompt'),
    howTo: ctx.t(level.howToKey ?? mod.howToKey ?? 'module.chordtransitions.howTo'),
    plan,
    ctx,
  });
}

export function generateSongBridgeChordTransition(
  mod: ModuleDef,
  bridge: SongChordDrillBridge,
  ctx: GenerateContext,
): ChordTransitionQuestion {
  const levelId = 'song-drill';
  const voicingStyle = levelVoicingOverrides.get(levelId) ?? 'smooth';
  const handsMode = levelHandsOverrides.get(levelId) ?? 'both-pop';
  const baseKeyRoot = normalizeKeyRootMidi(bridge.keyRoot);
  const keyRoot = levelKeyOverrides.get(levelId) ?? baseKeyRoot;
  const transposeDelta = (((keyRoot - baseKeyRoot) % 12) + 12) % 12;
  const effectiveChordSymbols =
    transposeDelta === 0
      ? bridge.rawChordSymbols
      : bridge.rawChordSymbols.map((sym) => transposeRawChordSymbol(sym, transposeDelta));

  const plan = planChordTransitionDrill({
    rawChordSymbols: effectiveChordSymbols,
    voicingStyle,
    handsMode,
    keyRoot,
  });

  const prompt = bridge.isCustomProgression
    ? ctx.t('chordtransition.customPrompt')
    : ctx.t('chordtransition.songBridgePrompt', { title: bridge.songTitle });

  return createChordTransitionQuestion({
    mod,
    levelId,
    levelIdx: -1,
    prompt,
    howTo: ctx.t(mod.howToKey ?? 'module.chordtransitions.howTo'),
    plan,
    ...(bridge.isCustomProgression
      ? {}
      : {
          backBridge: {
            songTitle: bridge.songTitle,
            backHash: bridge.backHash,
          },
        }),
    ctx,
  });
}
