/**
 * 开源原版钢琴曲库（如 GitHub POP909 全量原始多轨 MIDI）无损解码与按小节切分练习引擎（纯领域逻辑，零浏览器 API）。
 *
 * 核心职责：
 *   1. 全轨精确速度图（0xff 0x51 Tempo Map）与拍号（0xff 0x58）积分换算 `tick -> exact seconds`，
 *      严格对齐外部 `beat_midi.txt` / `chord_midi.txt` 时间戳，并在无外部标注时自动推导小节强拍；
 *   2. 按轨/通道追踪 CC64 延音踏板（`val >= 64` 踩下、`< 64` 抬起），还原真实钢琴踏板共鸣（上限 +3.5s 或同音重触发截断）；
 *   3. 按 1 / 2 / 4 / 8 小节粒度动态切分练习句，保留 88 键原八度真实音高（`21..108`，绝不八度挤压），
 *      全局求解 v2 人体工学 1..5 指法，并保证原版多轨音频切片与 `<canvas>` 手型动画毫秒级零漂移同步。
 */

import {
  assignSingleHandFingering,
  buildHandAnchor,
  isBlackMidi,
  type AccompanyNoteEvent,
  type BlindHandFocus,
  type BlindStep,
  type FingerNoteTarget,
  type FullSongPlan,
  type FullSongSegment,
  type Hand,
  type HandAnchor,
} from './fingering';

export type RepertoireBarsPerPhrase = 1 | 2 | 4 | 8;

export interface OpenRepertoireSongMeta {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly key?: string;
  readonly bpm?: number;
  readonly beatsPerBar?: number;
  readonly barCount?: number;
  readonly durationSec?: number;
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
  readonly startStep: number;
  readonly endStep: number;
}

export interface RepertoireStepTiming {
  readonly stepIndex: number;
  readonly phraseIndex: number;
  readonly rawStartSec: number;
  readonly rawDurSec: number;
  readonly startMs: number;
  readonly durMs: number;
}

export interface RepertoireAudioSliceEvent {
  readonly midi: number;
  readonly atSec: number;
  readonly durSec: number;
  readonly vel: number;
  readonly role: 'melody' | 'bridge' | 'piano' | 'other';
}

export interface RepertoireBuildOptions {
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  readonly handFocus?: BlindHandFocus;
  readonly transposeSemitones?: number;
  readonly tempoScale?: number;
  readonly includeIntroBars?: boolean;
  readonly phraseIndices?: readonly number[];
}

export interface RepertoirePracticeSession {
  readonly pieceId: string;
  readonly estimatedBpm: number;
  readonly beatSec: number;
  readonly keyRoot: number;
  readonly pieceHands: 'rh' | 'lh' | 'both';
  readonly totalPhrases: number;
  readonly slices: readonly RepertoireBarPhraseSlice[];
  readonly allSlicesMeta: readonly Omit<RepertoireBarPhraseSlice, 'startStep' | 'endStep'>[];
  readonly plan: FullSongPlan;
  readonly stepTimings: readonly RepertoireStepTiming[];
  sliceRawAudioForSteps(fromStep: number, toStepExclusive: number): readonly RepertoireAudioSliceEvent[];
  sliceRawAudioForPhrase(phraseIndex: number): readonly RepertoireAudioSliceEvent[];
}

const MIN_PIANO_MIDI = 21;
const MAX_PIANO_MIDI = 108;
const MAX_PEDAL_EXT_SEC = 3.5;
const DOWNBEAT_ANTICIPATION_SEC = 0.025;
const SIMULTANEOUS_ONSET_SEC = 0.035;

function clampPianoMidi(midi: number): number {
  return Math.max(MIN_PIANO_MIDI, Math.min(MAX_PIANO_MIDI, Math.round(midi)));
}

function medianOf(values: readonly number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? fallback;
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
        // 同音重触发：截断该音高正在延音踏板中悬停的上一颗余音，防止同键叠音浑浊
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

interface RawBarGroupWindow {
  readonly startBar: number;
  readonly endBar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly barCount: number;
}

function buildBarGroupWindows(
  perf: RawMidiPerformance,
  meta: OpenRepertoireSongMeta,
  annotation: OpenRepertoireAnnotation | undefined,
  barsPerPhrase: RepertoireBarsPerPhrase,
): {
  readonly windows: readonly RawBarGroupWindow[];
  readonly estimatedBpm: number;
  readonly medianBarDurSec: number;
} {
  const rawDownbeats =
    annotation !== undefined && annotation.downbeats.length > 0
      ? annotation.downbeats
      : perf.inferredDownbeatsSec;
  const sortedDownbeats: number[] = [];
  for (const t of [...rawDownbeats].sort((a, b) => a - b)) {
    if (!Number.isFinite(t) || t < 0) continue;
    const prev = sortedDownbeats[sortedDownbeats.length - 1];
    if (prev === undefined || t - prev >= 0.08) {
      sortedDownbeats.push(t);
    }
  }

  const beatsPerBar =
    meta.beatsPerBar !== undefined && Number.isFinite(meta.beatsPerBar) && meta.beatsPerBar >= 1
      ? meta.beatsPerBar
      : perf.timeSigNumerator || 4;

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
  const pickupFloor = Math.max(0, firstDownbeat - medianBarDurSec * 1.05);
  for (const n of perf.notes) {
    if (n.startSec >= firstDownbeat - DOWNBEAT_ANTICIPATION_SEC) break;
    if (n.startSec >= pickupFloor) {
      firstBarStart = Math.min(firstBarStart, n.startSec);
      break;
    }
  }

  const windows: RawBarGroupWindow[] = [];
  for (let b = 0; b < sortedDownbeats.length; b += barsPerPhrase) {
    const startBar = b + 1;
    const endIdx = Math.min(sortedDownbeats.length - 1, b + barsPerPhrase - 1);
    const endBar = endIdx + 1;
    const barCount = endBar - startBar + 1;
    const startSec = b === 0 ? firstBarStart : sortedDownbeats[b]!;
    const nextDownbeat = sortedDownbeats[b + barsPerPhrase];
    const endSec =
      nextDownbeat !== undefined
        ? nextDownbeat
        : Math.max(
            sortedDownbeats[endIdx]! + medianBarDurSec,
            perf.durationSec + 0.02,
          );
    if (endSec > startSec + 0.05) {
      windows.push({ startBar, endBar, startSec, endSec, barCount });
    }
  }

  return { windows, estimatedBpm, medianBarDurSec };
}

function collectChordsForWindow(
  chords: OpenRepertoireAnnotation['chords'],
  startSec: number,
  endSec: number,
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
      if (result[result.length - 1] !== label) {
        result.push(label);
      }
    }
  }
  return result;
}

interface OnsetCluster {
  readonly startSec: number;
  readonly topNote: RawMidiNoteEvent;
  readonly bottomNote: RawMidiNoteEvent;
  readonly notes: readonly RawMidiNoteEvent[];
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
    for (const n of bucket) {
      if (n.midi > top.midi || (n.midi === top.midi && n.durSec > top.durSec)) {
        top = n;
      }
      if (n.midi < bottom.midi || (n.midi === bottom.midi && n.durSec > bottom.durSec)) {
        bottom = n;
      }
    }
    clusters.push({
      startSec: bucket[0]!.startSec,
      topNote: top,
      bottomNote: bottom,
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

function downsampleTrebleClusters(
  clusters: readonly OnsetCluster[],
  winStartSec: number,
  winEndSec: number,
  maxSteps: number,
): OnsetCluster[] {
  if (clusters.length <= maxSteps) {
    const filtered: OnsetCluster[] = [];
    for (const cl of clusters) {
      const prev = filtered[filtered.length - 1];
      if (prev !== undefined && cl.startSec - prev.startSec < 0.085) {
        if (cl.topNote.midi > prev.topNote.midi) {
          filtered[filtered.length - 1] = cl;
        }
      } else {
        filtered.push(cl);
      }
    }
    return filtered;
  }

  const span = Math.max(0.2, winEndSec - winStartSec);
  const slotDur = span / maxSteps;
  const bySlot = new Map<number, OnsetCluster>();
  for (const cl of clusters) {
    const slot = Math.max(
      0,
      Math.min(maxSteps - 1, Math.floor((cl.startSec - winStartSec) / slotDur)),
    );
    const existing = bySlot.get(slot);
    if (
      existing === undefined ||
      cl.topNote.midi > existing.topNote.midi ||
      (cl.topNote.midi === existing.topNote.midi && cl.topNote.velocity > existing.topNote.velocity)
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
  maxPerBar = 5,
): OnsetCluster[] {
  if (clusters.length === 0) return [];
  const maxSteps = Math.max(1, barCount * maxPerBar);
  const span = Math.max(0.4, winEndSec - winStartSec);
  const minGapSec = Math.max(0.2, (span / barCount) / (maxPerBar + 0.6));

  const paced: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = paced[paced.length - 1];
    if (prev !== undefined && cl.startSec - prev.startSec < minGapSec) {
      if (cl.bottomNote.midi < prev.bottomNote.midi) {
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

interface ExtractedRawStep {
  readonly rawStartSec: number;
  readonly rawDurSec: number;
  readonly lhMidi?: number;
  readonly rhMidi?: number;
  readonly lhSource?: RawMidiNoteEvent;
  readonly rhSource?: RawMidiNoteEvent;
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
  readonly rawNotes: readonly RawMidiNoteEvent[];
  readonly rawSteps: readonly ExtractedRawStep[];
}

function extractStepsForBarWindow(
  win: RawBarGroupWindow,
  groupNotes: readonly RawMidiNoteEvent[],
  handFocus: BlindHandFocus,
  transposeSemitones: number,
  includeIntroBars: boolean,
): {
  readonly sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  readonly steps: readonly ExtractedRawStep[];
} | null {
  if (groupNotes.length === 0) return null;

  const melodyNotes = groupNotes.filter((n) => n.role === 'melody');
  const bridgeNotes = groupNotes.filter((n) => n.role === 'bridge');
  const pianoNotes = groupNotes.filter((n) => n.role === 'piano');
  const otherNotes = groupNotes.filter((n) => n.role === 'other');

  let sectionRole: RepertoireBarPhraseSlice['sectionRole'];
  if (melodyNotes.length > 0) {
    sectionRole = 'melody';
  } else {
    if (!includeIntroBars) return null;
    sectionRole = bridgeNotes.length > 0 ? 'intro-bridge' : 'accompaniment';
  }

  let rhClusters: OnsetCluster[] = [];
  if (sectionRole === 'melody') {
    rhClusters = clusterSimultaneousNotes(melodyNotes);
  } else if (sectionRole === 'intro-bridge') {
    rhClusters = downsampleTrebleClusters(
      clusterSimultaneousNotes(bridgeNotes),
      win.startSec,
      win.endSec,
      win.barCount * 8,
    );
  } else {
    const treblePool = [...pianoNotes, ...otherNotes].filter((n) => n.midi >= 58);
    rhClusters = downsampleTrebleClusters(
      clusterSimultaneousNotes(treblePool),
      win.startSec,
      win.endSec,
      win.barCount * 8,
    );
  }

  const rhEvents = rhClusters.map((cl) => ({
    rawStartSec: cl.startSec,
    rawDurSec: cl.topNote.durSec,
    midi: clampPianoMidi(cl.topNote.midi + transposeSemitones),
    source: cl.topNote,
  }));

  if (handFocus === 'rh') {
    if (rhEvents.length === 0) return null;
    return {
      sectionRole,
      steps: rhEvents.map((ev) => ({
        rawStartSec: ev.rawStartSec,
        rawDurSec: ev.rawDurSec,
        rhMidi: ev.midi,
        rhSource: ev.source,
      })),
    };
  }

  const accompPool =
    pianoNotes.length > 0
      ? pianoNotes
      : otherNotes.length > 0
        ? otherNotes
        : bridgeNotes;
  const lowBassPool = accompPool.filter((n) => n.midi < 60);

  if (handFocus === 'lh') {
    const lhSourcePool =
      lowBassPool.length > 0
        ? lowBassPool
        : accompPool.length > 0
          ? accompPool.filter((n) => n.midi < 72)
          : melodyNotes.filter((n) => n.midi < 65);
    const bassClusters = selectBeatAnchoredBassClusters(
      clusterSimultaneousNotes(lhSourcePool.length > 0 ? lhSourcePool : groupNotes),
      win.startSec,
      win.endSec,
      win.barCount,
      5,
    );
    if (bassClusters.length === 0) return null;
    return {
      sectionRole,
      steps: bassClusters.map((cl) => ({
        rawStartSec: cl.startSec,
        rawDurSec: cl.bottomNote.durSec,
        lhMidi: clampPianoMidi(cl.bottomNote.midi + transposeSemitones),
        lhSource: cl.bottomNote,
      })),
    };
  }

  // handFocus === 'both'：融合右手旋律与左手结构低音，严格保证双手齐奏步 lhMidi < rhMidi
  const bassCandidatePool =
    lowBassPool.length > 0 ? lowBassPool : accompPool.filter((n) => n.midi < 64);
  const bassClusters = selectBeatAnchoredBassClusters(
    clusterSimultaneousNotes(bassCandidatePool),
    win.startSec,
    win.endSec,
    win.barCount,
    5,
  );

  if (rhEvents.length === 0) {
    const bassOnly = bassClusters.filter((cl) => cl.bottomNote.midi < 60);
    if (bassOnly.length === 0) return null;
    return {
      sectionRole,
      steps: bassOnly.map((cl) => ({
        rawStartSec: cl.startSec,
        rawDurSec: cl.bottomNote.durSec,
        lhMidi: clampPianoMidi(cl.bottomNote.midi + transposeSemitones),
        lhSource: cl.bottomNote,
      })),
    };
  }

  const pairedBassByRhIdx = new Map<number, { midi: number; durSec: number; source: RawMidiNoteEvent }>();
  const usedBassIndices = new Set<number>();

  for (let bIdx = 0; bIdx < bassClusters.length; bIdx += 1) {
    const bCl = bassClusters[bIdx]!;
    const lhMidi = clampPianoMidi(bCl.bottomNote.midi + transposeSemitones);
    let bestRhIdx = -1;
    let bestDt = Infinity;
    for (let rIdx = 0; rIdx < rhEvents.length; rIdx += 1) {
      const rhEv = rhEvents[rIdx]!;
      const dt = Math.abs(bCl.startSec - rhEv.rawStartSec);
      if (dt <= 0.065 && lhMidi < rhEv.midi && dt < bestDt) {
        bestDt = dt;
        bestRhIdx = rIdx;
      }
    }
    if (bestRhIdx >= 0) {
      const existing = pairedBassByRhIdx.get(bestRhIdx);
      if (existing === undefined || lhMidi < existing.midi) {
        pairedBassByRhIdx.set(bestRhIdx, {
          midi: lhMidi,
          durSec: bCl.bottomNote.durSec,
          source: bCl.bottomNote,
        });
      }
      usedBassIndices.add(bIdx);
    }
  }

  const combined: ExtractedRawStep[] = [];
  for (let rIdx = 0; rIdx < rhEvents.length; rIdx += 1) {
    const rhEv = rhEvents[rIdx]!;
    const paired = pairedBassByRhIdx.get(rIdx);
    if (paired !== undefined) {
      combined.push({
        rawStartSec: rhEv.rawStartSec,
        rawDurSec: Math.max(rhEv.rawDurSec, paired.durSec),
        lhMidi: paired.midi,
        rhMidi: rhEv.midi,
        lhSource: paired.source,
        rhSource: rhEv.source,
      });
    } else {
      combined.push({
        rawStartSec: rhEv.rawStartSec,
        rawDurSec: rhEv.rawDurSec,
        rhMidi: rhEv.midi,
        rhSource: rhEv.source,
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
      if (dt < 0.14) {
        tooCloseOrCrossed = true;
        break;
      }
      if (dt < 0.6 && lhMidi >= rhEv.midi) {
        tooCloseOrCrossed = true;
        break;
      }
    }
    if (!tooCloseOrCrossed) {
      combined.push({
        rawStartSec: bCl.startSec,
        rawDurSec: bCl.bottomNote.durSec,
        lhMidi,
        lhSource: bCl.bottomNote,
      });
    }
  }

  combined.sort((a, b) => a.rawStartSec - b.rawStartSec);
  return { sectionRole, steps: combined };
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
): readonly AccompanyNoteEvent[] | undefined {
  if (handFocus === 'both') return undefined;
  const accompanyHand: Hand = handFocus === 'rh' ? 'L' : 'R';
  const events: AccompanyNoteEvent[] = [];

  for (const n of sliceNotes) {
    if (n.startSec < winStartSec || n.startSec >= winEndSec) continue;
    if (handFocus === 'rh') {
      if (n.role === 'melody') continue;
      if (n === step.rhSource) continue;
      const transposed = clampPianoMidi(n.midi + transposeSemitones);
      if (
        step.rhMidi !== undefined &&
        transposed === step.rhMidi &&
        Math.abs(n.startSec - step.rawStartSec) <= SIMULTANEOUS_ONSET_SEC
      ) {
        continue;
      }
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
      // handFocus === 'lh'：把主旋律与高音副旋律挂载为实时伴奏
      if (n.role !== 'melody' && n.role !== 'bridge') continue;
      if (n === step.lhSource) continue;
      const transposed = clampPianoMidi(n.midi + transposeSemitones);
      if (
        step.lhMidi !== undefined &&
        transposed === step.lhMidi &&
        Math.abs(n.startSec - step.rawStartSec) <= SIMULTANEOUS_ONSET_SEC
      ) {
        continue;
      }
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
 * 将无损解码的原始多轨 MIDI 与小节/和弦标注组装为盲听盲弹练习会话：
 * 支持 1/2/4/8 小节动态切片、右手原版主旋律 + 原轨钢琴伴奏 / 双手合奏 / 左手低音聚焦、
 * 12 调原八度真实移调、变速，以及与 `<canvas>` 双手动画 1ms 内严格对齐的原轨音频切片。
 */
export function buildRepertoirePracticeSession(
  perf: RawMidiPerformance,
  meta: OpenRepertoireSongMeta,
  annotation?: OpenRepertoireAnnotation,
  options?: RepertoireBuildOptions,
): RepertoirePracticeSession {
  const barsPerPhrase = normalizeBarsPerPhrase(options?.barsPerPhrase);
  const handFocus: BlindHandFocus = options?.handFocus ?? 'rh';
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

  const { windows, estimatedBpm } = buildBarGroupWindows(
    perf,
    meta,
    annotation,
    barsPerPhrase,
  );
  const rawEighthSec = 30 / estimatedBpm;
  const beatSec = rawEighthSec / tempoScale;

  // 按带 -25ms 抢拍容差的不交叠小节边界把全曲音符分桶，确保小节线前的真人分解和弦归入目标小节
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
      transposeSemitones,
      includeIntroBars,
    );
    if (extracted === null || extracted.steps.length === 0) continue;
    const phraseIndex = allBuiltSlices.length;
    const phraseId = `${pieceId}_b${barsPerPhrase}_p${phraseIndex + 1}`;
    const chords = collectChordsForWindow(annotation?.chords, win.startSec, win.endSec);
    allBuiltSlices.push({
      phraseIndex,
      phraseId,
      startBar: win.startBar,
      endBar: win.endBar,
      startSec: win.startSec,
      endSec: win.endSec,
      chords,
      sectionRole: extracted.sectionRole,
      rawNotes: groupNotes,
      rawSteps: extracted.steps,
    });
  }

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

  // 构建选中分句的连续/拼接虚拟原始秒级轴：连续分句保持绝对原始秒差，非连续错句特训无缝拼接不留空白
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

  const lhMidis: number[] = [];
  const lhDurBeats: number[] = [];
  const lhBreaks = new Set<number>();

  const rhMidis: number[] = [];
  const rhDurBeats: number[] = [];
  const rhBreaks = new Set<number>();

  interface FlatStepRef {
    readonly sliceOrd: number;
    readonly phraseIndex: number;
    readonly rawStep: ExtractedRawStep;
    readonly durBeats: number;
    readonly virtualStartSec: number;
    readonly lhIdx?: number;
    readonly rhIdx?: number;
    readonly accompany?: readonly AccompanyNoteEvent[];
  }

  const flatRefs: FlatStepRef[] = [];
  const slices: RepertoireBarPhraseSlice[] = [];
  const segments: FullSongSegment[] = [];

  for (let m = 0; m < selectedBuilt.length; m += 1) {
    const sl = selectedBuilt[m]!;
    const startStep = flatRefs.length;
    const lhSliceStart = lhMidis.length;
    const rhSliceStart = rhMidis.length;
    const vOffset = sliceVirtualOffsetSec[m]!;

    for (let sIdx = 0; sIdx < sl.rawSteps.length; sIdx += 1) {
      const rawStep = sl.rawSteps[sIdx]!;
      const nextRawStart =
        sIdx + 1 < sl.rawSteps.length ? sl.rawSteps[sIdx + 1]!.rawStartSec : sl.endSec;
      const ioiSec = Math.max(0.08, nextRawStart - rawStep.rawStartSec);
      const durBeats = Math.max(
        0.25,
        Math.min(16, Math.round((ioiSec / rawEighthSec) * 4) / 4),
      );

      let lhIdx: number | undefined;
      let rhIdx: number | undefined;
      if (rawStep.lhMidi !== undefined) {
        lhIdx = lhMidis.length;
        lhMidis.push(rawStep.lhMidi);
        lhDurBeats.push(durBeats);
      }
      if (rawStep.rhMidi !== undefined) {
        rhIdx = rhMidis.length;
        rhMidis.push(rawStep.rhMidi);
        rhDurBeats.push(durBeats);
      }

      const accWinStart =
        sIdx === 0
          ? Math.min(sl.startSec - DOWNBEAT_ANTICIPATION_SEC, rawStep.rawStartSec - DOWNBEAT_ANTICIPATION_SEC)
          : rawStep.rawStartSec;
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
      );

      flatRefs.push({
        sliceOrd: m,
        phraseIndex: sl.phraseIndex,
        rawStep,
        durBeats,
        virtualStartSec: Math.max(0, vOffset + (rawStep.rawStartSec - sl.startSec)),
        ...(lhIdx === undefined ? {} : { lhIdx }),
        ...(rhIdx === undefined ? {} : { rhIdx }),
        ...(accompany === undefined ? {} : { accompany }),
      });
    }

    if (m > 0) {
      if (lhMidis.length > lhSliceStart && lhSliceStart > 0) {
        lhBreaks.add(lhSliceStart);
      }
      if (rhMidis.length > rhSliceStart && rhSliceStart > 0) {
        rhBreaks.add(rhSliceStart);
      }
    }

    const endStep = flatRefs.length;
    slices.push({
      phraseIndex: sl.phraseIndex,
      phraseId: sl.phraseId,
      startBar: sl.startBar,
      endBar: sl.endBar,
      startSec: sl.startSec,
      endSec: sl.endSec,
      chords: sl.chords,
      sectionRole: sl.sectionRole,
      startStep,
      endStep,
    });
    segments.push({
      phraseId: sl.phraseId,
      phraseIndex: sl.phraseIndex,
      startStep,
      endStep,
    });
  }

  const lhOpeningPool = lhMidis.slice(0, Math.min(lhMidis.length, 12));
  const rhOpeningPool = rhMidis.slice(0, Math.min(rhMidis.length, 12));
  const lhRoot =
    lhOpeningPool.length > 0 ? Math.min(...lhOpeningPool) : clampPianoMidi(keyRoot - 12);
  const rhRoot = rhOpeningPool.length > 0 ? Math.min(...rhOpeningPool) : keyRoot;

  const lhTargets = assignSingleHandFingering('L', lhMidis, lhRoot, false, {
    phraseBreakIndices: lhBreaks,
    durBeats: lhDurBeats,
  });
  const rhTargets = assignSingleHandFingering('R', rhMidis, rhRoot, false, {
    phraseBreakIndices: rhBreaks,
    durBeats: rhDurBeats,
  });

  const steps: BlindStep[] = flatRefs.map((ref) => {
    const notes: FingerNoteTarget[] = [];
    if (ref.lhIdx !== undefined) {
      notes.push(lhTargets[ref.lhIdx]!);
    }
    if (ref.rhIdx !== undefined) {
      notes.push(rhTargets[ref.rhIdx]!);
    }
    return {
      notes,
      durBeats: ref.durBeats,
      ...(ref.accompany === undefined ? {} : { accompany: ref.accompany }),
    };
  });

  const stepTimings: RepertoireStepTiming[] = flatRefs.map((ref, stepIndex) => ({
    stepIndex,
    phraseIndex: ref.phraseIndex,
    rawStartSec: ref.rawStep.rawStartSec,
    rawDurSec: ref.rawStep.rawDurSec,
    startMs: Math.max(0, Math.round((ref.virtualStartSec / tempoScale) * 1000)),
    durMs: Math.max(40, Math.round((ref.rawStep.rawDurSec / tempoScale) * 1000)),
  }));

  const anchors: HandAnchor[] = [];
  if (lhMidis.length > 0) {
    const minLh = Math.min(...lhMidis);
    const maxLh = Math.max(...lhMidis);
    anchors.push(buildHandAnchor('L', minLh, Math.max(7, maxLh - minLh)));
  }
  if (rhMidis.length > 0) {
    const minRh = Math.min(...rhMidis);
    const maxRh = Math.max(...rhMidis);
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

    // 锚定 BlindPlayView 的 `songRelMs = elapsed - phraseStartOffsetMs + stepTimings[fromStep].startMs` 零漂移不变量
    const baseVirtualSec = (stepTimings[lo]!.startMs / 1000) * tempoScale;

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

  return {
    pieceId,
    estimatedBpm,
    beatSec,
    keyRoot,
    pieceHands,
    totalPhrases,
    slices,
    allSlicesMeta,
    plan,
    stepTimings,
    sliceRawAudioForSteps,
    sliceRawAudioForPhrase,
  };
}
