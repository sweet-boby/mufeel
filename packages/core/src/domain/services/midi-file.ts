/**
 * 零依赖标准 MIDI 文件（SMF Format 0/1）二进制解析器（纯领域逻辑，零浏览器 API）。
 *
 * 将外部 `.mid` 钢琴曲解析为可直接接入盲听盲弹指法规划的 `ParsedMidiPiece`：
 *   1. 支持多轨合并、VLQ 可变长时值、Running Status 与 Meta/SysEx 跳过，过滤打击乐第 10 通道；
 *   2. 将同一拍点落下的音符聚合为步，提取最高音作为右手主旋律、低音支撑作为左手，
 *      保证双手步严格 lh < rh 且全曲整体八度规整进 C2–C6 舞台音域；
 *   3. 按自然呼吸休止或最多 8 步自动分句，每步给出量化后的 `durBeats`（八分音符拍数）。
 */

import type { SongPhraseContent, SongStepSpec } from '../content/songs';

export interface ParsedMidiPiece {
  readonly id: string;
  readonly keyRoot: number;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly phrases: readonly SongPhraseContent[];
  readonly estimatedBpm: number;
}

interface RawNoteEvent {
  readonly startTick: number;
  readonly endTick: number;
  readonly midi: number;
}

class ByteReader {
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

  skip(len: number): void {
    this.seek(this.#pos + Math.max(0, len));
  }
}

export function parseMidiBytesToPiece(
  bytes: Uint8Array,
  id = 'custom-midi',
): ParsedMidiPiece {
  if (bytes.length < 14) {
    throw new Error('不是有效的标准 MIDI 文件（文件过短）');
  }
  const reader = new ByteReader(bytes);
  const headerTag = reader.readAscii(4);
  if (headerTag !== 'MThd') {
    throw new Error('不是有效的标准 MIDI 文件（缺少 MThd 头）');
  }
  const headerLen = reader.readU32BE();
  if (headerLen < 6) {
    throw new Error('MIDI 文件头长度非法');
  }
  const _format = reader.readU16BE();
  void _format;
  const trackCount = reader.readU16BE();
  const division = reader.readU16BE();
  const tpq = (division & 0x8000) === 0 && division > 0 ? division : 480;
  if (headerLen > 6) {
    reader.skip(headerLen - 6);
  }

  const notes: RawNoteEvent[] = [];
  let tempoUsPerQuarter = 500_000;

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
    const active = new Map<string, number>();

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
        if (metaType === 0x51 && metaLen === 3 && reader.remaining >= 3) {
          const b1 = reader.readU8();
          const b2 = reader.readU8();
          const b3 = reader.readU8();
          const us = (b1 << 16) | (b2 << 8) | b3;
          if (us > 10_000) tempoUsPerQuarter = us;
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

      const d1 = reader.readU8();
      const d2 = reader.readU8();

      // 跳过第 10 通道打击乐音符
      if (channel === 9) {
        continue;
      }

      const noteKey = `${channel}:${d1}`;
      if (kind === 0x90 && d2 > 0) {
        if (!active.has(noteKey)) {
          active.set(noteKey, absTick);
        }
      } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
        const startTick = active.get(noteKey);
        if (startTick !== undefined) {
          active.delete(noteKey);
          notes.push({
            startTick,
            endTick: Math.max(startTick + Math.round(tpq / 4), absTick),
            midi: d1,
          });
        }
      }
    }

    // 兜底关闭未正常发 NoteOff 的挂起音符
    for (const [noteKey, startTick] of active) {
      const midi = Number(noteKey.split(':')[1] ?? '60');
      notes.push({
        startTick,
        endTick: Math.max(startTick + tpq, absTick),
        midi,
      });
    }

    reader.seek(trackEnd);
  }

  if (notes.length === 0) {
    throw new Error('该 MIDI 文件中没有检测到可弹奏的钢琴音轨');
  }

  notes.sort((a, b) => a.startTick - b.startTick || a.midi - b.midi);

  // 将同时击键聚合成步（容差 1/6 拍，应对真人弹奏微小不同步）
  const chordTolerance = Math.max(1, Math.round(tpq / 6));
  const groups: { startTick: number; endTick: number; midis: number[] }[] = [];
  for (const note of notes) {
    const last = groups[groups.length - 1];
    if (last !== undefined && note.startTick - last.startTick <= chordTolerance) {
      last.midis.push(note.midi);
      if (note.endTick > last.endTick) {
        last.endTick = note.endTick;
      }
    } else {
      groups.push({ startTick: note.startTick, endTick: note.endTick, midis: [note.midi] });
    }
  }

  const MAX_GROUPS = 480;
  const boundedGroups = groups.slice(0, MAX_GROUPS);

  // 先做中位八度移位让整体接近 C4(60)
  const allPitches = boundedGroups.flatMap((g) => g.midis).sort((a, b) => a - b);
  const median = allPitches[Math.floor(allPitches.length / 2)] ?? 60;
  const baseOctShift = Math.round((60 - median) / 12) * 12;

  const normalizeOne = (midi: number): number => {
    let v = midi + baseOctShift;
    while (v < 36) v += 12;
    while (v > 84) v -= 12;
    return v;
  };

  interface RawStep {
    readonly startTick: number;
    readonly durBeats: number;
    readonly lh?: number;
    readonly rh?: number;
  }

  const rawSteps: RawStep[] = [];
  let hasLh = false;
  let hasRh = false;

  for (let i = 0; i < boundedGroups.length; i += 1) {
    const g = boundedGroups[i]!;
    const nextGroup = boundedGroups[i + 1];
    const uniqueSorted = [...new Set(g.midis.map(normalizeOne))].sort((a, b) => a - b);
    const highest = uniqueSorted[uniqueSorted.length - 1] as number;
    const lowest = uniqueSorted[0] as number;

    const spanTicks =
      nextGroup !== undefined
        ? Math.min(g.endTick - g.startTick, Math.max(tpq / 4, nextGroup.startTick - g.startTick))
        : g.endTick - g.startTick;
    const eighthBeats = Math.round(((spanTicks / tpq) * 2) * 2) / 2;
    const durBeats = Math.max(0.5, Math.min(4, eighthBeats > 0 ? eighthBeats : 1));

    if (uniqueSorted.length >= 2 && highest > lowest) {
      hasLh = true;
      hasRh = true;
      rawSteps.push({
        startTick: g.startTick,
        durBeats,
        lh: lowest - 60,
        rh: highest - 60,
      });
    } else if (highest < 55) {
      hasLh = true;
      rawSteps.push({
        startTick: g.startTick,
        durBeats,
        lh: highest - 60,
      });
    } else {
      hasRh = true;
      rawSteps.push({
        startTick: g.startTick,
        durBeats,
        rh: highest - 60,
      });
    }
  }

  // 在长停顿（>= 2 拍）或最多 8 步处自然切分为乐句
  const phrases: SongPhraseContent[] = [];
  let bucket: SongStepSpec[] = [];
  let phraseCounter = 0;
  const gapThresholdTicks = tpq * 1.5;

  const flushBucket = (): void => {
    if (bucket.length === 0) return;
    phraseCounter += 1;
    phrases.push({
      id: `${id}_p${phraseCounter}`,
      steps: bucket,
    });
    bucket = [];
  };

  for (let i = 0; i < rawSteps.length; i += 1) {
    const s = rawSteps[i]!;
    bucket.push({
      ...(s.lh === undefined ? {} : { lh: s.lh }),
      ...(s.rh === undefined ? {} : { rh: s.rh }),
      durBeats: s.durBeats,
    });
    const next = rawSteps[i + 1];
    const bigGap = next !== undefined && next.startTick - s.startTick >= gapThresholdTicks;
    if (bucket.length >= 8 || (bigGap && bucket.length >= 3)) {
      flushBucket();
    }
  }
  flushBucket();

  const hands: ParsedMidiPiece['hands'] =
    hasLh && hasRh ? 'both' : hasLh ? 'lh' : 'rh';
  const estimatedBpm = Math.max(40, Math.min(200, Math.round(60_000_000 / tempoUsPerQuarter)));

  return {
    id,
    keyRoot: 60,
    hands,
    phrases,
    estimatedBpm,
  };
}
