/**
 * 开源原版钢琴曲库（如 GitHub POP909 全量原始多轨 MIDI）无损解码与按小节分解练习引擎（纯领域逻辑，零浏览器 API）。
 *
 * 核心职责：
 *   1. 全轨精确速度图（0xff 0x51 Tempo Map）与拍号（0xff 0x58）积分换算 `tick -> exact seconds`，
 *      严格对齐外部 `<id>.ann.json` 时间戳，并在无外部标注时自动推导小节强拍；
 *   2. 按轨/通道追踪 CC64 延音踏板（`val >= 64` 踩下、`< 64` 抬起），还原真实钢琴踏板共鸣（上限 +3.5s 或同音重触发截断）；
 *   3. 解剖学双手多音和弦指法求解器（单手最多 5 指同按，右手低→高指号严格递增、左手低→高指号严格递减，并与单音二阶 Viterbi DP 无缝衔接）；
 *   4. 支持 `melody`（主旋律）/ `chords`（双手和弦）/ `full`（原谱全音）三种织体密度、`1 | 2 | 4 | 8` 小节切片、
 *      曲式段落识别（`intro` / `verse` / `chorus` / `interlude` / `outro` + `★ 副歌高潮` 标记），
 *      以及 100% 全音符 10 指原轨演奏动画帧（`RepertoireDemoFrame`）与毫秒级音频零漂移同步。
 */

import {
  assignSingleHandFingering,
  buildHandAnchor,
  enumerateChordFingeringCandidates,
  evaluateErgonomicTransition,
  getScaledPairSpan,
  isBlackMidi,
  keyPhysicalPosCm,
  solveAnatomicalChordCore,
  trimHandChordPitchesForSize,
  type AccompanyNoteEvent,
  type BlindHandFocus,
  type BlindStep,
  type ChordFingeringCandidate,
  type CoreFingeringEngineId,
  type Finger,
  type FingerNoteTarget,
  type FullSongPlan,
  type FullSongSegment,
  type Hand,
  type HandAnchor,
  type HandSize,
} from './fingering';

export type RepertoireBarsPerPhrase = 1 | 2 | 4 | 8;
export type RepertoireTextureMode = 'melody' | 'chords' | 'full';
export type RepertoireMusicalSection = 'intro' | 'verse' | 'chorus' | 'interlude' | 'outro';

export interface OpenRepertoireSongMeta {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly key?: string;
  readonly bpm?: number;
  readonly beatsPerBar?: number;
  readonly barCount?: number;
  readonly durationSec?: number;
  readonly coreDegrees?: readonly string[];
  readonly uniqueChordCount?: number;
  readonly chordMask?: number;
  readonly starterScore?: number;
}

export interface OpenRepertoireAnnotation {
  readonly downbeats: readonly number[];
  readonly chords?: readonly (readonly [number, number, string])[];
}

export interface RawMidiNoteEvent {
  readonly midi: number;
  readonly startSec: number;
  readonly durSec: number;
  readonly rawDurSec: number;
  readonly velocity: number;
  readonly trackIndex: number;
  readonly trackName: string;
  readonly role: 'melody' | 'bridge' | 'piano' | 'other';
}

export interface RawMidiPerformance {
  readonly format: number;
  readonly tpq: number;
  readonly initialBpm: number;
  readonly timeSigNumerator: number;
  readonly timeSigDenominator: number;
  readonly durationSec: number;
  readonly inferredDownbeatsSec: readonly number[];
  readonly notes: readonly RawMidiNoteEvent[];
}

export interface RepertoireBarPhraseSlice {
  readonly phraseIndex: number;
  readonly phraseId: string;
  readonly startBar: number;
  readonly endBar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly chords: readonly string[];
  readonly sectionRole: 'melody' | 'intro-bridge' | 'accompaniment';
  readonly musicalSection: RepertoireMusicalSection;
  readonly noteCount: number;
  readonly difficulty: 1 | 2 | 3;
  readonly isChorusHighlight: boolean;
  readonly startStep: number;
  readonly endStep: number;
  /**
   * 本分句首个真实小节强拍（第 1 拍）相对分句起点（`startSec`）的毫秒偏移（已按 `tempoScale` 缩放）。
   * 常规整小节起点为 `0`；存在弱起/抢拍（anacrusis）时为正值，弱起音落在 `0..barOffsetMs` 之间。
   */
  readonly barOffsetMs: number;
}

export interface RepertoireStepTiming {
  readonly stepIndex: number;
  readonly phraseIndex: number;
  readonly rawStartSec: number;
  readonly rawDurSec: number;
  readonly startMs: number;
  readonly durMs: number;
  /** 左手该步的物理按键时值（已剥离 CC64 踏板尾音，封顶于左手自身下一起音 IOI，按 `tempoScale` 缩放；仅左手有音时存在）。 */
  readonly lhDurMs?: number;
  /** 右手该步的物理按键时值（已剥离 CC64 踏板尾音，封顶于右手自身下一起音 IOI，按 `tempoScale` 缩放；仅右手有音时存在）。 */
  readonly rhDurMs?: number;
}

export interface RepertoireAudioSliceEvent {
  readonly midi: number;
  readonly atSec: number;
  readonly durSec: number;
  readonly vel: number;
  readonly role: 'melody' | 'bridge' | 'piano' | 'other';
}

export interface RepertoireDemoFrame {
  /**
   * 帧起点毫秒时间：
   * - `sliceDemoFramesForSteps(fromStep, toStepExclusive)` 中与 `stepTimings.startMs` 同处 `songRelMs` 坐标轴
   *   （起点为 `stepTimings[fromStep].startMs`），可直接与 `BlindPlayView` 的 `songRelMs` 对齐；
   * - `sliceDemoFramesForPhrase(phraseIndex)` 中相对该分句起点（`0ms` 起算）。
   */
  readonly startMs: number;
  readonly durMs: number;
  /** 当前练习步骤对应的真实左/右手目标（与 `plan.steps` 1:1 对齐，按低音→高音排列）。 */
  readonly notes: readonly FingerNoteTarget[];
  /** 当前帧仍在持续发声/踏板延音中的全部 MIDI 键号（用于键盘余音高亮）。 */
  readonly heldMidis: readonly number[];
}

export interface RepertoireBuildOptions {
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  readonly handFocus?: BlindHandFocus;
  readonly textureMode?: RepertoireTextureMode;
  readonly transposeSemitones?: number;
  readonly tempoScale?: number;
  readonly includeIntroBars?: boolean;
  readonly phraseIndices?: readonly number[];
  /** 领域核心指法引擎（默认 `'classic-v2'`）。 */
  readonly fingeringEngine?: CoreFingeringEngineId;
  /** 演奏者手型尺寸（默认 `'medium'`）。 */
  readonly handSize?: HandSize;
}

export interface RepertoirePracticeSession {
  readonly pieceId: string;
  readonly estimatedBpm: number;
  readonly beatSec: number;
  /** 归一化后的每小节真实拍数（如 4/4 为 4、3/4 为 3、6/8 为 6；自动修正 POP909 等原始 MIDI 中误标的 `1/4`）。 */
  readonly beatsPerBar: number;
  /** 首个分句中第 1 个真实强拍相对该分句起点（`slices[0].startSec`）的毫秒偏移（已按 `tempoScale` 缩放）。 */
  readonly firstDownbeatOffsetMs: number;
  readonly keyRoot: number;
  readonly pieceHands: 'rh' | 'lh' | 'both';
  readonly textureMode: RepertoireTextureMode;
  readonly totalPhrases: number;
  readonly slices: readonly RepertoireBarPhraseSlice[];
  readonly allSlicesMeta: readonly Omit<RepertoireBarPhraseSlice, 'startStep' | 'endStep'>[];
  readonly plan: FullSongPlan;
  readonly stepTimings: readonly RepertoireStepTiming[];
  /** 与 `plan.steps` 等长的逐拍原谱未移调和弦标签（如 `'C:maj'` / `'F#:maj/3'`），无标注时为 `null`。 */
  readonly stepChords: readonly (string | null)[];
  sliceRawAudioForSteps(fromStep: number, toStepExclusive: number): readonly RepertoireAudioSliceEvent[];
  sliceRawAudioForPhrase(phraseIndex: number): readonly RepertoireAudioSliceEvent[];
  sliceDemoFramesForSteps(fromStep: number, toStepExclusive: number): readonly RepertoireDemoFrame[];
  sliceDemoFramesForPhrase(phraseIndex: number): readonly RepertoireDemoFrame[];
}

const MIN_PIANO_MIDI = 21;
const MAX_PIANO_MIDI = 108;
const MAX_HAND_SPAN_SEMITONES = 12;
const MAX_PEDAL_EXT_SEC = 3.5;
const DOWNBEAT_ANTICIPATION_SEC = 0.025;
const SIMULTANEOUS_ONSET_SEC = 0.035;
const DEMO_CLUSTER_ONSET_SEC = 0.030;

function clampPianoMidi(midi: number): number {
  return Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(midi)));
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

class SmfByteReader {
  #pos = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get offset(): number {
    return this.#pos;
  }

  get remaining(): number {
    return this.bytes.length - this.#pos;
  }

  seek(next: number): void {
    this.#pos = Math.max(0, Math.min(this.bytes.length, next));
  }

  skip(len: number): void {
    this.seek(this.#pos + Math.max(0, len));
  }

  readU8(): number {
    if (this.#pos >= this.bytes.length) {
      throw new Error('MIDI 数据意外截断');
    }
    const v = this.bytes[this.#pos] as number;
    this.#pos += 1;
    return v;
  }

  peekU8(): number {
    if (this.#pos >= this.bytes.length) {
      throw new Error('MIDI 数据意外截断');
    }
    return this.bytes[this.#pos] as number;
  }

  readU16BE(): number {
    const a = this.readU8();
    const b = this.readU8();
    return (a << 8) | b;
  }

  readU32BE(): number {
    const a = this.readU8();
    const b = this.readU8();
    const c = this.readU8();
    const d = this.readU8();
    return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  }

  readAscii(len: number): string {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += String.fromCharCode(this.readU8());
    }
    return out;
  }

  readVlq(): number {
    let value = 0;
    for (let i = 0; i < 4; i += 1) {
      const byte = this.readU8();
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) {
        return value;
      }
    }
    throw new Error('MIDI VLQ 时值超出 4 字节');
  }
}

function decodeCleanText(rawBytes: readonly number[]): string {
  let out = '';
  let i = 0;
  while (i < rawBytes.length) {
    const b0 = rawBytes[i] as number;
    if (b0 < 0x80) {
      if (b0 >= 32 && b0 !== 127) {
        out += String.fromCharCode(b0);
      }
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < rawBytes.length) {
      const b1 = rawBytes[i + 1] as number;
      if ((b1 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        if (cp >= 0x80) out += String.fromCodePoint(cp);
        i += 2;
        continue;
      }
      i += 1;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < rawBytes.length) {
      const b1 = rawBytes[i + 1] as number;
      const b2 = rawBytes[i + 2] as number;
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        if (cp >= 0x800 && (cp < 0xd800 || cp > 0xdfff)) {
          out += String.fromCodePoint(cp);
        }
        i += 3;
        continue;
      }
      i += 1;
    } else {
      i += 1;
    }
  }
  return out.trim();
}

interface RawTempoMark {
  readonly tick: number;
  readonly order: number;
  readonly usPerQuarter: number;
}

interface RawTimeSigMark {
  readonly tick: number;
  readonly order: number;
  readonly numerator: number;
  readonly denominator: number;
}

interface TempoSegment {
  readonly tick: number;
  readonly sec: number;
  usPerQuarter: number;
}

interface RawChannelEvent {
  readonly tick: number;
  readonly kind: 'on' | 'off' | 'pedal';
  readonly channel: number;
  readonly midi: number;
  readonly value: number;
}

interface RawParsedTrack {
  readonly trackIndex: number;
  readonly trackName: string;
  readonly endTick: number;
  readonly events: readonly RawChannelEvent[];
}

function buildTempoSegments(marks: readonly RawTempoMark[], tpq: number): readonly TempoSegment[] {
  const sorted = [...marks].sort((a, b) => a.tick - b.tick || a.order - b.order);
  const segments: TempoSegment[] = [{ tick: 0, sec: 0, usPerQuarter: 500_000 }];

  for (const mark of sorted) {
    const last = segments[segments.length - 1]!;
    if (mark.tick <= last.tick) {
      last.usPerQuarter = mark.usPerQuarter;
    } else {
      const deltaTicks = mark.tick - last.tick;
      const nextSec = last.sec + (deltaTicks / tpq) * (last.usPerQuarter / 1_000_000);
      segments.push({
        tick: mark.tick,
        sec: nextSec,
        usPerQuarter: mark.usPerQuarter,
      });
    }
  }
  return segments;
}

function tickToSeconds(tick: number, segments: readonly TempoSegment[], tpq: number): number {
  if (tick <= 0) return 0;
  let lo = 0;
  let hi = segments.length - 1;
  let chosen = segments[0]!;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid]!;
    if (seg.tick <= tick) {
      chosen = seg;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return chosen.sec + ((tick - chosen.tick) / tpq) * (chosen.usPerQuarter / 1_000_000);
}

function computeInferredDownbeats(
  timeSigMarks: readonly RawTimeSigMark[],
  maxNoteStartTick: number,
  maxEndTick: number,
  tempoSegments: readonly TempoSegment[],
  tpq: number,
): {
  readonly numerator: number;
  readonly denominator: number;
  readonly downbeatsSec: readonly number[];
} {
  const sorted = [...timeSigMarks].sort((a, b) => a.tick - b.tick || a.order - b.order);
  const sigs: { tick: number; numerator: number; denominator: number }[] = [
    { tick: 0, numerator: 4, denominator: 4 },
  ];
  for (const m of sorted) {
    const last = sigs[sigs.length - 1]!;
    if (m.tick <= last.tick) {
      last.numerator = m.numerator;
      last.denominator = m.denominator;
    } else {
      sigs.push({ tick: m.tick, numerator: m.numerator, denominator: m.denominator });
    }
  }

  const first = sigs[0]!;
  const limitTick = Math.max(maxNoteStartTick, Math.min(maxEndTick, maxNoteStartTick + tpq * 4));
  const downbeatsSec: number[] = [];
  let barTick = 0;
  let sigIdx = 0;
  const MAX_BARS = 4096;

  while (downbeatsSec.length < MAX_BARS) {
    while (sigIdx + 1 < sigs.length && sigs[sigIdx + 1]!.tick <= barTick) {
      sigIdx += 1;
    }
    const activeSig = sigs[sigIdx]!;
    const barTicks = Math.max(
      1,
      Math.round(tpq * activeSig.numerator * (4 / activeSig.denominator)),
    );
    downbeatsSec.push(Math.round(tickToSeconds(barTick, tempoSegments, tpq) * 1_000_000) / 1_000_000);

    if (barTick >= limitTick && downbeatsSec.length >= 1) {
      if (barTick > maxNoteStartTick || maxEndTick === 0) {
        break;
      }
    }

    const nextSig = sigs[sigIdx + 1];
    if (nextSig !== undefined && nextSig.tick > barTick && nextSig.tick < barTick + barTicks) {
      barTick = nextSig.tick;
    } else {
      barTick += barTicks;
    }
    if (barTick > maxEndTick && downbeatsSec.length >= 1) {
      break;
    }
  }

  return {
    numerator: first.numerator,
    denominator: first.denominator,
    downbeatsSec,
  };
}

type TrackRole = RawMidiNoteEvent['role'];

function classifyNamedTrackRole(trackName: string): TrackRole | null {
  const trimmed = trackName.trim();
  if (trimmed.length === 0) return null;
  const upper = trimmed.toUpperCase();
  if (upper === 'MELODY') return 'melody';
  if (upper === 'BRIDGE') return 'bridge';
  if (upper === 'PIANO') return 'piano';
  if (/\b(MELODY|VOCAL|VOICE|LEAD|SING)\b|主旋律|人声/i.test(trimmed)) return 'melody';
  if (/\b(BRIDGE|OBBLIGATO|COUNTER|FILL|STRINGS?|SYNTH)\b|间奏|副旋律/i.test(trimmed)) return 'bridge';
  if (/\b(PIANO|ACCOMP\w*|KEYS?|KEYBOARD|LH|LEFT\s*HAND|BASS|CHORD\w*|HARMONY)\b|钢琴|伴奏|左手|低音/i.test(trimmed)) {
    return 'piano';
  }
  if (/\b(RH|RIGHT\s*HAND|TREBLE)\b|右手/i.test(trimmed)) return 'melody';
  return null;
}

function assignTrackRoles(tracks: readonly RawParsedTrack[], tpq: number): ReadonlyMap<number, TrackRole> {
  const roleMap = new Map<number, TrackRole>();
  const unnamedStats: {
    trackIndex: number;
    noteCount: number;
    medianMidi: number;
    polyphonyRatio: number;
  }[] = [];

  for (const tr of tracks) {
    const onEvents = tr.events.filter((e) => e.kind === 'on');
    if (onEvents.length === 0) {
      roleMap.set(tr.trackIndex, 'other');
      continue;
    }
    const named = classifyNamedTrackRole(tr.trackName);
    if (named !== null) {
      roleMap.set(tr.trackIndex, named);
      continue;
    }
    const pitches = onEvents.map((e) => e.midi);
    const tolTicks = Math.max(1, Math.round(tpq / 12));
    let clusters = 0;
    let lastClusterTick = -Infinity;
    for (const ev of onEvents) {
      if (ev.tick - lastClusterTick > tolTicks) {
        clusters += 1;
        lastClusterTick = ev.tick;
      }
    }
    unnamedStats.push({
      trackIndex: tr.trackIndex,
      noteCount: onEvents.length,
      medianMidi: medianOf(pitches, 60),
      polyphonyRatio: clusters > 0 ? onEvents.length / clusters : 1,
    });
  }

  const hasExplicitMelody = [...roleMap.values()].includes('melody');
  if (unnamedStats.length === 1) {
    const only = unnamedStats[0]!;
    if (!hasExplicitMelody && only.polyphonyRatio <= 1.35 && only.medianMidi >= 52) {
      roleMap.set(only.trackIndex, 'melody');
    } else {
      roleMap.set(only.trackIndex, 'piano');
    }
  } else if (unnamedStats.length >= 2) {
    const sortedByPitch = [...unnamedStats].sort(
      (a, b) => b.medianMidi - a.medianMidi || a.polyphonyRatio - b.polyphonyRatio,
    );
    let assignedMelody = hasExplicitMelody;
    for (let i = 0; i < sortedByPitch.length; i += 1) {
      const item = sortedByPitch[i]!;
      if (!assignedMelody && item.medianMidi >= 52) {
        roleMap.set(item.trackIndex, 'melody');
        assignedMelody = true;
      } else if (i === sortedByPitch.length - 1 || item.medianMidi < 58 || item.polyphonyRatio > 1.3) {
        roleMap.set(item.trackIndex, 'piano');
      } else {
        roleMap.set(item.trackIndex, 'other');
      }
    }
  }

  return roleMap;
}

interface MutableDecodedNote {
  readonly midi: number;
  readonly startSec: number;
  durSec: number;
  readonly rawDurSec: number;
  readonly velocity: number;
  readonly trackIndex: number;
  readonly trackName: string;
  readonly role: TrackRole;
}

/**
 * 无损解码标准 SMF `.mid` 二进制字节流，输出包含全轨速度图精确秒级时序与 CC64 延音踏板共鸣的 `RawMidiPerformance`。
 */
export function decodeRawMidiPerformance(bytes: Uint8Array): RawMidiPerformance {
  if (bytes.length < 14) {
    throw new Error('不是有效的标准 MIDI 文件（文件过短）');
  }
  const reader = new SmfByteReader(bytes);
  const headerTag = reader.readAscii(4);
  if (headerTag !== 'MThd') {
    throw new Error('不是有效的标准 MIDI 文件（缺少 MThd 头）');
  }
  const headerLen = reader.readU32BE();
  if (headerLen < 6) {
    throw new Error('MIDI 文件头长度非法');
  }
  const format = reader.readU16BE();
  const trackCount = reader.readU16BE();
  const division = reader.readU16BE();
  const tpq = (division & 0x8000) === 0 && division > 0 ? division : 480;
  if (headerLen > 6) {
    reader.skip(headerLen - 6);
  }

  const tempoMarks: RawTempoMark[] = [];
  const timeSigMarks: RawTimeSigMark[] = [];
  const parsedTracks: RawParsedTrack[] = [];
  let metaOrder = 0;
  let maxNoteStartTick = 0;
  let maxEndTick = 0;

  for (let tr = 0; tr < trackCount && reader.remaining >= 8; tr += 1) {
    const tag = reader.readAscii(4);
    const len = reader.readU32BE();
    const trackEnd = Math.min(bytes.length, reader.offset + len);
    if (tag !== 'MTrk') {
      reader.seek(trackEnd);
      continue;
    }

    let absTick = 0;
    let runningStatus = 0;
    let trackName = '';
    const events: RawChannelEvent[] = [];

    while (reader.offset < trackEnd) {
      const delta = reader.readVlq();
      absTick += delta;
      if (reader.offset >= trackEnd) break;

      let status = reader.peekU8();
      if ((status & 0x80) !== 0) {
        status = reader.readU8();
        if (status < 0xf0) {
          runningStatus = status;
        }
      } else {
        if (runningStatus === 0) {
          break;
        }
        status = runningStatus;
      }

      if (status === 0xff) {
        const metaType = reader.readU8();
        const metaLen = reader.readVlq();
        const avail = Math.min(metaLen, trackEnd - reader.offset);
        if (metaType === 0x51 && metaLen === 3 && avail === 3) {
          const b1 = reader.readU8();
          const b2 = reader.readU8();
          const b3 = reader.readU8();
          const us = (b1 << 16) | (b2 << 8) | b3;
          if (us > 5_000) {
            metaOrder += 1;
            tempoMarks.push({ tick: absTick, order: metaOrder, usPerQuarter: us });
          }
        } else if (metaType === 0x58 && metaLen >= 2 && avail >= 2) {
          const num = reader.readU8();
          const denPow = reader.readU8();
          if (avail > 2) reader.skip(avail - 2);
          if (metaLen > avail) reader.skip(metaLen - avail);
          if (num >= 1 && num <= 32 && denPow >= 0 && denPow <= 6) {
            metaOrder += 1;
            timeSigMarks.push({
              tick: absTick,
              order: metaOrder,
              numerator: num,
              denominator: 1 << denPow,
            });
          }
        } else if (metaType === 0x03 && avail > 0 && trackName === '') {
          const nameBytes: number[] = [];
          for (let k = 0; k < avail; k += 1) {
            nameBytes.push(reader.readU8());
          }
          trackName = decodeCleanText(nameBytes);
          if (metaLen > avail) reader.skip(metaLen - avail);
        } else {
          reader.skip(metaLen);
        }
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        const sysLen = reader.readVlq();
        reader.skip(sysLen);
        continue;
      }

      const kind = status & 0xf0;
      const channel = status & 0x0f;
      if (kind === 0xc0 || kind === 0xd0) {
        reader.skip(1);
        continue;
      }

      if (reader.offset + 2 > trackEnd) {
        break;
      }
      const d1 = reader.readU8();
      const d2 = reader.readU8();

      // 跳过 MIDI 第 10 通道（channel === 9 打击乐）
      if (channel === 9) {
        continue;
      }

      if (kind === 0x90 && d2 > 0) {
        events.push({ tick: absTick, kind: 'on', channel, midi: d1, value: d2 });
        if (absTick > maxNoteStartTick) maxNoteStartTick = absTick;
      } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
        events.push({ tick: absTick, kind: 'off', channel, midi: d1, value: d2 });
      } else if (kind === 0xb0 && d1 === 64) {
        events.push({ tick: absTick, kind: 'pedal', channel, midi: 64, value: d2 });
      }
    }

    if (absTick > maxEndTick) {
      maxEndTick = absTick;
    }
    parsedTracks.push({
      trackIndex: tr,
      trackName,
      endTick: absTick,
      events,
    });
    reader.seek(trackEnd);
  }

  const tempoSegments = buildTempoSegments(tempoMarks, tpq);
  const initialUs =
    tempoMarks.length > 0
      ? [...tempoMarks].sort((a, b) => a.tick - b.tick || a.order - b.order)[0]!.usPerQuarter
      : 500_000;
  const initialBpm = Math.max(
    20,
    Math.min(300, Math.round((60_000_000 / initialUs) * 10) / 10),
  );

  const inferred = computeInferredDownbeats(
    timeSigMarks,
    maxNoteStartTick,
    maxEndTick,
    tempoSegments,
    tpq,
  );
  const roleByTrack = assignTrackRoles(parsedTracks, tpq);
  const allNotes: MutableDecodedNote[] = [];

  interface ActiveKeyState {
    readonly startSec: number;
    readonly velocity: number;
  }

  interface SustainedKeyRef {
    readonly noteIdx: number;
    readonly midi: number;
    readonly rawEndSec: number;
  }

  for (const tr of parsedTracks) {
    if (tr.events.length === 0) continue;
    const role: TrackRole = roleByTrack.get(tr.trackIndex) ?? 'other';
    const trackNotes: MutableDecodedNote[] = [];
    const pedalByChannel = new Map<number, boolean>();
    const activeByChannelPitch = new Map<string, ActiveKeyState[]>();
    const sustainedByChannel = new Map<number, SustainedKeyRef[]>();

    const getSustainedList = (ch: number): SustainedKeyRef[] => {
      let list = sustainedByChannel.get(ch);
      if (list === undefined) {
        list = [];
        sustainedByChannel.set(ch, list);
      }
      return list;
    };

    for (const ev of tr.events) {
      const nowSec = tickToSeconds(ev.tick, tempoSegments, tpq);
      const ch = ev.channel;

      if (ev.kind === 'pedal') {
        const wasDown = pedalByChannel.get(ch) === true;
        const nowDown = ev.value >= 64;
        if (wasDown && !nowDown) {
          const sustained = sustainedByChannel.get(ch);
          if (sustained !== undefined && sustained.length > 0) {
            for (const s of sustained) {
              const note = trackNotes[s.noteIdx]!;
              const pedaledEnd = Math.max(
                s.rawEndSec,
                Math.min(s.rawEndSec + MAX_PEDAL_EXT_SEC, nowSec),
              );
              note.durSec = Math.max(note.rawDurSec, pedaledEnd - note.startSec);
            }
            sustained.length = 0;
          }
        }
        pedalByChannel.set(ch, nowDown);
        continue;
      }

      const key = `${ch}:${ev.midi}`;
      if (ev.kind === 'on') {
        const sustained = sustainedByChannel.get(ch);
        if (sustained !== undefined && sustained.length > 0) {
          for (let i = sustained.length - 1; i >= 0; i -= 1) {
            const s = sustained[i]!;
            if (s.midi === ev.midi) {
              const note = trackNotes[s.noteIdx]!;
              const pedaledEnd = Math.max(
                s.rawEndSec,
                Math.min(s.rawEndSec + MAX_PEDAL_EXT_SEC, nowSec),
              );
              note.durSec = Math.max(note.rawDurSec, pedaledEnd - note.startSec);
              sustained.splice(i, 1);
            }
          }
        }

        let stack = activeByChannelPitch.get(key);
        if (stack === undefined) {
          stack = [];
          activeByChannelPitch.set(key, stack);
        }
        if (stack.length > 0) {
          const prev = stack.shift()!;
          const rawEnd = Math.max(prev.startSec + 0.02, nowSec);
          const rawDur = rawEnd - prev.startSec;
          trackNotes.push({
            midi: ev.midi,
            startSec: prev.startSec,
            durSec: rawDur,
            rawDurSec: rawDur,
            velocity: prev.velocity,
            trackIndex: tr.trackIndex,
            trackName: tr.trackName,
            role,
          });
        }
        const velNorm = Math.min(1, Math.max(1 / 127, ev.value / 127));
        stack.push({ startSec: nowSec, velocity: velNorm });
      } else {
        const stack = activeByChannelPitch.get(key);
        if (stack !== undefined && stack.length > 0) {
          const active = stack.shift()!;
          const rawEnd = Math.max(active.startSec + 0.02, nowSec);
          const rawDur = rawEnd - active.startSec;
          const noteIdx = trackNotes.length;
          trackNotes.push({
            midi: ev.midi,
            startSec: active.startSec,
            durSec: rawDur,
            rawDurSec: rawDur,
            velocity: active.velocity,
            trackIndex: tr.trackIndex,
            trackName: tr.trackName,
            role,
          });
          if (pedalByChannel.get(ch) === true) {
            getSustainedList(ch).push({
              noteIdx,
              midi: ev.midi,
              rawEndSec: rawEnd,
            });
          }
        }
      }
    }

    const trackEndSec = tickToSeconds(tr.endTick, tempoSegments, tpq);
    for (const [key, stack] of activeByChannelPitch) {
      if (stack.length === 0) continue;
      const midi = Number(key.split(':')[1] ?? '60');
      for (const active of stack) {
        const rawEnd = Math.max(active.startSec + 0.2, trackEndSec);
        const rawDur = rawEnd - active.startSec;
        trackNotes.push({
          midi,
          startSec: active.startSec,
          durSec: rawDur,
          rawDurSec: rawDur,
          velocity: active.velocity,
          trackIndex: tr.trackIndex,
          trackName: tr.trackName,
          role,
        });
      }
    }

    for (const [, sustained] of sustainedByChannel) {
      for (const s of sustained) {
        const note = trackNotes[s.noteIdx]!;
        const fallbackClose = Math.max(trackEndSec, s.rawEndSec + 0.4);
        const pedaledEnd = Math.max(
          s.rawEndSec,
          Math.min(s.rawEndSec + MAX_PEDAL_EXT_SEC, fallbackClose),
        );
        note.durSec = Math.max(note.rawDurSec, pedaledEnd - note.startSec);
      }
    }

    allNotes.push(...trackNotes);
  }

  allNotes.sort(
    (a, b) => a.startSec - b.startSec || a.trackIndex - b.trackIndex || a.midi - b.midi,
  );

  let durationSec = 0;
  for (const n of allNotes) {
    const end = n.startSec + n.durSec;
    if (end > durationSec) durationSec = end;
  }

  return {
    format,
    tpq,
    initialBpm,
    timeSigNumerator: inferred.numerator,
    timeSigDenominator: inferred.denominator,
    durationSec,
    inferredDownbeatsSec: inferred.downbeatsSec,
    notes: allNotes,
  };
}

// ── 解剖学多音和弦指法求解器 & 动态左右手声部分离 ──

function trimHandChordPitches(hand: Hand, rawMidis: readonly number[]): number[] {
  return trimHandChordPitchesForSize(hand, rawMidis, 'medium');
}

/**
 * 为单手 2..5 音和弦求解 100% 符合真实人手解剖跨度的严格有序 1..5 指法：
 * - 右手低→高指号严格递增（`f_0 < f_1 < ...`），左手低→高指号严格递减（`f_0 > f_1 > ...`）；
 * - 对每一对同时按下的手指硬性校验 `PAIR_SPAN` 生理极限（如 `3-5 <= 6`、`4-5 <= 4`、`1-5 <= 12`）；
 * - 若多轨叠加簇中存在超出单手生理指距的内声部冗余音，自动剔除该冗余音（音频与 `heldMidis` 仍完整保留），绝不扭曲拉扯手指。
 */
export function solveAnatomicalChordFingering(
  hand: Hand,
  ascendingPitches: readonly number[],
  prevLead?: { readonly midi: number; readonly finger: Finger },
  handSize: HandSize = 'medium',
): FingerNoteTarget[] {
  return solveAnatomicalChordCore(
    hand,
    ascendingPitches,
    prevLead,
    handSize,
    handSize !== 'medium',
  );
}

const WHITE_KEY_CM = 2.35;
const JOINT_BEAM_TOP_K = 16;

function candidateHandCenterXCm(hand: Hand, targets: readonly FingerNoteTarget[]): number {
  let sum = 0;
  for (const n of targets) {
    const pos = keyPhysicalPosCm(n.midi);
    sum += pos.xCm + (hand === 'R' ? 3 - n.finger : n.finger - 3) * WHITE_KEY_CM;
  }
  return targets.length > 0 ? sum / targets.length : 0;
}

function enumerateJointStepCandidates(
  hand: Hand,
  trimmed: readonly number[],
  handSize: HandSize,
): ChordFingeringCandidate[] {
  if (trimmed.length <= 1) {
    return enumerateChordFingeringCandidates(hand, trimmed, handSize, true, 5);
  }

  const direct = enumerateChordFingeringCandidates(hand, trimmed, handSize, true, JOINT_BEAM_TOP_K);
  if (direct.length > 0) {
    return direct;
  }

  // 若完整音簇因生理指距无解，退化到保留外声部锚点的最大合法子集集合（取 top K）
  const keepLast = hand === 'R';
  const fullOuterLow = trimmed[0]!;
  const fullOuterHigh = trimmed[trimmed.length - 1]!;
  const anchor = keepLast ? fullOuterHigh : fullOuterLow;
  const pool = keepLast ? trimmed.slice(0, trimmed.length - 1) : trimmed.slice(1);

  for (let sz = trimmed.length - 1; sz >= 2; sz -= 1) {
    const need = sz - 1;
    const collected: ChordFingeringCandidate[] = [];
    const pick = (startIdx: number, acc: number[]): void => {
      if (acc.length === need) {
        const sub = keepLast ? [...acc, anchor] : [anchor, ...acc];
        const preservesOuter =
          sub[0] === fullOuterLow && sub[sub.length - 1] === fullOuterHigh ? -1.2 : 0;
        const cands = enumerateChordFingeringCandidates(hand, sub, handSize, true, 6);
        for (const c of cands) {
          collected.push({ targets: c.targets, cost: c.cost + preservesOuter });
        }
        return;
      }
      for (let i = startIdx; i <= pool.length - (need - acc.length); i += 1) {
        acc.push(pool[i]!);
        pick(i + 1, acc);
        acc.pop();
      }
    };
    pick(0, []);
    if (collected.length > 0) {
      collected.sort((a, b) => a.cost - b.cost);
      return collected.slice(0, JOINT_BEAM_TOP_K);
    }
  }

  const fallback = keepLast ? fullOuterHigh : fullOuterLow;
  return enumerateChordFingeringCandidates(hand, [fallback], handSize, true, 5);
}

function jointStepTransitionCost(
  hand: Hand,
  prevTargets: readonly FingerNoteTarget[],
  currTargets: readonly FingerNoteTarget[],
  prevDurBeats: number,
  handSize: HandSize,
  allowBreathReset: boolean,
): number {
  const prevLead = hand === 'R' ? prevTargets[prevTargets.length - 1]! : prevTargets[0]!;
  const currLead = hand === 'R' ? currTargets[currTargets.length - 1]! : currTargets[0]!;

  // 1) 外声部主旋律线：复用 ergonomic-v3 2D 物理距离 + 手型大小 + PIG 转移先验
  const leadTr = evaluateErgonomicTransition(
    hand,
    prevLead.midi,
    prevLead.finger,
    currLead.midi,
    currLead.finger,
    prevDurBeats,
    handSize,
  );
  let cost = leadTr.cost;

  // 2) 手掌中心物理位移平滑代价（鼓励保持把位、减少无谓跳跃）
  const prevCenterX = candidateHandCenterXCm(hand, prevTargets);
  const currCenterX = candidateHandCenterXCm(hand, currTargets);
  const shiftCm = Math.abs(currCenterX - prevCenterX);
  if (shiftCm > WHITE_KEY_CM * 1.1) {
    cost += (shiftCm - WHITE_KEY_CM * 1.1) * 0.55;
  }

  // 3) 内声部连续性与保留音指法粘性（共同音优先保持同指，避免多余换指）
  const prevByMidi = new Map<number, Finger>();
  for (const pn of prevTargets) {
    prevByMidi.set(pn.midi, pn.finger);
  }
  let sharedVoices = 0;
  let innerPenalty = 0;
  for (const cn of currTargets) {
    const pf = prevByMidi.get(cn.midi);
    if (pf !== undefined) {
      sharedVoices += 1;
      if (pf === cn.finger) {
        cost -= cn.midi === currLead.midi ? 0.4 : 1.35;
      } else {
        cost += cn.midi === currLead.midi ? 0.9 : 1.8;
      }
      continue;
    }
    if (cn.midi === currLead.midi) continue;
    // 为新增内声部查找最近的前一步手指，轻罚剧烈反向交叉与超极限拉伸
    let nearestPrev: FingerNoteTarget | undefined;
    let bestDist = Infinity;
    for (const pn of prevTargets) {
      const d = Math.abs(cn.midi - pn.midi);
      if (d < bestDist) {
        bestDist = d;
        nearestPrev = pn;
      }
    }
    if (nearestPrev !== undefined && bestDist <= 7) {
      const dm = cn.midi - nearestPrev.midi;
      const df = hand === 'R' ? cn.finger - nearestPrev.finger : nearestPrev.finger - cn.finger;
      if (dm !== 0 && ((dm > 0 && df < 0) || (dm < 0 && df > 0))) {
        if (cn.finger !== 1 && nearestPrev.finger !== 1) {
          innerPenalty += prevTargets.length > 1 || currTargets.length > 1 ? 2.4 : 4.5;
        } else {
          innerPenalty += 1.1;
        }
      }
    }
  }
  if (sharedVoices === 0 && prevTargets.length >= 2 && currTargets.length >= 2) {
    // 无共同音的和弦切换：检验外声部反向交叉代价（鼓励平滑平行把位）
    const prevLow = prevTargets[0]!;
    const currLow = currTargets[0]!;
    const dmLow = currLow.midi - prevLow.midi;
    const dfLow = hand === 'R' ? currLow.finger - prevLow.finger : prevLow.finger - currLow.finger;
    if (Math.abs(dmLow) <= 5 && dmLow !== 0 && ((dmLow > 0 && dfLow < 0) || (dmLow < 0 && dfLow > 0))) {
      innerPenalty += 1.6;
    }
  }
  cost += innerPenalty;

  // 4) 长音呼吸换把兜底（与 single-hand Viterbi 保持一致）
  if (allowBreathReset && currLead.midi !== prevLead.midi) {
    const cap = 5.4 + (isBlackMidi(currLead.midi) ? (currLead.finger === 1 ? 7 : currLead.finger === 5 ? 4.5 : 0) : 0);
    if (cost > cap) {
      cost = cap;
    }
  }

  return cost;
}

/**
 * `ergonomic-v3` 联合复调指法求解器：
 * 不再先贪心固定和弦指法再做单音 DP，而是在每一步同时枚举合法解剖学候选
 * （单音 5 选 1；2..5 音和弦取物理舒适度前 K <= 16 个严格单调指型），
 * 在全曲单音与和弦混合序列上执行统一的 Beam/Viterbi 动态规划前瞻寻优。
 */
function solveJointPolyphonicHandSequence(
  hand: Hand,
  pitchesByStep: readonly (readonly number[])[],
  rootMidi: number,
  phraseBreakStepIndices: ReadonlySet<number>,
  durBeatsByStep: readonly number[],
  handSize: HandSize,
): (readonly FingerNoteTarget[])[] {
  const activeStepIndices: number[] = [];
  const activeDurs: number[] = [];
  const activeBreaks = new Set<number>();
  const candidatesByActive: (readonly ChordFingeringCandidate[])[] = [];

  for (let s = 0; s < pitchesByStep.length; s += 1) {
    const trimmed = trimHandChordPitchesForSize(hand, pitchesByStep[s]!, handSize);
    if (trimmed.length === 0) continue;
    if (phraseBreakStepIndices.has(s) && activeStepIndices.length > 0) {
      activeBreaks.add(activeStepIndices.length);
    }
    activeStepIndices.push(s);
    activeDurs.push(durBeatsByStep[s] ?? 1);
    candidatesByActive.push(enumerateJointStepCandidates(hand, trimmed, handSize));
  }

  const m = activeStepIndices.length;
  if (m === 0) {
    return pitchesByStep.map(() => []);
  }

  const dp: number[][] = [];
  const back: number[][] = [];

  // 初始化第 0 步：在物理舒适度基础上加入轻微首音把位偏好
  const firstCands = candidatesByActive[0]!;
  const initRow = firstCands.map((cand) => {
    const lead = hand === 'R' ? cand.targets[cand.targets.length - 1]! : cand.targets[0]!;
    const offset = lead.midi - rootMidi;
    const idealSlot = Math.max(0, Math.min(4, Math.round(offset / 2)));
    const idealFinger = hand === 'R' ? idealSlot + 1 : 5 - idealSlot;
    return cand.cost + Math.abs(lead.finger - idealFinger) * 0.35;
  });
  dp.push(initRow);
  back.push(new Array<number>(firstCands.length).fill(-1));

  for (let aIdx = 1; aIdx < m; aIdx += 1) {
    const prevCands = candidatesByActive[aIdx - 1]!;
    const currCands = candidatesByActive[aIdx]!;
    const prevRow = dp[aIdx - 1]!;
    const isBreak = activeBreaks.has(aIdx);
    const prevDur = activeDurs[aIdx - 1] ?? 1;
    const allowBreathReset = prevDur >= 2.0;

    const currRow = new Array<number>(currCands.length).fill(Infinity);
    const currBack = new Array<number>(currCands.length).fill(0);

    for (let ci = 0; ci < currCands.length; ci += 1) {
      const currCand = currCands[ci]!;
      let bestTotal = Infinity;
      let bestPrev = 0;

      for (let pi = 0; pi < prevCands.length; pi += 1) {
        const prevCost = prevRow[pi]!;
        const trCost = isBreak
          ? 0
          : jointStepTransitionCost(
              hand,
              prevCands[pi]!.targets,
              currCand.targets,
              prevDur,
              handSize,
              allowBreathReset,
            );
        const total = prevCost + trCost + currCand.cost;
        if (total < bestTotal) {
          bestTotal = total;
          bestPrev = pi;
        }
      }

      currRow[ci] = bestTotal;
      currBack[ci] = bestPrev;
    }

    dp.push(currRow);
    back.push(currBack);
  }

  // 回溯全局最优联合指法序列
  const lastRow = dp[m - 1]!;
  let bestLast = 0;
  for (let i = 1; i < lastRow.length; i += 1) {
    if (lastRow[i]! < lastRow[bestLast]!) {
      bestLast = i;
    }
  }

  const chosenCandIdx = new Array<number>(m).fill(0);
  chosenCandIdx[m - 1] = bestLast;
  for (let aIdx = m - 1; aIdx >= 1; aIdx -= 1) {
    chosenCandIdx[aIdx - 1] = back[aIdx]![chosenCandIdx[aIdx]!]!;
  }

  const out: (readonly FingerNoteTarget[])[] = pitchesByStep.map(() => []);
  let prevLead: FingerNoteTarget | undefined;

  for (let aIdx = 0; aIdx < m; aIdx += 1) {
    const stepIdx = activeStepIndices[aIdx]!;
    if (activeBreaks.has(aIdx)) {
      prevLead = undefined;
    }
    const rawTargets = candidatesByActive[aIdx]![chosenCandIdx[aIdx]!]!.targets;
    const leadIdx = hand === 'R' ? rawTargets.length - 1 : 0;

    const annotated: FingerNoteTarget[] = rawTargets.map((n, idx) => {
      if (idx === leadIdx && prevLead !== undefined) {
        const ds = n.midi - prevLead.midi;
        const df = hand === 'R' ? n.finger - prevLead.finger : prevLead.finger - n.finger;
        if (ds !== 0 && ((ds > 0 && df < 0) || (ds < 0 && df > 0))) {
          return { ...n, gesture: 'cross' };
        }
        if (ds !== 0 && Math.abs(ds) <= 16) {
          if (prevLead.finger === n.finger) {
            return { ...n, gesture: 'stretch' };
          }
          const span = getScaledPairSpan(prevLead.finger, n.finger, handSize);
          if (Math.abs(ds) > span.maxComf) {
            return { ...n, gesture: 'stretch' };
          }
        }
      }
      return n;
    });

    out[stepIdx] = annotated;
    prevLead = annotated[leadIdx];
  }

  return out;
}

/**
 * 统一求解整条单手复调序列：
 * - `classic-v2`（默认）：先贪心固定和弦指法，再跑单音二阶 Viterbi DP；
 * - `ergonomic-v3`：单音与多音和弦联合 Beam/Viterbi DP（支持手型尺寸与 2D 物理距离）。
 */
function solvePolyphonicHandSequence(
  hand: Hand,
  pitchesByStep: readonly (readonly number[])[],
  rootMidi: number,
  phraseBreakStepIndices: ReadonlySet<number>,
  durBeatsByStep: readonly number[],
  engine: CoreFingeringEngineId = 'classic-v2',
  handSize: HandSize = 'medium',
): (readonly FingerNoteTarget[])[] {
  if (engine === 'ergonomic-v3') {
    return solveJointPolyphonicHandSequence(
      hand,
      pitchesByStep,
      rootMidi,
      phraseBreakStepIndices,
      durBeatsByStep,
      handSize,
    );
  }

  const activeStepIndices: number[] = [];
  const leadMidis: number[] = [];
  const leadDurs: number[] = [];
  const chordExtras: number[] = [];
  const activeBreaks = new Set<number>();

  for (let s = 0; s < pitchesByStep.length; s += 1) {
    const trimmed = trimHandChordPitches(hand, pitchesByStep[s]!);
    if (trimmed.length === 0) continue;
    if (phraseBreakStepIndices.has(s) && activeStepIndices.length > 0) {
      activeBreaks.add(activeStepIndices.length);
    }
    activeStepIndices.push(s);
    const leadMidi = hand === 'R' ? trimmed[trimmed.length - 1]! : trimmed[0]!;
    leadMidis.push(leadMidi);
    leadDurs.push(durBeatsByStep[s] ?? 1);
    chordExtras.push(Math.max(0, trimmed.length - 1));
  }

  if (activeStepIndices.length === 0) {
    return pitchesByStep.map(() => []);
  }

  // 第一遍：先对所有多音和弦步求解剖学最优指型，并把外声部手指固定为锚点喂给 Viterbi DP
  const chordSolutions = new Map<number, FingerNoteTarget[]>();
  const pinnedFingers: (Finger | undefined)[] = new Array<Finger | undefined>(
    activeStepIndices.length,
  ).fill(undefined);

  let prevChordLead: { midi: number; finger: Finger } | undefined;
  for (let aIdx = 0; aIdx < activeStepIndices.length; aIdx += 1) {
    if (activeBreaks.has(aIdx)) {
      prevChordLead = undefined;
    }
    const stepIdx = activeStepIndices[aIdx]!;
    const trimmed = trimHandChordPitches(hand, pitchesByStep[stepIdx]!);
    if (trimmed.length >= 2) {
      const solved = solveAnatomicalChordFingering(hand, trimmed, prevChordLead, handSize);
      chordSolutions.set(aIdx, solved);
      const leadTarget = hand === 'R' ? solved[solved.length - 1]! : solved[0]!;
      pinnedFingers[aIdx] = leadTarget.finger;
      prevChordLead = { midi: leadTarget.midi, finger: leadTarget.finger };
    }
  }

  const singleSolved = assignSingleHandFingering(hand, leadMidis, rootMidi, false, {
    pinnedFingers,
    phraseBreakIndices: activeBreaks,
    durBeats: leadDurs,
    chordExtraCounts: chordExtras,
    engine,
    handSize,
  });

  // 第二遍：结合相邻单音的真实 DP 指号微调和弦手型，确保单音→和弦→单音过渡完全顺手
  const out: (readonly FingerNoteTarget[])[] = pitchesByStep.map(() => []);
  for (let aIdx = 0; aIdx < activeStepIndices.length; aIdx += 1) {
    const stepIdx = activeStepIndices[aIdx]!;
    const trimmed = trimHandChordPitches(hand, pitchesByStep[stepIdx]!);
    if (trimmed.length === 1) {
      out[stepIdx] = [singleSolved[aIdx]!];
    } else {
      const prevTarget =
        aIdx > 0 && !activeBreaks.has(aIdx) ? singleSolved[aIdx - 1] : undefined;
      const refined =
        prevTarget !== undefined
          ? solveAnatomicalChordFingering(
              hand,
              trimmed,
              {
                midi: prevTarget.midi,
                finger: prevTarget.finger,
              },
              handSize,
            )
          : (chordSolutions.get(aIdx) ?? solveAnatomicalChordFingering(hand, trimmed, undefined, handSize));
      out[stepIdx] = refined;
    }
  }
  return out;
}

interface TaggedPitchItem {
  readonly midi: number;
  readonly role: TrackRole;
  readonly vel: number;
}

interface HandSplitContext {
  prevLhMax?: number;
  prevRhMin?: number;
}

/**
 * 将同一时刻落下的多轨音簇动态分离到左手与右手，绝不交叉双手，且每手优雅落在各自人体工学八度把位内。
 */
function splitClusterIntoHands(
  items: readonly TaggedPitchItem[],
  ctx?: HandSplitContext,
): { readonly lh: readonly number[]; readonly rh: readonly number[] } {
  if (items.length === 0) return { lh: [], rh: [] };

  const byMidi = new Map<number, TaggedPitchItem>();
  for (const it of items) {
    const prev = byMidi.get(it.midi);
    if (
      prev === undefined ||
      (it.role === 'melody' && prev.role !== 'melody') ||
      (it.role === prev.role && it.vel > prev.vel)
    ) {
      byMidi.set(it.midi, it);
    }
  }
  const sorted = [...byMidi.values()].sort((a, b) => a.midi - b.midi);
  const k = sorted.length;

  if (k === 1) {
    const only = sorted[0]!;
    if (only.role === 'melody') {
      if (ctx !== undefined) ctx.prevRhMin = only.midi;
      return { lh: [], rh: [only.midi] };
    }
    const splitPivot =
      ctx?.prevLhMax !== undefined && ctx?.prevRhMin !== undefined
        ? Math.min(62, Math.max(55, Math.round((ctx.prevLhMax + ctx.prevRhMin) / 2)))
        : 59;
    if (only.midi < splitPivot) {
      if (ctx !== undefined) ctx.prevLhMax = only.midi;
      return { lh: [only.midi], rh: [] };
    }
    if (ctx !== undefined) ctx.prevRhMin = only.midi;
    return { lh: [], rh: [only.midi] };
  }

  let bestSplit = 0;
  let bestScore = Infinity;

  for (let s = 0; s <= k; s += 1) {
    let score = 0;

    if (s > 0) {
      const lhLo = sorted[0]!.midi;
      const lhHi = sorted[s - 1]!.midi;
      const lhSpan = lhHi - lhLo;
      if (lhSpan > MAX_HAND_SPAN_SEMITONES) {
        score += (lhSpan - MAX_HAND_SPAN_SEMITONES) * 14;
      }
      if (lhHi > 64) {
        score += (lhHi - 64) * 3.0;
      }
      for (let i = 0; i < s; i += 1) {
        if (sorted[i]!.role === 'melody' && sorted[i]!.midi >= 54) {
          score += 45;
        }
      }
    }

    if (s < k) {
      const rhLo = sorted[s]!.midi;
      const rhHi = sorted[k - 1]!.midi;
      const rhSpan = rhHi - rhLo;
      if (rhSpan > MAX_HAND_SPAN_SEMITONES) {
        score += (rhSpan - MAX_HAND_SPAN_SEMITONES) * 14;
      }
      if (rhLo < 53) {
        score += (53 - rhLo) * 3.2;
      }
      if (rhLo < 48) {
        score += (48 - rhLo) * 8;
      }
    }

    if (s > 0 && s < k) {
      const gap = sorted[s]!.midi - sorted[s - 1]!.midi;
      if (gap < 2) {
        // 严禁把半音相邻（< 2 半音）的两个琴键拆给左右两手大拇指互撞
        score += 28;
      } else {
        score -= Math.min(14, gap) * 0.85;
      }
      // 鼓励低音区 (< 60) 归左手、中高音区 (>= 60) 归右手
      if (sorted[s - 1]!.midi < 60 && sorted[s]!.midi >= 58 && gap >= 2) {
        score -= 3.2;
      }
    } else if (s === 0 && sorted[0]!.midi < 55) {
      score += (55 - sorted[0]!.midi) * 2.4;
    } else if (s === k && sorted[k - 1]!.midi >= 62) {
      score += (sorted[k - 1]!.midi - 61) * 2.8;
    }

    if (score < bestScore) {
      bestScore = score;
      bestSplit = s;
    }
  }

  let lh = trimHandChordPitches(
    'L',
    sorted.slice(0, bestSplit).map((x) => x.midi),
  );
  let rh = trimHandChordPitches(
    'R',
    sorted.slice(bestSplit).map((x) => x.midi),
  );

  // 硬性双手防撞不变量：同时存在左右手音时，强制 max(LH) <= min(RH) - 2
  if (lh.length > 0 && rh.length > 0 && lh[lh.length - 1]! > rh[0]! - 2) {
    const union = [...new Set([...lh, ...rh])].sort((a, b) => a - b);
    if (union[union.length - 1]! - union[0]! <= MAX_HAND_SPAN_SEMITONES) {
      const med = medianOf(union, 60);
      if (med >= 57) {
        lh = [];
        rh = trimHandChordPitches('R', union);
      } else {
        lh = trimHandChordPitches('L', union);
        rh = [];
      }
    } else {
      const mutLh = [...lh];
      const mutRh = [...rh];
      while (
        mutLh.length > 0 &&
        mutRh.length > 0 &&
        mutLh[mutLh.length - 1]! > mutRh[0]! - 2
      ) {
        if (mutLh.length > 1) {
          mutLh.pop();
        } else if (mutRh.length > 1) {
          mutRh.shift();
        } else {
          mutLh.pop();
        }
      }
      lh = mutLh;
      rh = mutRh;
    }
  }

  if (lh.length >= 2) {
    lh = solveAnatomicalChordFingering('L', lh).map((t) => t.midi);
  }
  if (rh.length >= 2) {
    rh = solveAnatomicalChordFingering('R', rh).map((t) => t.midi);
  }

  if (ctx !== undefined) {
    if (lh.length > 0) ctx.prevLhMax = lh[lh.length - 1]!;
    if (rh.length > 0) ctx.prevRhMin = rh[0]!;
  }
  return { lh, rh };
}

// ── 调性、小节网格与和弦提取 ──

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

function parseKeyRootMidi(rawKey: string | undefined): number {
  if (rawKey === undefined) return 60;
  const trimmed = rawKey.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') return 60;
  const head = (trimmed.split(':')[0] ?? trimmed).trim();
  const match = /^([A-Ga-g])([#b♯♭]?)/.exec(head);
  if (match === null) return 60;
  const letter = (match[1] ?? 'C').toUpperCase();
  const accRaw = match[2] ?? '';
  const acc = accRaw === '♯' ? '#' : accRaw === '♭' ? 'B' : accRaw.toUpperCase();
  const pc = KEY_PITCH_CLASS[`${letter}${acc}`];
  return pc === undefined ? 60 : 60 + pc;
}

function normalizePieceId(rawId: string): string {
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return 'repertoire-piece';
  if (/^\d+$/.test(trimmed)) {
    return `pop909-${trimmed.padStart(3, '0')}`;
  }
  return trimmed;
}

function normalizeBarsPerPhrase(raw: RepertoireBarsPerPhrase | undefined): RepertoireBarsPerPhrase {
  if (raw === 1 || raw === 2 || raw === 4 || raw === 8) return raw;
  return 2;
}

function resolveTextureMode(
  requested: RepertoireTextureMode | undefined,
  handFocus: BlindHandFocus,
): RepertoireTextureMode {
  if (requested === 'melody' || requested === 'chords' || requested === 'full') {
    return requested;
  }
  return handFocus === 'rh' ? 'melody' : 'chords';
}

interface RawBarGroupWindow {
  readonly startBar: number;
  readonly endBar: number;
  startSec: number;
  endSec: number;
  readonly barCount: number;
  spanKind: 'vocal' | 'instrumental';
}

interface MelodicBreathCluster {
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * 提取主旋律音轨的起止簇序列，供乐句呼吸口与弱起吸附使用。
 */
function buildMelodicBreathClusters(
  notes: readonly RawMidiNoteEvent[],
): MelodicBreathCluster[] {
  const mel = notes.filter((n) => n.role === 'melody');
  const source = mel.length > 0 ? mel : notes.filter((n) => n.role === 'bridge');
  if (source.length === 0) return [];

  const sorted = [...source].sort((a, b) => a.startSec - b.startSec);
  const clusters: MelodicBreathCluster[] = [];
  let cStart = sorted[0]!.startSec;
  let cEnd = sorted[0]!.startSec + Math.max(0.02, sorted[0]!.durSec);

  for (let i = 1; i < sorted.length; i += 1) {
    const n = sorted[i]!;
    const nEnd = n.startSec + Math.max(0.02, n.durSec);
    if (n.startSec - cStart <= 0.06) {
      if (nEnd > cEnd) cEnd = nEnd;
    } else {
      clusters.push({ startSec: cStart, endSec: cEnd });
      cStart = n.startSec;
      cEnd = nEnd;
    }
  }
  clusters.push({ startSec: cStart, endSec: cEnd });
  return clusters;
}

function scoreBreathCut(
  prev: MelodicBreathCluster | undefined,
  cutSec: number,
  rawBarlineSec: number,
  quarterBeatSec: number,
): {
  readonly strength: number;
  readonly gapBeats: number;
  readonly ioiBeats: number;
  readonly prevDurBeats: number;
  readonly isFirstVocalEntry: boolean;
} {
  const isFirstVocalEntry = prev === undefined;
  const gapBeats = isFirstVocalEntry
    ? 3
    : Math.min(3, Math.max(0, cutSec - prev.endSec) / quarterBeatSec);
  const ioiBeats = isFirstVocalEntry
    ? 3
    : Math.min(3, Math.max(0, cutSec - prev.startSec) / quarterBeatSec);
  const prevDurBeats = isFirstVocalEntry
    ? 0
    : Math.min(2.2, Math.max(0, prev.endSec - prev.startSec) / quarterBeatSec);
  const distBeats = Math.abs(cutSec - rawBarlineSec) / quarterBeatSec;
  const barlineBonus = distBeats <= 0.12 ? 0.35 : 0;
  const strength =
    gapBeats * 3.6 +
    Math.max(0, prevDurBeats - 0.9) * 0.95 -
    distBeats * 0.35 +
    barlineBonus;
  return { strength, gapBeats, ioiBeats, prevDurBeats, isFirstVocalEntry };
}

/**
 * 基于 GTTM 呼吸间隔与弱起（anacrusis）规则，把相邻小节窗口的共享边界
 * 吸附到真实乐句起音前（允许向左吸收弱起音、向右保留句尾落拍）。
 */
function snapWindowsToMusicalBreaths(
  windows: RawBarGroupWindow[],
  notes: readonly RawMidiNoteEvent[],
  estimatedBpm: number,
  barsPerPhrase: RepertoireBarsPerPhrase,
): void {
  if (windows.length < 2 || notes.length === 0) return;

  const melClusters = buildMelodicBreathClusters(notes);
  if (melClusters.length === 0) return;

  const quarterBeatSec = 60 / Math.max(30, estimatedBpm);
  const maxFrac = barsPerPhrase === 1 ? 0.28 : 0.35;

  const hasNoteInRange = (startSec: number, endSec: number): boolean => {
    const lo = startSec - DOWNBEAT_ANTICIPATION_SEC;
    const hi = endSec - DOWNBEAT_ANTICIPATION_SEC;
    for (const n of notes) {
      if (n.startSec >= hi) return false;
      if (n.startSec >= lo) return true;
    }
    return false;
  };

  for (let k = 0; k < windows.length - 1; k += 1) {
    const leftWin = windows[k]!;
    const rightWin = windows[k + 1]!;
    const rawT = leftWin.endSec;

    // 1) 纯器乐 -> 纯器乐：保持干净小节线切分
    if (leftWin.spanKind === 'instrumental' && rightWin.spanKind === 'instrumental') {
      continue;
    }

    const maxLeft = Math.min(1.5 * quarterBeatSec, (rawT - leftWin.startSec) * maxFrac);
    const maxRight = Math.min(1.5 * quarterBeatSec, (rightWin.endSec - rawT) * maxFrac);
    const loT = Math.max(leftWin.startSec + 0.25, rawT - maxLeft);
    const hiT = Math.min(rightWin.endSec - 0.25, rawT + maxRight);
    if (hiT <= loT) continue;

    // 2) 人声 -> 纯器乐（主/副歌进入间奏或尾奏）：严禁向左拉入人声末尾，仅向右吸收 <=2 颗句尾落拍
    if (leftWin.spanKind === 'vocal' && rightWin.spanKind === 'instrumental') {
      const trailing: MelodicBreathCluster[] = [];
      let hasLaterMel = false;
      for (const c of melClusters) {
        if (c.startSec < rawT - DOWNBEAT_ANTICIPATION_SEC) continue;
        if (c.startSec >= rightWin.endSec - DOWNBEAT_ANTICIPATION_SEC) break;
        if (c.startSec <= hiT && trailing.length < 2) {
          trailing.push(c);
        } else {
          hasLaterMel = true;
          break;
        }
      }
      if (trailing.length > 0 && !hasLaterMel) {
        const lastTrailing = trailing[trailing.length - 1]!;
        const targetT = Math.min(hiT, lastTrailing.endSec + 0.04);
        const rightHadNotes = hasNoteInRange(rawT, rightWin.endSec);
        if (
          targetT > rawT + 0.04 &&
          (!rightHadNotes || hasNoteInRange(targetT, rightWin.endSec))
        ) {
          leftWin.endSec = targetT;
          rightWin.startSec = targetT;
        }
      }
      continue;
    }

    // 3) 纯器乐 -> 人声：只允许向左把弱起音拉出器乐段、并入人声首句
    const searchHi = leftWin.spanKind === 'instrumental' ? rawT : hiT;

    // 评估原小节线 rawT 的切分强度（若旋律音跨小节线延留则重罚）
    let rawStraddles = false;
    let rawPrev: MelodicBreathCluster | undefined;
    for (let i = 0; i < melClusters.length; i += 1) {
      const c = melClusters[i]!;
      if (c.startSec < rawT - 0.06 && c.endSec > rawT + 0.08) {
        rawStraddles = true;
      }
      if (c.startSec < rawT - DOWNBEAT_ANTICIPATION_SEC) {
        rawPrev = c;
      } else {
        break;
      }
    }
    const rawStrength = rawStraddles
      ? -1.5
      : scoreBreathCut(rawPrev, rawT, rawT, quarterBeatSec).strength;

    let best: {
      readonly t: number;
      readonly strength: number;
      readonly gapBeats: number;
      readonly ioiBeats: number;
      readonly prevDurBeats: number;
      readonly isFirstVocalEntry: boolean;
    } | null = null;

    for (let i = 0; i < melClusters.length; i += 1) {
      const curr = melClusters[i]!;
      if (curr.startSec < loT) continue;
      if (curr.startSec > searchHi) break;
      const prev = i > 0 ? melClusters[i - 1] : undefined;
      const scored = scoreBreathCut(prev, curr.startSec, rawT, quarterBeatSec);
      if (best === null || scored.strength > best.strength) {
        best = { t: curr.startSec, ...scored };
      }
    }

    if (best === null) continue;
    if (Math.abs(best.t - rawT) <= 0.06) continue;
    if (
      !(
        best.gapBeats >= 0.2 ||
        best.ioiBeats >= 1.3 ||
        best.prevDurBeats >= 1.4 ||
        best.isFirstVocalEntry
      )
    ) {
      continue;
    }
    if (best.strength < rawStrength + 0.45) continue;

    // 不允许把原本有音符的相邻窗口抽空
    const leftHadNotes = hasNoteInRange(leftWin.startSec, rawT);
    const rightHadNotes = hasNoteInRange(rawT, rightWin.endSec);
    if (leftHadNotes && !hasNoteInRange(leftWin.startSec, best.t)) continue;
    if (rightHadNotes && !hasNoteInRange(best.t, rightWin.endSec)) continue;

    leftWin.endSec = best.t;
    rightWin.startSec = best.t;
  }
}

function normalizeMusicalBeatsPerBar(
  metaBeatsPerBar: number | undefined,
  perfTimeSigNumerator: number,
  medianBarDurSec: number,
  initialBpm: number,
): number {
  if (
    metaBeatsPerBar !== undefined &&
    Number.isFinite(metaBeatsPerBar) &&
    metaBeatsPerBar >= 2 &&
    metaBeatsPerBar <= 12
  ) {
    return Math.round(metaBeatsPerBar);
  }

  if (medianBarDurSec > 0.35 && initialBpm > 20) {
    const impliedBeats = (medianBarDurSec * initialBpm) / 60;
    const rounded = Math.round(impliedBeats);
    if (
      rounded >= 2 &&
      rounded <= 12 &&
      (perfTimeSigNumerator < 2
        ? Math.abs(impliedBeats - rounded) <= 0.25
        : perfTimeSigNumerator === 2 && (rounded === 3 || rounded === 4 || rounded === 6)
          ? Math.abs(impliedBeats - rounded) <= 0.35
          : ((perfTimeSigNumerator === 3 && rounded === 6) ||
              (perfTimeSigNumerator === 4 && (rounded === 3 || rounded === 6))) &&
            Math.abs(impliedBeats - rounded) <= 0.25)
    ) {
      return rounded;
    }
  }

  if (
    Number.isFinite(perfTimeSigNumerator) &&
    perfTimeSigNumerator >= 2 &&
    perfTimeSigNumerator <= 12
  ) {
    return Math.round(perfTimeSigNumerator);
  }
  return 4;
}

function computeBarOffsetMs(
  sliceStartSec: number,
  sliceEndSec: number,
  sortedDownbeats: readonly number[],
  tempoScale: number,
): number {
  if (sortedDownbeats.length === 0) return 0;
  // 二分定位首个 >= sliceStartSec - DOWNBEAT_ANTICIPATION_SEC 的强拍
  const target = sliceStartSec - DOWNBEAT_ANTICIPATION_SEC;
  let lo = 0;
  let hi = sortedDownbeats.length - 1;
  let idx = sortedDownbeats.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDownbeats[mid]! >= target) {
      idx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const db = sortedDownbeats[idx];
  if (db === undefined || db >= sliceEndSec) return 0;
  const rawOffsetSec = Math.max(0, db - sliceStartSec);
  return Math.max(0, Math.round((rawOffsetSec / tempoScale) * 1000));
}

function buildBarGroupWindows(
  perf: RawMidiPerformance,
  meta: OpenRepertoireSongMeta,
  annotation: OpenRepertoireAnnotation | undefined,
  barsPerPhrase: RepertoireBarsPerPhrase,
): {
  readonly windows: readonly RawBarGroupWindow[];
  readonly estimatedBpm: number;
  readonly beatsPerBar: number;
  readonly sortedDownbeats: readonly number[];
  readonly medianBarDurSec: number;
} {
  const hasExternalDownbeats =
    annotation !== undefined && annotation.downbeats.length > 0;
  const rawDownbeats = hasExternalDownbeats
    ? annotation.downbeats
    : perf.inferredDownbeatsSec;
  let sortedDownbeats: number[] = [];
  for (const t of [...rawDownbeats].sort((a, b) => a - b)) {
    if (!Number.isFinite(t) || t < 0) continue;
    const prev = sortedDownbeats[sortedDownbeats.length - 1];
    if (prev === undefined || t - prev >= 0.08) {
      sortedDownbeats.push(t);
    }
  }

  const rawBarDeltas: number[] = [];
  for (let i = 1; i < sortedDownbeats.length; i += 1) {
    const dt = sortedDownbeats[i]! - sortedDownbeats[i - 1]!;
    if (dt >= 0.35 && dt <= 12) {
      rawBarDeltas.push(dt);
    }
  }
  const rawMedianBarDurSec =
    rawBarDeltas.length > 0 ? medianOf(rawBarDeltas, 0) : 0;

  // 若无外部标注且 SMF 拍号为误标的 1/4，则先按目标拍数（默认 4）把单拍网格合并为真实小节强拍
  const beatsPerBar = normalizeMusicalBeatsPerBar(
    meta.beatsPerBar,
    perf.timeSigNumerator,
    hasExternalDownbeats ? rawMedianBarDurSec : 0,
    perf.initialBpm || 92,
  );

  if (!hasExternalDownbeats && perf.timeSigNumerator < 2 && beatsPerBar >= 2 && sortedDownbeats.length >= beatsPerBar) {
    const grouped: number[] = [];
    for (let i = 0; i < sortedDownbeats.length; i += beatsPerBar) {
      grouped.push(sortedDownbeats[i]!);
    }
    sortedDownbeats = grouped;
  }

  const barDeltas: number[] = [];
  for (let i = 1; i < sortedDownbeats.length; i += 1) {
    const dt = sortedDownbeats[i]! - sortedDownbeats[i - 1]!;
    if (dt >= 0.35 && dt <= 12) {
      barDeltas.push(dt);
    }
  }

  const fallbackBpm =
    meta.bpm !== undefined && Number.isFinite(meta.bpm) && meta.bpm > 20
      ? meta.bpm
      : perf.initialBpm || 92;
  const medianBarDurSec =
    barDeltas.length > 0
      ? medianOf(barDeltas, (60 / fallbackBpm) * beatsPerBar)
      : (60 / fallbackBpm) * beatsPerBar;

  const inferredBpmFromBars =
    medianBarDurSec > 0 ? Math.round((60 * beatsPerBar) / medianBarDurSec) : fallbackBpm;
  const estimatedBpm = Math.max(
    30,
    Math.min(
      240,
      Math.round(
        meta.bpm !== undefined && Number.isFinite(meta.bpm) && meta.bpm > 20
          ? meta.bpm
          : inferredBpmFromBars,
      ),
    ),
  );

  if (sortedDownbeats.length === 0) {
    const maxSec = Math.max(medianBarDurSec, perf.durationSec);
    let t = 0;
    while (t < maxSec || sortedDownbeats.length === 0) {
      sortedDownbeats.push(t);
      t += medianBarDurSec;
      if (sortedDownbeats.length >= 2048) break;
    }
  } else {
    const lastNoteStart =
      perf.notes.length > 0 ? perf.notes[perf.notes.length - 1]!.startSec : 0;
    let tail = sortedDownbeats[sortedDownbeats.length - 1]!;
    while (
      lastNoteStart >= tail + medianBarDurSec * 1.15 &&
      sortedDownbeats.length < 2048
    ) {
      tail += medianBarDurSec;
      sortedDownbeats.push(tail);
    }
  }

  const firstDownbeat = sortedDownbeats[0]!;
  let firstBarStart = firstDownbeat;
  if (perf.notes.length > 0 && perf.notes[0]!.startSec < firstDownbeat) {
    firstBarStart = Math.min(firstBarStart, Math.max(0, perf.notes[0]!.startSec));
  }

  const windows: RawBarGroupWindow[] = [];
  const pushSpanWindows = (
    spanStartIdx: number,
    spanEndIdx: number,
    spanKind: 'vocal' | 'instrumental',
    melCountByBar?: Int32Array,
  ): void => {
    const spanLen = spanEndIdx - spanStartIdx + 1;
    const absorbTailBar =
      spanKind === 'vocal' &&
      barsPerPhrase >= 4 &&
      spanLen > barsPerPhrase &&
      spanLen % barsPerPhrase === 1 &&
      melCountByBar !== undefined &&
      melCountByBar[spanEndIdx]! <= 3;

    for (let b = spanStartIdx; b <= spanEndIdx; b += barsPerPhrase) {
      const startBar = b + 1;
      const isAbsorbedPenultimate = absorbTailBar && b + barsPerPhrase === spanEndIdx;
      const endIdx = isAbsorbedPenultimate
        ? spanEndIdx
        : Math.min(spanEndIdx, b + barsPerPhrase - 1);
      const endBar = endIdx + 1;
      const barCount = endBar - startBar + 1;
      const startSec = b === 0 ? firstBarStart : sortedDownbeats[b]!;
      const nextDownbeat = sortedDownbeats[endIdx + 1];
      const endSec =
        nextDownbeat !== undefined
          ? nextDownbeat
          : Math.max(
              sortedDownbeats[endIdx]! + medianBarDurSec,
              perf.durationSec + 0.02,
            );
      if (endSec > startSec + 0.05) {
        windows.push({ startBar, endBar, startSec, endSec, barCount, spanKind });
      }
      if (isAbsorbedPenultimate) break;
    }
  };

  const numBars = sortedDownbeats.length;
  const useStructuralPhasing =
    barsPerPhrase >= 2 && numBars >= Math.max(12, barsPerPhrase * 2);

  if (!useStructuralPhasing) {
    pushSpanWindows(0, numBars - 1, 'vocal');
    for (const w of windows) {
      let hasMel = false;
      const lo = w.startSec - DOWNBEAT_ANTICIPATION_SEC;
      const hi = w.endSec - DOWNBEAT_ANTICIPATION_SEC;
      for (const n of perf.notes) {
        if (n.startSec >= hi) break;
        if (n.startSec >= lo && n.role === 'melody') {
          hasMel = true;
          break;
        }
      }
      w.spanKind = hasMel ? 'vocal' : 'instrumental';
    }
  } else {
    // 1) 单遍扫描全曲音符统计每小节活动与人声起拍相对位置
    const anyCount = new Int32Array(numBars);
    const melCount = new Int32Array(numBars);
    const earliestMelRel = new Float64Array(numBars);
    earliestMelRel.fill(2);

    let barCursor = 0;
    for (const n of perf.notes) {
      while (
        barCursor + 1 < numBars &&
        n.startSec >= sortedDownbeats[barCursor + 1]! - DOWNBEAT_ANTICIPATION_SEC
      ) {
        barCursor += 1;
      }
      anyCount[barCursor] = anyCount[barCursor]! + 1;
      if (n.role === 'melody') {
        melCount[barCursor] = melCount[barCursor]! + 1;
        const barStart = sortedDownbeats[barCursor]!;
        const barEnd =
          barCursor + 1 < numBars
            ? sortedDownbeats[barCursor + 1]!
            : barStart + medianBarDurSec;
        const rel = (n.startSec - barStart) / Math.max(0.2, barEnd - barStart);
        if (rel < earliestMelRel[barCursor]!) {
          earliestMelRel[barCursor] = rel;
        }
      }
    }

    let firstActiveBar = 0;
    while (firstActiveBar < numBars && anyCount[firstActiveBar]! === 0) {
      firstActiveBar += 1;
    }
    if (firstActiveBar >= numBars) firstActiveBar = 0;

    // 2) 识别人声小节，并将紧接在主歌前的纯句末弱起小节视作非人声（交给呼吸口吸附并入主歌首句）
    const isVocalBar = new Uint8Array(numBars);
    for (let b = firstActiveBar; b < numBars; b += 1) {
      isVocalBar[b] = melCount[b]! > 0 ? 1 : 0;
    }
    for (let b = firstActiveBar; b < numBars - 1; b += 1) {
      if (isVocalBar[b] === 0) continue;
      const prevHasMel = b > firstActiveBar && melCount[b - 1]! > 0;
      const nextHasMel = melCount[b + 1]! > 0;
      if (!prevHasMel && nextHasMel && melCount[b]! <= 3 && earliestMelRel[b]! >= 0.62) {
        isVocalBar[b] = 0;
      }
    }

    // 3) 切分器乐段（前奏/尾奏及 >=2 小节的真间奏）与人声段，使主歌/副歌严格落在超小节相位上
    let firstVocal = -1;
    let lastVocal = -1;
    for (let b = firstActiveBar; b < numBars; b += 1) {
      if (isVocalBar[b] === 1) {
        if (firstVocal < 0) firstVocal = b;
        lastVocal = b;
      }
    }

    if (firstVocal < 0) {
      pushSpanWindows(firstActiveBar, numBars - 1, 'instrumental');
    } else {
      if (firstVocal > firstActiveBar) {
        pushSpanWindows(firstActiveBar, firstVocal - 1, 'instrumental');
      }

      let vocalRunStart = firstVocal;
      let b = firstVocal;
      while (b <= lastVocal) {
        if (isVocalBar[b] === 0) {
          let gapEnd = b;
          while (gapEnd <= lastVocal && isVocalBar[gapEnd] === 0) {
            gapEnd += 1;
          }
          const gapLen = gapEnd - b;
          if (gapLen >= 2) {
            if (b - 1 >= vocalRunStart) {
              pushSpanWindows(vocalRunStart, b - 1, 'vocal', melCount);
            }
            pushSpanWindows(b, gapEnd - 1, 'instrumental');
            vocalRunStart = gapEnd;
          }
          b = gapEnd;
        } else {
          b += 1;
        }
      }
      if (lastVocal >= vocalRunStart) {
        pushSpanWindows(vocalRunStart, lastVocal, 'vocal', melCount);
      }

      if (lastVocal + 1 < numBars) {
        pushSpanWindows(lastVocal + 1, numBars - 1, 'instrumental');
      }
    }
  }

  if (windows.length >= 2) {
    snapWindowsToMusicalBreaths(windows, perf.notes, estimatedBpm, barsPerPhrase);
  }

  return { windows, estimatedBpm, beatsPerBar, sortedDownbeats, medianBarDurSec };
}

const CHORD_SHARP_ROOTS: readonly string[] = [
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

const CHORD_FLAT_ROOTS: readonly string[] = [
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

const CHORD_FLAT_KEY_PCS = new Set([1, 3, 5, 6, 8, 10]);

function formatTransposedPitchClass(pc: number, targetKeyRoot: number): string {
  const normKeyPc = ((targetKeyRoot % 12) + 12) % 12;
  const names = CHORD_FLAT_KEY_PCS.has(normKeyPc) ? CHORD_FLAT_ROOTS : CHORD_SHARP_ROOTS;
  return names[((pc % 12) + 12) % 12] ?? 'C';
}

function transposeChordLabel(
  label: string,
  transposeSemitones: number,
  targetKeyRoot: number,
): string {
  if (transposeSemitones === 0) return label;
  const match = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(label);
  if (match === null) return label;
  const letter = (match[1] ?? 'C').toUpperCase();
  const accRaw = match[2] ?? '';
  const acc = accRaw === '♯' ? '#' : accRaw === '♭' ? 'B' : accRaw.toUpperCase();
  const rootPc = KEY_PITCH_CLASS[`${letter}${acc}`];
  if (rootPc === undefined) return label;

  const transposedRoot = formatTransposedPitchClass(rootPc + transposeSemitones, targetKeyRoot);
  let tail = match[3] ?? '';

  // 若斜杠后是音名（如 C/G、Am7/Bb），同步移调低音音名；若是 POP909 相对音程（如 /3、/5、/b7）则保持不变
  const slashIdx = tail.lastIndexOf('/');
  if (slashIdx >= 0) {
    const bassPart = tail.slice(slashIdx + 1);
    const bassMatch = /^([A-G])([#b♯♭]?)$/.exec(bassPart);
    if (bassMatch !== null) {
      const bLetter = bassMatch[1]!;
      const bAccRaw = bassMatch[2] ?? '';
      const bAcc = bAccRaw === '♯' ? '#' : bAccRaw === '♭' ? 'B' : bAccRaw.toUpperCase();
      const bPc = KEY_PITCH_CLASS[`${bLetter}${bAcc}`];
      if (bPc !== undefined) {
        const transposedBass = formatTransposedPitchClass(bPc + transposeSemitones, targetKeyRoot);
        tail = `${tail.slice(0, slashIdx + 1)}${transposedBass}`;
      }
    }
  }

  return `${transposedRoot}${tail}`;
}

function collectChordsForWindow(
  chords: OpenRepertoireAnnotation['chords'],
  startSec: number,
  endSec: number,
  transposeSemitones = 0,
  targetKeyRoot = 60,
): readonly string[] {
  if (chords === undefined || chords.length === 0) return [];
  const result: string[] = [];
  for (const entry of chords) {
    const cStart = entry[0];
    const cEnd = entry[1];
    const label = entry[2].trim();
    if (label.length === 0 || label === 'N' || label === 'X') continue;
    const overlap = Math.min(cEnd, endSec) - Math.max(cStart, startSec);
    if (overlap >= 0.1) {
      const formatted = transposeChordLabel(label, transposeSemitones, targetKeyRoot);
      if (result[result.length - 1] !== formatted) {
        result.push(formatted);
      }
    }
  }
  return result;
}

function lookupChordAtRawSec(
  chords: OpenRepertoireAnnotation['chords'],
  rawSec: number,
  barStartSec: number,
  barEndSec: number,
): string | null {
  if (chords === undefined || chords.length === 0) return null;

  let activeHit: string | null = null;
  let activeHitStart = -Infinity;
  let nearestHit: string | null = null;
  let nearestDist = Infinity;

  for (const entry of chords) {
    const cStart = entry[0];
    const cEnd = entry[1];
    const label = entry[2].trim();
    if (label.length === 0 || label === 'N' || label === 'X') continue;

    if (rawSec >= cStart - 0.045 && rawSec < cEnd + 0.02) {
      if (cStart >= activeHitStart) {
        activeHitStart = cStart;
        activeHit = label;
      }
    } else if (cEnd >= barStartSec - 0.05 && cStart <= barEndSec + 0.05) {
      const dist = rawSec < cStart ? cStart - rawSec : rawSec - cEnd;
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestHit = label;
      }
    }
  }

  return activeHit ?? nearestHit;
}

interface OnsetCluster {
  readonly startSec: number;
  readonly topNote: RawMidiNoteEvent;
  readonly bottomNote: RawMidiNoteEvent;
  readonly maxDurSec: number;
  /** 手指实际按键时长（剥离 CC64 延音踏板尾音，优先采用主旋律声部原始时值）。 */
  readonly fingerDurSec: number;
  readonly hasMelodyRole: boolean;
  readonly notes: readonly RawMidiNoteEvent[];
}

function computeClusterFingerDurSec(
  notes: readonly RawMidiNoteEvent[],
  topNote: RawMidiNoteEvent,
): number {
  let melRawMax = 0;
  for (const n of notes) {
    if (n.role === 'melody' && n.rawDurSec > melRawMax) {
      melRawMax = n.rawDurSec;
    }
  }
  const base = melRawMax > 0 ? melRawMax : topNote.rawDurSec;
  return Math.max(0.06, base);
}

function clusterSimultaneousNotes(
  notes: readonly RawMidiNoteEvent[],
  toleranceSec = SIMULTANEOUS_ONSET_SEC,
): OnsetCluster[] {
  if (notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);
  const clusters: OnsetCluster[] = [];
  let bucket: RawMidiNoteEvent[] = [sorted[0]!];

  const flush = (): void => {
    if (bucket.length === 0) return;
    let top = bucket[0]!;
    let bottom = bucket[0]!;
    let maxDur = 0;
    let hasMel = false;
    for (const n of bucket) {
      if (n.midi > top.midi || (n.midi === top.midi && n.durSec > top.durSec)) {
        top = n;
      }
      if (n.midi < bottom.midi || (n.midi === bottom.midi && n.durSec > bottom.durSec)) {
        bottom = n;
      }
      if (n.durSec > maxDur) maxDur = n.durSec;
      if (n.role === 'melody') hasMel = true;
    }
    clusters.push({
      startSec: bucket[0]!.startSec,
      topNote: top,
      bottomNote: bottom,
      maxDurSec: Math.max(0.08, maxDur),
      fingerDurSec: computeClusterFingerDurSec(bucket, top),
      hasMelodyRole: hasMel,
      notes: bucket,
    });
    bucket = [];
  };

  for (let i = 1; i < sorted.length; i += 1) {
    const curr = sorted[i]!;
    if (curr.startSec - bucket[0]!.startSec <= toleranceSec) {
      bucket.push(curr);
    } else {
      flush();
      bucket = [curr];
    }
  }
  flush();
  return clusters;
}

function paceTrebleClusters(
  clusters: readonly OnsetCluster[],
  winStartSec: number,
  winEndSec: number,
  maxSteps: number,
  minGapSec = 0.055,
): OnsetCluster[] {
  if (clusters.length === 0) return [];
  const deduped: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = deduped[deduped.length - 1];
    if (prev !== undefined && cl.startSec - prev.startSec < minGapSec) {
      if (cl.hasMelodyRole || cl.topNote.midi > prev.topNote.midi) {
        deduped[deduped.length - 1] = cl;
      }
    } else {
      deduped.push(cl);
    }
  }
  if (deduped.length <= maxSteps) return deduped;

  const span = Math.max(0.2, winEndSec - winStartSec);
  const slotDur = span / maxSteps;
  const bySlot = new Map<number, OnsetCluster>();
  for (const cl of deduped) {
    const slot = Math.max(
      0,
      Math.min(maxSteps - 1, Math.floor((cl.startSec - winStartSec) / slotDur)),
    );
    const existing = bySlot.get(slot);
    if (
      existing === undefined ||
      (cl.hasMelodyRole && !existing.hasMelodyRole) ||
      cl.topNote.midi > existing.topNote.midi
    ) {
      bySlot.set(slot, cl);
    }
  }
  return [...bySlot.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);
}

function selectBeatAnchoredBassClusters(
  clusters: readonly OnsetCluster[],
  winStartSec: number,
  winEndSec: number,
  barCount: number,
  maxPerBar = 6,
): OnsetCluster[] {
  if (clusters.length === 0) return [];
  const maxSteps = Math.max(1, barCount * maxPerBar);
  const span = Math.max(0.4, winEndSec - winStartSec);
  const minGapSec = Math.max(0.18, (span / barCount) / (maxPerBar + 0.6));

  const paced: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = paced[paced.length - 1];
    if (prev !== undefined && cl.startSec - prev.startSec < minGapSec) {
      if (cl.bottomNote.midi < prev.bottomNote.midi || cl.notes.length > prev.notes.length) {
        paced[paced.length - 1] = cl;
      }
    } else {
      paced.push(cl);
    }
  }

  if (paced.length <= maxSteps) {
    return paced;
  }

  const slotDur = span / maxSteps;
  const bySlot = new Map<number, OnsetCluster>();
  for (const cl of paced) {
    const slot = Math.max(
      0,
      Math.min(maxSteps - 1, Math.floor((cl.startSec - winStartSec) / slotDur)),
    );
    const existing = bySlot.get(slot);
    if (existing === undefined || cl.bottomNote.midi < existing.bottomNote.midi) {
      bySlot.set(slot, cl);
    }
  }
  return [...bySlot.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);
}

function pacePolyphonicClusters(
  clusters: readonly OnsetCluster[],
  winStartSec: number,
  winEndSec: number,
  maxSteps: number,
  minGapSec: number,
): OnsetCluster[] {
  if (clusters.length === 0) return [];
  const merged: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && cl.startSec - prev.startSec < minGapSec) {
      const combinedNotes = [...prev.notes, ...cl.notes];
      const top =
        cl.topNote.midi > prev.topNote.midi ? cl.topNote : prev.topNote;
      const bottom =
        cl.bottomNote.midi < prev.bottomNote.midi ? cl.bottomNote : prev.bottomNote;
      merged[merged.length - 1] = {
        startSec: prev.startSec,
        topNote: top,
        bottomNote: bottom,
        maxDurSec: Math.max(prev.maxDurSec, cl.maxDurSec),
        fingerDurSec: computeClusterFingerDurSec(combinedNotes, top),
        hasMelodyRole: prev.hasMelodyRole || cl.hasMelodyRole,
        notes: combinedNotes,
      };
    } else {
      merged.push(cl);
    }
  }
  if (merged.length <= maxSteps) return merged;

  const span = Math.max(0.2, winEndSec - winStartSec);
  const slotDur = span / maxSteps;
  const bySlot = new Map<number, OnsetCluster>();
  for (const cl of merged) {
    const slot = Math.max(
      0,
      Math.min(maxSteps - 1, Math.floor((cl.startSec - winStartSec) / slotDur)),
    );
    const prev = bySlot.get(slot);
    if (
      prev === undefined ||
      (cl.hasMelodyRole && !prev.hasMelodyRole) ||
      (cl.hasMelodyRole === prev.hasMelodyRole && cl.notes.length > prev.notes.length)
    ) {
      bySlot.set(slot, cl);
    }
  }
  return [...bySlot.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);
}

interface ExtractedRawStep {
  readonly rawStartSec: number;
  readonly rawDurSec: number;
  readonly lhRawDurSec?: number;
  readonly rhRawDurSec?: number;
  readonly lhMidis: readonly number[];
  readonly rhMidis: readonly number[];
}

interface VoiceMelodicSalience {
  readonly count: number;
  readonly distinctPitches: number;
  readonly maxPitchDominance: number;
  readonly rapidSamePitchRatio: number;
  readonly avgDurSec: number;
  readonly entropy: number;
  readonly coverageRatio: number;
}

function analyzeVoiceMelodicSalience(
  clusters: readonly OnsetCluster[],
  winStartSec: number,
  winEndSec: number,
  quarterBeatSec: number,
): VoiceMelodicSalience {
  const count = clusters.length;
  if (count === 0) {
    return {
      count: 0,
      distinctPitches: 0,
      maxPitchDominance: 0,
      rapidSamePitchRatio: 0,
      avgDurSec: 0,
      entropy: 0,
      coverageRatio: 0,
    };
  }

  const freq = new Map<number, number>();
  let rapidSame = 0;
  let durSum = 0;
  const rapidCutoffSec = Math.min(0.36, Math.max(0.24, quarterBeatSec * 0.72));
  let lastEndSec = clusters[0]!.startSec + clusters[0]!.topNote.durSec;

  for (let i = 0; i < count; i += 1) {
    const cl = clusters[i]!;
    const midi = cl.topNote.midi;
    freq.set(midi, (freq.get(midi) ?? 0) + 1);
    durSum += cl.topNote.durSec;
    const endSec = cl.startSec + cl.topNote.durSec;
    if (endSec > lastEndSec) lastEndSec = endSec;
    if (i > 0) {
      const prev = clusters[i - 1]!;
      if (
        midi === prev.topNote.midi &&
        cl.startSec - prev.startSec < rapidCutoffSec
      ) {
        rapidSame += 1;
      }
    }
  }

  let maxFreq = 0;
  let entropy = 0;
  for (const c of freq.values()) {
    if (c > maxFreq) maxFreq = c;
    const p = c / count;
    entropy -= p * Math.log2(p);
  }

  const span = Math.max(0.5, winEndSec - winStartSec);
  const covered = Math.max(0, lastEndSec - clusters[0]!.startSec);

  return {
    count,
    distinctPitches: freq.size,
    maxPitchDominance: maxFreq / count,
    rapidSamePitchRatio: count > 1 ? rapidSame / (count - 1) : 0,
    avgDurSec: durSum / count,
    entropy,
    coverageRatio: Math.min(1, covered / span),
  };
}

/**
 * 剥离古筝/竖琴刮奏（连续超短 <60ms 且相邻音间隔 <60ms 的滑奏音），
 * 防止刮奏音在副旋律显著度评分中虚高熵值。
 */
function stripGlissandoSweeps(
  notes: readonly RawMidiNoteEvent[],
): RawMidiNoteEvent[] {
  if (notes.length < 4) return [...notes];
  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);
  const kept: RawMidiNoteEvent[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i]!;
    if (curr.durSec < 0.06) {
      const prevDt = i > 0 ? curr.startSec - sorted[i - 1]!.startSec : Infinity;
      const nextDt =
        i + 1 < sorted.length ? sorted[i + 1]!.startSec - curr.startSec : Infinity;
      if (prevDt < 0.06 || nextDt < 0.06) {
        continue;
      }
    }
    kept.push(curr);
  }
  return kept;
}

/**
 * 当 `MELODY` 轨为单调快嘴/说唱/重复修饰音，而同窗 `BRIDGE` 轨承载真正歌唱副旋律时，
 * 自动切换到 `BRIDGE` 作为右手主旋律源（保留原 `sectionRole = 'melody'`）。
 */
function selectSalientMelodySource(
  melodyNotes: readonly RawMidiNoteEvent[],
  bridgeNotes: readonly RawMidiNoteEvent[],
  winStartSec: number,
  winEndSec: number,
  quarterBeatSec: number,
): { readonly clusters: OnsetCluster[]; readonly leadSourceRole: 'melody' | 'bridge' } {
  const melClusters = clusterSimultaneousNotes(melodyNotes);
  if (bridgeNotes.length < 4) {
    return { clusters: melClusters, leadSourceRole: 'melody' };
  }

  const mel = analyzeVoiceMelodicSalience(melClusters, winStartSec, winEndSec, quarterBeatSec);
  const isMonotoneChant =
    mel.count >= 6 &&
    (mel.maxPitchDominance >= 0.45 || mel.distinctPitches <= 3) &&
    mel.rapidSamePitchRatio >= 0.4 &&
    (mel.avgDurSec < 0.25 || mel.maxPitchDominance >= 0.75);

  if (!isMonotoneChant) {
    return { clusters: melClusters, leadSourceRole: 'melody' };
  }

  const cleanBridge = stripGlissandoSweeps(bridgeNotes);
  if (cleanBridge.length < 4) {
    return { clusters: melClusters, leadSourceRole: 'melody' };
  }
  const brClusters = clusterSimultaneousNotes(cleanBridge);
  const br = analyzeVoiceMelodicSalience(brClusters, winStartSec, winEndSec, quarterBeatSec);

  const bridgeIsSingingLead =
    br.count >= 4 &&
    br.distinctPitches >= 4 &&
    br.avgDurSec >= 0.14 &&
    br.coverageRatio >= 0.35 &&
    br.maxPitchDominance <= mel.maxPitchDominance - 0.12 &&
    br.rapidSamePitchRatio <= mel.rapidSamePitchRatio - 0.15 &&
    (br.entropy >= mel.entropy + 0.35 || br.avgDurSec >= mel.avgDurSec * 1.3);

  if (bridgeIsSingingLead) {
    return { clusters: brClusters, leadSourceRole: 'bridge' };
  }
  return { clusters: melClusters, leadSourceRole: 'melody' };
}

/**
 * 仅用于 `textureMode === 'melody'` 的轻度去噪：
 * 1) 合并 <90ms 同音抖动重触发；
 * 2) 过滤紧贴长结构邻音之前的瞬时倚音/装饰音；
 * 3) 对 >=4 连击的超快同音碎拍做温和节流（不影响正常 2–3 连音或八分重复音）。
 */
function cleanMelodyClusters(
  clusters: readonly OnsetCluster[],
  quarterBeatSec: number,
): OnsetCluster[] {
  if (clusters.length <= 2) return [...clusters];

  // 1) 同音微抖动合并
  const deduped: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = deduped[deduped.length - 1];
    if (
      prev !== undefined &&
      cl.topNote.midi === prev.topNote.midi &&
      cl.startSec - prev.startSec < 0.09
    ) {
      if (cl.topNote.durSec > prev.topNote.durSec || cl.topNote.rawDurSec > prev.topNote.rawDurSec) {
        const mergedTop: RawMidiNoteEvent = {
          ...prev.topNote,
          durSec: Math.max(prev.topNote.durSec, cl.topNote.durSec),
          rawDurSec: Math.max(prev.topNote.rawDurSec, cl.topNote.rawDurSec),
        };
        const mergedNotes = [...prev.notes, ...cl.notes];
        deduped[deduped.length - 1] = {
          ...prev,
          topNote: mergedTop,
          maxDurSec: Math.max(prev.maxDurSec, cl.maxDurSec),
          fingerDurSec: computeClusterFingerDurSec(mergedNotes, mergedTop),
          notes: mergedNotes,
        };
      }
      continue;
    }
    deduped.push(cl);
  }
  if (deduped.length <= 2) return deduped;

  // 2) 过滤瞬时倚音/滑音修饰音（保留至少 2 个音簇）
  const graceMaxDur = Math.min(0.085, quarterBeatSec * 0.22);
  const graceMaxGap = Math.min(0.11, quarterBeatSec * 0.28);
  const withoutGrace: OnsetCluster[] = [];
  for (let i = 0; i < deduped.length; i += 1) {
    const curr = deduped[i]!;
    const next = i + 1 < deduped.length ? deduped[i + 1] : undefined;
    const remainingCount = deduped.length - 1 - i;
    if (
      next !== undefined &&
      withoutGrace.length + remainingCount >= 2 &&
      curr.topNote.durSec < graceMaxDur &&
      next.startSec - curr.startSec <= graceMaxGap &&
      next.topNote.durSec >= curr.topNote.durSec * 1.8
    ) {
      const interval = Math.abs(next.topNote.midi - curr.topNote.midi);
      if (interval >= 1 && interval <= 4) {
        continue;
      }
    }
    withoutGrace.push(curr);
  }

  // 3) 极端十六分同音碎拍节流（仅针对 >=4 连击且短促的同音）
  const chatterGap = Math.min(0.16, quarterBeatSec * 0.35);
  const thinMinGap = quarterBeatSec * 0.48;
  const cleaned: OnsetCluster[] = [];
  let runMidi = -1;
  let runLen = 0;
  let lastKeptChatterSec = -Infinity;

  for (const cl of withoutGrace) {
    const midi = cl.topNote.midi;
    const prev = cleaned[cleaned.length - 1];
    if (midi === runMidi) {
      runLen += 1;
      const dtFromPrev = prev !== undefined ? cl.startSec - prev.startSec : Infinity;
      if (
        runLen >= 4 &&
        dtFromPrev < chatterGap &&
        cl.topNote.durSec < 0.14 &&
        cl.startSec - lastKeptChatterSec < thinMinGap
      ) {
        continue;
      }
    } else {
      runMidi = midi;
      runLen = 1;
    }
    cleaned.push(cl);
    lastKeptChatterSec = cl.startSec;
  }

  return cleaned.length > 0 ? cleaned : deduped;
}

/**
 * 纯伴奏窗口（`sectionRole === 'accompaniment'`）在 `melody` 模式下识别高音持续重复的
 * 修饰持续音（ostinato / pedal-point），改跟其下方实际流动的旋律内声部。
 */
function resolveAccompanimentLeadClusters(
  clusters: readonly OnsetCluster[],
  quarterBeatSec: number,
): OnsetCluster[] {
  if (clusters.length < 6) return [...clusters];

  const topFreq = new Map<number, number>();
  for (const cl of clusters) {
    const m = cl.topNote.midi;
    topFreq.set(m, (topFreq.get(m) ?? 0) + 1);
  }
  let domMidi = -1;
  let domCount = 0;
  for (const [m, c] of topFreq.entries()) {
    if (c > domCount) {
      domCount = c;
      domMidi = m;
    }
  }
  if (domCount / clusters.length < 0.5) return [...clusters];

  const innerPitches = new Set<number>();
  let innerClusterCount = 0;
  for (const cl of clusters) {
    let hasInner = false;
    for (const n of cl.notes) {
      if (n.midi >= 55 && n.midi < domMidi) {
        innerPitches.add(n.midi);
        hasInner = true;
      }
    }
    if (hasInner) innerClusterCount += 1;
  }
  if (innerClusterCount < 4 || innerPitches.size < 3) return [...clusters];

  const pingMaxDur = quarterBeatSec * 0.65;
  const resolved: OnsetCluster[] = [];
  for (const cl of clusters) {
    let innerTop: RawMidiNoteEvent | undefined;
    for (const n of cl.notes) {
      if (n.midi >= 55 && n.midi < domMidi) {
        if (
          innerTop === undefined ||
          n.midi > innerTop.midi ||
          (n.midi === innerTop.midi && n.durSec > innerTop.durSec)
        ) {
          innerTop = n;
        }
      }
    }
    if (innerTop !== undefined) {
      resolved.push({ ...cl, topNote: innerTop });
    } else if (cl.topNote.midi === domMidi && cl.topNote.durSec < pingMaxDur) {
      const prev = resolved[resolved.length - 1];
      if (prev !== undefined && prev.topNote.midi === domMidi) {
        continue;
      }
      if (resolved.length > 0) {
        continue;
      }
      resolved.push(cl);
    } else {
      resolved.push(cl);
    }
  }
  return resolved.length > 0 ? resolved : [...clusters];
}

interface BuiltSliceInternal {
  readonly phraseIndex: number;
  readonly phraseId: string;
  readonly startBar: number;
  readonly endBar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly chords: readonly string[];
  readonly sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  readonly leadSourceRole?: 'melody' | 'bridge';
  musicalSection: RepertoireMusicalSection;
  readonly noteCount: number;
  readonly difficulty: 1 | 2 | 3;
  isChorusHighlight: boolean;
  readonly rawNotes: readonly RawMidiNoteEvent[];
  readonly rawSteps: readonly ExtractedRawStep[];
}

function computeHandRawDurSec(
  notes: readonly RawMidiNoteEvent[],
  handMidis: readonly number[],
  transposeSemitones: number,
  preferMelodyRole: boolean,
  fallbackDurSec: number,
): number {
  if (handMidis.length === 0) return fallbackDurSec;
  const targetSet = new Set(handMidis);
  let melRawMax = 0;
  let anyRawMax = 0;
  for (const n of notes) {
    if (!targetSet.has(clampPianoMidi(n.midi + transposeSemitones))) continue;
    if (n.rawDurSec > anyRawMax) anyRawMax = n.rawDurSec;
    if (preferMelodyRole && n.role === 'melody' && n.rawDurSec > melRawMax) {
      melRawMax = n.rawDurSec;
    }
  }
  const best = melRawMax > 0 ? melRawMax : anyRawMax > 0 ? anyRawMax : fallbackDurSec;
  return Math.max(0.04, best);
}

function extractPolyphonicTextureSteps(
  win: RawBarGroupWindow,
  groupNotes: readonly RawMidiNoteEvent[],
  handFocus: BlindHandFocus,
  textureMode: 'chords' | 'full',
  transposeSemitones: number,
  sectionRole: RepertoireBarPhraseSlice['sectionRole'],
): {
  readonly sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  readonly steps: readonly ExtractedRawStep[];
} | null {
  const rawClusters = clusterSimultaneousNotes(
    groupNotes,
    textureMode === 'full' ? DEMO_CLUSTER_ONSET_SEC : SIMULTANEOUS_ONSET_SEC,
  );
  const paced =
    textureMode === 'full'
      ? pacePolyphonicClusters(rawClusters, win.startSec, win.endSec, win.barCount * 24, 0.042)
      : pacePolyphonicClusters(rawClusters, win.startSec, win.endSec, win.barCount * 14, 0.082);

  const splitCtx: HandSplitContext = {};
  const steps: ExtractedRawStep[] = [];

  for (const cl of paced) {
    const tagged: TaggedPitchItem[] = cl.notes.map((n) => ({
      midi: clampPianoMidi(n.midi + transposeSemitones),
      role: n.role,
      vel: n.velocity,
    }));
    const { lh, rh } = splitClusterIntoHands(tagged, splitCtx);

    if (handFocus === 'both') {
      if (lh.length > 0 || rh.length > 0) {
        const lhRawDurSec =
          lh.length > 0
            ? computeHandRawDurSec(cl.notes, lh, transposeSemitones, false, cl.fingerDurSec)
            : undefined;
        const rhRawDurSec =
          rh.length > 0
            ? computeHandRawDurSec(cl.notes, rh, transposeSemitones, true, cl.fingerDurSec)
            : undefined;
        steps.push({
          rawStartSec: cl.startSec,
          rawDurSec: cl.fingerDurSec,
          ...(lhRawDurSec === undefined ? {} : { lhRawDurSec }),
          ...(rhRawDurSec === undefined ? {} : { rhRawDurSec }),
          lhMidis: lh,
          rhMidis: rh,
        });
      }
    } else if (handFocus === 'rh') {
      // 右手多音和弦或原谱全音模式：提取属于右手声部的完整和弦/琶音（若纯低音引子无右手音，在 full 下兜底提取高八度或跳过）
      if (rh.length > 0) {
        const rhRawDurSec = computeHandRawDurSec(
          cl.notes,
          rh,
          transposeSemitones,
          true,
          cl.fingerDurSec,
        );
        steps.push({
          rawStartSec: cl.startSec,
          rawDurSec: rhRawDurSec,
          rhRawDurSec,
          lhMidis: [],
          rhMidis: rh,
        });
      }
    } else {
      // handFocus === 'lh'：保留左手完整八度/五度双音与琶音织体
      if (lh.length > 0) {
        const lhRawDurSec = computeHandRawDurSec(
          cl.notes,
          lh,
          transposeSemitones,
          false,
          cl.fingerDurSec,
        );
        steps.push({
          rawStartSec: cl.startSec,
          rawDurSec: lhRawDurSec,
          lhRawDurSec,
          lhMidis: lh,
          rhMidis: [],
        });
      }
    }
  }

  // 若单手聚焦（如 rh）碰到某段前奏音域略低被全分到另一手，回退把该段主干音交给当前手
  if (steps.length === 0 && paced.length > 0) {
    for (const cl of paced) {
      const pitches = cl.notes.map((n) => clampPianoMidi(n.midi + transposeSemitones));
      if (handFocus === 'rh') {
        const rh = trimHandChordPitches('R', pitches);
        if (rh.length > 0) {
          const rhRawDurSec = computeHandRawDurSec(
            cl.notes,
            rh,
            transposeSemitones,
            true,
            cl.fingerDurSec,
          );
          steps.push({ rawStartSec: cl.startSec, rawDurSec: rhRawDurSec, rhRawDurSec, lhMidis: [], rhMidis: rh });
        }
      } else if (handFocus === 'lh') {
        const lh = trimHandChordPitches('L', pitches);
        if (lh.length > 0) {
          const lhRawDurSec = computeHandRawDurSec(
            cl.notes,
            lh,
            transposeSemitones,
            false,
            cl.fingerDurSec,
          );
          steps.push({ rawStartSec: cl.startSec, rawDurSec: lhRawDurSec, lhRawDurSec, lhMidis: lh, rhMidis: [] });
        }
      }
    }
  }

  return steps.length > 0 ? { sectionRole, steps } : null;
}

function extractStepsForBarWindow(
  win: RawBarGroupWindow,
  groupNotes: readonly RawMidiNoteEvent[],
  handFocus: BlindHandFocus,
  textureMode: RepertoireTextureMode,
  transposeSemitones: number,
  includeIntroBars: boolean,
  quarterBeatSec: number,
): {
  readonly sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  readonly leadSourceRole?: 'melody' | 'bridge';
  readonly steps: readonly ExtractedRawStep[];
} | null {
  if (groupNotes.length === 0) return null;

  const melodyNotes = groupNotes.filter((n) => n.role === 'melody');
  const bridgeNotes = groupNotes.filter((n) => n.role === 'bridge');
  const pianoNotes = groupNotes.filter((n) => n.role === 'piano');
  const otherNotes = groupNotes.filter((n) => n.role === 'other');

  const isStrayVocalInInstrumental =
    melodyNotes.length > 0 &&
    melodyNotes.length <= 2 &&
    win.barCount >= 2 &&
    (bridgeNotes.length >= 6 || (bridgeNotes.length === 0 && pianoNotes.length >= 12));

  let sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  if (melodyNotes.length > 0 && !isStrayVocalInInstrumental) {
    sectionRole = 'melody';
  } else {
    if (!includeIntroBars) return null;
    sectionRole =
      bridgeNotes.length >= (isStrayVocalInInstrumental ? 6 : 1)
        ? 'intro-bridge'
        : 'accompaniment';
  }

  if (textureMode === 'chords' || textureMode === 'full') {
    return extractPolyphonicTextureSteps(
      win,
      groupNotes,
      handFocus,
      textureMode,
      transposeSemitones,
      sectionRole,
    );
  }

  // textureMode === 'melody'：智能选择歌唱主旋律声部，并过滤瞬时倚音/微抖动/高音持续修饰音
  let rhClusters: OnsetCluster[] = [];
  let leadSourceRole: 'melody' | 'bridge' | undefined;
  if (sectionRole === 'melody') {
    const selected = selectSalientMelodySource(
      melodyNotes,
      bridgeNotes,
      win.startSec,
      win.endSec,
      quarterBeatSec,
    );
    leadSourceRole = selected.leadSourceRole;
    rhClusters = cleanMelodyClusters(selected.clusters, quarterBeatSec);
  } else if (sectionRole === 'intro-bridge') {
    const rawBridgeClusters = paceTrebleClusters(
      clusterSimultaneousNotes(bridgeNotes),
      win.startSec,
      win.endSec,
      win.barCount * 16,
      0.055,
    );
    rhClusters = cleanMelodyClusters(rawBridgeClusters, quarterBeatSec);
  } else {
    const accompSource = [...pianoNotes, ...otherNotes];
    const treblePool = accompSource.filter((n) => n.midi >= 56);
    const rawAccompClusters = paceTrebleClusters(
      clusterSimultaneousNotes(treblePool.length > 0 ? treblePool : accompSource),
      win.startSec,
      win.endSec,
      win.barCount * 16,
      0.055,
    );
    rhClusters = cleanMelodyClusters(
      resolveAccompanimentLeadClusters(rawAccompClusters, quarterBeatSec),
      quarterBeatSec,
    );
  }

  // 统一计算简版单音模式下的双手骨架（保证 Stage 1 右手 + Stage 2 左手 === Stage 3 双手，绝不突然换键）
  const rhEvents = rhClusters.map((cl) => ({
    rawStartSec: cl.startSec,
    rawDurSec: cl.topNote.rawDurSec,
    midi: clampPianoMidi(cl.topNote.midi + transposeSemitones),
  }));

  const accompPool =
    pianoNotes.length > 0
      ? pianoNotes
      : otherNotes.length > 0
        ? otherNotes
        : bridgeNotes;
  const lowBassPool = accompPool.filter((n) => n.midi < 60);
  const bassCandidatePool =
    lowBassPool.length > 0 ? lowBassPool : accompPool.filter((n) => n.midi < 64);
  const bassClusters = selectBeatAnchoredBassClusters(
    clusterSimultaneousNotes(bassCandidatePool),
    win.startSec,
    win.endSec,
    win.barCount,
    5,
  );

  const combined: ExtractedRawStep[] = [];
  if (rhEvents.length === 0) {
    for (const cl of bassClusters) {
      combined.push({
        rawStartSec: cl.startSec,
        rawDurSec: cl.bottomNote.rawDurSec,
        lhRawDurSec: cl.bottomNote.rawDurSec,
        lhMidis: [clampPianoMidi(cl.bottomNote.midi + transposeSemitones)],
        rhMidis: [],
      });
    }
  } else {
    const pairedBassByRhIdx = new Map<number, { midi: number; durSec: number }>();
    const usedBassIndices = new Set<number>();

    for (let bIdx = 0; bIdx < bassClusters.length; bIdx += 1) {
      const bCl = bassClusters[bIdx]!;
      const lhMidi = clampPianoMidi(bCl.bottomNote.midi + transposeSemitones);
      let bestRhIdx = -1;
      let bestDt = Infinity;
      for (let rIdx = 0; rIdx < rhEvents.length; rIdx += 1) {
        const rhEv = rhEvents[rIdx]!;
        const dt = Math.abs(bCl.startSec - rhEv.rawStartSec);
        if (dt <= 0.065 && lhMidi <= rhEv.midi - 2 && dt < bestDt) {
          bestDt = dt;
          bestRhIdx = rIdx;
        }
      }
      if (bestRhIdx >= 0) {
        const existing = pairedBassByRhIdx.get(bestRhIdx);
        if (existing === undefined || lhMidi < existing.midi) {
          pairedBassByRhIdx.set(bestRhIdx, {
            midi: lhMidi,
            durSec: bCl.bottomNote.rawDurSec,
          });
        }
        usedBassIndices.add(bIdx);
      }
    }

    for (let rIdx = 0; rIdx < rhEvents.length; rIdx += 1) {
      const rhEv = rhEvents[rIdx]!;
      const paired = pairedBassByRhIdx.get(rIdx);
      if (paired !== undefined) {
        combined.push({
          rawStartSec: rhEv.rawStartSec,
          rawDurSec: rhEv.rawDurSec,
          lhRawDurSec: paired.durSec,
          rhRawDurSec: rhEv.rawDurSec,
          lhMidis: [paired.midi],
          rhMidis: [rhEv.midi],
        });
      } else {
        combined.push({
          rawStartSec: rhEv.rawStartSec,
          rawDurSec: rhEv.rawDurSec,
          rhRawDurSec: rhEv.rawDurSec,
          lhMidis: [],
          rhMidis: [rhEv.midi],
        });
      }
    }

    for (let bIdx = 0; bIdx < bassClusters.length; bIdx += 1) {
      if (usedBassIndices.has(bIdx)) continue;
      const bCl = bassClusters[bIdx]!;
      if (bCl.bottomNote.midi >= 60) continue;
      const lhMidi = clampPianoMidi(bCl.bottomNote.midi + transposeSemitones);
      let tooCloseOrCrossed = false;
      for (const rhEv of rhEvents) {
        const dt = Math.abs(bCl.startSec - rhEv.rawStartSec);
        if (dt < 0.14 || (dt < 0.6 && lhMidi > rhEv.midi - 2)) {
          tooCloseOrCrossed = true;
          break;
        }
      }
      if (!tooCloseOrCrossed) {
        combined.push({
          rawStartSec: bCl.startSec,
          rawDurSec: bCl.bottomNote.rawDurSec,
          lhRawDurSec: bCl.bottomNote.rawDurSec,
          lhMidis: [lhMidi],
          rhMidis: [],
        });
      }
    }

    combined.sort((a, b) => a.rawStartSec - b.rawStartSec);
  }

  if (handFocus === 'rh') {
    const rhSteps: ExtractedRawStep[] = combined
      .filter((s) => s.rhMidis.length > 0)
      .map((s) => {
        const dur = s.rhRawDurSec ?? s.rawDurSec;
        return {
          rawStartSec: s.rawStartSec,
          rawDurSec: dur,
          rhRawDurSec: dur,
          lhMidis: [],
          rhMidis: s.rhMidis,
        };
      });
    if (rhSteps.length === 0) return null;
    return {
      sectionRole,
      ...(leadSourceRole === undefined ? {} : { leadSourceRole }),
      steps: rhSteps,
    };
  }

  if (handFocus === 'lh') {
    const projectedLh: ExtractedRawStep[] = combined
      .filter((s) => s.lhMidis.length > 0)
      .map((s) => {
        const dur = s.lhRawDurSec ?? s.rawDurSec;
        return {
          rawStartSec: s.rawStartSec,
          rawDurSec: dur,
          lhRawDurSec: dur,
          lhMidis: s.lhMidis,
          rhMidis: [],
        };
      });
    // 严格保持 1 + 2 = 3：简版左手切片只投影 Stage 3（both）的 LH，不再兜底掺入高音区或 Stage 3 不存在的音
    if (projectedLh.length === 0) return null;
    return {
      sectionRole,
      ...(leadSourceRole === undefined ? {} : { leadSourceRole }),
      steps: projectedLh,
    };
  }

  // handFocus === 'both' + textureMode === 'melody'：直接返回同一套 combined（1 + 2 = 3）
  if (combined.length === 0) return null;
  return {
    sectionRole,
    ...(leadSourceRole === undefined ? {} : { leadSourceRole }),
    steps: combined,
  };
}

function scoreSliceDifficulty(
  rawSteps: readonly ExtractedRawStep[],
  durSec: number,
): { readonly noteCount: number; readonly difficulty: 1 | 2 | 3 } {
  let noteCount = 0;
  let maxPoly = 0;
  let blackCount = 0;
  let maxLeap = 0;
  let prevTop: number | null = null;

  for (const st of rawSteps) {
    const poly = st.lhMidis.length + st.rhMidis.length;
    noteCount += poly;
    if (poly > maxPoly) maxPoly = poly;
    for (const m of st.lhMidis) {
      if (isBlackMidi(m)) blackCount += 1;
    }
    for (const m of st.rhMidis) {
      if (isBlackMidi(m)) blackCount += 1;
    }
    const lead =
      st.rhMidis.length > 0
        ? st.rhMidis[st.rhMidis.length - 1]!
        : st.lhMidis[0];
    if (lead !== undefined) {
      if (prevTop !== null) {
        const leap = Math.abs(lead - prevTop);
        if (leap > maxLeap) maxLeap = leap;
      }
      prevTop = lead;
    }
  }

  const notesPerSec = noteCount / Math.max(0.8, durSec);
  const blackRatio = noteCount > 0 ? blackCount / noteCount : 0;

  let difficulty: 1 | 2 | 3;
  if (
    maxPoly >= 3 ||
    notesPerSec >= 3.6 ||
    (maxPoly >= 2 && notesPerSec >= 2.4) ||
    (maxLeap >= 10 && notesPerSec >= 2.2)
  ) {
    difficulty = 3;
  } else if (maxPoly <= 1 && notesPerSec <= 2.0 && maxLeap <= 7 && blackRatio <= 0.35) {
    difficulty = 1;
  } else {
    difficulty = 2;
  }

  return { noteCount, difficulty };
}

/**
 * 为全曲小节切片自动标注曲式段落（`intro` / `verse` / `chorus` / `interlude` / `outro`）与 `★ 副歌高潮` 精选标记：
 * - 基于人声轨道（`sectionRole === 'melody'`）在全曲起止位置精确切分前奏、间奏与尾奏；
 * - 对主旋律切片联合评估「高音区 75 分位抬升 + 原谱全轨织体能量密度 + 和弦循环复现度」识别副歌高潮段。
 */
function annotateMusicalSections(slices: BuiltSliceInternal[]): void {
  const n = slices.length;
  if (n === 0) return;

  let firstMel = -1;
  let lastMel = -1;
  for (let i = 0; i < n; i += 1) {
    if (slices[i]!.sectionRole === 'melody') {
      if (firstMel < 0) firstMel = i;
      lastMel = i;
    }
  }

  const vocalIndices: number[] = [];
  if (firstMel >= 0) {
    for (let i = 0; i < n; i += 1) {
      const sl = slices[i]!;
      if (sl.sectionRole === 'melody') {
        sl.musicalSection = 'verse';
        vocalIndices.push(i);
      } else if (i < firstMel) {
        sl.musicalSection = 'intro';
      } else if (i > lastMel) {
        sl.musicalSection = 'outro';
      } else {
        sl.musicalSection = 'interlude';
      }
    }
  } else {
    // 纯器乐曲（无独立 MELODY 轨）：首尾少量引子/尾奏，主体做主歌/副歌能量分段
    for (let i = 0; i < n; i += 1) {
      if (n >= 6 && i === 0) {
        slices[i]!.musicalSection = 'intro';
      } else if (n >= 6 && i === n - 1) {
        slices[i]!.musicalSection = 'outro';
      } else {
        slices[i]!.musicalSection = 'verse';
        vocalIndices.push(i);
      }
    }
  }

  if (vocalIndices.length === 0) return;
  if (vocalIndices.length <= 2) {
    const lastIdx = vocalIndices[vocalIndices.length - 1]!;
    slices[lastIdx]!.musicalSection = 'chorus';
    slices[lastIdx]!.isChorusHighlight = true;
    return;
  }

  const chordSigCounts = new Map<string, number>();
  const pitch75ByVocal: number[] = [];
  const energyByVocal: number[] = [];
  const chordSigByVocal: string[] = [];

  for (const idx of vocalIndices) {
    const sl = slices[idx]!;
    const melPitches = sl.rawNotes
      .filter((ev) => ev.role === 'melody')
      .map((ev) => ev.midi);
    const fallbackPitches =
      melPitches.length > 0 ? melPitches : sl.rawNotes.map((ev) => ev.midi);
    pitch75ByVocal.push(percentileOf(fallbackPitches, 0.75, 66));

    const span = Math.max(0.8, sl.endSec - sl.startSec);
    let velEnergy = 0;
    for (const ev of sl.rawNotes) {
      velEnergy += 0.5 + ev.velocity;
    }
    energyByVocal.push(velEnergy / span);

    const sig = sl.chords.slice(0, 2).join('|');
    chordSigByVocal.push(sig);
    if (sig.length > 0) {
      chordSigCounts.set(sig, (chordSigCounts.get(sig) ?? 0) + 1);
    }
  }

  const minP = Math.min(...pitch75ByVocal);
  const maxP = Math.max(...pitch75ByVocal);
  const spanP = Math.max(1, maxP - minP);

  const minE = Math.min(...energyByVocal);
  const maxE = Math.max(...energyByVocal);
  const spanE = Math.max(0.1, maxE - minE);

  const rawScores = vocalIndices.map((sliceIdx, k) => {
    const normP = (pitch75ByVocal[k]! - minP) / spanP;
    const normE = (energyByVocal[k]! - minE) / spanE;
    const sig = chordSigByVocal[k]!;
    const rep = sig.length > 0 ? Math.min(1, ((chordSigCounts.get(sig) ?? 1) - 1) / 2) : 0.3;
    const pos = n > 1 ? sliceIdx / (n - 1) : 0.5;
    const posBonus = pos >= 0.2 && pos <= 0.92 ? 0.08 : 0;
    return 0.54 * normP + 0.28 * normE + 0.1 * rep + posBonus;
  });

  // 在相邻主旋律句间做三点平滑，使完整 4–8 小节副歌段连续稳定不跳变
  const smoothed = rawScores.map((sc, k) => {
    const prevAdj =
      k > 0 && vocalIndices[k]! - vocalIndices[k - 1]! === 1 ? rawScores[k - 1]! : sc;
    const nextAdj =
      k + 1 < vocalIndices.length && vocalIndices[k + 1]! - vocalIndices[k]! === 1
        ? rawScores[k + 1]!
        : sc;
    return 0.22 * prevAdj + 0.56 * sc + 0.22 * nextAdj;
  });

  const sortedScores = [...smoothed].sort((a, b) => a - b);
  const cutoffIdx = Math.max(1, Math.floor(sortedScores.length * 0.62));
  const threshold = sortedScores[Math.min(sortedScores.length - 1, cutoffIdx)]!;
  const peakCutoff = sortedScores[Math.min(sortedScores.length - 1, Math.floor(sortedScores.length * 0.78))]!;

  let highlightCount = 0;
  let bestVocalOrd = 0;
  for (let k = 0; k < vocalIndices.length; k += 1) {
    if (smoothed[k]! > smoothed[bestVocalOrd]!) {
      bestVocalOrd = k;
    }
    const sl = slices[vocalIndices[k]!]!;
    if (smoothed[k]! >= threshold) {
      sl.musicalSection = 'chorus';
      if (smoothed[k]! >= peakCutoff) {
        sl.isChorusHighlight = true;
        highlightCount += 1;
      }
    }
  }

  if (highlightCount === 0) {
    const bestSlice = slices[vocalIndices[bestVocalOrd]!]!;
    bestSlice.musicalSection = 'chorus';
    bestSlice.isChorusHighlight = true;
  }
}

function detectPieceHands(notes: readonly RawMidiNoteEvent[]): 'rh' | 'lh' | 'both' {
  if (notes.length === 0) return 'rh';
  let hasMelodyOrTreble = false;
  let hasBassOrPiano = false;
  for (const n of notes) {
    if (n.role === 'melody' || n.midi >= 58) hasMelodyOrTreble = true;
    if (n.role === 'piano' || n.midi < 58) hasBassOrPiano = true;
    if (hasMelodyOrTreble && hasBassOrPiano) return 'both';
  }
  return hasMelodyOrTreble ? 'rh' : 'lh';
}

function buildStepAccompaniment(
  sliceNotes: readonly RawMidiNoteEvent[],
  step: ExtractedRawStep,
  winStartSec: number,
  winEndSec: number,
  handFocus: BlindHandFocus,
  transposeSemitones: number,
  rawEighthSec: number,
  leadSourceRole?: 'melody' | 'bridge',
): readonly AccompanyNoteEvent[] | undefined {
  if (handFocus === 'both') return undefined;
  const accompanyHand: Hand = handFocus === 'rh' ? 'L' : 'R';
  const playedSet = new Set<number>(handFocus === 'rh' ? step.rhMidis : step.lhMidis);
  const events: AccompanyNoteEvent[] = [];

  // 过滤早于本步起音容差（step.rawStartSec - 0.035s）的前置伴奏音，防止 step[0] 把此前多拍音符全部挤压到 offsetBeats=0 齐爆
  const minAllowedStartSec = Math.max(winStartSec, step.rawStartSec - SIMULTANEOUS_ONSET_SEC);

  for (const n of sliceNotes) {
    if (n.startSec < minAllowedStartSec || n.startSec >= winEndSec) continue;
    const transposed = clampPianoMidi(n.midi + transposeSemitones);

    if (
      playedSet.has(transposed) &&
      Math.abs(n.startSec - step.rawStartSec) <= SIMULTANEOUS_ONSET_SEC
    ) {
      continue;
    }

    if (handFocus === 'rh') {
      if (n.role === 'melody') continue;
      if (leadSourceRole === 'bridge' && n.role === 'bridge') continue;
      events.push({
        target: {
          midi: transposed,
          hand: accompanyHand,
          finger: 1,
          gesture: isBlackMidi(transposed) ? 'black' : 'home',
        },
        offsetBeats: Math.max(0, (n.startSec - step.rawStartSec) / rawEighthSec),
        durBeats: Math.max(0.25, n.durSec / rawEighthSec),
      });
    } else {
      if (n.role !== 'melody' && n.role !== 'bridge' && n.midi < 60) continue;
      events.push({
        target: {
          midi: transposed,
          hand: accompanyHand,
          finger: 1,
          gesture: isBlackMidi(transposed) ? 'black' : 'home',
        },
        offsetBeats: Math.max(0, (n.startSec - step.rawStartSec) / rawEighthSec),
        durBeats: Math.max(0.25, n.durSec / rawEighthSec),
      });
    }
  }

  return events.length > 0 ? events : undefined;
}

/**
 * 从任意原版音频切片事件流构建 100% 全音符 10 指演奏动画帧时间轴（`RepertoireDemoFrame[]`），
 * 覆盖 `MELODY` + `BRIDGE` + `PIANO` 全部和弦、分解琶音与踏板延音键位。
 */
function buildPolyphonicDemoFramesFromAudio(
  audioEvents: readonly RepertoireAudioSliceEvent[],
  baseStartMs: number,
  keyRoot: number,
  beatSec: number,
  handFocus: BlindHandFocus,
  fingeringEngine: CoreFingeringEngineId = 'classic-v2',
  handSize: HandSize = 'medium',
): readonly RepertoireDemoFrame[] {
  if (audioEvents.length === 0) return [];
  const sorted = [...audioEvents].sort((a, b) => a.atSec - b.atSec || a.midi - b.midi);

  interface DemoCluster {
    readonly atSec: number;
    readonly maxEndSec: number;
    readonly maxPhysicalHoldSec: number;
    readonly items: TaggedPitchItem[];
  }
  const clusters: DemoCluster[] = [];
  let bucket: RepertoireAudioSliceEvent[] = [sorted[0]!];

  const flush = (): void => {
    if (bucket.length === 0) return;
    const atSec = bucket[0]!.atSec;
    let maxEnd = atSec + 0.1;
    let maxHold = atSec + 0.12;
    const items: TaggedPitchItem[] = [];
    const maxHoldSpan = Math.max(1.15, beatSec * 4);
    for (const ev of bucket) {
      if (ev.atSec + ev.durSec > maxEnd) maxEnd = ev.atSec + ev.durSec;
      const physEnd = ev.atSec + Math.min(ev.durSec * 0.9, maxHoldSpan);
      if (physEnd > maxHold) maxHold = physEnd;
      items.push({ midi: ev.midi, role: ev.role, vel: ev.vel });
    }
    clusters.push({ atSec, maxEndSec: maxEnd, maxPhysicalHoldSec: maxHold, items });
    bucket = [];
  };

  for (let i = 1; i < sorted.length; i += 1) {
    const curr = sorted[i]!;
    if (curr.atSec - bucket[0]!.atSec <= DEMO_CLUSTER_ONSET_SEC) {
      bucket.push(curr);
    } else {
      flush();
      bucket = [curr];
    }
  }
  flush();

  const splitCtx: HandSplitContext = {};
  const lhByFrame: (readonly number[])[] = [];
  const rhByFrame: (readonly number[])[] = [];
  const durBeatsByFrame: number[] = [];

  for (let i = 0; i < clusters.length; i += 1) {
    const cl = clusters[i]!;
    const nextAt = i + 1 < clusters.length ? clusters[i + 1]!.atSec : cl.maxEndSec;
    const dtSec = Math.max(0.05, nextAt - cl.atSec);
    durBeatsByFrame.push(Math.max(0.25, Math.min(8, dtSec / Math.max(0.08, beatSec))));
    const { lh, rh } = splitClusterIntoHands(cl.items, splitCtx);
    lhByFrame.push(lh);
    rhByFrame.push(rh);
  }

  const lhFlat = lhByFrame.flat();
  const rhFlat = rhByFrame.flat();
  const lhRoot =
    lhFlat.length > 0 ? Math.min(...lhFlat.slice(0, 16)) : clampPianoMidi(keyRoot - 12);
  const rhRoot = rhFlat.length > 0 ? Math.min(...rhFlat.slice(0, 16)) : keyRoot;

  const emptyBreaks = new Set<number>();
  const lhSolved = solvePolyphonicHandSequence(
    'L',
    lhByFrame,
    lhRoot,
    emptyBreaks,
    durBeatsByFrame,
    fingeringEngine,
    handSize,
  );
  const rhSolved = solvePolyphonicHandSequence(
    'R',
    rhByFrame,
    rhRoot,
    emptyBreaks,
    durBeatsByFrame,
    fingeringEngine,
    handSize,
  );

  let activeLhHold: { targets: readonly FingerNoteTarget[]; untilSec: number } | null = null;
  let activeRhHold: { targets: readonly FingerNoteTarget[]; untilSec: number } | null = null;

  const frames: RepertoireDemoFrame[] = [];
  for (let i = 0; i < clusters.length; i += 1) {
    const cl = clusters[i]!;
    const nextAt = i + 1 < clusters.length ? clusters[i + 1]!.atSec : cl.maxEndSec;
    const startMs = baseStartMs + Math.max(0, Math.round(cl.atSec * 1000));
    const durMs = Math.max(35, Math.round((nextAt - cl.atSec) * 1000));

    let frameLh: readonly FingerNoteTarget[] = lhSolved[i]!;
    let frameRh: readonly FingerNoteTarget[] = rhSolved[i]!;

    if (frameLh.length > 0) {
      activeLhHold = { targets: frameLh, untilSec: cl.maxPhysicalHoldSec };
    } else if (activeLhHold !== null && cl.atSec < activeLhHold.untilSec) {
      frameLh = activeLhHold.targets;
    } else {
      activeLhHold = null;
    }

    if (frameRh.length > 0) {
      activeRhHold = { targets: frameRh, untilSec: cl.maxPhysicalHoldSec };
    } else if (activeRhHold !== null && cl.atSec < activeRhHold.untilSec) {
      frameRh = activeRhHold.targets;
    } else {
      activeRhHold = null;
    }

    // 倘若延续保持的另一手与当前新落键手发生 < 2 半音逼近，立即提前松开延续手让位
    if (
      frameLh.length > 0 &&
      frameRh.length > 0 &&
      frameLh[frameLh.length - 1]!.midi > frameRh[0]!.midi - 2
    ) {
      if (lhSolved[i]!.length === 0) {
        frameLh = [];
        activeLhHold = null;
      } else if (rhSolved[i]!.length === 0) {
        frameRh = [];
        activeRhHold = null;
      }
    }

    // 严格遵守 handFocus：单手模式下仅激活目标单手，对侧伴奏音降级进入 heldMidis 环境键位高亮
    const notes: FingerNoteTarget[] =
      handFocus === 'rh'
        ? [...frameRh]
        : handFocus === 'lh'
          ? [...frameLh]
          : [...frameLh, ...frameRh];

    const heldSet = new Set<number>();
    for (const it of cl.items) {
      heldSet.add(it.midi);
    }
    for (const n of frameLh) {
      heldSet.add(n.midi);
    }
    for (const n of frameRh) {
      heldSet.add(n.midi);
    }
    for (const ev of sorted) {
      if (ev.atSec > cl.atSec + DEMO_CLUSTER_ONSET_SEC) break;
      if (ev.atSec + ev.durSec > cl.atSec + 0.04) {
        heldSet.add(ev.midi);
      }
    }

    frames.push({
      startMs,
      durMs,
      notes,
      heldMidis: [...heldSet].sort((a, b) => a - b),
    });
  }

  return frames;
}

/**
 * 将无损解码的原始多轨 MIDI 与小节/和弦标注组装为盲听盲弹分解练习会话：
 * 支持 `1/2/4/8` 小节动态切片、`melody | chords | full` 三档织体密度、
 * 解剖学多指和弦手型求解、曲式段落与 `★ 副歌高潮` 标注，以及 10 指全音符原轨演奏动画时间轴。
 */
export function buildRepertoirePracticeSession(
  perf: RawMidiPerformance,
  meta: OpenRepertoireSongMeta,
  annotation?: OpenRepertoireAnnotation,
  options?: RepertoireBuildOptions,
): RepertoirePracticeSession {
  const barsPerPhrase = normalizeBarsPerPhrase(options?.barsPerPhrase);
  const handFocus: BlindHandFocus = options?.handFocus ?? 'rh';
  const textureMode = resolveTextureMode(options?.textureMode, handFocus);
  const fingeringEngine: CoreFingeringEngineId = options?.fingeringEngine ?? 'classic-v2';
  const handSize: HandSize = options?.handSize ?? 'medium';
  const transposeSemitones = Math.trunc(options?.transposeSemitones ?? 0);
  const tempoScale =
    options?.tempoScale !== undefined &&
    Number.isFinite(options.tempoScale) &&
    options.tempoScale > 0
      ? options.tempoScale
      : 1;
  const includeIntroBars = options?.includeIntroBars ?? true;
  const pieceId = normalizePieceId(meta.id);
  const keyRoot = clampPianoMidi(parseKeyRootMidi(meta.key) + transposeSemitones);
  const pieceHands = detectPieceHands(perf.notes);

  const { windows, estimatedBpm, beatsPerBar, sortedDownbeats } = buildBarGroupWindows(
    perf,
    meta,
    annotation,
    barsPerPhrase,
  );
  const rawEighthSec = 30 / estimatedBpm;
  const rawQuarterSec = 60 / estimatedBpm;
  const beatSec = rawEighthSec / tempoScale;

  // 按带 -25ms 抢拍容差的不交叠小节边界把全曲音符分桶
  const notesByWindow: RawMidiNoteEvent[][] = windows.map(() => []);
  let winCursor = 0;
  for (const note of perf.notes) {
    while (
      winCursor + 1 < windows.length &&
      note.startSec >= windows[winCursor]!.endSec - DOWNBEAT_ANTICIPATION_SEC
    ) {
      winCursor += 1;
    }
    if (windows.length > 0) {
      notesByWindow[winCursor]!.push(note);
    }
  }

  const allBuiltSlices: BuiltSliceInternal[] = [];
  for (let wIdx = 0; wIdx < windows.length; wIdx += 1) {
    const win = windows[wIdx]!;
    const groupNotes = notesByWindow[wIdx]!;
    const extracted = extractStepsForBarWindow(
      win,
      groupNotes,
      handFocus,
      textureMode,
      transposeSemitones,
      includeIntroBars,
      rawQuarterSec,
    );
    if (extracted === null || extracted.steps.length === 0) continue;
    const phraseIndex = allBuiltSlices.length;
    const phraseId = `${pieceId}_b${barsPerPhrase}_p${phraseIndex + 1}`;
    const chords = collectChordsForWindow(
      annotation?.chords,
      win.startSec,
      win.endSec,
      transposeSemitones,
      keyRoot,
    );
    const { noteCount, difficulty } = scoreSliceDifficulty(
      extracted.steps,
      win.endSec - win.startSec,
    );
    allBuiltSlices.push({
      phraseIndex,
      phraseId,
      startBar: win.startBar,
      endBar: win.endBar,
      startSec: win.startSec,
      endSec: win.endSec,
      chords,
      sectionRole: extracted.sectionRole,
      ...(extracted.leadSourceRole === undefined
        ? {}
        : { leadSourceRole: extracted.leadSourceRole }),
      musicalSection: 'verse',
      noteCount,
      difficulty,
      isChorusHighlight: false,
      rawNotes: groupNotes,
      rawSteps: extracted.steps,
    });
  }

  annotateMusicalSections(allBuiltSlices);

  const totalPhrases = allBuiltSlices.length;
  const allSlicesMeta: Omit<RepertoireBarPhraseSlice, 'startStep' | 'endStep'>[] =
    allBuiltSlices.map((s) => ({
      phraseIndex: s.phraseIndex,
      phraseId: s.phraseId,
      startBar: s.startBar,
      endBar: s.endBar,
      startSec: s.startSec,
      endSec: s.endSec,
      chords: s.chords,
      sectionRole: s.sectionRole,
      musicalSection: s.musicalSection,
      noteCount: s.noteCount,
      difficulty: s.difficulty,
      isChorusHighlight: s.isChorusHighlight,
      barOffsetMs: computeBarOffsetMs(s.startSec, s.endSec, sortedDownbeats, tempoScale),
    }));

  let selectedBuilt: BuiltSliceInternal[];
  if (options?.phraseIndices !== undefined && options.phraseIndices.length > 0) {
    const seen = new Set<number>();
    selectedBuilt = [];
    for (const idx of options.phraseIndices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < totalPhrases && !seen.has(idx)) {
        seen.add(idx);
        selectedBuilt.push(allBuiltSlices[idx]!);
      }
    }
  } else {
    selectedBuilt = [...allBuiltSlices];
  }

  const sliceVirtualOffsetSec: number[] = [];
  for (let m = 0; m < selectedBuilt.length; m += 1) {
    if (m === 0) {
      sliceVirtualOffsetSec.push(0);
    } else {
      const prev = selectedBuilt[m - 1]!;
      const curr = selectedBuilt[m]!;
      const isContiguous =
        curr.phraseIndex === prev.phraseIndex + 1 &&
        Math.abs(curr.startSec - prev.endSec) <= 0.05;
      if (isContiguous) {
        sliceVirtualOffsetSec.push(sliceVirtualOffsetSec[m - 1]! + (curr.startSec - prev.startSec));
      } else {
        sliceVirtualOffsetSec.push(sliceVirtualOffsetSec[m - 1]! + (prev.endSec - prev.startSec));
      }
    }
  }

  interface FlatStepRef {
    readonly sliceOrd: number;
    readonly sliceEndStep: number;
    readonly phraseIndex: number;
    readonly rawStep: ExtractedRawStep;
    readonly rawIoiSec: number;
    readonly lhRawIoiSec: number;
    readonly rhRawIoiSec: number;
    readonly nextStepInSliceIdx: number | null;
    readonly nextLhStepInSliceIdx: number | null;
    readonly nextRhStepInSliceIdx: number | null;
    readonly durBeats: number;
    readonly virtualStartSec: number;
    readonly accompany?: readonly AccompanyNoteEvent[];
  }

  const flatRefs: FlatStepRef[] = [];
  const sliceBreakSteps = new Set<number>();
  const slices: RepertoireBarPhraseSlice[] = [];
  const segments: FullSongSegment[] = [];

  for (let m = 0; m < selectedBuilt.length; m += 1) {
    const sl = selectedBuilt[m]!;
    const startStep = flatRefs.length;
    const predictedEndStep = startStep + sl.rawSteps.length;
    if (m > 0) {
      sliceBreakSteps.add(startStep);
    }
    const vOffset = sliceVirtualOffsetSec[m]!;

    // 预计算分句内每只手各自的下一次起音位置，确保双手独立时值绝不被对侧短音误截断
    const nSl = sl.rawSteps.length;
    const nextLhLocal: (number | null)[] = new Array<number | null>(nSl).fill(null);
    const nextRhLocal: (number | null)[] = new Array<number | null>(nSl).fill(null);
    let seenLh: number | null = null;
    let seenRh: number | null = null;
    for (let sIdx = nSl - 1; sIdx >= 0; sIdx -= 1) {
      nextLhLocal[sIdx] = seenLh;
      nextRhLocal[sIdx] = seenRh;
      const st = sl.rawSteps[sIdx]!;
      if (st.lhMidis.length > 0) seenLh = sIdx;
      if (st.rhMidis.length > 0) seenRh = sIdx;
    }

    for (let sIdx = 0; sIdx < sl.rawSteps.length; sIdx += 1) {
      const rawStep = sl.rawSteps[sIdx]!;
      const nextRawStart =
        sIdx + 1 < sl.rawSteps.length ? sl.rawSteps[sIdx + 1]!.rawStartSec : sl.endSec;
      const rawIoiSec = Math.max(0.04, nextRawStart - rawStep.rawStartSec);
      const lhNextLocalIdx = nextLhLocal[sIdx]!;
      const rhNextLocalIdx = nextRhLocal[sIdx]!;
      const lhNextStart =
        lhNextLocalIdx !== null ? sl.rawSteps[lhNextLocalIdx]!.rawStartSec : sl.endSec;
      const rhNextStart =
        rhNextLocalIdx !== null ? sl.rawSteps[rhNextLocalIdx]!.rawStartSec : sl.endSec;
      const lhRawIoiSec = Math.max(0.04, lhNextStart - rawStep.rawStartSec);
      const rhRawIoiSec = Math.max(0.04, rhNextStart - rawStep.rawStartSec);
      const ioiSec = Math.max(0.08, rawIoiSec);
      const durBeats = Math.max(
        0.25,
        Math.min(16, Math.round((ioiSec / rawEighthSec) * 4) / 4),
      );

      const accWinStart =
        sIdx === 0 ? rawStep.rawStartSec - SIMULTANEOUS_ONSET_SEC : rawStep.rawStartSec;
      const accWinEnd =
        sIdx + 1 < sl.rawSteps.length ? sl.rawSteps[sIdx + 1]!.rawStartSec : sl.endSec;
      const accompany = buildStepAccompaniment(
        sl.rawNotes,
        rawStep,
        accWinStart,
        accWinEnd,
        handFocus,
        transposeSemitones,
        rawEighthSec,
        sl.leadSourceRole,
      );

      flatRefs.push({
        sliceOrd: m,
        sliceEndStep: predictedEndStep,
        phraseIndex: sl.phraseIndex,
        rawStep,
        rawIoiSec,
        lhRawIoiSec,
        rhRawIoiSec,
        nextStepInSliceIdx: sIdx + 1 < nSl ? startStep + sIdx + 1 : null,
        nextLhStepInSliceIdx: lhNextLocalIdx !== null ? startStep + lhNextLocalIdx : null,
        nextRhStepInSliceIdx: rhNextLocalIdx !== null ? startStep + rhNextLocalIdx : null,
        durBeats,
        virtualStartSec: Math.max(0, vOffset + (rawStep.rawStartSec - sl.startSec)),
        ...(accompany === undefined ? {} : { accompany }),
      });
    }

    const endStep = flatRefs.length;
    const barOffsetMs = computeBarOffsetMs(sl.startSec, sl.endSec, sortedDownbeats, tempoScale);
    slices.push({
      phraseIndex: sl.phraseIndex,
      phraseId: sl.phraseId,
      startBar: sl.startBar,
      endBar: sl.endBar,
      startSec: sl.startSec,
      endSec: sl.endSec,
      chords: sl.chords,
      sectionRole: sl.sectionRole,
      musicalSection: sl.musicalSection,
      noteCount: sl.noteCount,
      difficulty: sl.difficulty,
      isChorusHighlight: sl.isChorusHighlight,
      startStep,
      endStep,
      barOffsetMs,
    });
    segments.push({
      phraseId: sl.phraseId,
      phraseIndex: sl.phraseIndex,
      startStep,
      endStep,
    });
  }

  const lhPitchesByStep = flatRefs.map((r) => r.rawStep.lhMidis);
  const rhPitchesByStep = flatRefs.map((r) => r.rawStep.rhMidis);
  const durBeatsByStep = flatRefs.map((r) => r.durBeats);

  const allLhFlat = lhPitchesByStep.flat();
  const allRhFlat = rhPitchesByStep.flat();
  const lhRoot =
    allLhFlat.length > 0 ? Math.min(...allLhFlat.slice(0, 16)) : clampPianoMidi(keyRoot - 12);
  const rhRoot = allRhFlat.length > 0 ? Math.min(...allRhFlat.slice(0, 16)) : keyRoot;

  const lhSolvedByStep = solvePolyphonicHandSequence(
    'L',
    lhPitchesByStep,
    lhRoot,
    sliceBreakSteps,
    durBeatsByStep,
    fingeringEngine,
    handSize,
  );
  const rhSolvedByStep = solvePolyphonicHandSequence(
    'R',
    rhPitchesByStep,
    rhRoot,
    sliceBreakSteps,
    durBeatsByStep,
    fingeringEngine,
    handSize,
  );

  const steps: BlindStep[] = flatRefs.map((ref, idx) => ({
    notes: [...lhSolvedByStep[idx]!, ...rhSolvedByStep[idx]!],
    durBeats: ref.durBeats,
    ...(ref.accompany === undefined ? {} : { accompany: ref.accompany }),
  }));

  const startMsByStep = flatRefs.map((ref) =>
    Math.max(0, Math.round((ref.virtualStartSec / tempoScale) * 1000)),
  );

  const stepTimings: RepertoireStepTiming[] = flatRefs.map((ref, stepIndex) => {
    // 步进练习时长以「真实手指按压时长」为基准并封顶于本步 IOI，
    // 保留休止符空隙同时彻底阻断 CC64 延音踏板或低音长音把短音进度条撑长数倍。
    const startMs = startMsByStep[stepIndex]!;
    const stepDurSec = Math.max(0.04, Math.min(ref.rawStep.rawDurSec, ref.rawIoiSec));
    const maxStepMs =
      ref.nextStepInSliceIdx !== null
        ? Math.max(16, startMsByStep[ref.nextStepInSliceIdx]! - startMs)
        : Math.max(16, Math.round((ref.rawIoiSec / tempoScale) * 1000));
    const durMs = Math.min(maxStepMs, Math.max(Math.min(40, maxStepMs), Math.round((stepDurSec / tempoScale) * 1000)));

    let lhDurMs: number | undefined;
    if (ref.rawStep.lhMidis.length > 0) {
      const lhDurSec = Math.max(
        0.04,
        Math.min(ref.rawStep.lhRawDurSec ?? ref.rawStep.rawDurSec, ref.lhRawIoiSec),
      );
      const maxLhMs =
        ref.nextLhStepInSliceIdx !== null
          ? Math.max(16, startMsByStep[ref.nextLhStepInSliceIdx]! - startMs)
          : Math.max(16, Math.round((ref.lhRawIoiSec / tempoScale) * 1000));
      lhDurMs = Math.min(maxLhMs, Math.max(Math.min(40, maxLhMs), Math.round((lhDurSec / tempoScale) * 1000)));
    }

    let rhDurMs: number | undefined;
    if (ref.rawStep.rhMidis.length > 0) {
      const rhDurSec = Math.max(
        0.04,
        Math.min(ref.rawStep.rhRawDurSec ?? ref.rawStep.rawDurSec, ref.rhRawIoiSec),
      );
      const maxRhMs =
        ref.nextRhStepInSliceIdx !== null
          ? Math.max(16, startMsByStep[ref.nextRhStepInSliceIdx]! - startMs)
          : Math.max(16, Math.round((ref.rhRawIoiSec / tempoScale) * 1000));
      rhDurMs = Math.min(maxRhMs, Math.max(Math.min(40, maxRhMs), Math.round((rhDurSec / tempoScale) * 1000)));
    }

    return {
      stepIndex,
      phraseIndex: ref.phraseIndex,
      rawStartSec: ref.rawStep.rawStartSec,
      rawDurSec: stepDurSec,
      startMs,
      durMs,
      ...(lhDurMs === undefined ? {} : { lhDurMs }),
      ...(rhDurMs === undefined ? {} : { rhDurMs }),
    };
  });

  const stepChords: readonly (string | null)[] = flatRefs.map((ref) => {
    const sl = selectedBuilt[ref.sliceOrd]!;
    return lookupChordAtRawSec(
      annotation?.chords,
      ref.rawStep.rawStartSec,
      sl.startSec,
      sl.endSec,
    );
  });

  const anchors: HandAnchor[] = [];
  if (allLhFlat.length > 0) {
    const minLh = Math.min(...allLhFlat);
    const maxLh = Math.max(...allLhFlat);
    anchors.push(buildHandAnchor('L', minLh, Math.max(7, maxLh - minLh)));
  }
  if (allRhFlat.length > 0) {
    const minRh = Math.min(...allRhFlat);
    const maxRh = Math.max(...allRhFlat);
    anchors.push(buildHandAnchor('R', minRh, Math.max(7, maxRh - minRh)));
  }
  if (anchors.length === 0) {
    const fallbackHand: Hand = handFocus === 'lh' ? 'L' : 'R';
    const fallbackRoot = fallbackHand === 'L' ? clampPianoMidi(keyRoot - 12) : keyRoot;
    anchors.push(buildHandAnchor(fallbackHand, fallbackRoot, 7));
  }

  let minStepMidi = Infinity;
  let maxStepMidi = -Infinity;
  for (const step of steps) {
    for (const n of step.notes) {
      if (n.midi < minStepMidi) minStepMidi = n.midi;
      if (n.midi > maxStepMidi) maxStepMidi = n.midi;
    }
  }
  const keyRange: readonly [number, number] =
    Number.isFinite(minStepMidi) && Number.isFinite(maxStepMidi)
      ? [
          Math.max(MIN_PIANO_MIDI, minStepMidi - 1),
          Math.min(MAX_PIANO_MIDI, Math.max(maxStepMidi + 1, minStepMidi + 13)),
        ]
      : [
          Math.max(MIN_PIANO_MIDI, keyRoot - 6),
          Math.min(MAX_PIANO_MIDI, keyRoot + 12),
        ];

  const plan: FullSongPlan = {
    pieceId,
    songId: meta.id,
    totalPhrases,
    segments,
    keyRoot,
    anchors,
    steps,
    keyRange,
    pieceHands,
  };

  const emitRawWindow = (
    rawWinStartSec: number,
    rawWinEndSec: number,
    virtualOriginOffsetSec: number,
    isLastSliceOfSong: boolean,
  ): RepertoireAudioSliceEvent[] => {
    const loBound = rawWinStartSec - DOWNBEAT_ANTICIPATION_SEC;
    const hiBound = isLastSliceOfSong
      ? rawWinEndSec + 0.05
      : rawWinEndSec - DOWNBEAT_ANTICIPATION_SEC;
    const out: RepertoireAudioSliceEvent[] = [];
    for (const n of perf.notes) {
      if (n.startSec < loBound) continue;
      if (n.startSec >= hiBound) break;
      const relRawSec = Math.max(0, n.startSec - rawWinStartSec) + virtualOriginOffsetSec;
      out.push({
        midi: clampPianoMidi(n.midi + transposeSemitones),
        atSec: relRawSec / tempoScale,
        durSec: Math.max(0.03, n.durSec / tempoScale),
        vel: n.velocity,
        role: n.role,
      });
    }
    return out;
  };

  const sliceRawAudioForPhrase = (
    phraseIndex: number,
  ): readonly RepertoireAudioSliceEvent[] => {
    if (phraseIndex < 0 || phraseIndex >= allBuiltSlices.length) return [];
    const target = allBuiltSlices[phraseIndex]!;
    const isLast = phraseIndex === allBuiltSlices.length - 1;
    const events = emitRawWindow(target.startSec, target.endSec, 0, isLast);
    events.sort((a, b) => a.atSec - b.atSec || a.midi - b.midi);
    return events;
  };

  const sliceRawAudioForSteps = (
    fromStep: number,
    toStepExclusive: number,
  ): readonly RepertoireAudioSliceEvent[] => {
    if (flatRefs.length === 0 || selectedBuilt.length === 0) return [];
    const lo = Math.max(0, Math.trunc(fromStep));
    const hi = Math.min(flatRefs.length, Math.trunc(toStepExclusive));
    if (lo >= hi) return [];

    const firstRef = flatRefs[lo]!;
    const lastRef = flatRefs[hi - 1]!;
    const mStart = firstRef.sliceOrd;
    const mEnd = lastRef.sliceOrd;

    const baseVirtualSec = firstRef.virtualStartSec;

    interface ContiguousBlock {
      readonly firstOrd: number;
      readonly lastOrd: number;
    }
    const blocks: ContiguousBlock[] = [];
    let blkFirst = mStart;
    for (let m = mStart + 1; m <= mEnd; m += 1) {
      const prev = selectedBuilt[m - 1]!;
      const curr = selectedBuilt[m]!;
      const isContig =
        curr.phraseIndex === prev.phraseIndex + 1 &&
        Math.abs(curr.startSec - prev.endSec) <= 0.05;
      if (!isContig) {
        blocks.push({ firstOrd: blkFirst, lastOrd: m - 1 });
        blkFirst = m;
      }
    }
    blocks.push({ firstOrd: blkFirst, lastOrd: mEnd });

    const combinedEvents: RepertoireAudioSliceEvent[] = [];
    for (const blk of blocks) {
      const firstSlice = selectedBuilt[blk.firstOrd]!;
      const lastSlice = selectedBuilt[blk.lastOrd]!;
      const lastSliceView = slices[blk.lastOrd]!;
      const blkVirtualStart = sliceVirtualOffsetSec[blk.firstOrd]!;

      const rawWinStart =
        blk.firstOrd === mStart
          ? firstSlice.startSec + (baseVirtualSec - blkVirtualStart)
          : firstSlice.startSec;

      let rawWinEnd: number;
      if (blk.lastOrd === mEnd && hi < lastSliceView.endStep) {
        const nextStepInSlice = flatRefs[hi]!;
        rawWinEnd = Math.max(rawWinStart + 0.05, nextStepInSlice.rawStep.rawStartSec);
      } else {
        rawWinEnd = Math.max(
          lastSlice.endSec,
          lastRef.rawStep.rawStartSec + DOWNBEAT_ANTICIPATION_SEC + 0.02,
        );
      }

      const virtualOriginOffset =
        blk.firstOrd === mStart ? 0 : Math.max(0, blkVirtualStart - baseVirtualSec);
      const isSongEnd = lastSlice.phraseIndex === allBuiltSlices.length - 1;
      const evs = emitRawWindow(rawWinStart, rawWinEnd, virtualOriginOffset, isSongEnd);
      combinedEvents.push(...evs);
    }

    combinedEvents.sort((a, b) => a.atSec - b.atSec || a.midi - b.midi);
    return combinedEvents;
  };

  const buildStepAlignedDemoFrames = (
    fromStep: number,
    toStepExclusive: number,
    sliceOriginSec: number | null,
  ): readonly RepertoireDemoFrame[] => {
    if (steps.length === 0) return [];
    const lo = Math.max(0, Math.trunc(fromStep));
    const hi = Math.min(steps.length, Math.trunc(toStepExclusive));
    if (lo >= hi) return [];

    const count = hi - lo;
    const frameStartMs: number[] = new Array<number>(count);
    const frameEndMsByHand: { midi: number; endMs: number }[][] = new Array(count);

    for (let k = 0; k < count; k += 1) {
      const stepIdx = lo + k;
      const timing = stepTimings[stepIdx]!;
      const startMs =
        sliceOriginSec === null
          ? timing.startMs
          : Math.max(0, Math.round(((flatRefs[stepIdx]!.rawStep.rawStartSec - sliceOriginSec) / tempoScale) * 1000));
      frameStartMs[k] = startMs;
      const stepNotes = steps[stepIdx]!.notes;
      frameEndMsByHand[k] = stepNotes.map((n) => ({
        midi: n.midi,
        endMs:
          startMs +
          (n.hand === 'L' ? (timing.lhDurMs ?? timing.durMs) : (timing.rhDurMs ?? timing.durMs)),
      }));
    }

    const frames: RepertoireDemoFrame[] = new Array(count);
    for (let k = 0; k < count; k += 1) {
      const stepIdx = lo + k;
      const currStartMs = frameStartMs[k]!;
      const currNotes = steps[stepIdx]!.notes;
      const heldSet = new Set<number>();
      for (const n of currNotes) {
        heldSet.add(n.midi);
      }
      for (let j = 0; j < k; j += 1) {
        const prevEnds = frameEndMsByHand[j]!;
        for (const entry of prevEnds) {
          if (entry.endMs > currStartMs) {
            heldSet.add(entry.midi);
          }
        }
      }
      frames[k] = {
        startMs: currStartMs,
        durMs: stepTimings[stepIdx]!.durMs,
        notes: currNotes,
        heldMidis: [...heldSet].sort((a, b) => a - b),
      };
    }

    return frames;
  };

  const demoStepsCache = new Map<string, readonly RepertoireDemoFrame[]>();
  const sliceDemoFramesForSteps = (
    fromStep: number,
    toStepExclusive: number,
  ): readonly RepertoireDemoFrame[] => {
    if (flatRefs.length === 0) return [];
    const lo = Math.max(0, Math.trunc(fromStep));
    const hi = Math.min(flatRefs.length, Math.trunc(toStepExclusive));
    if (lo >= hi) return [];
    const cacheKey = `${lo}:${hi}`;
    const hit = demoStepsCache.get(cacheKey);
    if (hit !== undefined) return hit;

    const frames = buildStepAlignedDemoFrames(lo, hi, null);
    demoStepsCache.set(cacheKey, frames);
    return frames;
  };

  const demoPhraseCache = new Map<number, readonly RepertoireDemoFrame[]>();
  const sliceDemoFramesForPhrase = (
    phraseIndex: number,
  ): readonly RepertoireDemoFrame[] => {
    const hit = demoPhraseCache.get(phraseIndex);
    if (hit !== undefined) return hit;
    const targetSlice = slices.find((s) => s.phraseIndex === phraseIndex);
    if (targetSlice !== undefined && targetSlice.endStep > targetSlice.startStep) {
      const frames = buildStepAlignedDemoFrames(
        targetSlice.startStep,
        targetSlice.endStep,
        targetSlice.startSec,
      );
      demoPhraseCache.set(phraseIndex, frames);
      return frames;
    }
    const rawAudio = sliceRawAudioForPhrase(phraseIndex);
    const frames = buildPolyphonicDemoFramesFromAudio(
      rawAudio,
      0,
      keyRoot,
      beatSec,
      handFocus,
      fingeringEngine,
      handSize,
    );
    demoPhraseCache.set(phraseIndex, frames);
    return frames;
  };

  const firstDownbeatOffsetMs = slices[0]?.barOffsetMs ?? 0;

  return {
    pieceId,
    estimatedBpm,
    beatSec,
    beatsPerBar,
    firstDownbeatOffsetMs,
    keyRoot,
    pieceHands,
    textureMode,
    totalPhrases,
    slices,
    allSlicesMeta,
    plan,
    stepTimings,
    stepChords,
    sliceRawAudioForSteps,
    sliceRawAudioForPhrase,
    sliceDemoFramesForSteps,
    sliceDemoFramesForPhrase,
  };
}
