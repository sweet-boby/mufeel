/**
 * 和弦指法与平滑连接专项训练引擎（`chord-transitions.ts` —— 纯领域逻辑，零浏览器 API，零界面硬编码文案）。
 *
 * 解决初学者在曲目伴奏中「不认识和弦构成、不清楚转位该换哪根手指、和弦切换大跳找不准键」三大痛点：
 *   1. 内置 10 套循序渐进的教学处方（自然六大原位三和弦、三大转位指法口诀循环、1↔4 / 1↔5 共同音锚点切换、
 *      1-5-6m-4 / 卡农 / 4-5-3m-6m-2m-5-1 华语黄金进行、黑键常用调、七和弦与 sus4 挂留解决），并支持从任意曲目小节和弦一键导入；
 *   2. 严格编码经典钢琴和弦指法教学法则：
 *      - 原位三和弦：右手 `1-3-5`、左手 `5-3-1`（`standard-triad`）；
 *      - 第一转位三和弦（上方四度宽）：右手换用 **`1-2-5`**（`rh-first-inv-use-2`），左手 `5-3-1`；
 *      - 第二转位三和弦（下方四度宽）：右手 `1-3-5`，左手换用 **`5-2-1`**（`lh-second-inv-use-2`）；
 *      - 四音七和弦：按音程分布与解剖学 `PAIR_SPAN` 精选 `1-2-3-5` / `1-2-4-5`（右手）与 `5-3-2-1` / `5-4-2-1`（左手）；
 *   3. 就近转位声部连接求解器（`smooth` vs `root-only`）：自动寻找保留共同音（`isCommonTone` / `commonToneMidis`）且手指总移动半音数最小的转位把位，
 *      并同步对比纯原位大跳距离（`rootOnlyVoiceDistance` vs `totalVoiceDistance`）。
 */

import {
  buildHandAnchor,
  isBlackMidi,
  type BlindStep,
  type Finger,
  type FingerGesture,
  type FingerNoteTarget,
  type Hand,
  type HandAnchor,
} from './fingering';
import { solveAnatomicalChordFingering } from './open-repertoire';
import {
  parseChordSymbolToRaw,
  type HarmonicFunctionTag,
  type HarmonicQualityTag,
} from './step-coach';

export type ChordVoicingStyle = 'smooth' | 'root-only';
export type ChordPracticeHandsMode = 'rh-triad' | 'lh-triad' | 'both-pop' | 'arpeggio';
export type ChordInversionTag = 'root' | 'first' | 'second' | 'third';

export type ChordTransitionPresetId =
  | 'triads-root'
  | 'inversions-cycle'
  | 'tonic-subdominant'
  | 'tonic-dominant'
  | 'neighbor-switches'
  | 'pop-1564'
  | 'canon-loop'
  | 'mandopop-4536251'
  | 'black-key-tonalities'
  | 'sevenths-and-sus';

export interface FingerChordAssignment {
  readonly hand: Hand;
  readonly finger: Finger;
  readonly midi: number;
  readonly isBlack: boolean;
  readonly chordToneRole: 'root' | 'third' | 'fifth' | 'seventh' | 'sus';
  readonly isCommonTone: boolean;
  readonly semitoneDeltaFromPrev: number | null;
  readonly whiteKeyDeltaFromPrev: number | null;
}

export interface FingeringRuleTag {
  readonly hand: Hand;
  readonly inversion: ChordInversionTag;
  readonly pattern: string;
  readonly reasonTag:
    | 'standard-triad'
    | 'rh-first-inv-use-2'
    | 'lh-second-inv-use-2'
    | 'seventh-four-finger'
    | 'bass-fifth-octave'
    | 'bass-root'
    | 'black-key-ergonomic';
}

export interface PlannedChordNode {
  readonly chordIndex: number;
  readonly rootPc: number;
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly accidental: '' | 'b' | '#';
  readonly numeral: string;
  readonly quality: HarmonicQualityTag;
  readonly functionTag: HarmonicFunctionTag;
  readonly inversion: ChordInversionTag;
  readonly bassPc: number;
  readonly shapeMidis: readonly number[];
  readonly lhAssignments: readonly FingerChordAssignment[];
  readonly rhAssignments: readonly FingerChordAssignment[];
  readonly fingeringRules: readonly FingeringRuleTag[];
  readonly commonToneMidis: readonly number[];
  readonly voiceLeadingDistance: number;
  readonly startStep: number;
  readonly endStep: number;
}

export interface ChordTransitionDrillOptions {
  readonly presetId?: ChordTransitionPresetId | undefined;
  readonly rawChordSymbols?: readonly string[] | undefined;
  readonly keyRoot?: number | undefined;
  readonly voicingStyle?: ChordVoicingStyle | undefined;
  readonly handsMode?: ChordPracticeHandsMode | undefined;
  readonly loops?: number | undefined;
}

export interface ChordTransitionDrillPlan {
  readonly keyRoot: number;
  readonly voicingStyle: ChordVoicingStyle;
  readonly handsMode: ChordPracticeHandsMode;
  readonly chords: readonly PlannedChordNode[];
  readonly steps: readonly BlindStep[];
  readonly anchors: readonly HandAnchor[];
  readonly keyRange: readonly [number, number];
  readonly totalVoiceDistance: number;
  readonly rootOnlyVoiceDistance: number;
}

const MIN_PIANO_MIDI = 21;
const MAX_PIANO_MIDI = 108;

const STRICT_PAIR_MAX: Readonly<Record<string, number>> = {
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

function isComboAnatomicallyValid(
  pitches: readonly number[],
  fingers: readonly Finger[],
): boolean {
  if (pitches.length !== fingers.length) return false;
  for (let i = 0; i < pitches.length; i += 1) {
    for (let j = i + 1; j < pitches.length; j += 1) {
      const loF = Math.min(fingers[i]!, fingers[j]!);
      const hiF = Math.max(fingers[i]!, fingers[j]!);
      const maxSpan = STRICT_PAIR_MAX[`${loF}-${hiF}`] ?? 12;
      if (Math.abs(pitches[j]! - pitches[i]!) > maxSpan) {
        return false;
      }
    }
  }
  return true;
}

function clampMidi(midi: number): number {
  return Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(midi)));
}

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

type ChordToneRole = FingerChordAssignment['chordToneRole'];

interface ChordIntervalTone {
  readonly offset: number;
  readonly role: ChordToneRole;
}

function chordTonesForQuality(quality: HarmonicQualityTag): readonly ChordIntervalTone[] {
  switch (quality) {
    case 'maj':
      return [
        { offset: 0, role: 'root' },
        { offset: 4, role: 'third' },
        { offset: 7, role: 'fifth' },
      ];
    case 'min':
      return [
        { offset: 0, role: 'root' },
        { offset: 3, role: 'third' },
        { offset: 7, role: 'fifth' },
      ];
    case 'dim':
      return [
        { offset: 0, role: 'root' },
        { offset: 3, role: 'third' },
        { offset: 6, role: 'fifth' },
      ];
    case 'aug':
      return [
        { offset: 0, role: 'root' },
        { offset: 4, role: 'third' },
        { offset: 8, role: 'fifth' },
      ];
    case 'sus2':
      return [
        { offset: 0, role: 'root' },
        { offset: 2, role: 'sus' },
        { offset: 7, role: 'fifth' },
      ];
    case 'sus4':
      return [
        { offset: 0, role: 'root' },
        { offset: 5, role: 'sus' },
        { offset: 7, role: 'fifth' },
      ];
    case 'power':
      return [
        { offset: 0, role: 'root' },
        { offset: 7, role: 'fifth' },
        { offset: 12, role: 'root' },
      ];
    case 'maj7':
      return [
        { offset: 0, role: 'root' },
        { offset: 4, role: 'third' },
        { offset: 7, role: 'fifth' },
        { offset: 11, role: 'seventh' },
      ];
    case 'min7':
      return [
        { offset: 0, role: 'root' },
        { offset: 3, role: 'third' },
        { offset: 7, role: 'fifth' },
        { offset: 10, role: 'seventh' },
      ];
    case 'dom7':
      return [
        { offset: 0, role: 'root' },
        { offset: 4, role: 'third' },
        { offset: 7, role: 'fifth' },
        { offset: 10, role: 'seventh' },
      ];
  }
}

interface ChordSlotSpec {
  readonly relRootSemi: number;
  readonly quality: HarmonicQualityTag;
  readonly forcedInversion?: ChordInversionTag | undefined;
}

function buildPresetSpecs(presetId: ChordTransitionPresetId): readonly ChordSlotSpec[] {
  switch (presetId) {
    case 'triads-root':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 2, quality: 'min' },
        { relRootSemi: 4, quality: 'min' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 9, quality: 'min' },
      ];
    case 'inversions-cycle':
      return [
        { relRootSemi: 0, quality: 'maj', forcedInversion: 'root' },
        { relRootSemi: 0, quality: 'maj', forcedInversion: 'first' },
        { relRootSemi: 0, quality: 'maj', forcedInversion: 'second' },
        { relRootSemi: 5, quality: 'maj', forcedInversion: 'root' },
        { relRootSemi: 5, quality: 'maj', forcedInversion: 'first' },
        { relRootSemi: 5, quality: 'maj', forcedInversion: 'second' },
        { relRootSemi: 7, quality: 'maj', forcedInversion: 'root' },
        { relRootSemi: 7, quality: 'maj', forcedInversion: 'first' },
        { relRootSemi: 7, quality: 'maj', forcedInversion: 'second' },
      ];
    case 'tonic-subdominant':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 5, quality: 'maj' },
      ];
    case 'tonic-dominant':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
      ];
    case 'neighbor-switches':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 9, quality: 'min' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
      ];
    case 'pop-1564':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 9, quality: 'min' },
        { relRootSemi: 5, quality: 'maj' },
      ];
    case 'canon-loop':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 9, quality: 'min' },
        { relRootSemi: 4, quality: 'min' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
      ];
    case 'mandopop-4536251':
      return [
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 4, quality: 'min' },
        { relRootSemi: 9, quality: 'min' },
        { relRootSemi: 2, quality: 'min' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
      ];
    case 'black-key-tonalities':
      return [
        { relRootSemi: 0, quality: 'maj' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 9, quality: 'min' },
        { relRootSemi: 5, quality: 'maj' },
        { relRootSemi: 2, quality: 'min' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 0, quality: 'maj' },
      ];
    case 'sevenths-and-sus':
      return [
        { relRootSemi: 0, quality: 'maj7' },
        { relRootSemi: 7, quality: 'sus4' },
        { relRootSemi: 7, quality: 'maj' },
        { relRootSemi: 9, quality: 'min7' },
        { relRootSemi: 5, quality: 'maj7' },
        { relRootSemi: 2, quality: 'min7' },
        { relRootSemi: 7, quality: 'dom7' },
        { relRootSemi: 0, quality: 'maj' },
      ];
  }
}

function parseRawSymbolsToSpecs(
  rawSymbols: readonly string[],
  tonicPc: number,
): readonly ChordSlotSpec[] {
  const out: ChordSlotSpec[] = [];
  for (const sym of rawSymbols) {
    const parsed = parseChordSymbolToRaw(sym);
    if (parsed === null) continue;
    const relRootSemi = mod12(parsed.rootPc - tonicPc);
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.relRootSemi === relRootSemi && prev.quality === parsed.quality) {
      continue;
    }
    out.push({ relRootSemi, quality: parsed.quality });
    if (out.length >= 16) break;
  }
  return out;
}

function mapDegreeMetadata(
  relSemi: number,
  quality: HarmonicQualityTag,
): {
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly accidental: '' | 'b' | '#';
  readonly numeral: string;
  readonly functionTag: HarmonicFunctionTag;
} {
  const s = mod12(relSemi);
  let degree: 1 | 2 | 3 | 4 | 5 | 6 | 7 = 1;
  let accidental: '' | 'b' | '#' = '';
  let upper = 'I';
  let lower = 'i';
  let functionTag: HarmonicFunctionTag = 'tonic';

  switch (s) {
    case 0:
      degree = 1;
      upper = 'I';
      lower = 'i';
      functionTag = 'tonic';
      break;
    case 1:
      if (quality === 'dim' || quality === 'min' || quality === 'min7') {
        degree = 1;
        accidental = '#';
        upper = '♯I';
        lower = '♯i';
      } else {
        degree = 2;
        accidental = 'b';
        upper = '♭II';
        lower = '♭ii';
      }
      functionTag = 'supertonic';
      break;
    case 2:
      degree = 2;
      upper = 'II';
      lower = 'ii';
      functionTag = 'supertonic';
      break;
    case 3:
      degree = 3;
      accidental = 'b';
      upper = '♭III';
      lower = '♭iii';
      functionTag = 'mediant';
      break;
    case 4:
      degree = 3;
      upper = 'III';
      lower = 'iii';
      functionTag = 'mediant';
      break;
    case 5:
      degree = 4;
      upper = 'IV';
      lower = 'iv';
      functionTag = 'subdominant';
      break;
    case 6:
      degree = 4;
      accidental = '#';
      upper = '♯IV';
      lower = '♯iv';
      functionTag = 'subdominant';
      break;
    case 7:
      degree = 5;
      upper = 'V';
      lower = 'v';
      functionTag = 'dominant';
      break;
    case 8:
      if (quality === 'dim') {
        degree = 5;
        accidental = '#';
        upper = '♯V';
        lower = '♯v';
        functionTag = 'dominant';
      } else {
        degree = 6;
        accidental = 'b';
        upper = '♭VI';
        lower = '♭vi';
        functionTag = 'submediant';
      }
      break;
    case 9:
      degree = 6;
      upper = 'VI';
      lower = 'vi';
      functionTag = 'submediant';
      break;
    case 10:
      degree = 7;
      accidental = 'b';
      upper = '♭VII';
      lower = '♭vii';
      functionTag = 'leading';
      break;
    case 11:
      degree = 7;
      upper = 'VII';
      lower = 'vii';
      functionTag = 'leading';
      break;
  }

  const isLower = quality === 'min' || quality === 'min7' || quality === 'dim';
  const base = isLower ? lower : upper;
  const suffix =
    quality === 'dom7'
      ? '7'
      : quality === 'dim'
        ? '°'
        : quality === 'aug'
          ? '+'
          : quality === 'maj7'
            ? 'maj7'
            : quality === 'min7'
              ? '7'
              : quality === 'sus4'
                ? 'sus4'
                : quality === 'sus2'
                  ? 'sus2'
                  : '';

  return {
    degree,
    accidental,
    numeral: `${base}${suffix}`,
    functionTag,
  };
}

const INVERSION_TAGS: readonly ChordInversionTag[] = ['root', 'first', 'second', 'third'];

interface CandidateChordShape {
  readonly inversion: ChordInversionTag;
  readonly midis: readonly number[];
  readonly roles: readonly ChordToneRole[];
  readonly meanMidi: number;
}

function enumerateCandidateVoicings(
  rootPc: number,
  quality: HarmonicQualityTag,
  centerMidi: number,
  onlyInversion?: ChordInversionTag,
): readonly CandidateChordShape[] {
  const tones = chordTonesForQuality(quality);
  const k = tones.length;
  const maxInv = quality === 'power' ? 1 : k;
  const results: CandidateChordShape[] = [];

  for (let invIdx = 0; invIdx < maxInv; invIdx += 1) {
    const invTag = INVERSION_TAGS[invIdx] ?? 'root';
    if (onlyInversion !== undefined && invTag !== onlyInversion) {
      continue;
    }

    const relOffsets: number[] = [];
    const roles: ChordToneRole[] = [];
    for (let j = 0; j < k; j += 1) {
      const tone = tones[(invIdx + j) % k]!;
      let off = tone.offset;
      while (relOffsets.length > 0 && off <= relOffsets[relOffsets.length - 1]!) {
        off += 12;
      }
      relOffsets.push(off);
      roles.push(tone.role);
    }

    const span = relOffsets[relOffsets.length - 1]! - relOffsets[0]!;
    if (span > 12) continue;

    for (let oct = 2; oct <= 7; oct += 1) {
      const baseRoot = oct * 12 + rootPc;
      const midis = relOffsets.map((off) => baseRoot + off);
      const lo = midis[0]!;
      const hi = midis[midis.length - 1]!;
      if (lo < 36 || hi > 92) continue;
      const meanMidi = midis.reduce((s, m) => s + m, 0) / midis.length;
      if (Math.abs(meanMidi - centerMidi) <= 13) {
        results.push({ inversion: invTag, midis, roles, meanMidi });
      }
    }
  }

  return results;
}

function computeVoiceDistance(
  prevMidis: readonly number[],
  currMidis: readonly number[],
): number {
  if (prevMidis.length === 0 || currMidis.length === 0) return 0;
  if (prevMidis.length === currMidis.length) {
    let sum = 0;
    for (let i = 0; i < currMidis.length; i += 1) {
      sum += Math.abs(currMidis[i]! - prevMidis[i]!);
    }
    return sum;
  }

  const maxLen = Math.max(prevMidis.length, currMidis.length);
  let sum = 0;
  for (let i = 0; i < maxLen; i += 1) {
    const pIdx = Math.min(
      prevMidis.length - 1,
      Math.round((i * (prevMidis.length - 1)) / Math.max(1, maxLen - 1)),
    );
    const cIdx = Math.min(
      currMidis.length - 1,
      Math.round((i * (currMidis.length - 1)) / Math.max(1, maxLen - 1)),
    );
    sum += Math.abs(currMidis[cIdx]! - prevMidis[pIdx]!);
  }
  return sum;
}

function selectVoicingSequence(
  specs: readonly ChordSlotSpec[],
  tonicPc: number,
  centerMidi: number,
  style: ChordVoicingStyle,
): {
  readonly shapes: readonly CandidateChordShape[];
  readonly stepDistances: readonly number[];
  readonly totalDistance: number;
} {
  const shapes: CandidateChordShape[] = [];
  const stepDistances: number[] = [];
  let totalDistance = 0;

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!;
    const rootPc = mod12(tonicPc + spec.relRootSemi);
    const forced =
      style === 'root-only'
        ? ('root' as ChordInversionTag)
        : spec.forcedInversion;
    const candidates = enumerateCandidateVoicings(rootPc, spec.quality, centerMidi, forced);
    const pool =
      candidates.length > 0
        ? candidates
        : enumerateCandidateVoicings(rootPc, spec.quality, centerMidi);

    const prev = shapes[i - 1];
    const prevSpec = specs[i - 1];

    let chosen = pool[0]!;
    if (prev === undefined) {
      // 首和弦优先在舒适把位中心取原位起手，奠定清晰听觉与把位锚点
      let bestInitScore = Infinity;
      for (const cand of pool) {
        const centerDiff = Math.abs(cand.meanMidi - centerMidi);
        const nonRootPenalty =
          spec.forcedInversion === undefined && cand.inversion !== 'root' ? 4.2 : 0;
        const sc = centerDiff + nonRootPenalty;
        if (sc < bestInitScore) {
          bestInitScore = sc;
          chosen = cand;
        }
      }
      shapes.push(chosen);
      stepDistances.push(0);
    } else {
      let bestCost = Infinity;
      const isAscendingInversionCycle =
        style === 'smooth' &&
        spec.forcedInversion !== undefined &&
        prevSpec?.forcedInversion !== undefined &&
        prevSpec.relRootSemi === spec.relRootSemi &&
        spec.forcedInversion !== 'root';

      for (const cand of pool) {
        const dist = computeVoiceDistance(prev.midis, cand.midis);
        const drift = Math.abs(cand.meanMidi - centerMidi);
        let cost = dist + drift * 0.36;

        if (isAscendingInversionCycle) {
          // 原位 -> 第一转位 -> 第二转位教学循环：自然沿键盘向上推进一个转位把位
          if (cand.midis[0]! > prev.midis[0]! && cand.midis[0]! - prev.midis[0]! <= 6) {
            cost -= 8;
          } else {
            cost += 8;
          }
        }
        if (cost < bestCost) {
          bestCost = cost;
          chosen = cand;
        }
      }

      const actualDist = computeVoiceDistance(prev.midis, chosen.midis);
      shapes.push(chosen);
      stepDistances.push(actualDist);
      totalDistance += actualDist;
    }
  }

  return { shapes, stepDistances, totalDistance };
}

function solveCanonicalShapeFingering(
  hand: Hand,
  midis: readonly number[],
  inversion: ChordInversionTag,
  quality: HarmonicQualityTag,
): {
  readonly targets: readonly FingerNoteTarget[];
  readonly rule: FingeringRuleTag;
} {
  const m = midis.length;
  const makeTargets = (fingers: readonly Finger[]): FingerNoteTarget[] => {
    const totalSpan = m >= 2 ? midis[m - 1]! - midis[0]! : 0;
    return midis.map((midi, idx) => {
      const gesture: FingerGesture = isBlackMidi(midi)
        ? 'black'
        : totalSpan >= 9 && (idx === 0 || idx === m - 1)
          ? 'stretch'
          : 'home';
      return {
        midi,
        hand,
        finger: fingers[idx]!,
        gesture,
      };
    });
  };

  if (m === 3) {
    const d1 = midis[1]! - midis[0]!;
    const d2 = midis[2]! - midis[1]!;

    if (hand === 'R') {
      if (quality === 'sus4' && inversion === 'root' && d1 === 5 && d2 === 2) {
        const f: readonly Finger[] = [1, 4, 5];
        if (isComboAnatomicallyValid(midis, f)) {
          return {
            targets: makeTargets(f),
            rule: { hand, inversion, pattern: '1-4-5', reasonTag: 'standard-triad' },
          };
        }
      }
      if (
        (quality === 'sus2' && inversion === 'root' && d1 === 2 && d2 === 5) ||
        inversion === 'first'
      ) {
        const f: readonly Finger[] = [1, 2, 5];
        if (isComboAnatomicallyValid(midis, f)) {
          return {
            targets: makeTargets(f),
            rule: {
              hand,
              inversion,
              pattern: '1-2-5',
              reasonTag: inversion === 'first' ? 'rh-first-inv-use-2' : 'standard-triad',
            },
          };
        }
      }
      const std: readonly Finger[] = [1, 3, 5];
      if (isComboAnatomicallyValid(midis, std)) {
        return {
          targets: makeTargets(std),
          rule: { hand, inversion, pattern: '1-3-5', reasonTag: 'standard-triad' },
        };
      }
    } else {
      // Left Hand 3-note chord
      if (quality === 'sus4' && inversion === 'root' && d1 === 5 && d2 === 2) {
        const f: readonly Finger[] = [5, 2, 1];
        if (isComboAnatomicallyValid(midis, f)) {
          return {
            targets: makeTargets(f),
            rule: { hand, inversion, pattern: '5-2-1', reasonTag: 'lh-second-inv-use-2' },
          };
        }
      }
      if (inversion === 'second') {
        const f: readonly Finger[] = [5, 2, 1];
        if (isComboAnatomicallyValid(midis, f)) {
          return {
            targets: makeTargets(f),
            rule: { hand, inversion, pattern: '5-2-1', reasonTag: 'lh-second-inv-use-2' },
          };
        }
      }
      const std: readonly Finger[] = [5, 3, 1];
      if (isComboAnatomicallyValid(midis, std)) {
        return {
          targets: makeTargets(std),
          rule: { hand, inversion, pattern: '5-3-1', reasonTag: 'standard-triad' },
        };
      }
    }
  }

  if (m === 4) {
    if (hand === 'R') {
      const topGap = midis[3]! - midis[2]!;
      const preferred: readonly (readonly Finger[])[] =
        topGap <= 2
          ? [
              [1, 2, 4, 5],
              [1, 2, 3, 5],
            ]
          : [
              [1, 2, 3, 5],
              [1, 2, 4, 5],
            ];
      for (const cand of preferred) {
        if (isComboAnatomicallyValid(midis, cand)) {
          return {
            targets: makeTargets(cand),
            rule: {
              hand,
              inversion,
              pattern: cand.join('-'),
              reasonTag: 'seventh-four-finger',
            },
          };
        }
      }
    } else {
      const bottomGap = midis[1]! - midis[0]!;
      const preferred: readonly (readonly Finger[])[] =
        bottomGap <= 2
          ? [
              [5, 4, 2, 1],
              [5, 3, 2, 1],
            ]
          : [
              [5, 3, 2, 1],
              [5, 4, 2, 1],
            ];
      for (const cand of preferred) {
        if (isComboAnatomicallyValid(midis, cand)) {
          return {
            targets: makeTargets(cand),
            rule: {
              hand,
              inversion,
              pattern: cand.join('-'),
              reasonTag: 'seventh-four-finger',
            },
          };
        }
      }
    }
  }

  // 解剖学兜底求解
  const fallback = solveAnatomicalChordFingering(hand, midis);
  return {
    targets: fallback,
    rule: {
      hand,
      inversion,
      pattern: fallback.map((t) => t.finger).join('-'),
      reasonTag: 'black-key-ergonomic',
    },
  };
}

function buildPopLeftHandBass(
  rootPc: number,
  quality: HarmonicQualityTag,
  rhMinMidi: number,
  bassCenterMidi: number,
  prevBassRootMidi: number | null,
): {
  readonly targets: readonly FingerNoteTarget[];
  readonly roles: readonly ChordToneRole[];
  readonly rule: FingeringRuleTag;
} {
  const candidates: number[] = [];
  for (let oct = 1; oct <= 5; oct += 1) {
    const m = oct * 12 + rootPc;
    if (m >= 33 && m <= Math.min(57, rhMinMidi - 2)) {
      candidates.push(m);
    }
  }

  let bassRoot =
    candidates.length > 0 ? candidates[0]! : clampMidi(Math.min(rhMinMidi - 12, 48));

  let bestScore = Infinity;
  for (const cand of candidates) {
    const canFitFifth = quality !== 'dim' && cand + 7 <= rhMinMidi - 2;
    const centerPenalty = Math.abs(cand - bassCenterMidi) * 0.65;
    const jumpPenalty =
      prevBassRootMidi === null ? 0 : Math.abs(cand - prevBassRootMidi) * 0.45;
    const fifthBonus = canFitFifth ? -2.0 : 0;
    const score = centerPenalty + jumpPenalty + fifthBonus;
    if (score < bestScore) {
      bestScore = score;
      bassRoot = cand;
    }
  }

  if (quality !== 'dim' && bassRoot + 7 <= rhMinMidi - 2) {
    const fifthMidi = bassRoot + 7;
    return {
      targets: [
        {
          midi: bassRoot,
          hand: 'L',
          finger: 5,
          gesture: isBlackMidi(bassRoot) ? 'black' : 'home',
        },
        {
          midi: fifthMidi,
          hand: 'L',
          finger: 1,
          gesture: isBlackMidi(fifthMidi) ? 'black' : 'home',
        },
      ],
      roles: ['root', 'fifth'],
      rule: {
        hand: 'L',
        inversion: 'root',
        pattern: '5-1',
        reasonTag: 'bass-fifth-octave',
      },
    };
  }

  return {
    targets: [
      {
        midi: bassRoot,
        hand: 'L',
        finger: 5,
        gesture: isBlackMidi(bassRoot) ? 'black' : 'home',
      },
    ],
    roles: ['root'],
    rule: {
      hand: 'L',
      inversion: 'root',
      pattern: '5',
      reasonTag: 'bass-root',
    },
  };
}

function signedWhiteKeyDelta(fromMidi: number, toMidi: number): number {
  if (fromMidi === toMidi) return 0;
  const lo = Math.min(fromMidi, toMidi);
  const hi = Math.max(fromMidi, toMidi);
  let whites = 0;
  for (let m = lo + 1; m <= hi; m += 1) {
    if (!isBlackMidi(m)) {
      whites += 1;
    }
  }
  return toMidi > fromMidi ? whites : -whites;
}

function buildFingerAssignments(
  targets: readonly FingerNoteTarget[],
  roles: readonly ChordToneRole[],
  prevAssignments: readonly FingerChordAssignment[] | null,
): readonly FingerChordAssignment[] {
  if (targets.length === 0) return [];
  const prevMidiSet =
    prevAssignments === null ? null : new Set(prevAssignments.map((a) => a.midi));
  const currMidiSet = new Set(targets.map((t) => t.midi));

  return targets.map((t, idx) => {
    const role = roles[Math.min(idx, roles.length - 1)] ?? 'root';
    if (prevAssignments === null || prevAssignments.length === 0 || prevMidiSet === null) {
      return {
        hand: t.hand,
        finger: t.finger,
        midi: t.midi,
        isBlack: isBlackMidi(t.midi),
        chordToneRole: role,
        isCommonTone: false,
        semitoneDeltaFromPrev: null,
        whiteKeyDeltaFromPrev: null,
      };
    }

    if (prevMidiSet.has(t.midi)) {
      return {
        hand: t.hand,
        finger: t.finger,
        midi: t.midi,
        isBlack: isBlackMidi(t.midi),
        chordToneRole: role,
        isCommonTone: true,
        semitoneDeltaFromPrev: 0,
        whiteKeyDeltaFromPrev: 0,
      };
    }

    const sameFingerPrev = prevAssignments.find(
      (p) => p.finger === t.finger && !currMidiSet.has(p.midi),
    );
    const slotIdx = Math.min(
      prevAssignments.length - 1,
      Math.round((idx * (prevAssignments.length - 1)) / Math.max(1, targets.length - 1)),
    );
    const refPrev = sameFingerPrev ?? prevAssignments[slotIdx]!;
    const semiDelta = t.midi - refPrev.midi;
    const whiteDelta = signedWhiteKeyDelta(refPrev.midi, t.midi);

    return {
      hand: t.hand,
      finger: t.finger,
      midi: t.midi,
      isBlack: isBlackMidi(t.midi),
      chordToneRole: role,
      isCommonTone: false,
      semitoneDeltaFromPrev: semiDelta,
      whiteKeyDeltaFromPrev: whiteDelta,
    };
  });
}

/**
 * 规划一套完整的和弦指法与平滑转位连接练习（含 10 大教学处方、任意曲目和弦桥接、双手/单手/琶音模式与共同音锚点分析）。
 */
export function planChordTransitionDrill(
  options: ChordTransitionDrillOptions,
): ChordTransitionDrillPlan {
  const presetId: ChordTransitionPresetId = options.presetId ?? 'pop-1564';
  const defaultKey = presetId === 'black-key-tonalities' ? 67 : 60;
  const keyRoot = clampMidi(options.keyRoot ?? defaultKey);
  const tonicPc = mod12(keyRoot);
  const handsMode: ChordPracticeHandsMode = options.handsMode ?? 'both-pop';
  const defaultVoicing: ChordVoicingStyle =
    presetId === 'triads-root' &&
    (options.rawChordSymbols === undefined || options.rawChordSymbols.length === 0)
      ? 'root-only'
      : 'smooth';
  const voicingStyle: ChordVoicingStyle = options.voicingStyle ?? defaultVoicing;
  const loops = Math.max(1, Math.min(4, Math.trunc(options.loops ?? 1)));

  let baseSpecs: readonly ChordSlotSpec[];
  if (options.rawChordSymbols !== undefined && options.rawChordSymbols.length > 0) {
    const parsedSpecs = parseRawSymbolsToSpecs(options.rawChordSymbols, tonicPc);
    baseSpecs = parsedSpecs.length > 0 ? parsedSpecs : buildPresetSpecs(presetId);
  } else {
    baseSpecs = buildPresetSpecs(presetId);
  }

  const expandedSpecs: ChordSlotSpec[] = [];
  for (let l = 0; l < loops; l += 1) {
    expandedSpecs.push(...baseSpecs);
  }

  const shapeCenterMidi =
    handsMode === 'lh-triad'
      ? Math.max(46, Math.min(58, keyRoot - 10))
      : Math.max(60, Math.min(73, keyRoot + 4));
  const bassCenterMidi = Math.max(38, Math.min(50, shapeCenterMidi - 19));

  const activeSolved = selectVoicingSequence(
    expandedSpecs,
    tonicPc,
    shapeCenterMidi,
    voicingStyle,
  );
  const rootBenchmark =
    voicingStyle === 'root-only'
      ? activeSolved
      : selectVoicingSequence(expandedSpecs, tonicPc, shapeCenterMidi, 'root-only');

  const chords: PlannedChordNode[] = [];
  const steps: BlindStep[] = [];
  let prevLhAssign: readonly FingerChordAssignment[] | null = null;
  let prevRhAssign: readonly FingerChordAssignment[] | null = null;
  let prevBassRootMidi: number | null = null;

  for (let cIdx = 0; cIdx < expandedSpecs.length; cIdx += 1) {
    const spec = expandedSpecs[cIdx]!;
    const shape = activeSolved.shapes[cIdx]!;
    const rootPc = mod12(tonicPc + spec.relRootSemi);
    const meta = mapDegreeMetadata(spec.relRootSemi, spec.quality);
    const bassPc = mod12(shape.midis[0]!);

    let lhTargets: readonly FingerNoteTarget[] = [];
    let rhTargets: readonly FingerNoteTarget[] = [];
    let lhRoles: readonly ChordToneRole[] = [];
    let rhRoles: readonly ChordToneRole[] = [];
    const rules: FingeringRuleTag[] = [];

    if (handsMode === 'lh-triad') {
      const solvedLh = solveCanonicalShapeFingering(
        'L',
        shape.midis,
        shape.inversion,
        spec.quality,
      );
      lhTargets = solvedLh.targets;
      lhRoles = shape.roles;
      rules.push(solvedLh.rule);
    } else if (handsMode === 'rh-triad') {
      const solvedRh = solveCanonicalShapeFingering(
        'R',
        shape.midis,
        shape.inversion,
        spec.quality,
      );
      rhTargets = solvedRh.targets;
      rhRoles = shape.roles;
      rules.push(solvedRh.rule);
    } else {
      // 'both-pop' | 'arpeggio'：右手负责三和弦/七和弦平滑转位，左手负责低音根音+五度托底
      const solvedRh = solveCanonicalShapeFingering(
        'R',
        shape.midis,
        shape.inversion,
        spec.quality,
      );
      rhTargets = solvedRh.targets;
      rhRoles = shape.roles;
      const rhMin = rhTargets[0]!.midi;

      const bass = buildPopLeftHandBass(
        rootPc,
        spec.quality,
        rhMin,
        bassCenterMidi,
        prevBassRootMidi,
      );
      lhTargets = bass.targets;
      lhRoles = bass.roles;
      prevBassRootMidi = lhTargets[0]?.midi ?? prevBassRootMidi;

      rules.push(bass.rule, solvedRh.rule);
    }

    const lhAssignments = buildFingerAssignments(lhTargets, lhRoles, prevLhAssign);
    const rhAssignments = buildFingerAssignments(rhTargets, rhRoles, prevRhAssign);
    prevLhAssign = lhAssignments;
    prevRhAssign = rhAssignments;

    const commonSet = new Set<number>();
    for (const a of lhAssignments) {
      if (a.isCommonTone) commonSet.add(a.midi);
    }
    for (const a of rhAssignments) {
      if (a.isCommonTone) commonSet.add(a.midi);
    }
    const commonToneMidis = [...commonSet].sort((a, b) => a - b);

    const startStep = steps.length;
    if (handsMode === 'arpeggio') {
      const orderedNotes = [...lhTargets, ...rhTargets];
      for (const target of orderedNotes) {
        steps.push({
          notes: [target],
          durBeats: 1,
        });
      }
    } else {
      steps.push({
        notes: [...lhTargets, ...rhTargets],
        durBeats: 4,
      });
    }
    const endStep = steps.length;

    chords.push({
      chordIndex: cIdx,
      rootPc,
      degree: meta.degree,
      accidental: meta.accidental,
      numeral: meta.numeral,
      quality: spec.quality,
      functionTag: meta.functionTag,
      inversion: shape.inversion,
      bassPc,
      shapeMidis: shape.midis,
      lhAssignments,
      rhAssignments,
      fingeringRules: rules,
      commonToneMidis,
      voiceLeadingDistance: activeSolved.stepDistances[cIdx] ?? 0,
      startStep,
      endStep,
    });
  }

  const allLhMidis: number[] = [];
  const allRhMidis: number[] = [];
  let minMidi = Infinity;
  let maxMidi = -Infinity;

  for (const st of steps) {
    for (const n of st.notes) {
      if (n.hand === 'L') allLhMidis.push(n.midi);
      else allRhMidis.push(n.midi);
      if (n.midi < minMidi) minMidi = n.midi;
      if (n.midi > maxMidi) maxMidi = n.midi;
    }
  }

  const anchors: HandAnchor[] = [];
  if (allLhMidis.length > 0) {
    const lo = Math.min(...allLhMidis);
    const hi = Math.max(...allLhMidis);
    anchors.push(buildHandAnchor('L', lo, Math.max(7, hi - lo)));
  }
  if (allRhMidis.length > 0) {
    const lo = Math.min(...allRhMidis);
    const hi = Math.max(...allRhMidis);
    anchors.push(buildHandAnchor('R', lo, Math.max(7, hi - lo)));
  }
  if (anchors.length === 0) {
    anchors.push(buildHandAnchor('R', keyRoot, 7));
  }

  const keyRange: readonly [number, number] =
    Number.isFinite(minMidi) && Number.isFinite(maxMidi)
      ? [
          Math.max(MIN_PIANO_MIDI, minMidi - 2),
          Math.min(MAX_PIANO_MIDI, Math.max(maxMidi + 2, minMidi + 14)),
        ]
      : [Math.max(MIN_PIANO_MIDI, keyRoot - 6), Math.min(MAX_PIANO_MIDI, keyRoot + 14)];

  return {
    keyRoot,
    voicingStyle,
    handsMode,
    chords,
    steps,
    anchors,
    keyRange,
    totalVoiceDistance: activeSolved.totalDistance,
    rootOnlyVoiceDistance: rootBenchmark.totalDistance,
  };
}

/**
 * 将练习流中的步骤索引 `stepIndex` 反查回所属的和弦节点序号 `chordIndex`（在柱式与分解琶音模式下均精确对齐）。
 */
export function chordIndexForDrillStep(
  plan: ChordTransitionDrillPlan,
  stepIndex: number,
): number {
  if (plan.chords.length === 0) return 0;
  const clamped = Math.max(0, Math.trunc(stepIndex));
  for (const node of plan.chords) {
    if (clamped >= node.startStep && clamped < node.endStep) {
      return node.chordIndex;
    }
  }
  return plan.chords.length - 1;
}
