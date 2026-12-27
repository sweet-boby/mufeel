/**
 * 盲听盲弹实时「和弦级数 + 左右手按键动作教练」纯领域分析服务（零浏览器 API，零硬编码界面文案）。
 *
 * 为答题引导档（L1 / L1+）与示范回放提供人类可直觉理解的结构化弹奏语义：
 *   1. 当前和弦在当前调性下的功能级数（`1..7` 级、罗马数字 `I..vii°`、和弦性质、是否转位、主/下属/属功能）
 *      与本句级数进行轨迹（`phraseProgression` + `activeProgressionIndex`），对 12 调移调保持严格不变量；
 *   2. 左右手各自的触键动作拆解：哪几根手指同时按、手型跨度（单音 / 三度 / 五度 / 六度 / 八度 / 三和弦等 + 跨几颗白键）、
 *      哪根手指需前伸按黑键，以及相对上一拍的手部动作（原把位顺指级进、把位内跳进、大拇指穿指、跨指、扩指、整体移把位、保持余音不重按）。
 */

import { CHORDS } from '../content/chords';
import { isBlackMidi, type BlindStep, type Finger, type FingerNoteTarget, type Hand } from './fingering';

export type HarmonicQualityTag =
  | 'maj'
  | 'min'
  | 'dom7'
  | 'maj7'
  | 'min7'
  | 'dim'
  | 'aug'
  | 'sus2'
  | 'sus4'
  | 'power';

export type HarmonicFunctionTag =
  | 'tonic'
  | 'supertonic'
  | 'mediant'
  | 'subdominant'
  | 'dominant'
  | 'submediant'
  | 'leading';

export interface StepChordDegreeInfo {
  /** 1..7 relative to effectiveKeyRoot (major/relative scale degree). */
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** '' for diatonic major-scale root, 'b' or '#' for chromatic root (e.g. b7, #4). */
  readonly accidental: '' | 'b' | '#';
  /** Standard Roman numeral e.g. 'I', 'ii', 'iii', 'IV', 'V', 'V7', 'vi', 'vii°', '♭VII'. */
  readonly numeral: string;
  readonly quality: HarmonicQualityTag;
  readonly isInversion: boolean;
  readonly functionTag: HarmonicFunctionTag;
}

export type HandChordShapeTag =
  | 'none'
  | 'single'
  | 'second'
  | 'third'
  | 'fourth'
  | 'fifth'
  | 'sixth'
  | 'seventh'
  | 'octave'
  | 'triad'
  | 'four-plus-chord';

export type HandMotionTag =
  | 'hold-or-rest'
  | 'opening'
  | 'repeat-same-finger'
  | 'repeat-swap-finger'
  | 'step-in-hand'
  | 'skip-in-hand'
  | 'thumb-under'
  | 'finger-over'
  | 'stretch'
  | 'hand-shift'
  | 'chord-same-shape'
  | 'chord-press';

export interface HandStepActionInfo {
  readonly hand: Hand;
  readonly active: boolean;
  /** Fingers pressing on this step, ordered in natural reading order (LH: 5->1 low-to-high; RH: 1->5 low-to-high). */
  readonly fingers: readonly Finger[];
  readonly blackFingers: readonly Finger[];
  readonly whiteFingers: readonly Finger[];
  readonly shape: HandChordShapeTag;
  /** Inclusive white-key count spanned by this hand's chord (e.g. C3..G3 = 5, A3..F4 = 6, C3..C4 = 8). */
  readonly whiteKeySpan: number;
  readonly motion: HandMotionTag;
  readonly direction: 'up' | 'down' | 'same' | null;
  /** Signed white-key delta from this hand's previous primary note (e.g. +1 = next key right, -2 = 2 keys left). */
  readonly whiteKeyDelta: number;
}

export interface BlindStepCoaching {
  readonly chord: StepChordDegreeInfo;
  /** Deduplicated sequence of chord degrees across the visible phrase, plus active index. */
  readonly phraseProgression: readonly StepChordDegreeInfo[];
  readonly activeProgressionIndex: number;
  readonly leftHand: HandStepActionInfo;
  readonly rightHand: HandStepActionInfo;
}

export interface BlindStepCoachInput {
  readonly steps: readonly BlindStep[];
  readonly stepIndex: number;
  /** 当前生效的主调根音 MIDI（含移调后的 `effectiveKeyRoot`）。 */
  readonly effectiveKeyRoot: number;
  /** 可选未移调原始调根音（若未传 `transposeSemitones`，将自动按 `effectiveKeyRoot - rawKeyRoot` 换算原谱和弦移调量）。 */
  readonly rawKeyRoot?: number | undefined;
  /** 可选整曲移调半音数（用于将原谱未移调的 `stepChords` / `annotatedChord` 同步移调后再对齐 `effectiveKeyRoot`）。 */
  readonly transposeSemitones?: number | undefined;
  /** 可选原曲调号标记（如 `'C:maj'` / `'A:min'`；小调曲自动对齐到关系大调首调 `1..6` 级以便流行简谱读谱）。 */
  readonly keySignature?: string | undefined;
  /** 与 `steps` 等长的逐拍原谱和弦标注（如 `repSession.stepChords`）。 */
  readonly stepChords?: readonly (string | null | undefined)[] | undefined;
  /** 可选当前拍单条和弦标注覆盖。 */
  readonly annotatedChord?: string | null | undefined;
  /** 可选当前可见乐句在 `steps` 中的半开区间 `[phraseStartStep, phraseEndStep)`。 */
  readonly phraseStartStep?: number | undefined;
  readonly phraseEndStep?: number | undefined;
}

const ROOT_PC_MAP: Readonly<Record<string, number>> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  F: 5,
  'E#': 5,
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

const CHROMA_WHITE_INDEX: readonly number[] = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];

interface ParsedRawChord {
  readonly rootPc: number;
  readonly quality: HarmonicQualityTag;
  readonly isInversion: boolean;
}

function normalizeChordQuality(rawQual: string): HarmonicQualityTag {
  const q = rawQual.trim();
  if (q.length === 0 || q === 'maj' || q === 'M' || q === 'maj6' || q === '6' || q === 'add9' || q === 'maj9') {
    return 'maj';
  }
  const baseNoParen = (q.split('(')[0] ?? q).trim();
  if (
    q === 'hdim7' ||
    q === 'm7b5' ||
    q === 'min7b5' ||
    q === 'min7(b5)' ||
    baseNoParen === 'dim' ||
    baseNoParen === 'dim7' ||
    baseNoParen === 'o' ||
    baseNoParen === '°'
  ) {
    return 'dim';
  }
  if (baseNoParen === 'aug' || baseNoParen === '+' || baseNoParen === 'aug7') {
    return 'aug';
  }
  if (baseNoParen === 'sus2') {
    return 'sus2';
  }
  if (baseNoParen === 'sus4' || baseNoParen === 'sus' || baseNoParen === '7sus4') {
    return 'sus4';
  }
  if (baseNoParen === 'maj7' || baseNoParen === 'M7') {
    return 'maj7';
  }
  if (
    baseNoParen === 'min7' ||
    baseNoParen === 'm7' ||
    baseNoParen === 'minmaj7' ||
    baseNoParen === 'mM7' ||
    baseNoParen === 'min9' ||
    baseNoParen === 'm9'
  ) {
    return 'min7';
  }
  if (baseNoParen === '7' || baseNoParen === 'dom7' || baseNoParen === '9' || baseNoParen === '13') {
    return 'dom7';
  }
  if (baseNoParen === 'min' || baseNoParen === 'm' || baseNoParen === 'min6' || baseNoParen === 'm6') {
    return 'min';
  }
  if (baseNoParen === '5' || baseNoParen === 'power') {
    return 'power';
  }
  if (baseNoParen.startsWith('min') || (baseNoParen.startsWith('m') && !baseNoParen.startsWith('maj'))) {
    return baseNoParen.includes('7') ? 'min7' : 'min';
  }
  if (baseNoParen.startsWith('maj7')) {
    return 'maj7';
  }
  return 'maj';
}

export function parseChordSymbolToRaw(raw: string | null | undefined): ParsedRawChord | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') return null;

  const match = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(trimmed);
  if (match === null) return null;

  const letter = (match[1] ?? 'C').toUpperCase();
  const accChar = match[2] ?? '';
  const acc = accChar === '♯' ? '#' : accChar === '♭' ? 'B' : accChar.toUpperCase();
  const rootPc = ROOT_PC_MAP[`${letter}${acc}`];
  if (rootPc === undefined) return null;

  let rest = (match[3] ?? '').trim();
  if (rest.startsWith(':')) {
    rest = rest.slice(1).trim();
  }

  const slashIdx = rest.indexOf('/');
  const qualRaw = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const bassRaw = slashIdx >= 0 ? rest.slice(slashIdx + 1).trim() : '';
  const isInversion = bassRaw.length > 0 && bassRaw !== '1';
  const quality = normalizeChordQuality(qualRaw);

  return { rootPc, quality, isInversion };
}

interface ScaleDegreeMapping {
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly accidental: '' | 'b' | '#';
  readonly upperRoman: string;
  readonly lowerRoman: string;
  readonly functionTag: HarmonicFunctionTag;
}

function mapSemitoneToScaleDegree(
  relSemi: number,
  quality: HarmonicQualityTag,
): ScaleDegreeMapping {
  const semi = ((relSemi % 12) + 12) % 12;
  switch (semi) {
    case 0:
      return { degree: 1, accidental: '', upperRoman: 'I', lowerRoman: 'i', functionTag: 'tonic' };
    case 1:
      if (quality === 'dim' || quality === 'min' || quality === 'min7') {
        return {
          degree: 1,
          accidental: '#',
          upperRoman: '♯I',
          lowerRoman: '♯i',
          functionTag: 'supertonic',
        };
      }
      return {
        degree: 2,
        accidental: 'b',
        upperRoman: '♭II',
        lowerRoman: '♭ii',
        functionTag: 'supertonic',
      };
    case 2:
      return {
        degree: 2,
        accidental: '',
        upperRoman: 'II',
        lowerRoman: 'ii',
        functionTag: 'supertonic',
      };
    case 3:
      return {
        degree: 3,
        accidental: 'b',
        upperRoman: '♭III',
        lowerRoman: '♭iii',
        functionTag: 'mediant',
      };
    case 4:
      return { degree: 3, accidental: '', upperRoman: 'III', lowerRoman: 'iii', functionTag: 'mediant' };
    case 5:
      return {
        degree: 4,
        accidental: '',
        upperRoman: 'IV',
        lowerRoman: 'iv',
        functionTag: 'subdominant',
      };
    case 6:
      return {
        degree: 4,
        accidental: '#',
        upperRoman: '♯IV',
        lowerRoman: '♯iv',
        functionTag: 'subdominant',
      };
    case 7:
      return { degree: 5, accidental: '', upperRoman: 'V', lowerRoman: 'v', functionTag: 'dominant' };
    case 8:
      if (quality === 'dim') {
        return {
          degree: 5,
          accidental: '#',
          upperRoman: '♯V',
          lowerRoman: '♯v',
          functionTag: 'dominant',
        };
      }
      return {
        degree: 6,
        accidental: 'b',
        upperRoman: '♭VI',
        lowerRoman: '♭vi',
        functionTag: 'submediant',
      };
    case 9:
      return {
        degree: 6,
        accidental: '',
        upperRoman: 'VI',
        lowerRoman: 'vi',
        functionTag: 'submediant',
      };
    case 10:
      return {
        degree: 7,
        accidental: 'b',
        upperRoman: '♭VII',
        lowerRoman: '♭vii',
        functionTag: 'leading',
      };
    case 11:
    default:
      return { degree: 7, accidental: '', upperRoman: 'VII', lowerRoman: 'vii', functionTag: 'leading' };
  }
}

function buildStepChordDegreeInfo(
  relSemi: number,
  quality: HarmonicQualityTag,
  isInversion: boolean,
): StepChordDegreeInfo {
  const mapped = mapSemitoneToScaleDegree(relSemi, quality);
  const isLower = quality === 'min' || quality === 'min7' || quality === 'dim';
  const base = isLower ? mapped.lowerRoman : mapped.upperRoman;
  const suffix =
    quality === 'dom7'
      ? '7'
      : quality === 'dim'
        ? '°'
        : quality === 'aug'
          ? '+'
          : '';

  return {
    degree: mapped.degree,
    accidental: mapped.accidental,
    numeral: `${base}${suffix}`,
    quality,
    isInversion,
    functionTag: mapped.functionTag,
  };
}

interface FallbackChordCandidate {
  readonly rootOffset: number;
  readonly quality: HarmonicQualityTag;
  readonly chordId: string;
}

const FALLBACK_CHORD_CANDIDATES: readonly FallbackChordCandidate[] = [
  { rootOffset: 0, quality: 'maj', chordId: 'maj' },
  { rootOffset: 2, quality: 'min', chordId: 'min' },
  { rootOffset: 4, quality: 'min', chordId: 'min' },
  { rootOffset: 5, quality: 'maj', chordId: 'maj' },
  { rootOffset: 7, quality: 'maj', chordId: 'maj' },
  { rootOffset: 7, quality: 'dom7', chordId: 'dom7' },
  { rootOffset: 9, quality: 'min', chordId: 'min' },
  { rootOffset: 11, quality: 'dim', chordId: 'dim' },
];

function inferChordFromStepsWindow(
  steps: readonly BlindStep[],
  focusIdx: number,
  winStart: number,
  winEnd: number,
  majorTonicPc: number,
): StepChordDegreeInfo {
  const pcWeights = new Map<number, number>();
  let lowestBassMidi = Infinity;

  const lo = Math.max(winStart, focusIdx - 1);
  const hi = Math.min(winEnd, focusIdx + 2);

  for (let i = lo; i < hi; i += 1) {
    const st = steps[i];
    if (st === undefined) continue;
    const focusMul = i === focusIdx ? 2.2 : 0.9;
    const durWeight = Math.max(0.5, Math.min(3, st.durBeats ?? 1)) * focusMul;

    for (const n of st.notes) {
      const pc = (((n.midi - majorTonicPc) % 12) + 12) % 12;
      const handMul = n.hand === 'L' ? 1.85 : 1.0;
      pcWeights.set(pc, (pcWeights.get(pc) ?? 0) + durWeight * handMul);
      const isBassNote = n.hand !== undefined ? n.hand === 'L' : n.midi < 60;
      if (i === focusIdx && isBassNote && n.midi < lowestBassMidi) {
        lowestBassMidi = n.midi;
      }
    }

    if (st.accompany !== undefined) {
      for (const acc of st.accompany) {
        const weight = acc.offsetBeats <= 0.35 ? 1.35 * focusMul : 0.65 * focusMul;
        const pc = (((acc.target.midi - majorTonicPc) % 12) + 12) % 12;
        pcWeights.set(pc, (pcWeights.get(pc) ?? 0) + weight);
        const isAccBass = acc.target.hand !== undefined ? acc.target.hand === 'L' : acc.target.midi < 60;
        if (i === focusIdx && isAccBass && acc.offsetBeats <= 0.35 && acc.target.midi < lowestBassMidi) {
          lowestBassMidi = acc.target.midi;
        }
      }
    }
  }

  if (pcWeights.size === 0) {
    return buildStepChordDegreeInfo(0, 'maj', false);
  }

  const lowestRelPc = Number.isFinite(lowestBassMidi)
    ? (((lowestBassMidi - majorTonicPc) % 12) + 12) % 12
    : -1;

  let best = FALLBACK_CHORD_CANDIDATES[0]!;
  let bestScore = -Infinity;

  for (const cand of FALLBACK_CHORD_CANDIDATES) {
    const semis = CHORDS[cand.chordId]?.semitones ?? [0, 4, 7];
    const chordPcs = semis.map((s) => (cand.rootOffset + s) % 12);
    let score = 0;

    for (const [pc, w] of pcWeights) {
      if (chordPcs.includes(pc)) {
        score += pc === cand.rootOffset ? w * 1.45 : w;
      } else {
        score -= w * 0.28;
      }
    }
    if (lowestRelPc === cand.rootOffset) {
      score += 1.5;
    } else if (lowestRelPc >= 0 && chordPcs.includes(lowestRelPc)) {
      score += 0.55;
    }
    // 只有确实出现第 4 级导音（F）时才让 V7 胜过纯净三和弦 V
    if (cand.quality === 'dom7') {
      const seventhPc = (cand.rootOffset + 10) % 12;
      score += (pcWeights.get(seventhPc) ?? 0) > 0.5 ? 0.35 : -0.9;
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  const bestSemis = CHORDS[best.chordId]?.semitones ?? [0, 4, 7];
  const bestPcs = bestSemis.map((s) => (best.rootOffset + s) % 12);
  const isInversion =
    lowestRelPc >= 0 && lowestRelPc !== best.rootOffset && bestPcs.includes(lowestRelPc);

  return buildStepChordDegreeInfo(best.rootOffset, best.quality, isInversion);
}

function resolveMajorReferencePc(effectiveKeyRoot: number, keySignature?: string): number {
  let base = effectiveKeyRoot;
  if (keySignature !== undefined) {
    const trimmed = keySignature.trim();
    const isMinor =
      /:min\b/i.test(trimmed) ||
      (/^[A-Ga-g][#b♯♭]?m$/i.test(trimmed) && !/:maj\b/i.test(trimmed));
    if (isMinor) {
      base += 3;
    }
  }
  return ((base % 12) + 12) % 12;
}

function whiteKeyOrdinal(midi: number): number {
  const oct = Math.floor(midi / 12);
  const chroma = ((midi % 12) + 12) % 12;
  return oct * 7 + (CHROMA_WHITE_INDEX[chroma] ?? 0);
}

function signedWhiteKeyStepDelta(fromMidi: number, toMidi: number): number {
  if (fromMidi === toMidi) return 0;
  const lo = Math.min(fromMidi, toMidi);
  const hi = Math.max(fromMidi, toMidi);
  let whites = 0;
  for (let m = lo + 1; m <= hi; m += 1) {
    if (!isBlackMidi(m)) {
      whites += 1;
    }
  }
  if (whites === 0 && isBlackMidi(toMidi) !== isBlackMidi(fromMidi)) {
    // 相邻白→黑或黑→白半音（如 C4->C#4 或 F4->F#4）记 0 白键跨度，方向由 direction 给出
    return 0;
  }
  return toMidi > fromMidi ? whites : -whites;
}

function computeInclusiveWhiteKeySpan(loMidi: number, hiMidi: number): number {
  const semi = Math.max(0, hiMidi - loMidi);
  if (semi === 0) return 1;
  if (!isBlackMidi(loMidi) && !isBlackMidi(hiMidi)) {
    return Math.max(2, whiteKeyOrdinal(hiMidi) - whiteKeyOrdinal(loMidi) + 1);
  }
  if (semi <= 2) return 2;
  if (semi <= 4) return 3;
  if (semi <= 6) return 4;
  if (semi === 7) return 5;
  if (semi <= 9) return 6;
  if (semi <= 11) return 7;
  if (semi === 12) return 8;
  return 8 + Math.round(((semi - 12) * 7) / 12);
}

function classifyHandChordShape(
  sortedNotes: readonly FingerNoteTarget[],
  whiteKeySpan: number,
): HandChordShapeTag {
  const count = sortedNotes.length;
  if (count === 0) return 'none';
  if (count === 1) return 'single';
  if (count === 3) return 'triad';
  if (count >= 4) return 'four-plus-chord';

  // count === 2 双音按音程跨度精准命名
  switch (whiteKeySpan) {
    case 1:
    case 2:
      return 'second';
    case 3:
      return 'third';
    case 4:
      return 'fourth';
    case 5:
      return 'fifth';
    case 6:
      return 'sixth';
    case 7:
      return 'seventh';
    default:
      return 'octave';
  }
}

const SINGLE_PAIR_COMF_MAX: Readonly<Record<string, number>> = {
  '1-2': 5,
  '1-3': 7,
  '1-4': 8,
  '1-5': 7,
  '2-3': 3,
  '2-4': 5,
  '2-5': 7,
  '3-4': 2,
  '3-5': 5,
  '4-5': 3,
};

const SINGLE_PAIR_PRAC_MAX: Readonly<Record<string, number>> = {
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

function classifySingleNoteMotion(
  hand: Hand,
  prev: FingerNoteTarget,
  curr: FingerNoteTarget,
): HandMotionTag {
  const ds = curr.midi - prev.midi;
  if (ds === 0) {
    return curr.finger === prev.finger ? 'repeat-same-finger' : 'repeat-swap-finger';
  }

  // 键盘从左到右的解剖手指顺序：右手 1<2<3<4<5，左手 5<4<3<2<1
  const kbdFingerDelta =
    hand === 'R' ? curr.finger - prev.finger : prev.finger - curr.finger;
  const sameDir = (ds > 0 && kbdFingerDelta > 0) || (ds < 0 && kbdFingerDelta < 0);

  if (!sameDir) {
    if (curr.finger === 1 && prev.finger >= 2 && prev.finger <= 4 && Math.abs(ds) <= 6) {
      return 'thumb-under';
    }
    if (prev.finger === 1 && curr.finger >= 2 && curr.finger <= 4 && Math.abs(ds) <= 6) {
      return 'finger-over';
    }
    return 'hand-shift';
  }

  const loF = Math.min(prev.finger, curr.finger);
  const hiF = Math.max(prev.finger, curr.finger);
  const pairKey = `${loF}-${hiF}`;
  const absDs = Math.abs(ds);
  const maxPrac = SINGLE_PAIR_PRAC_MAX[pairKey] ?? 7;
  const maxComf = SINGLE_PAIR_COMF_MAX[pairKey] ?? 5;

  if (absDs > maxPrac) {
    return 'hand-shift';
  }
  if (curr.gesture === 'stretch' || absDs > maxComf) {
    return 'stretch';
  }
  if (absDs <= 2 && Math.abs(curr.finger - prev.finger) === 1) {
    return 'step-in-hand';
  }
  return 'skip-in-hand';
}

function buildHandStepAction(
  hand: Hand,
  steps: readonly BlindStep[],
  stepIndex: number,
  phraseStart: number,
): HandStepActionInfo {
  const currStep = steps[stepIndex];
  const handNotes =
    currStep === undefined
      ? []
      : [...currStep.notes.filter((n) => n.hand === hand)].sort((a, b) => a.midi - b.midi);

  if (handNotes.length === 0) {
    return {
      hand,
      active: false,
      fingers: [],
      blackFingers: [],
      whiteFingers: [],
      shape: 'none',
      whiteKeySpan: 0,
      motion: 'hold-or-rest',
      direction: null,
      whiteKeyDelta: 0,
    };
  }

  const fingers = handNotes.map((n) => n.finger);
  const blackFingers = handNotes.filter((n) => isBlackMidi(n.midi)).map((n) => n.finger);
  const whiteFingers = handNotes.filter((n) => !isBlackMidi(n.midi)).map((n) => n.finger);
  const loMidi = handNotes[0]!.midi;
  const hiMidi = handNotes[handNotes.length - 1]!.midi;
  const whiteKeySpan = computeInclusiveWhiteKeySpan(loMidi, hiMidi);
  const shape = classifyHandChordShape(handNotes, whiteKeySpan);

  let prevHandNotes: FingerNoteTarget[] | null = null;
  for (let i = stepIndex - 1; i >= phraseStart; i -= 1) {
    const st = steps[i];
    if (st === undefined) continue;
    const found = st.notes.filter((n) => n.hand === hand);
    if (found.length > 0) {
      prevHandNotes = [...found].sort((a, b) => a.midi - b.midi);
      break;
    }
  }

  if (prevHandNotes === null) {
    return {
      hand,
      active: true,
      fingers,
      blackFingers,
      whiteFingers,
      shape,
      whiteKeySpan,
      motion: 'opening',
      direction: null,
      whiteKeyDelta: 0,
    };
  }

  const prevLead =
    hand === 'R' ? prevHandNotes[prevHandNotes.length - 1]! : prevHandNotes[0]!;
  const currLead = hand === 'R' ? handNotes[handNotes.length - 1]! : handNotes[0]!;
  const semiDelta = currLead.midi - prevLead.midi;
  const direction: 'up' | 'down' | 'same' =
    semiDelta > 0 ? 'up' : semiDelta < 0 ? 'down' : 'same';
  const whiteKeyDelta = signedWhiteKeyStepDelta(prevLead.midi, currLead.midi);

  if (handNotes.length >= 2) {
    const sameShape =
      prevHandNotes.length === handNotes.length &&
      prevHandNotes.every((n, idx) => n.finger === handNotes[idx]!.finger);
    return {
      hand,
      active: true,
      fingers,
      blackFingers,
      whiteFingers,
      shape,
      whiteKeySpan,
      motion: sameShape ? 'chord-same-shape' : 'chord-press',
      direction,
      whiteKeyDelta,
    };
  }

  const motion = classifySingleNoteMotion(hand, prevLead, currLead);
  return {
    hand,
    active: true,
    fingers,
    blackFingers,
    whiteFingers,
    shape,
    whiteKeySpan,
    motion,
    direction,
    whiteKeyDelta,
  };
}

function sameHarmonicSlot(a: StepChordDegreeInfo, b: StepChordDegreeInfo): boolean {
  return (
    a.degree === b.degree &&
    a.accidental === b.accidental &&
    a.numeral === b.numeral &&
    a.quality === b.quality
  );
}

/**
 * 为盲弹当前游标步（或示范回放帧）生成实时「和弦级数 + 左右手怎么按」结构化教练信息。
 */
export function describeBlindStepCoaching(options: BlindStepCoachInput): BlindStepCoaching {
  const { steps, effectiveKeyRoot } = options;
  if (steps.length === 0) {
    const fallbackChord = buildStepChordDegreeInfo(0, 'maj', false);
    const idleL: HandStepActionInfo = {
      hand: 'L',
      active: false,
      fingers: [],
      blackFingers: [],
      whiteFingers: [],
      shape: 'none',
      whiteKeySpan: 0,
      motion: 'hold-or-rest',
      direction: null,
      whiteKeyDelta: 0,
    };
    return {
      chord: fallbackChord,
      phraseProgression: [fallbackChord],
      activeProgressionIndex: 0,
      leftHand: idleL,
      rightHand: { ...idleL, hand: 'R' },
    };
  }

  const safeIdx = Math.max(0, Math.min(steps.length - 1, Math.trunc(options.stepIndex)));
  const pStart = Math.max(
    0,
    Math.min(safeIdx, Math.trunc(options.phraseStartStep ?? 0)),
  );
  const pEnd = Math.max(
    safeIdx + 1,
    Math.min(steps.length, Math.trunc(options.phraseEndStep ?? steps.length)),
  );

  const transposeShift =
    options.transposeSemitones !== undefined
      ? Math.trunc(options.transposeSemitones)
      : options.rawKeyRoot !== undefined
        ? Math.trunc(effectiveKeyRoot - options.rawKeyRoot)
        : 0;

  const majorTonicPc = resolveMajorReferencePc(effectiveKeyRoot, options.keySignature);

  const resolveStepChord = (idx: number): StepChordDegreeInfo => {
    const rawLabel =
      idx === safeIdx && options.annotatedChord !== undefined
        ? options.annotatedChord
        : options.stepChords?.[idx];
    const parsed = parseChordSymbolToRaw(rawLabel);
    if (parsed !== null) {
      const transposedRootPc = (((parsed.rootPc + transposeShift) % 12) + 12) % 12;
      const relSemi = (transposedRootPc - majorTonicPc + 12) % 12;
      return buildStepChordDegreeInfo(relSemi, parsed.quality, parsed.isInversion);
    }
    return inferChordFromStepsWindow(steps, idx, pStart, pEnd, majorTonicPc);
  };

  const phraseProgression: StepChordDegreeInfo[] = [];
  let activeProgressionIndex = 0;

  for (let k = pStart; k < pEnd; k += 1) {
    const info = resolveStepChord(k);
    const prev = phraseProgression[phraseProgression.length - 1];
    if (prev === undefined || !sameHarmonicSlot(prev, info)) {
      phraseProgression.push(info);
    }
    if (k === safeIdx) {
      activeProgressionIndex = Math.max(0, phraseProgression.length - 1);
    }
  }

  const chord = resolveStepChord(safeIdx);
  const leftHand = buildHandStepAction('L', steps, safeIdx, pStart);
  const rightHand = buildHandStepAction('R', steps, safeIdx, pStart);

  return {
    chord,
    phraseProgression,
    activeProgressionIndex,
    leftHand,
    rightHand,
  };
}
