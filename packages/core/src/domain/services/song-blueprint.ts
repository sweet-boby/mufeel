/**
 * 流行歌曲五步学习法（Song-First 5-Step Pop Journey）纯领域曲目蓝图引擎（零浏览器 API，零硬编码界面文案）。
 *
 * 核心职责：
 *   1. 新手全白键就近移调（`computeBeginnerWhiteTranspose`）：大调移向 `C(60)`、小调移向 `Am(69)`（关系大调 `C`），半音距离严格收敛在 `[-6, +5]`；
 *   2. 小节 / 半小节网格和弦量化与初学者和弦化简（过滤 `< 1.4` 拍经过和弦、折叠 `maj7/sus2/sus4/slash` 为骨干三和弦，每小节 1~2 个干净和弦）；
 *   3. 曲式结构切分（4–8 小节 `SongBlock`）、Levenshtein 相似度 `>= 0.82` 同段落去重（计算真正需要新学的 `newLearnBars`）；
 *   4. 提取 Step 1 过渡练习用的代表性 `coreChordSymbols`、`coreChordDegrees` 与 14-bit `coreChordMask`；
 *   5. 提取 Step 5 即兴安全窗口 `improvWindows`（间奏 / 尾奏 / 句尾留白，并兜底保证必有可玩窗口）与全曲可唱音域 `55..81` 主旋律轮廓；
 *   6. 14-bit 位掩码 `recommendNextSongs` 曲目接力推荐。
 */

import { CHORDS } from '../content/chords';
import type {
  OpenRepertoireAnnotation,
  OpenRepertoireSongMeta,
  RawMidiNoteEvent,
  RawMidiPerformance,
  RepertoireMusicalSection,
} from './open-repertoire';
import {
  parseChordSymbolToRaw,
  type HarmonicFunctionTag,
  type HarmonicQualityTag,
} from './step-coach';

export type SongKeyMode = 'beginner-white' | 'original' | 'custom';
export type HarmonicSimplifyMode = 'beginner' | 'original';

export interface SongChordSpan {
  readonly spanIndex: number;
  readonly barIndex: number;
  readonly beatOffset: number;
  readonly beatDur: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly rawSymbol: string;
  readonly simplifiedSymbol: string;
  readonly displaySymbol: string;
  readonly rootPc: number;
  readonly quality: HarmonicQualityTag;
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly accidental: '' | 'b' | '#';
  readonly numeral: string;
  readonly functionTag: HarmonicFunctionTag;
}

export interface SongBlock {
  readonly blockId: string;
  readonly orderIndex: number;
  readonly section: RepertoireMusicalSection;
  readonly startBar: number;
  readonly endBar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly barCount: number;
  readonly chordSpans: readonly SongChordSpan[];
  readonly degreeSignature: string;
  readonly duplicateOfBlockId: string | null;
  readonly isChorus: boolean;
}

export interface ImprovWindow {
  readonly windowId: string;
  readonly blockId: string;
  readonly kind: 'interlude' | 'phrase-tail' | 'outro';
  readonly startBar: number;
  readonly endBar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly beatDur: number;
  readonly chordSpans: readonly SongChordSpan[];
}

export interface MelodyContourNote {
  readonly midi: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly vel: number;
  readonly degree: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

export interface SongBlueprint {
  readonly songId: string;
  readonly title: string;
  readonly artist: string;
  readonly originalKeyRoot: number;
  readonly originalMode: 'major' | 'minor';
  readonly effectiveKeyRoot: number;
  readonly effectiveMode: 'major' | 'minor';
  readonly transposeSemitones: number;
  readonly beginnerTransposeSemitones: number;
  readonly bpm: number;
  readonly beatsPerBar: number;
  readonly totalBars: number;
  readonly newLearnBars: number;
  readonly durationSec: number;
  readonly simplifyMode: HarmonicSimplifyMode;
  readonly coreChordSymbols: readonly string[];
  readonly coreChordDegrees: readonly string[];
  readonly coreChordMask: number;
  readonly chordSpans: readonly SongChordSpan[];
  readonly blocks: readonly SongBlock[];
  readonly uniqueBlocks: readonly SongBlock[];
  readonly improvWindows: readonly ImprovWindow[];
  readonly melodyNotes: readonly MelodyContourNote[];
}

export interface BuildSongBlueprintOptions {
  readonly keyMode?: SongKeyMode | undefined;
  readonly customTranspose?: number | undefined;
  readonly simplifyMode?: HarmonicSimplifyMode | undefined;
}

export interface SongRecommendation {
  readonly song: OpenRepertoireSongMeta;
  readonly overlapPct: number;
  readonly newChordCount: number;
}

const KEY_PITCH_CLASS: Readonly<Record<string, number>> = {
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

const SHARP_ROOT_NAMES: readonly string[] = [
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

const FLAT_ROOT_NAMES: readonly string[] = [
  'C',
  'Db',
  'D',
  'Eb',
  'E',
  'F',
  'Gb',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
];

const FLAT_MAJOR_KEY_PCS = new Set([1, 3, 5, 6, 8, 10]);

const REL_SEMI_TO_DEGREE: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7)[] = [
  1, 2, 2, 3, 3, 4, 4, 5, 6, 6, 7, 7,
];

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function medianOf(values: readonly number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? fallback;
}

function percentileOf(values: readonly number[], q: number, fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * q)));
  return sorted[idx] ?? fallback;
}

function formatRootName(pc: number, majorRefPc: number): string {
  const names = FLAT_MAJOR_KEY_PCS.has(mod12(majorRefPc))
    ? FLAT_ROOT_NAMES
    : SHARP_ROOT_NAMES;
  return names[mod12(pc)] ?? 'C';
}

function parseKeyInfo(
  keyStr: string | undefined,
  fallbackKeyRoot = 60,
): { readonly keyRoot: number; readonly mode: 'major' | 'minor' } {
  const fallbackRoot = 60 + mod12(fallbackKeyRoot);
  if (keyStr === undefined) {
    return { keyRoot: fallbackRoot, mode: 'major' };
  }
  const trimmed = keyStr.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') {
    return { keyRoot: fallbackRoot, mode: 'major' };
  }

  const isMinor =
    /:min\b/i.test(trimmed) ||
    (/^[A-Ga-g][#b♯♭]?m(?:in)?$/i.test(trimmed) && !/:maj\b/i.test(trimmed));
  const head = (trimmed.split(':')[0] ?? trimmed).replace(/m(?:in)?$/i, '').trim();
  const match = /^([A-Ga-g])([#b♯♭]?)/.exec(head);
  if (match === null) {
    return { keyRoot: fallbackRoot, mode: isMinor ? 'minor' : 'major' };
  }
  const letter = (match[1] ?? 'C').toUpperCase();
  const accRaw = match[2] ?? '';
  const acc = accRaw === '♯' ? '#' : accRaw === '♭' ? 'B' : accRaw.toUpperCase();
  const pc = KEY_PITCH_CLASS[`${letter}${acc}`];
  return {
    keyRoot: pc === undefined ? fallbackRoot : 60 + pc,
    mode: isMinor ? 'minor' : 'major',
  };
}

/**
 * 计算「新手全白键」就近移调半音数：
 * - 大调移向 `C (60)`
 * - 小调移向 `Am (69)`（关系大调 `C`）
 * - 最短半音差严格收敛在 `[-6, +5]`
 */
export function computeBeginnerWhiteTranspose(
  keyStr: string | undefined,
  fallbackKeyRoot = 60,
): {
  readonly semitones: number;
  readonly originalMode: 'major' | 'minor';
  readonly originalKeyRoot: number;
  readonly targetKeyRoot: number;
} {
  const parsed = parseKeyInfo(keyStr, fallbackKeyRoot);
  const targetKeyRoot = parsed.mode === 'minor' ? 69 : 60;
  const targetPc = mod12(targetKeyRoot);
  const origPc = mod12(parsed.keyRoot);
  const rawDiff = mod12(targetPc - origPc);
  const semitones = rawDiff > 5 ? rawDiff - 12 : rawDiff;

  return {
    semitones,
    originalMode: parsed.mode,
    originalKeyRoot: parsed.keyRoot,
    targetKeyRoot,
  };
}

function simplifyChordQuality(quality: HarmonicQualityTag): HarmonicQualityTag {
  switch (quality) {
    case 'min':
    case 'min7':
      return 'min';
    case 'dim':
      return 'dim';
    case 'aug':
      return 'aug';
    default:
      return 'maj';
  }
}

function qualityToSymbolSuffix(quality: HarmonicQualityTag): string {
  switch (quality) {
    case 'maj':
      return 'maj';
    case 'min':
      return 'min';
    case 'dim':
      return 'dim';
    case 'aug':
      return 'aug';
    case 'sus2':
      return 'sus2';
    case 'sus4':
      return 'sus4';
    case 'dom7':
      return '7';
    case 'maj7':
      return 'maj7';
    case 'min7':
      return 'min7';
    case 'power':
      return '5';
  }
}

function formatDisplayChordSymbol(rootName: string, quality: HarmonicQualityTag): string {
  switch (quality) {
    case 'maj':
      return rootName;
    case 'min':
      return `${rootName}m`;
    case 'dim':
      return `${rootName}dim`;
    case 'aug':
      return `${rootName}aug`;
    case 'sus2':
      return `${rootName}sus2`;
    case 'sus4':
      return `${rootName}sus4`;
    case 'dom7':
      return `${rootName}7`;
    case 'maj7':
      return `${rootName}maj7`;
    case 'min7':
      return `${rootName}m7`;
    case 'power':
      return `${rootName}5`;
  }
}

function mapRelativeDegree(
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
    default:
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

function formatDegreeTag(
  degree: 1 | 2 | 3 | 4 | 5 | 6 | 7,
  accidental: '' | 'b' | '#',
  quality: HarmonicQualityTag,
): string {
  const qualTag =
    quality === 'min' || quality === 'min7'
      ? 'm'
      : quality === 'dim'
        ? 'dim'
        : quality === 'aug'
          ? 'aug'
          : '';
  return `${accidental}${degree}${qualTag}`;
}

function chordMaskBitForSpan(degree: 1 | 2 | 3 | 4 | 5 | 6 | 7, quality: HarmonicQualityTag): number {
  const isMinorLike = quality === 'min' || quality === 'min7' || quality === 'dim';
  return (isMinorLike ? 7 : 0) + (degree - 1);
}

interface BarGridEntry {
  readonly barIndex: number;
  readonly startSec: number;
  readonly endSec: number;
}

function buildBarGrid(
  perf: RawMidiPerformance,
  meta: OpenRepertoireSongMeta,
  ann: OpenRepertoireAnnotation | undefined,
): {
  readonly bars: readonly BarGridEntry[];
  readonly bpm: number;
  readonly beatsPerBar: number;
  readonly medianBarDurSec: number;
} {
  const beatsPerBar =
    meta.beatsPerBar !== undefined && Number.isFinite(meta.beatsPerBar) && meta.beatsPerBar >= 1
      ? Math.round(meta.beatsPerBar)
      : perf.timeSigNumerator >= 1
        ? perf.timeSigNumerator
        : 4;

  const rawDownbeats =
    ann !== undefined && ann.downbeats.length > 0 ? ann.downbeats : perf.inferredDownbeatsSec;
  const downbeats: number[] = [];
  for (const t of [...rawDownbeats].sort((a, b) => a - b)) {
    if (!Number.isFinite(t) || t < 0) continue;
    const prev = downbeats[downbeats.length - 1];
    if (prev === undefined || t - prev >= 0.08) {
      downbeats.push(t);
    }
  }

  const deltas: number[] = [];
  for (let i = 1; i < downbeats.length; i += 1) {
    const dt = downbeats[i]! - downbeats[i - 1]!;
    if (dt >= 0.35 && dt <= 12) {
      deltas.push(dt);
    }
  }

  const fallbackBpm =
    meta.bpm !== undefined && Number.isFinite(meta.bpm) && meta.bpm > 20
      ? meta.bpm
      : perf.initialBpm || 92;
  const medianBarDurSec =
    deltas.length > 0
      ? medianOf(deltas, (60 / fallbackBpm) * beatsPerBar)
      : (60 / fallbackBpm) * beatsPerBar;

  const inferredBpm =
    medianBarDurSec > 0 ? Math.round((60 * beatsPerBar) / medianBarDurSec) : fallbackBpm;
  const bpm = Math.max(
    30,
    Math.min(
      240,
      Math.round(
        meta.bpm !== undefined && Number.isFinite(meta.bpm) && meta.bpm > 20
          ? meta.bpm
          : inferredBpm,
      ),
    ),
  );

  if (downbeats.length === 0) {
    const maxSec = Math.max(medianBarDurSec, perf.durationSec);
    let t = 0;
    while (t < maxSec || downbeats.length === 0) {
      downbeats.push(t);
      t += medianBarDurSec;
      if (downbeats.length >= 2048) break;
    }
  }

  const bars: BarGridEntry[] = [];
  for (let i = 0; i < downbeats.length; i += 1) {
    const startSec = downbeats[i]!;
    const endSec =
      i + 1 < downbeats.length ? downbeats[i + 1]! : startSec + medianBarDurSec;
    if (endSec > startSec + 0.05) {
      bars.push({ barIndex: bars.length, startSec, endSec });
    }
  }

  return { bars, bpm, beatsPerBar, medianBarDurSec };
}

interface ParsedChordEntry {
  readonly startSec: number;
  readonly endSec: number;
  readonly rawLabel: string;
  readonly rootPc: number;
  readonly rawQuality: HarmonicQualityTag;
  readonly effectiveQuality: HarmonicQualityTag;
  readonly simplifiedSymbol: string;
  readonly beatDurTotal: number;
}

function inferBarChordFromNotes(
  notes: readonly RawMidiNoteEvent[],
  barStart: number,
  barEnd: number,
  transposeSemitones: number,
  majorRefPc: number,
): { readonly rootPc: number; readonly quality: HarmonicQualityTag } {
  const pcWeights = new Map<number, number>();
  let lowestBassPc: number | null = null;
  let lowestBassMidi = Infinity;

  for (const n of notes) {
    if (n.startSec + n.durSec <= barStart || n.startSec >= barEnd) continue;
    const overlap = Math.min(n.startSec + n.durSec, barEnd) - Math.max(n.startSec, barStart);
    if (overlap <= 0.02) continue;
    const transposedMidi = n.midi + transposeSemitones;
    const pc = mod12(transposedMidi);
    const weight = overlap * (n.role === 'piano' || transposedMidi < 60 ? 1.85 : 1.0);
    pcWeights.set(pc, (pcWeights.get(pc) ?? 0) + weight);
    if ((n.role === 'piano' || transposedMidi < 60) && transposedMidi < lowestBassMidi) {
      lowestBassMidi = transposedMidi;
      lowestBassPc = pc;
    }
  }

  if (pcWeights.size === 0) {
    return { rootPc: mod12(majorRefPc), quality: 'maj' };
  }

  const diatonicCandidates: readonly { readonly rel: number; readonly quality: HarmonicQualityTag }[] = [
    { rel: 0, quality: 'maj' },
    { rel: 2, quality: 'min' },
    { rel: 4, quality: 'min' },
    { rel: 5, quality: 'maj' },
    { rel: 7, quality: 'maj' },
    { rel: 9, quality: 'min' },
  ];

  let bestRoot = mod12(majorRefPc);
  let bestQual: HarmonicQualityTag = 'maj';
  let bestScore = -Infinity;

  for (let root = 0; root < 12; root += 1) {
    for (const quality of ['maj', 'min'] as const) {
      const semis = CHORDS[quality]?.semitones ?? [0, 4, 7];
      const pcs = semis.map((s) => mod12(root + s));
      let score = 0;
      for (const [pc, w] of pcWeights) {
        if (pcs.includes(pc)) {
          score += pc === root ? w * 1.45 : w;
        } else {
          score -= w * 0.35;
        }
      }
      if (lowestBassPc === root) {
        score += 1.6;
      } else if (lowestBassPc !== null && pcs.includes(lowestBassPc)) {
        score += 0.4;
      }
      const rel = mod12(root - majorRefPc);
      if (diatonicCandidates.some((d) => d.rel === rel && d.quality === quality)) {
        score += 0.75;
      }
      if (score > bestScore) {
        bestScore = score;
        bestRoot = root;
        bestQual = quality;
      }
    }
  }

  return { rootPc: bestRoot, quality: bestQual };
}

function quantizeChordSpans(
  bars: readonly BarGridEntry[],
  ann: OpenRepertoireAnnotation | undefined,
  perf: RawMidiPerformance,
  beatsPerBar: number,
  medianBarDurSec: number,
  transposeSemitones: number,
  majorRefPc: number,
  simplifyMode: HarmonicSimplifyMode,
): readonly SongChordSpan[] {
  const beatSec = medianBarDurSec / Math.max(1, beatsPerBar);
  const rawEntries: ParsedChordEntry[] = [];

  if (ann?.chords !== undefined) {
    for (const entry of ann.chords) {
      const startSec = entry[0];
      const endSec = entry[1];
      const label = entry[2].trim();
      const parsed = parseChordSymbolToRaw(label);
      if (parsed === null || !Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
        continue;
      }
      const rootPc = mod12(parsed.rootPc + transposeSemitones);
      const effectiveQuality =
        simplifyMode === 'beginner'
          ? simplifyChordQuality(parsed.quality)
          : parsed.quality;
      const rootName = formatRootName(rootPc, majorRefPc);
      const simplifiedSymbol = `${rootName}:${qualityToSymbolSuffix(effectiveQuality)}`;
      rawEntries.push({
        startSec,
        endSec,
        rawLabel: label,
        rootPc,
        rawQuality: parsed.quality,
        effectiveQuality,
        simplifiedSymbol,
        beatDurTotal: (endSec - startSec) / Math.max(0.08, beatSec),
      });
    }
  }

  const pickDominantEntry = (
    winStart: number,
    winEnd: number,
    preferNonPassing: boolean,
  ): ParsedChordEntry | null => {
    const scores = new Map<string, { entry: ParsedChordEntry; overlap: number }>();
    for (const e of rawEntries) {
      if (preferNonPassing && simplifyMode === 'beginner' && e.beatDurTotal < 1.4) {
        continue;
      }
      const ov = Math.min(e.endSec, winEnd) - Math.max(e.startSec, winStart);
      if (ov <= 0.03) continue;
      const existing = scores.get(e.simplifiedSymbol);
      if (existing === undefined) {
        scores.set(e.simplifiedSymbol, { entry: e, overlap: ov });
      } else {
        existing.overlap += ov;
      }
    }
    let best: { entry: ParsedChordEntry; overlap: number } | null = null;
    for (const item of scores.values()) {
      if (best === null || item.overlap > best.overlap) {
        best = item;
      }
    }
    return best?.entry ?? null;
  };

  interface RawQuantizedSlot {
    readonly barIndex: number;
    readonly beatOffset: number;
    readonly beatDur: number;
    readonly startSec: number;
    readonly endSec: number;
    readonly rawSymbol: string;
    readonly rootPc: number;
    readonly quality: HarmonicQualityTag;
  }

  const slots: RawQuantizedSlot[] = [];
  let lastKnown: { rootPc: number; quality: HarmonicQualityTag; rawSymbol: string } | null = null;

  for (const bar of bars) {
    const barDur = bar.endSec - bar.startSec;
    const halfBeat = beatsPerBar === 3 ? 2 : beatsPerBar / 2;
    const barMid = bar.startSec + (barDur * halfBeat) / beatsPerBar;

    if (rawEntries.length === 0) {
      const inferred = inferBarChordFromNotes(
        perf.notes,
        bar.startSec,
        bar.endSec,
        transposeSemitones,
        majorRefPc,
      );
      const rootName = formatRootName(inferred.rootPc, majorRefPc);
      const rawSymbol = `${rootName}:${qualityToSymbolSuffix(inferred.quality)}`;
      lastKnown = { rootPc: inferred.rootPc, quality: inferred.quality, rawSymbol };
      slots.push({
        barIndex: bar.barIndex,
        beatOffset: 0,
        beatDur: beatsPerBar,
        startSec: bar.startSec,
        endSec: bar.endSec,
        rawSymbol,
        rootPc: inferred.rootPc,
        quality: inferred.quality,
      });
      continue;
    }

    let firstHalf = pickDominantEntry(bar.startSec, barMid, true);
    let secondHalf = pickDominantEntry(barMid, bar.endSec, true);

    if (firstHalf === null && secondHalf === null) {
      firstHalf = pickDominantEntry(bar.startSec, barMid, false);
      secondHalf = pickDominantEntry(barMid, bar.endSec, false);
    }

    if (firstHalf === null && secondHalf === null) {
      let fallback: { rootPc: number; quality: HarmonicQualityTag; rawSymbol: string } | null =
        lastKnown;
      if (fallback === null) {
        const inf = inferBarChordFromNotes(
          perf.notes,
          bar.startSec,
          bar.endSec,
          transposeSemitones,
          majorRefPc,
        );
        const rn = formatRootName(inf.rootPc, majorRefPc);
        fallback = {
          rootPc: inf.rootPc,
          quality: inf.quality,
          rawSymbol: `${rn}:${qualityToSymbolSuffix(inf.quality)}`,
        };
      }
      lastKnown = fallback;
      slots.push({
        barIndex: bar.barIndex,
        beatOffset: 0,
        beatDur: beatsPerBar,
        startSec: bar.startSec,
        endSec: bar.endSec,
        rawSymbol: fallback.rawSymbol,
        rootPc: fallback.rootPc,
        quality: fallback.quality,
      });
      continue;
    }

    const left = firstHalf ?? secondHalf!;
    const right = secondHalf ?? firstHalf!;
    const leftQual = simplifyMode === 'beginner' ? left.effectiveQuality : left.rawQuality;
    const rightQual = simplifyMode === 'beginner' ? right.effectiveQuality : right.rawQuality;

    if (
      left.rootPc === right.rootPc &&
      leftQual === rightQual
    ) {
      const rn = formatRootName(left.rootPc, majorRefPc);
      const sym = `${rn}:${qualityToSymbolSuffix(leftQual)}`;
      lastKnown = { rootPc: left.rootPc, quality: leftQual, rawSymbol: sym };
      slots.push({
        barIndex: bar.barIndex,
        beatOffset: 0,
        beatDur: beatsPerBar,
        startSec: bar.startSec,
        endSec: bar.endSec,
        rawSymbol: left.rawLabel,
        rootPc: left.rootPc,
        quality: leftQual,
      });
    } else {
      const rnRight = formatRootName(right.rootPc, majorRefPc);
      lastKnown = {
        rootPc: right.rootPc,
        quality: rightQual,
        rawSymbol: `${rnRight}:${qualityToSymbolSuffix(rightQual)}`,
      };
      slots.push({
        barIndex: bar.barIndex,
        beatOffset: 0,
        beatDur: halfBeat,
        startSec: bar.startSec,
        endSec: barMid,
        rawSymbol: left.rawLabel,
        rootPc: left.rootPc,
        quality: leftQual,
      });
      slots.push({
        barIndex: bar.barIndex,
        beatOffset: halfBeat,
        beatDur: beatsPerBar - halfBeat,
        startSec: barMid,
        endSec: bar.endSec,
        rawSymbol: right.rawLabel,
        rootPc: right.rootPc,
        quality: rightQual,
      });
    }
  }

  return slots.map((slot, spanIndex) => {
    const rootName = formatRootName(slot.rootPc, majorRefPc);
    const simplifiedSymbol = `${rootName}:${qualityToSymbolSuffix(
      simplifyMode === 'beginner' ? simplifyChordQuality(slot.quality) : slot.quality,
    )}`;
    const displaySymbol = formatDisplayChordSymbol(rootName, slot.quality);
    const relSemi = mod12(slot.rootPc - majorRefPc);
    const mapped = mapRelativeDegree(relSemi, slot.quality);

    return {
      spanIndex,
      barIndex: slot.barIndex,
      beatOffset: slot.beatOffset,
      beatDur: slot.beatDur,
      startSec: slot.startSec,
      endSec: slot.endSec,
      rawSymbol: slot.rawSymbol,
      simplifiedSymbol,
      displaySymbol,
      rootPc: slot.rootPc,
      quality: slot.quality,
      degree: mapped.degree,
      accidental: mapped.accidental,
      numeral: mapped.numeral,
      functionTag: mapped.functionTag,
    };
  });
}

function clampSingableMelodyMidi(midi: number): number {
  let m = Math.round(midi);
  while (m < 55) m += 12;
  while (m > 81) m -= 12;
  return Math.max(55, Math.min(81, m));
}

function extractMelodyContour(
  perf: RawMidiPerformance,
  transposeSemitones: number,
  majorRefPc: number,
): readonly MelodyContourNote[] {
  const explicitMelody = perf.notes.filter((n) => n.role === 'melody');
  const source =
    explicitMelody.length > 0
      ? explicitMelody
      : perf.notes.filter((n) => n.midi >= 60);

  return source.map((n) => {
    const midi = clampSingableMelodyMidi(n.midi + transposeSemitones);
    const rel = mod12(midi - majorRefPc);
    return {
      midi,
      startSec: n.startSec,
      endSec: n.startSec + n.durSec,
      vel: n.velocity,
      degree: REL_SEMI_TO_DEGREE[rel] ?? 1,
    };
  });
}

function classifyBarSections(
  bars: readonly BarGridEntry[],
  perf: RawMidiPerformance,
  spansByBar: readonly (readonly SongChordSpan[])[],
): readonly RepertoireMusicalSection[] {
  const n = bars.length;
  if (n === 0) return [];

  const hasMelodyInBar = bars.map((bar) =>
    perf.notes.some(
      (note) =>
        note.role === 'melody' &&
        note.startSec >= bar.startSec - 0.04 &&
        note.startSec < bar.endSec - 0.04,
    ),
  );

  let firstMel = hasMelodyInBar.findIndex(Boolean);
  let lastMel = -1;
  for (let i = n - 1; i >= 0; i -= 1) {
    if (hasMelodyInBar[i]) {
      lastMel = i;
      break;
    }
  }

  const sections: RepertoireMusicalSection[] = new Array<RepertoireMusicalSection>(n).fill('verse');

  if (firstMel < 0) {
    for (let i = 0; i < n; i += 1) {
      if (n >= 6 && i === 0) sections[i] = 'intro';
      else if (n >= 6 && i === n - 1) sections[i] = 'outro';
      else sections[i] = 'verse';
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      if (i < firstMel) {
        sections[i] = 'intro';
      } else if (i > lastMel) {
        sections[i] = 'outro';
      } else if (!hasMelodyInBar[i]) {
        sections[i] = 'interlude';
      } else {
        sections[i] = 'verse';
      }
    }
    // Single-bar rest inside vocal section stays with surrounding verse/chorus rather than fragmenting into 1-bar interlude
    for (let i = firstMel + 1; i < lastMel; i += 1) {
      if (sections[i] === 'interlude' && sections[i - 1] !== 'interlude' && sections[i + 1] !== 'interlude') {
        sections[i] = 'verse';
      }
    }
  }

  // Group vocal runs into 4-bar windows to detect chorus highlights stably
  interface VocalWindow {
    readonly startIdx: number;
    readonly endIdx: number;
    readonly pitch75: number;
    readonly energy: number;
    readonly chordSig: string;
  }

  const vocalBars: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (sections[i] === 'verse') vocalBars.push(i);
  }
  if (vocalBars.length === 0) return sections;

  if (vocalBars.length <= 4) {
    for (const idx of vocalBars) sections[idx] = 'chorus';
    return sections;
  }

  const vocalWindows: VocalWindow[] = [];
  let cursor = 0;
  while (cursor < n) {
    if (sections[cursor] !== 'verse') {
      cursor += 1;
      continue;
    }
    let end = cursor;
    while (end + 1 < n && sections[end + 1] === 'verse' && end - cursor + 1 < 4) {
      end += 1;
    }
    const wStartSec = bars[cursor]!.startSec;
    const wEndSec = bars[end]!.endSec;
    const windowNotes = perf.notes.filter(
      (ev) => ev.startSec >= wStartSec - 0.03 && ev.startSec < wEndSec - 0.03,
    );
    const melPitches = windowNotes.filter((ev) => ev.role === 'melody').map((ev) => ev.midi);
    const fallbackPitches = windowNotes.map((ev) => ev.midi);
    const pitch75 = percentileOf(melPitches.length > 0 ? melPitches : fallbackPitches, 0.75, 66);
    const spanSec = Math.max(0.8, wEndSec - wStartSec);
    let velSum = 0;
    for (const ev of windowNotes) velSum += 0.5 + ev.velocity;
    const sigParts: string[] = [];
    for (let b = cursor; b <= end; b += 1) {
      for (const sp of spansByBar[b] ?? []) {
        sigParts.push(sp.simplifiedSymbol);
      }
    }
    vocalWindows.push({
      startIdx: cursor,
      endIdx: end,
      pitch75,
      energy: velSum / spanSec,
      chordSig: sigParts.slice(0, 4).join('|'),
    });
    cursor = end + 1;
  }

  if (vocalWindows.length <= 1) {
    for (const w of vocalWindows) {
      for (let b = w.startIdx; b <= w.endIdx; b += 1) sections[b] = 'chorus';
    }
    return sections;
  }

  const sigCounts = new Map<string, number>();
  for (const w of vocalWindows) {
    if (w.chordSig.length > 0) {
      sigCounts.set(w.chordSig, (sigCounts.get(w.chordSig) ?? 0) + 1);
    }
  }
  const minP = Math.min(...vocalWindows.map((w) => w.pitch75));
  const maxP = Math.max(...vocalWindows.map((w) => w.pitch75));
  const spanP = Math.max(1, maxP - minP);
  const minE = Math.min(...vocalWindows.map((w) => w.energy));
  const maxE = Math.max(...vocalWindows.map((w) => w.energy));
  const spanE = Math.max(0.1, maxE - minE);

  const rawScores = vocalWindows.map((w, k) => {
    const normP = (w.pitch75 - minP) / spanP;
    const normE = (w.energy - minE) / spanE;
    const rep = w.chordSig.length > 0 ? Math.min(1, ((sigCounts.get(w.chordSig) ?? 1) - 1) / 2) : 0.25;
    const pos = vocalWindows.length > 1 ? k / (vocalWindows.length - 1) : 0.5;
    const posBonus = pos >= 0.2 && pos <= 0.92 ? 0.08 : 0;
    return 0.54 * normP + 0.28 * normE + 0.1 * rep + posBonus;
  });

  const smoothed = rawScores.map((sc, k) => {
    const prev = k > 0 ? rawScores[k - 1]! : sc;
    const next = k + 1 < rawScores.length ? rawScores[k + 1]! : sc;
    return 0.22 * prev + 0.56 * sc + 0.22 * next;
  });

  const sortedScores = [...smoothed].sort((a, b) => a - b);
  const threshold = sortedScores[Math.min(sortedScores.length - 1, Math.max(1, Math.floor(sortedScores.length * 0.62)))]!;

  let chorusCount = 0;
  let bestIdx = 0;
  for (let k = 0; k < vocalWindows.length; k += 1) {
    if (smoothed[k]! > smoothed[bestIdx]!) bestIdx = k;
    if (smoothed[k]! >= threshold) {
      const w = vocalWindows[k]!;
      for (let b = w.startIdx; b <= w.endIdx; b += 1) sections[b] = 'chorus';
      chorusCount += 1;
    }
  }
  if (chorusCount === 0) {
    const w = vocalWindows[bestIdx]!;
    for (let b = w.startIdx; b <= w.endIdx; b += 1) sections[b] = 'chorus';
  }

  return sections;
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        prev[j]! + 1,
        curr[j - 1]! + 1,
        prev[j - 1]! + cost,
      );
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n]!;
}

function levenshteinSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

function partitionSectionRun(startBarIdx: number, endBarIdx: number): readonly { readonly from: number; readonly to: number }[] {
  const len = endBarIdx - startBarIdx + 1;
  if (len <= 7) {
    return [{ from: startBarIdx, to: endBarIdx }];
  }
  const chunks: { from: number; to: number }[] = [];
  let cur = startBarIdx;
  while (cur <= endBarIdx) {
    const rem = endBarIdx - cur + 1;
    if (rem <= 7) {
      chunks.push({ from: cur, to: endBarIdx });
      break;
    }
    chunks.push({ from: cur, to: cur + 3 });
    cur += 4;
  }
  return chunks;
}

function buildSongBlocks(
  bars: readonly BarGridEntry[],
  barSections: readonly RepertoireMusicalSection[],
  spansByBar: readonly (readonly SongChordSpan[])[],
): readonly SongBlock[] {
  if (bars.length === 0) return [];

  const ranges: { section: RepertoireMusicalSection; from: number; to: number }[] = [];
  let runStart = 0;
  for (let i = 1; i <= bars.length; i += 1) {
    if (i === bars.length || barSections[i] !== barSections[runStart]) {
      const section = barSections[runStart]!;
      for (const ch of partitionSectionRun(runStart, i - 1)) {
        ranges.push({ section, from: ch.from, to: ch.to });
      }
      runStart = i;
    }
  }

  const rawBlocks = ranges.map((r, orderIndex) => {
    const blockId = `block-${orderIndex + 1}`;
    const startBar = r.from + 1;
    const endBar = r.to + 1;
    const startSec = bars[r.from]!.startSec;
    const endSec = bars[r.to]!.endSec;
    const chordSpans: SongChordSpan[] = [];
    for (let b = r.from; b <= r.to; b += 1) {
      for (const sp of spansByBar[b] ?? []) {
        chordSpans.push(sp);
      }
    }
    const degreeSignature = chordSpans
      .map((sp) => formatDegreeTag(sp.degree, sp.accidental, sp.quality))
      .join('-');

    return {
      blockId,
      orderIndex,
      section: r.section,
      startBar,
      endBar,
      startSec,
      endSec,
      barCount: endBar - startBar + 1,
      chordSpans,
      degreeSignature,
      isChorus: r.section === 'chorus',
    };
  });

  const resolved: SongBlock[] = [];
  for (const blk of rawBlocks) {
    let duplicateOfBlockId: string | null = null;
    for (const prev of resolved) {
      if (prev.duplicateOfBlockId !== null) continue;
      if (prev.section !== blk.section) continue;
      if (levenshteinSimilarity(prev.degreeSignature, blk.degreeSignature) >= 0.82) {
        duplicateOfBlockId = prev.blockId;
        break;
      }
    }
    resolved.push({
      ...blk,
      duplicateOfBlockId,
    });
  }

  return resolved;
}

function isPrimaryDiatonicSpan(sp: SongChordSpan): boolean {
  return sp.accidental === '' && sp.quality !== 'dim' && sp.quality !== 'aug';
}

function extractCoreProgression(
  blocks: readonly SongBlock[],
  allSpans: readonly SongChordSpan[],
  effectiveMode: 'major' | 'minor',
): {
  readonly coreChordSymbols: readonly string[];
  readonly coreChordDegrees: readonly string[];
  readonly coreChordMask: number;
} {
  // 统计全曲各化简和弦的总时值与代表 span，避免单一副歌窗口里的罕见变音/减和弦（如 #714 的 F#dim）抢占 Step 1 首和弦
  let totalDurSec = 0;
  const symbolStats = new Map<
    string,
    { durSec: number; count: number; sample: SongChordSpan }
  >();
  for (const sp of allSpans) {
    const dur = Math.max(0.05, sp.endSec - sp.startSec);
    totalDurSec += dur;
    const prev = symbolStats.get(sp.simplifiedSymbol);
    if (prev === undefined) {
      symbolStats.set(sp.simplifiedSymbol, { durSec: dur, count: 1, sample: sp });
    } else {
      prev.durSec += dur;
      prev.count += 1;
    }
  }
  const safeTotalDur = Math.max(0.05, totalDurSec);

  const rankedPrimaryDiatonic = [...symbolStats.values()]
    .filter((entry) => isPrimaryDiatonicSpan(entry.sample))
    .sort((a, b) => b.durSec - a.durSec || b.count - a.count);
  const hasRichDiatonicPool = rankedPrimaryDiatonic.length >= 3;

  const isRareChromatic = (sp: SongChordSpan): boolean => {
    if (isPrimaryDiatonicSpan(sp)) return false;
    const share = (symbolStats.get(sp.simplifiedSymbol)?.durSec ?? 0) / safeTotalDur;
    return share < 0.12;
  };

  // 在所有非空副歌/主歌区块中综合评分选出最能代表全曲调性骨架的区块
  // （8 小节乐句会被拆成 4+4 两个同段落 block，评分与采样时按自然 8 和弦窗口连贯看待）
  const candidateEntries: { readonly index: number; readonly block: SongBlock; readonly windowSpans: readonly SongChordSpan[] }[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i]!;
    if ((blk.section !== 'chorus' && blk.section !== 'verse') || blk.chordSpans.length === 0) {
      continue;
    }
    const windowSpans: SongChordSpan[] = [...blk.chordSpans];
    const nextBlk = blocks[i + 1];
    if (
      windowSpans.length < 8 &&
      nextBlk !== undefined &&
      nextBlk.section === blk.section &&
      nextBlk.chordSpans.length > 0
    ) {
      windowSpans.push(...nextBlk.chordSpans);
    }
    candidateEntries.push({ index: i, block: blk, windowSpans });
  }

  const isTonicSpan = (sp: SongChordSpan): boolean =>
    effectiveMode === 'minor'
      ? sp.accidental === '' && sp.degree === 6 && sp.quality === 'min'
      : sp.accidental === '' && sp.degree === 1 && sp.quality === 'maj';

  const scoreCandidate = (entry: {
    readonly block: SongBlock;
    readonly windowSpans: readonly SongChordSpan[];
  }): number => {
    const spans = entry.windowSpans.slice(0, 10);
    const first = spans[0]!;
    let startScore = 0;
    if (!isPrimaryDiatonicSpan(first)) {
      startScore = -1.6;
    } else if (isTonicSpan(first)) {
      startScore = 1.25;
    } else if (first.degree === 4 || first.degree === 5) {
      startScore = 0.45;
    } else {
      startScore = 0.3;
    }

    const uniqSymbols = new Set<string>();
    const uniqDiatonic = new Set<string>();
    let diatonicSpans = 0;
    for (const sp of spans) {
      uniqSymbols.add(sp.simplifiedSymbol);
      if (isPrimaryDiatonicSpan(sp)) {
        diatonicSpans += 1;
        uniqDiatonic.add(sp.simplifiedSymbol);
      }
    }

    let coverageShare = 0;
    for (const sym of uniqSymbols) {
      coverageShare += (symbolStats.get(sym)?.durSec ?? 0) / safeTotalDur;
    }
    const diatonicRatio = diatonicSpans / Math.max(1, spans.length);
    const varietyScore = Math.min(4, uniqDiatonic.size) / 4;
    const sectionBonus = entry.block.section === 'chorus' ? 0.25 : 0.1;

    return (
      startScore +
      coverageShare * 2.0 +
      diatonicRatio * 0.8 +
      varietyScore * 0.5 +
      sectionBonus
    );
  };

  const sortedCandidates = [...candidateEntries].sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

  const orderedSourceSpans: SongChordSpan[] = [];
  if (sortedCandidates.length > 0) {
    orderedSourceSpans.push(...sortedCandidates[0]!.windowSpans);
  }
  if (orderedSourceSpans.length < 4 && sortedCandidates.length > 1) {
    orderedSourceSpans.push(...sortedCandidates[1]!.windowSpans);
  }
  if (orderedSourceSpans.length < 4) {
    orderedSourceSpans.push(...allSpans);
  }

  const coreChordSymbols: string[] = [];
  const coreChordDegrees: string[] = [];
  const seenDegrees = new Set<string>();
  const includedSymbols = new Set<string>();
  let coreChordMask = 0;

  const pushCoreSpan = (sp: SongChordSpan): void => {
    if (coreChordSymbols.length < 8) {
      const prev = coreChordSymbols[coreChordSymbols.length - 1];
      if (prev !== sp.simplifiedSymbol) {
        coreChordSymbols.push(sp.simplifiedSymbol);
        includedSymbols.add(sp.simplifiedSymbol);
      }
    }
    const degTag = formatDegreeTag(sp.degree, sp.accidental, sp.quality);
    if (!seenDegrees.has(degTag)) {
      seenDegrees.add(degTag);
      coreChordDegrees.push(degTag);
    }
    coreChordMask |= 1 << chordMaskBitForSpan(sp.degree, sp.quality);
  };

  const filteredSourceSpans = orderedSourceSpans.filter(
    (sp) => !(hasRichDiatonicPool && isRareChromatic(sp)),
  );
  const effectiveSource =
    filteredSourceSpans.length > 0 ? filteredSourceSpans : orderedSourceSpans;

  // 若选出的乐句以 1 个非主和弦弱起/过门起手（如 #714 副歌前 1 小节属和弦 G 弱起接入主和弦 C），
  // 且紧随其后的首个不同和弦就是调性主和弦且后续仍有完整进行，则对齐到主和弦强拍起手
  let startOffset = 0;
  if (effectiveSource.length >= 5 && !isTonicSpan(effectiveSource[0]!)) {
    const firstSym = effectiveSource[0]!.simplifiedSymbol;
    let nextDistinctIdx = 1;
    while (
      nextDistinctIdx < effectiveSource.length &&
      effectiveSource[nextDistinctIdx]!.simplifiedSymbol === firstSym
    ) {
      nextDistinctIdx += 1;
    }
    if (
      nextDistinctIdx <= 2 &&
      nextDistinctIdx < effectiveSource.length &&
      isTonicSpan(effectiveSource[nextDistinctIdx]!) &&
      effectiveSource.length - nextDistinctIdx >= 4
    ) {
      startOffset = nextDistinctIdx;
    }
  }

  for (let i = startOffset; i < effectiveSource.length; i += 1) {
    pushCoreSpan(effectiveSource[i]!);
    if (coreChordSymbols.length >= 8 && seenDegrees.size >= 6) break;
  }

  // 确保全曲最高频的自然正三和弦（如主和弦、下属 IV、属 V、关系小调 vi，占比 >= 8%）不会被单个短片段遗漏
  for (const entry of rankedPrimaryDiatonic.slice(0, 4)) {
    if (coreChordSymbols.length >= 8) break;
    const share = entry.durSec / safeTotalDur;
    if (share < 0.08 && !isTonicSpan(entry.sample)) continue;
    if (!includedSymbols.has(entry.sample.simplifiedSymbol)) {
      pushCoreSpan(entry.sample);
    }
  }

  // Also set bits for all primary chords appearing in unique blocks so 14-bit mask reflects the whole song vocabulary
  for (const blk of blocks) {
    if (blk.duplicateOfBlockId !== null) continue;
    for (const sp of blk.chordSpans) {
      coreChordMask |= 1 << chordMaskBitForSpan(sp.degree, sp.quality);
    }
  }

  return {
    coreChordSymbols,
    coreChordDegrees,
    coreChordMask: coreChordMask & 0x3fff,
  };
}

function extractImprovWindows(
  blocks: readonly SongBlock[],
  bars: readonly BarGridEntry[],
  spansByBar: readonly (readonly SongChordSpan[])[],
  melodyNotes: readonly MelodyContourNote[],
  beatsPerBar: number,
  medianBarDurSec: number,
): readonly ImprovWindow[] {
  const windows: ImprovWindow[] = [];
  const beatSec = medianBarDurSec / Math.max(1, beatsPerBar);

  for (const blk of blocks) {
    if ((blk.section === 'interlude' || blk.section === 'outro') && blk.chordSpans.length > 0) {
      windows.push({
        windowId: `improv-${windows.length + 1}`,
        blockId: blk.blockId,
        kind: blk.section,
        startBar: blk.startBar,
        endBar: blk.endBar,
        startSec: blk.startSec,
        endSec: blk.endSec,
        beatDur: blk.barCount * beatsPerBar,
        chordSpans: blk.chordSpans,
      });
      continue;
    }

    // Check bar-aligned melody rests >= 2 beats at phrase tail inside verse/chorus
    let silentTailBars = 0;
    for (let barIdx = blk.endBar - 1; barIdx >= blk.startBar - 1; barIdx -= 1) {
      const bar = bars[barIdx];
      if (bar === undefined) break;
      const barSpans = spansByBar[barIdx] ?? [];
      if (barSpans.length === 0) break;

      const barMelNotes = melodyNotes.filter(
        (m) => m.endSec > bar.startSec + 0.05 && m.startSec < bar.endSec - 0.05,
      );
      if (barMelNotes.length === 0) {
        silentTailBars += 1;
      } else {
        const lastEnd = Math.max(...barMelNotes.map((m) => m.endSec));
        const restBeats = (bar.endSec - lastEnd) / Math.max(0.08, beatSec);
        if (restBeats >= 2 && silentTailBars === 0) {
          silentTailBars = 1;
        }
        break;
      }
    }

    if (silentTailBars >= 1) {
      const tailStartIdx = blk.endBar - silentTailBars;
      const tailEndIdx = blk.endBar - 1;
      const tailSpans: SongChordSpan[] = [];
      for (let b = tailStartIdx; b <= tailEndIdx; b += 1) {
        for (const sp of spansByBar[b] ?? []) tailSpans.push(sp);
      }
      if (tailSpans.length > 0 && bars[tailStartIdx] !== undefined && bars[tailEndIdx] !== undefined) {
        windows.push({
          windowId: `improv-${windows.length + 1}`,
          blockId: blk.blockId,
          kind: 'phrase-tail',
          startBar: tailStartIdx + 1,
          endBar: tailEndIdx + 1,
          startSec: bars[tailStartIdx]!.startSec,
          endSec: bars[tailEndIdx]!.endSec,
          beatDur: (tailEndIdx - tailStartIdx + 1) * beatsPerBar,
          chordSpans: tailSpans,
        });
      }
    }
  }

  // Fallback: last 4 bars of chorus or outro so Step 5 ALWAYS has playable windows
  if (windows.length === 0 && blocks.length > 0) {
    const fallbackBlk =
      [...blocks].reverse().find((b) => b.section === 'chorus' && b.chordSpans.length > 0) ??
      [...blocks].reverse().find((b) => b.section === 'outro' && b.chordSpans.length > 0) ??
      blocks[blocks.length - 1]!;
    const winStartIdx = Math.max(fallbackBlk.startBar - 1, fallbackBlk.endBar - 4);
    const winEndIdx = fallbackBlk.endBar - 1;
    const winSpans: SongChordSpan[] = [];
    for (let b = winStartIdx; b <= winEndIdx; b += 1) {
      for (const sp of spansByBar[b] ?? []) winSpans.push(sp);
    }
    const startSec = bars[winStartIdx]?.startSec ?? fallbackBlk.startSec;
    const endSec = bars[winEndIdx]?.endSec ?? fallbackBlk.endSec;
    const barCount = Math.max(1, winEndIdx - winStartIdx + 1);
    windows.push({
      windowId: 'improv-1',
      blockId: fallbackBlk.blockId,
      kind: fallbackBlk.section === 'outro' ? 'outro' : 'phrase-tail',
      startBar: winStartIdx + 1,
      endBar: winEndIdx + 1,
      startSec,
      endSec,
      beatDur: barCount * beatsPerBar,
      chordSpans: winSpans.length > 0 ? winSpans : fallbackBlk.chordSpans,
    });
  }

  return windows;
}

/**
 * 从原始 MIDI 演出与小节/和弦标注构建 5 步学习法全曲蓝图（`SongBlueprint`）。
 */
export function buildSongBlueprint(
  meta: OpenRepertoireSongMeta,
  perf: RawMidiPerformance,
  ann?: OpenRepertoireAnnotation,
  options?: BuildSongBlueprintOptions,
): SongBlueprint {
  const keyMode: SongKeyMode = options?.keyMode ?? 'beginner-white';
  const simplifyMode: HarmonicSimplifyMode = options?.simplifyMode ?? 'beginner';
  const beginner = computeBeginnerWhiteTranspose(meta.key, 60);

  const transposeSemitones =
    keyMode === 'beginner-white'
      ? beginner.semitones
      : keyMode === 'original'
        ? 0
        : Math.trunc(options?.customTranspose ?? 0);

  const effectiveMode = beginner.originalMode;
  const effectiveKeyRoot = 60 + mod12(beginner.originalKeyRoot + transposeSemitones);
  const majorRefPc =
    effectiveMode === 'minor' ? mod12(effectiveKeyRoot + 3) : mod12(effectiveKeyRoot);

  const { bars, bpm, beatsPerBar, medianBarDurSec } = buildBarGrid(perf, meta, ann);
  const chordSpans = quantizeChordSpans(
    bars,
    ann,
    perf,
    beatsPerBar,
    medianBarDurSec,
    transposeSemitones,
    majorRefPc,
    simplifyMode,
  );

  const spansByBar: SongChordSpan[][] = bars.map(() => []);
  for (const sp of chordSpans) {
    spansByBar[sp.barIndex]?.push(sp);
  }

  const barSections = classifyBarSections(bars, perf, spansByBar);
  const blocks = buildSongBlocks(bars, barSections, spansByBar);
  const uniqueBlocks = blocks.filter((b) => b.duplicateOfBlockId === null);
  const newLearnBars = uniqueBlocks.reduce((acc, b) => acc + b.barCount, 0);

  const melodyNotes = extractMelodyContour(perf, transposeSemitones, majorRefPc);
  const { coreChordSymbols, coreChordDegrees, coreChordMask } = extractCoreProgression(
    blocks,
    chordSpans,
    effectiveMode,
  );
  const improvWindows = extractImprovWindows(
    blocks,
    bars,
    spansByBar,
    melodyNotes,
    beatsPerBar,
    medianBarDurSec,
  );

  const durationSec =
    bars.length > 0
      ? Math.max(perf.durationSec, bars[bars.length - 1]!.endSec)
      : perf.durationSec;

  return {
    songId: meta.id,
    title: meta.title,
    artist: meta.artist,
    originalKeyRoot: beginner.originalKeyRoot,
    originalMode: beginner.originalMode,
    effectiveKeyRoot,
    effectiveMode,
    transposeSemitones,
    beginnerTransposeSemitones: beginner.semitones,
    bpm,
    beatsPerBar,
    totalBars: bars.length,
    newLearnBars,
    durationSec,
    simplifyMode,
    coreChordSymbols,
    coreChordDegrees,
    coreChordMask,
    chordSpans,
    blocks,
    uniqueBlocks,
    improvWindows,
    melodyNotes,
  };
}

function popcount14(mask: number): number {
  let x = mask & 0x3fff;
  let count = 0;
  while (x !== 0) {
    x &= x - 1;
    count += 1;
  }
  return count;
}

/**
 * 基于 14-bit 和弦位掩码的曲目接力推荐：
 * - 当 `masteredMask === 0` 时按 `starterScore` 降序平滑兜底；
 * - 当已有已掌握和弦时，按已掌握重合度 `overlapPct` 降序、新增和弦数 `newChordCount` 升序推荐。
 */
export function recommendNextSongs(
  catalog: readonly OpenRepertoireSongMeta[],
  masteredMask: number,
  excludeIds: readonly string[],
  limit = 5,
): readonly SongRecommendation[] {
  const excluded = new Set<string>();
  for (const rawId of excludeIds) {
    excluded.add(rawId);
    excluded.add(rawId.replace(/^pop909-/i, ''));
  }

  const normalizedMastered = masteredMask & 0x3fff;
  const maxResults = Math.max(0, Math.trunc(limit));
  if (maxResults === 0) return [];

  const candidates: SongRecommendation[] = [];
  for (const song of catalog) {
    if (excluded.has(song.id) || excluded.has(song.id.replace(/^pop909-/i, ''))) {
      continue;
    }
    const songMask = (song.chordMask ?? 0) & 0x3fff;
    const songChordCount =
      songMask > 0
        ? popcount14(songMask)
        : (song.uniqueChordCount ?? song.coreDegrees?.length ?? 0);

    if (normalizedMastered === 0 || songMask === 0) {
      candidates.push({
        song,
        overlapPct: 0,
        newChordCount: songChordCount,
      });
    } else {
      const overlapBits = popcount14(songMask & normalizedMastered);
      const newBits = popcount14(songMask & ~normalizedMastered);
      const overlapPct =
        songChordCount > 0 ? Math.round((overlapBits / songChordCount) * 100) : 0;
      candidates.push({
        song,
        overlapPct,
        newChordCount: newBits,
      });
    }
  }

  if (normalizedMastered === 0) {
    candidates.sort(
      (a, b) =>
        (b.song.starterScore ?? 0) - (a.song.starterScore ?? 0) ||
        a.newChordCount - b.newChordCount ||
        a.song.id.localeCompare(b.song.id),
    );
  } else {
    candidates.sort(
      (a, b) =>
        b.overlapPct - a.overlapPct ||
        a.newChordCount - b.newChordCount ||
        (b.song.starterScore ?? 0) - (a.song.starterScore ?? 0) ||
        a.song.id.localeCompare(b.song.id),
    );
  }

  return candidates.slice(0, maxResults);
}
