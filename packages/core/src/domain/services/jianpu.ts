/**
 * 纯文本简谱（Numbered Musical Notation / Jianpu）与英文 ABC 记谱法编译器（纯领域服务，零浏览器 API）。
 *
 * 设计目标：
 *   1. 让用户可以直接从 GitHub 开源简谱库（如 `Francium-223/jianpu-db`、`impishian/80s_chinese_songs`、
 *      `ssb22/jianpu-ly` 语法）、常见中文数字简谱网页，或英文开源 `ABC Notation` 谱库
 *      （如 `tunebook-abc`、Nottingham Music Database）复制纯文本，一键编译为标准 `SongPackSpec v1`；
 *   2. 编译产物直接复用 `compileSongPack()` 演奏时间轴与人体工学指法引擎 v2，不维护第二套播放逻辑。
 */

import {
  midiToScientificName,
  parseSongPitch,
  type PerformancePresetId,
  type SongPackPhraseSpec,
  type SongPackSpec,
  type SongPackStepSpec,
} from './song-pack';

export type TextNotationFormat = 'auto' | 'jianpu' | 'abc';

export interface ParseTextNotationOptions {
  readonly id?: string;
  readonly title?: string;
  readonly format?: TextNotationFormat;
  /** 当 ABC 谱内含 `"Am"` `"G7"` 等和弦记号时，是否自动提取和弦根音作为左手伴奏（默认 true）。 */
  readonly abcChordBass?: boolean;
  readonly preset?: PerformancePresetId;
}

interface TimelineNote {
  readonly onsetBeats: number;
  durBeats: number;
  readonly midi: number;
}

const JIANPU_DEGREE_SEMI: Readonly<Record<number, number>> = {
  1: 0,
  2: 2,
  3: 4,
  4: 5,
  5: 7,
  6: 9,
  7: 11,
};

const LETTER_PITCH_CLASS: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

/** 五度圈升降号顺序：正数取前 N 个升号，负数取前 |N| 个降号。 */
const FIFTHS_SHARPS: readonly string[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FIFTHS_FLATS: readonly string[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

const KEY_TO_FIFTHS: Readonly<Record<string, number>> = {
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  'F#': 6,
  'C#': 7,
  F: -1,
  BB: -2,
  EB: -3,
  AB: -4,
  DB: -5,
  GB: -6,
  CB: -7,
};

const MODE_FIFTH_OFFSET: Readonly<Record<string, number>> = {
  maj: 0,
  major: 0,
  ion: 0,
  min: -3,
  minor: -3,
  m: -3,
  aeo: -3,
  dor: -2,
  phr: -4,
  lyd: 1,
  mix: -1,
  loc: -5,
};

function clampMidi(midi: number): number {
  return Math.max(21, Math.min(108, Math.round(midi)));
}

function roundBeats(val: number): number {
  return Math.max(0.25, Math.round(val * 4) / 4);
}

/** 解析调号主音名（如 `C`、`#F`、`F#`、`bB`、`Bb`）为接近 C4(60) 的基准 MIDI。 */
function parseKeyNameToRootMidi(rawKey: string): { rootMidi: number; mode: 'major' | 'minor' } {
  const s = rawKey.trim();
  let mode: 'major' | 'minor' = 'major';
  let body = s;
  const modeMatch = /^([#♯b♭]?[A-Ga-g][#♯b♭]?)\s*(maj(?:or)?|min(?:or)?|dor|mix|lyd|phr|aeo|ion|m)?$/i.exec(
    s,
  );
  if (modeMatch !== null) {
    body = modeMatch[1]!;
    const mToken = (modeMatch[2] ?? '').toLowerCase();
    if (mToken === 'm' || mToken === 'min' || mToken === 'minor' || mToken === 'aeo' || mToken === 'dor') {
      mode = 'minor';
    }
  }

  let acc = 0;
  let letter = 'C';
  for (const ch of body) {
    if (ch === '#' || ch === '♯') acc += 1;
    else if (ch === 'b' || ch === '♭') acc -= 1;
    else if (/[A-Ga-g]/.test(ch)) letter = ch.toUpperCase();
  }
  const pc = (((LETTER_PITCH_CLASS[letter] ?? 0) + acc) % 12 + 12) % 12;
  // 让调主音落在 F3(53)..F#4(66) 黄金中央把位区间，避免 1=G/A/B 整体偏高八度刺耳
  const rootMidi = pc >= 8 ? 48 + pc : 60 + pc;
  return { rootMidi, mode };
}

/** 自动判断一段纯文本乐谱属于中文数字简谱（Jianpu）还是英文 ABC Notation。 */
export function detectTextNotationFormat(text: string): 'jianpu' | 'abc' {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%') && !l.startsWith('//'));
  const hasAbcKeyHeader = lines.some((l) => /^K\s*:\s*[A-Ga-g]/i.test(l));
  const hasAbcHeaders =
    lines.filter((l) => /^(?:X|T|M|L|Q|K)\s*:/i.test(l)).length >= 2;
  if (hasAbcKeyHeader || hasAbcHeaders) {
    return 'abc';
  }
  const hasJianpuKey = /1\s*=\s*[#♯b♭]?[A-Ga-g]/i.test(text);
  if (hasJianpuKey) {
    return 'jianpu';
  }
  const stripped = lines
    .filter((l) => !/^(?:title|标题|曲名|bpm|速度|#)/i.test(l))
    .join(' ');
  const digitNotes = (stripped.match(/[1-7]/g) ?? []).length;
  const letterNotes = (stripped.match(/[A-Ga-g]/g) ?? []).length;
  return letterNotes > digitNotes * 1.2 ? 'abc' : 'jianpu';
}

/** 将右手与（可选）左手时间轴合并为对齐到拍点的 `SongPackStepSpec[]`。 */
function mergeHandsTimelineToSteps(
  rhTimeline: readonly TimelineNote[],
  lhTimeline: readonly TimelineNote[],
): SongPackStepSpec[] {
  const allNotes = [
    ...rhTimeline.map((n) => ({ ...n, hand: 'R' as const })),
    ...lhTimeline.map((n) => ({ ...n, hand: 'L' as const })),
  ];
  if (allNotes.length === 0) return [];

  const onsetMap = new Map<number, { rh: number[]; lh: number[]; maxEnd: number }>();
  let pieceEnd = 0;
  for (const n of allNotes) {
    const key = Math.round(n.onsetBeats * 1000);
    let bucket = onsetMap.get(key);
    if (bucket === undefined) {
      bucket = { rh: [], lh: [], maxEnd: n.onsetBeats + n.durBeats };
      onsetMap.set(key, bucket);
    }
    if (n.hand === 'R') {
      if (!bucket.rh.includes(n.midi)) bucket.rh.push(n.midi);
    } else {
      if (!bucket.lh.includes(n.midi)) bucket.lh.push(n.midi);
    }
    bucket.maxEnd = Math.max(bucket.maxEnd, n.onsetBeats + n.durBeats);
    pieceEnd = Math.max(pieceEnd, n.onsetBeats + n.durBeats);
  }

  const sortedKeys = [...onsetMap.keys()].sort((a, b) => a - b);
  const steps: SongPackStepSpec[] = [];
  let prevEnd = sortedKeys[0]! / 1000;
  const initialRest = prevEnd > 0.05 ? roundBeats(prevEnd) : 0;

  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i]!;
    const onset = k / 1000;
    const bucket = onsetMap.get(k)!;
    const nextOnset = i + 1 < sortedKeys.length ? sortedKeys[i + 1]! / 1000 : Math.max(pieceEnd, bucket.maxEnd);
    const rawSpan = Math.max(0.25, nextOnset - onset);
    const noteEndSpan = Math.max(0.25, bucket.maxEnd - onset);
    const dur = roundBeats(Math.min(rawSpan, noteEndSpan));
    const gapAfter = rawSpan - dur;

    const restBefore =
      i === 0
        ? initialRest
        : onset - prevEnd > 0.08
          ? roundBeats(onset - prevEnd)
          : 0;
    prevEnd = onset + dur + (gapAfter < 0.08 ? gapAfter : 0);

    const rhNames = bucket.rh.sort((a, b) => b - a).map(midiToScientificName);
    const lhNames = bucket.lh.sort((a, b) => a - b).map(midiToScientificName);
    const step: {
      rh?: string | readonly string[];
      lh?: string | readonly string[];
      dur: number;
      restBefore?: number;
    } = { dur };
    if (rhNames.length === 1) step.rh = rhNames[0]!;
    else if (rhNames.length > 1) step.rh = rhNames;
    if (lhNames.length === 1) step.lh = lhNames[0]!;
    else if (lhNames.length > 1) step.lh = lhNames;
    if (restBefore > 0) step.restBefore = restBefore;
    steps.push(step);
  }

  return steps;
}

/**
 * 解析单行中文简谱（同时兼容日常简谱 `5_ 5_ 3 2 | (55) 3 -` 与 GitHub `jianpu-ly` 的 `q5 s6 1'`）。
 * 返回以八分音符为单位（`beatUnit = 'eighth'`）的时间轴与小节切分点。
 */
function parseJianpuVoiceLine(
  line: string,
  keyRootMidi: number,
  defaultNoteEighths: number,
  octaveBiasSemitones: number,
): { notes: TimelineNote[]; barBoundariesEighths: number[] } {
  const notes: TimelineNote[] = [];
  const barBoundariesEighths: number[] = [];
  let cursor = 0;
  let parenDepth = 0;
  let pendingTie = false;
  let lastWasRest = false;

  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '|' || ch === '｜' || ch === '/') {
      // 独立小节线 `|`（注意 `/` 在音符后面做减时线已在音符内消费，走到顶层的 `/` 视为小节分隔）
      if (ch === '|' || ch === '｜') {
        if (cursor > 0) barBoundariesEighths.push(cursor);
      }
      i += 1;
      continue;
    }
    if (ch === ':' || ch === '：') {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '（') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' || ch === '）') {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 1;
      continue;
    }
    if (ch === '~' || ch === '～' || ch === '⌒') {
      pendingTie = true;
      i += 1;
      continue;
    }
    if (ch === '-' || ch === '—' || ch === '－') {
      // 增时线：给前一个音或休止增加 1 拍（defaultNoteEighths 个八分音符）
      if (!lastWasRest && notes.length > 0) {
        notes[notes.length - 1]!.durBeats = roundBeats(
          notes[notes.length - 1]!.durBeats + defaultNoteEighths,
        );
      }
      cursor += defaultNoteEighths;
      i += 1;
      continue;
    }

    // 读取可选前缀：jianpu-ly 时值前缀 (w/h/q/s/d) 与 升降号 (#/♯/b/♭/=)
    let j = i;
    let prefixEighths: number | null = null;
    let prefixDotted = false;
    let accidental = 0;
    let prefixOctave = 0;

    while (j < len) {
      const c = line[j]!;
      if (c === '#' || c === '♯') {
        accidental += 1;
        j += 1;
      } else if (c === 'b' || c === '♭') {
        accidental -= 1;
        j += 1;
      } else if (c === '=') {
        accidental = 0;
        j += 1;
      } else if (c === '^') {
        prefixOctave += 1;
        j += 1;
      } else if ((c === 'w' || c === 'h' || c === 'q' || c === 's') && j + 1 < len && /[0-7d#b♯♭]/.test(line[j + 1]!)) {
        prefixEighths = c === 'w' ? 8 : c === 'h' ? 4 : c === 'q' ? 1 : 0.5;
        j += 1;
        if (j < len && line[j] === 'd' && j + 1 < len && /[0-7#b♯♭]/.test(line[j + 1]!)) {
          prefixDotted = true;
          j += 1;
        }
      } else {
        break;
      }
    }

    if (j >= len || !/[0-7]/.test(line[j]!)) {
      // 跳过非音符装饰字符
      i = j > i ? j : i + 1;
      continue;
    }

    const degree = Number(line[j]!);
    j += 1;

    // 读取后缀：八度标记（' / ̇ / , / ̣）、减时下划线（_ / /）、比例（/2 /4）、附点（.）
    let octave = prefixOctave;
    let halveCount = parenDepth;
    let explicitMult = 1;
    let dotted = prefixDotted;

    while (j < len) {
      const c = line[j]!;
      if (c === "'" || c === '’' || c === '\u0307' || c === '˙') {
        octave += 1;
        j += 1;
      } else if (c === ',' || c === '，' || c === '\u0323') {
        octave -= 1;
        j += 1;
      } else if (c === '_') {
        halveCount += 1;
        j += 1;
      } else if (c === '/') {
        if (j + 1 < len && (line[j + 1] === '2' || line[j + 1] === '4')) {
          const denom = Number(line[j + 1]!);
          explicitMult /= denom;
          j += 2;
        } else {
          halveCount += 1;
          j += 1;
        }
      } else if (c === '.') {
        dotted = true;
        j += 1;
      } else if (
        prefixEighths === null &&
        (c === 'q' || c === 's' || c === 'h' || c === 'w') &&
        (j + 1 >= len || !/[a-zA-Z]/.test(line[j + 1]!))
      ) {
        // 兼容部分简谱把 q/s 写在数字后缀（如 `1q 2s 3s`）
        prefixEighths = c === 'w' ? 8 : c === 'h' ? 4 : c === 'q' ? 1 : 0.5;
        j += 1;
      } else {
        break;
      }
    }

    let durEighths =
      prefixEighths !== null
        ? prefixEighths * explicitMult
        : (defaultNoteEighths / Math.pow(2, halveCount)) * explicitMult;
    if (dotted) {
      durEighths *= 1.5;
    }
    durEighths = roundBeats(durEighths);

    if (degree === 0) {
      // 休止符 0：推进游标，不落音
      cursor += durEighths;
      lastWasRest = true;
      pendingTie = false;
    } else {
      const semi =
        (JIANPU_DEGREE_SEMI[degree] ?? 0) + accidental + octave * 12 + octaveBiasSemitones;
      const midi = clampMidi(keyRootMidi + semi);
      if (pendingTie && notes.length > 0 && notes[notes.length - 1]!.midi === midi) {
        notes[notes.length - 1]!.durBeats = roundBeats(
          notes[notes.length - 1]!.durBeats + durEighths,
        );
      } else {
        notes.push({
          onsetBeats: cursor,
          durBeats: durEighths,
          midi,
        });
      }
      cursor += durEighths;
      lastWasRest = false;
      pendingTie = false;
    }

    i = j;
  }

  return { notes, barBoundariesEighths };
}

/** 将纯文本数字简谱编译为标准 `SongPackSpec v1`。 */
export function parseJianpuToSongPack(
  text: string,
  options?: ParseTextNotationOptions,
): SongPackSpec {
  const rawLines = text.split(/\r?\n/);
  let title = options?.title?.trim() ?? '';
  let keyRootMidi = 60;
  let mode: 'major' | 'minor' = 'major';
  let timeSig: '4/4' | '3/4' | '6/8' = '4/4';
  let bpm = 92;
  let defaultNoteEighths = 2; // 4/4 与 3/4 下一个裸数字 `1` 默认是四分音符（2 个八分拍）；6/8 下为 1 个八分拍

  interface VoiceBlock {
    cue: string;
    rhLines: string[];
    lhLines: string[];
  }

  const blocks: VoiceBlock[] = [];
  let currentCue = '';
  let currentRh: string[] = [];
  let currentLh: string[] = [];

  const flushBlock = (): void => {
    if (currentRh.length === 0 && currentLh.length === 0) return;
    blocks.push({
      cue: currentCue,
      rhLines: [...currentRh],
      lhLines: [...currentLh],
    });
    currentRh = [];
    currentLh = [];
    currentCue = '';
  };

  for (const rawLine of rawLines) {
    let line = rawLine.trim();
    if (line.length === 0) {
      flushBlock();
      continue;
    }
    if (line.startsWith('%') || line.startsWith('//')) {
      const commentText = line.replace(/^(?:%|\/\/)\s*/, '').trim();
      if (commentText.length > 0 && currentRh.length === 0) {
        currentCue = commentText;
      }
      continue;
    }
    if (line.startsWith('# ')) {
      const heading = line.slice(2).trim();
      if (title === '') {
        title = heading;
      } else {
        flushBlock();
        currentCue = heading;
      }
      continue;
    }

    const titleMatch = /^(?:title|标题|曲名)\s*[:：=]\s*(.+)$/i.exec(line);
    if (titleMatch !== null) {
      if (title === '') title = titleMatch[1]!.trim();
      continue;
    }

    // 提取行内元信息：1=C、BPM=96、拍号 4/4 | 3/4 | 6/8 | 2/4 | 3/8
    const keyMatch = /1\s*=\s*([#♯b♭]?[A-Ga-g][#♯b♭]?m?)/i.exec(line);
    if (keyMatch !== null) {
      const parsedKey = parseKeyNameToRootMidi(keyMatch[1]!);
      keyRootMidi = parsedKey.rootMidi;
      mode = parsedKey.mode;
      line = line.replace(keyMatch[0], ' ').trim();
    }

    const bpmMatch = /(?:bpm|速度|♩|quarter)\s*[:：=]\s*(\d{2,3})/i.exec(line);
    if (bpmMatch !== null) {
      bpm = Math.max(35, Math.min(220, Number(bpmMatch[1]!)));
      line = line.replace(bpmMatch[0], ' ').trim();
    }

    if (!line.includes('|') && !/[1-7]_[1-7]/.test(line)) {
      const meterMatch = /(?:^|\s)([2346])\s*\/\s*([48])(?:\s|$)/.exec(line);
      if (meterMatch !== null) {
        const num = Number(meterMatch[1]!);
        const den = Number(meterMatch[2]!);
        if (den === 8) {
          timeSig = '6/8';
          defaultNoteEighths = 1;
        } else if (num === 3) {
          timeSig = '3/4';
          defaultNoteEighths = 2;
        } else {
          timeSig = '4/4';
          defaultNoteEighths = 2;
        }
        line = line.replace(meterMatch[0], ' ').trim();
      }
    }

    if (line.length === 0) continue;

    const cueOnlyMatch = /^\[([^\]]+)\]\s*$/.exec(line);
    if (cueOnlyMatch !== null) {
      flushBlock();
      currentCue = cueOnlyMatch[1]!.trim();
      continue;
    }

    const inlineCueMatch = /^\[([^\]]+)\]\s*(.+)$/.exec(line);
    if (inlineCueMatch !== null) {
      if (currentRh.length > 0 || currentLh.length > 0) {
        flushBlock();
      }
      currentCue = inlineCueMatch[1]!.trim();
      line = inlineCueMatch[2]!.trim();
    }

    const lyricLineMatch = /^(?:词|歌词|cue|w)\s*[:：]\s*(.+)$/i.exec(line);
    if (lyricLineMatch !== null) {
      currentCue = lyricLineMatch[1]!.trim();
      continue;
    }

    const lhMatch = /^(?:lh|left|左|左手|伴奏)\s*[:：]\s*(.+)$/i.exec(line);
    if (lhMatch !== null) {
      currentLh.push(lhMatch[1]!.trim());
      continue;
    }

    const rhMatch = /^(?:rh|right|右|右手|旋律)\s*[:：]\s*(.+)$/i.exec(line);
    if (rhMatch !== null) {
      if (currentRh.length > 0 && currentLh.length > 0) {
        flushBlock();
      }
      currentRh.push(rhMatch[1]!.trim());
      continue;
    }

    // 普通简谱旋律行：若不含任何 0-7 数字则当作分句标题
    if (!/[0-7]/.test(line)) {
      flushBlock();
      currentCue = line;
      continue;
    }

    // 每一行独立旋律默认构成一个自然乐句（除非下一行紧跟 LH: 伴奏）
    if (currentRh.length > 0) {
      flushBlock();
    }
    currentRh.push(line);
  }
  flushBlock();

  const phrases: SongPackPhraseSpec[] = [];
  let hasAnyRh = false;
  let hasAnyLh = false;

  for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
    const block = blocks[bIdx]!;
    const rhJoined = block.rhLines.join(' | ');
    const lhJoined = block.lhLines.join(' | ');
    const rhParsed =
      rhJoined.length > 0
        ? parseJianpuVoiceLine(rhJoined, keyRootMidi, defaultNoteEighths, 0)
        : { notes: [], barBoundariesEighths: [] };
    // 左手简谱若未写低音点 `,`，且音高与右手重叠（>= keyRootMidi - 2），自动下移一个八度落入伴奏低音区
    const rawLhParsed =
      lhJoined.length > 0
        ? parseJianpuVoiceLine(lhJoined, keyRootMidi, defaultNoteEighths, 0)
        : { notes: [], barBoundariesEighths: [] };
    const lhNeedsOctDrop =
      rawLhParsed.notes.length > 0 &&
      rawLhParsed.notes.every((n) => n.midi >= keyRootMidi - 1);
    const lhNotes = lhNeedsOctDrop
      ? rawLhParsed.notes.map((n) => ({ ...n, midi: clampMidi(n.midi - 12) }))
      : rawLhParsed.notes;

    if (rhParsed.notes.length > 0) hasAnyRh = true;
    if (lhNotes.length > 0) hasAnyLh = true;

    const mergedSteps = mergeHandsTimelineToSteps(rhParsed.notes, lhNotes);
    if (mergedSteps.length === 0) continue;

    // 若单行过长（> 14 步）且没有显式歌词提示，则按 8 步切分为易练短句
    if (mergedSteps.length > 14 && block.cue === '') {
      const chunkSize = 8;
      for (let start = 0; start < mergedSteps.length; start += chunkSize) {
        const slice = mergedSteps.slice(start, start + chunkSize);
        const pNum = phrases.length + 1;
        phrases.push({
          id: `jp_p${pNum}`,
          cue: { zh: `第 ${pNum} 句`, en: `Phrase ${pNum}` },
          steps: slice,
        });
      }
    } else {
      const pNum = phrases.length + 1;
      const cueText = block.cue !== '' ? block.cue : null;
      phrases.push({
        id: `jp_p${pNum}`,
        cue:
          cueText !== null
            ? { zh: cueText, en: cueText }
            : { zh: `第 ${pNum} 句`, en: `Phrase ${pNum}` },
        steps: mergedSteps,
      });
    }
  }

  if (phrases.length === 0) {
    throw new Error('未在文本中解析出有效的简谱音符（请包含 1..7 数字音级）');
  }

  const finalTitle = title !== '' ? title : 'Jianpu Score';
  const hands: 'rh' | 'lh' | 'both' =
    hasAnyRh && hasAnyLh ? 'both' : hasAnyLh ? 'lh' : 'rh';

  return {
    schemaVersion: 1,
    id: options?.id ?? `jianpu-${Date.now().toString(36)}`,
    title: { zh: finalTitle, en: finalTitle },
    key: { root: midiToScientificName(keyRootMidi), mode },
    meter: { timeSig, bpm, beatUnit: 'eighth' },
    hands,
    performance: { preset: options?.preset ?? 'pop-ballad' },
    phrases,
  };
}

/** 计算 ABC `K:` 调号（如 `G`、`Bb`、`Am`、`Ddor`、`Gmix`）对应的七声字母默认升降半音表与主音 MIDI。 */
function parseAbcKeySignature(rawK: string): {
  rootMidi: number;
  mode: 'major' | 'minor';
  keyAccidentals: Record<string, number>;
} {
  const cleaned = rawK.trim().split(/\s+/)[0] ?? 'C';
  const m = /^([A-Ga-g])([#b]?)\s*(maj(?:or)?|min(?:or)?|dor|phr|lyd|mix|aeo|ion|loc|m)?/i.exec(
    cleaned,
  );
  if (m === null) {
    return {
      rootMidi: 60,
      mode: 'major',
      keyAccidentals: { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 },
    };
  }
  const tonicLetter = m[1]!.toUpperCase();
  const accChar = m[2] === '#' ? '#' : m[2]?.toLowerCase() === 'b' ? 'B' : '';
  const modeToken = (m[3] ?? 'maj').toLowerCase();
  const modeOffset = MODE_FIFTH_OFFSET[modeToken] ?? 0;
  const baseFifths = KEY_TO_FIFTHS[`${tonicLetter}${accChar}`] ?? 0;
  const totalFifths = Math.max(-7, Math.min(7, baseFifths + modeOffset));

  const keyAccidentals: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (totalFifths > 0) {
    for (let i = 0; i < totalFifths; i += 1) {
      keyAccidentals[FIFTHS_SHARPS[i]!] = 1;
    }
  } else if (totalFifths < 0) {
    for (let i = 0; i < -totalFifths; i += 1) {
      keyAccidentals[FIFTHS_FLATS[i]!] = -1;
    }
  }

  const parsedRoot = parseKeyNameToRootMidi(
    `${tonicLetter}${accChar === 'B' ? 'b' : accChar}${modeOffset < -1 ? 'm' : ''}`,
  );
  return {
    rootMidi: parsedRoot.rootMidi,
    mode: modeOffset <= -2 ? 'minor' : 'major',
    keyAccidentals,
  };
}

function parseFraction(raw: string, fallback: number): number {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(raw.trim());
  if (m === null) return fallback;
  const num = Number(m[1]!);
  const den = Number(m[2]!);
  return den > 0 ? num / den : fallback;
}

/** 从 ABC 双引号和弦记号（如 `"Am"`、`"G7"`、`"F#m"`、`"Bb"`、`"C/G"`）提取左手低音根音 MIDI（C2..B3）。 */
function parseAbcChordSymbolToBassMidi(symbol: string): number | null {
  const s = symbol.trim();
  if (s.length === 0 || /^[!+^_@]/.test(s)) return null;
  // 若有斜线低音（如 C/G），优先取斜线后的指定低音
  const slashMatch = /^[A-Ga-g][#b♯♭]?[^/]*\/\s*([A-Ga-g])([#b♯♭]?)$/.exec(s);
  const rootMatch = slashMatch ?? /^([A-Ga-g])([#b♯♭]?)(?:m|maj|min|dim|aug|sus|add|\d|$)/i.exec(s);
  if (rootMatch === null) return null;
  const letter = rootMatch[1]!.toUpperCase();
  const acc =
    rootMatch[2] === '#' || rootMatch[2] === '♯'
      ? 1
      : rootMatch[2] === 'b' || rootMatch[2] === '♭'
        ? -1
        : 0;
  const pc = (((LETTER_PITCH_CLASS[letter] ?? 0) + acc) % 12 + 12) % 12;
  // 放在 G2(43)..F#3(54) 的黄金左手低音区
  return pc >= 7 ? 36 + pc : 48 + pc;
}

/** 将英文标准 `ABC Notation` 曲谱编译为标准 `SongPackSpec v1`。 */
export function parseAbcToSongPack(
  text: string,
  options?: ParseTextNotationOptions,
): SongPackSpec {
  const lines = text.split(/\r?\n/);
  let title = options?.title?.trim() ?? '';
  let composer = '';
  let timeSig: '4/4' | '3/4' | '6/8' = '4/4';
  let unitWholeFraction = 1 / 8; // ABC L: 默认 1/8
  let bpm = 100;
  let keyInfo = parseAbcKeySignature('C');
  const includeChordBass = options?.abcChordBass !== false;

  const bodyChunks: { music: string; lyricCue: string }[] = [];

  for (const rawLine of lines) {
    const noComment = rawLine.replace(/%.*$/, '').trim();
    if (noComment.length === 0) continue;

    const headerMatch = /^([A-Za-z])\s*:\s*(.*)$/.exec(noComment);
    if (headerMatch !== null) {
      const tag = headerMatch[1]!;
      const val = headerMatch[2]!.trim();
      if (tag === 'T' && title === '') {
        title = val;
      } else if (tag === 'C' && composer === '') {
        composer = val;
      } else if (tag === 'M') {
        if (val === '3/4') timeSig = '3/4';
        else if (val === '6/8' || val === '3/8' || val === '9/8') timeSig = '6/8';
        else timeSig = '4/4';
      } else if (tag === 'L') {
        unitWholeFraction = parseFraction(val, 1 / 8);
      } else if (tag === 'Q') {
        const eqIdx = val.indexOf('=');
        if (eqIdx >= 0) {
          const beatFrac = parseFraction(val.slice(0, eqIdx), 1 / 4);
          const count = Number(val.slice(eqIdx + 1).trim());
          if (Number.isFinite(count) && count > 20) {
            // 统一换算为四分音符 BPM
            bpm = Math.max(35, Math.min(220, Math.round(count * (beatFrac / (1 / 4)))));
          }
        } else {
          const count = Number(val);
          if (Number.isFinite(count) && count > 20) {
            bpm = Math.max(35, Math.min(220, Math.round(count)));
          }
        }
      } else if (tag === 'K') {
        keyInfo = parseAbcKeySignature(val);
      } else if (tag === 'w' && bodyChunks.length > 0) {
        const cleanLyric = val.replace(/[|*-]/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleanLyric.length > 0 && bodyChunks[bodyChunks.length - 1]!.lyricCue === '') {
          bodyChunks[bodyChunks.length - 1]!.lyricCue = cleanLyric;
        }
      }
      continue;
    }

    bodyChunks.push({ music: noComment, lyricCue: '' });
  }

  // ABC 一个默认单位音长 = 多少个八分音符（例如 L:1/8 -> 1，L:1/4 -> 2，L:1/16 -> 0.5）
  const unitEighths = unitWholeFraction * 8;
  const phrases: SongPackPhraseSpec[] = [];
  let hasAnyLh = false;

  const parseAbcLengthMultiplier = (src: string, startPos: number): { mult: number; nextPos: number } => {
    let p = startPos;
    let numStr = '';
    while (p < src.length && /\d/.test(src[p]!)) {
      numStr += src[p]!;
      p += 1;
    }
    let num = numStr.length > 0 ? Number(numStr) : 1;
    let den = 1;
    while (p < src.length && src[p] === '/') {
      p += 1;
      let denStr = '';
      while (p < src.length && /\d/.test(src[p]!)) {
        denStr += src[p]!;
        p += 1;
      }
      den *= denStr.length > 0 ? Number(denStr) : 2;
    }
    return { mult: den > 0 ? num / den : num, nextPos: p };
  };

  for (const chunk of bodyChunks) {
    const src = chunk.music;
    const rhNotes: TimelineNote[] = [];
    const lhNotes: TimelineNote[] = [];
    const barStarts: number[] = [0];
    let cursor = 0;
    let barAccidentals: Record<string, number> = {};
    let pendingBrokenMult = 1;
    let pendingTie = false;

    let i = 0;
    while (i < src.length) {
      const ch = src[i]!;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }

      // 跳过 !deco! 装饰记号或 +deco+
      if (ch === '!' || ch === '+') {
        const endIdx = src.indexOf(ch, i + 1);
        i = endIdx > i ? endIdx + 1 : i + 1;
        continue;
      }

      // 双引号和弦记号 `"Am"` `"G7"`：跳过文本避免污染旋律，并可选转化为左手伴奏低音
      if (ch === '"') {
        const endQuote = src.indexOf('"', i + 1);
        if (endQuote > i) {
          const chordSym = src.slice(i + 1, endQuote);
          if (includeChordBass) {
            const bassMidi = parseAbcChordSymbolToBassMidi(chordSym);
            if (bassMidi !== null) {
              lhNotes.push({
                onsetBeats: cursor,
                durBeats: timeSig === '3/4' || timeSig === '6/8' ? 3 : 4,
                midi: bassMidi,
              });
              hasAnyLh = true;
            }
          }
          i = endQuote + 1;
          continue;
        }
      }

      // 行内字段 `[M:3/4]` 或房子记号 `[1` `[2` vs 方括号和弦 `[CEG]2`
      if (ch === '[') {
        if (i + 2 < src.length && /[A-Za-z]/.test(src[i + 1]!) && src[i + 2] === ':') {
          const closeBracket = src.indexOf(']', i + 3);
          i = closeBracket > i ? closeBracket + 1 : i + 3;
          continue;
        }
        if (i + 1 < src.length && /\d/.test(src[i + 1]!)) {
          i += 2;
          continue;
        }
        // 方括号多音和弦 `[CEG]2`
        const closeBracket = src.indexOf(']', i + 1);
        if (closeBracket > i) {
          const inner = src.slice(i + 1, closeBracket);
          const chordMidis: number[] = [];
          let k = 0;
          while (k < inner.length) {
            let accOverride: number | null = null;
            while (k < inner.length && (inner[k] === '^' || inner[k] === '_' || inner[k] === '=')) {
              if (inner[k] === '^') accOverride = (accOverride ?? 0) + 1;
              else if (inner[k] === '_') accOverride = (accOverride ?? 0) - 1;
              else accOverride = 0;
              k += 1;
            }
            if (k < inner.length && /[A-Ga-g]/.test(inner[k]!)) {
              const noteChar = inner[k]!;
              const upper = noteChar.toUpperCase();
              let oct = noteChar === upper ? 4 : 5;
              k += 1;
              while (k < inner.length && (inner[k] === "'" || inner[k] === ',')) {
                oct += inner[k] === "'" ? 1 : -1;
                k += 1;
              }
              const pitchKey = `${upper}${oct}`;
              if (accOverride !== null) barAccidentals[pitchKey] = accOverride;
              const effAcc = barAccidentals[pitchKey] ?? keyInfo.keyAccidentals[upper] ?? 0;
              chordMidis.push(clampMidi((oct + 1) * 12 + (LETTER_PITCH_CLASS[upper] ?? 0) + effAcc));
              // 忽略方括号内单音附带数字
              while (k < inner.length && /[\d/]/.test(inner[k]!)) k += 1;
            } else {
              k += 1;
            }
          }
          const { mult, nextPos } = parseAbcLengthMultiplier(src, closeBracket + 1);
          const durEighths = roundBeats(unitEighths * mult * pendingBrokenMult);
          pendingBrokenMult = 1;
          if (chordMidis.length > 0) {
            chordMidis.sort((a, b) => b - a);
            rhNotes.push({ onsetBeats: cursor, durBeats: durEighths, midi: chordMidis[0]! });
            if (chordMidis.length > 1) {
              const lowest = chordMidis[chordMidis.length - 1]!;
              if (lowest < chordMidis[0]! - 4) {
                lhNotes.push({ onsetBeats: cursor, durBeats: durEighths, midi: lowest });
                hasAnyLh = true;
              }
            }
            cursor += durEighths;
          }
          i = nextPos;
          continue;
        }
      }

      // 小节线重置小节临时升降号
      if (ch === '|' || ch === ':') {
        barAccidentals = {};
        if (ch === '|' && cursor > (barStarts[barStarts.length - 1] ?? 0) + 0.1) {
          barStarts.push(cursor);
        }
        i += 1;
        continue;
      }

      // 附点切分记号 `>` 或 `<`
      if (ch === '>' || ch === '<') {
        if (rhNotes.length > 0) {
          const prev = rhNotes[rhNotes.length - 1]!;
          const oldDur = prev.durBeats;
          const factor = ch === '>' ? 1.5 : 0.5;
          const newDur = roundBeats(oldDur * factor);
          prev.durBeats = newDur;
          cursor += newDur - oldDur;
          pendingBrokenMult = ch === '>' ? 0.5 : 1.5;
        }
        i += 1;
        continue;
      }

      if (ch === '-') {
        pendingTie = true;
        i += 1;
        continue;
      }

      // 休止符 z / Z / x
      if (ch === 'z' || ch === 'Z' || ch === 'x') {
        const { mult, nextPos } = parseAbcLengthMultiplier(src, i + 1);
        const restEighths =
          ch === 'Z'
            ? (timeSig === '3/4' || timeSig === '6/8' ? 6 : 8) * mult
            : roundBeats(unitEighths * mult * pendingBrokenMult);
        pendingBrokenMult = 1;
        pendingTie = false;
        cursor += restEighths;
        i = nextPos;
        continue;
      }

      // 临时升降号 `^` `_` `=` + 音符字母 `A-G a-g`
      let j = i;
      let accOverride: number | null = null;
      while (j < src.length && (src[j] === '^' || src[j] === '_' || src[j] === '=')) {
        if (src[j] === '^') accOverride = (accOverride ?? 0) + 1;
        else if (src[j] === '_') accOverride = (accOverride ?? 0) - 1;
        else accOverride = 0;
        j += 1;
      }

      if (j < src.length && /[A-Ga-g]/.test(src[j]!)) {
        const noteChar = src[j]!;
        const upper = noteChar.toUpperCase();
        let oct = noteChar === upper ? 4 : 5;
        j += 1;
        while (j < src.length && (src[j] === "'" || src[j] === ',')) {
          oct += src[j] === "'" ? 1 : -1;
          j += 1;
        }
        const pitchKey = `${upper}${oct}`;
        if (accOverride !== null) {
          barAccidentals[pitchKey] = accOverride;
        }
        const effAcc = barAccidentals[pitchKey] ?? keyInfo.keyAccidentals[upper] ?? 0;
        const midi = clampMidi((oct + 1) * 12 + (LETTER_PITCH_CLASS[upper] ?? 0) + effAcc);

        const { mult, nextPos } = parseAbcLengthMultiplier(src, j);
        const durEighths = roundBeats(unitEighths * mult * pendingBrokenMult);
        pendingBrokenMult = 1;

        if (pendingTie && rhNotes.length > 0 && rhNotes[rhNotes.length - 1]!.midi === midi) {
          rhNotes[rhNotes.length - 1]!.durBeats = roundBeats(
            rhNotes[rhNotes.length - 1]!.durBeats + durEighths,
          );
        } else {
          rhNotes.push({ onsetBeats: cursor, durBeats: durEighths, midi });
        }
        pendingTie = false;
        cursor += durEighths;
        i = nextPos;
        continue;
      }

      i = j > i ? j : i + 1;
    }

    if (rhNotes.length === 0) continue;

    // 若单行超过 2 小节且无歌词，按每 2 小节自动切成适合盲弹记忆的乐句
    if (barStarts.length >= 4 && chunk.lyricCue === '') {
      for (let b = 0; b < barStarts.length; b += 2) {
        const winStart = barStarts[b]!;
        const winEnd = b + 2 < barStarts.length ? barStarts[b + 2]! : Infinity;
        const subRh = rhNotes
          .filter((n) => n.onsetBeats >= winStart - 0.02 && n.onsetBeats < winEnd - 0.02)
          .map((n) => ({ ...n, onsetBeats: Math.max(0, n.onsetBeats - winStart) }));
        const subLh = lhNotes
          .filter((n) => n.onsetBeats >= winStart - 0.02 && n.onsetBeats < winEnd - 0.02)
          .map((n) => ({ ...n, onsetBeats: Math.max(0, n.onsetBeats - winStart) }));
        const steps = mergeHandsTimelineToSteps(subRh, subLh);
        if (steps.length > 0) {
          const pNum = phrases.length + 1;
          phrases.push({
            id: `abc_p${pNum}`,
            cue: { zh: `第 ${pNum} 句`, en: `Phrase ${pNum}` },
            steps,
          });
        }
      }
    } else {
      const steps = mergeHandsTimelineToSteps(rhNotes, lhNotes);
      if (steps.length > 0) {
        const pNum = phrases.length + 1;
        const cue = chunk.lyricCue !== '' ? chunk.lyricCue : null;
        phrases.push({
          id: `abc_p${pNum}`,
          cue: cue !== null ? { zh: cue, en: cue } : { zh: `第 ${pNum} 句`, en: `Phrase ${pNum}` },
          steps,
        });
      }
    }
  }

  if (phrases.length === 0) {
    throw new Error('未在 ABC 谱中解析出有效音符（请检查 K: 调号头与 A-G 音符主体）');
  }

  const finalTitle = title !== '' ? title : 'ABC Score';
  const rootCheck = parseSongPitch(midiToScientificName(keyInfo.rootMidi));
  return {
    schemaVersion: 1,
    id: options?.id ?? `abc-${Date.now().toString(36)}`,
    title: { zh: finalTitle, en: finalTitle },
    ...(composer !== '' ? { composer } : {}),
    key: { root: midiToScientificName(rootCheck), mode: keyInfo.mode },
    meter: { timeSig, bpm, beatUnit: 'eighth' },
    hands: hasAnyLh ? 'both' : 'rh',
    performance: { preset: options?.preset ?? 'classical' },
    phrases,
  };
}

/**
 * 统一纯文本乐谱入口：自动识别并编译中文数字简谱（兼容网络简谱与 GitHub `jianpu-ly`）或英文 `ABC Notation`。
 */
export function parseTextNotationToSongPack(
  text: string,
  options?: ParseTextNotationOptions,
): SongPackSpec {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new Error('请输入或粘贴简谱 / ABC 乐谱文本');
  }
  const fmt =
    options?.format === undefined || options.format === 'auto'
      ? detectTextNotationFormat(trimmed)
      : options.format;
  return fmt === 'abc'
    ? parseAbcToSongPack(trimmed, options)
    : parseJianpuToSongPack(trimmed, options);
}

/**
 * 4 套零误差公版/经典纯文本简谱与 ABC 谱样板（只存纯乐谱符号与 ID，显示名留在平台 i18n）。
 */
export interface TextNotationPresetDef {
  readonly id: 'songbie' | 'canghai' | 'greensleeves' | 'auld_lang_syne';
  readonly format: 'jianpu' | 'abc';
  readonly notation: string;
}

export const TEXT_NOTATION_PRESETS: readonly TextNotationPresetDef[] = [
  {
    id: 'songbie',
    format: 'jianpu',
    notation: [
      '1=C 4/4 BPM=84',
      '[P1]',
      'RH: 5 3_ 5_ 1\' - | 6 1\' 5 -',
      'LH: 1, - 5, - | 4, - 1, -',
      '[P2]',
      'RH: 5 1_ 2_ 3 2_ 1_ | 2 - - -',
      'LH: 1, - 6,, - | 5,, - 5, -',
      '[P3]',
      'RH: 5 3_ 5_ 1\'. 7_ | 6 1\' 5 -',
      'LH: 1, - 3, - | 4, - 1, -',
      '[P4]',
      'RH: 5 2_ 3_ 4. 7,_ | 1 - - -',
      'LH: 2, - 5,, - | 1, - - -',
    ].join('\n'),
  },
  {
    id: 'canghai',
    format: 'jianpu',
    notation: [
      '1=C 4/4 BPM=88',
      '[P1]',
      'RH: 6. 5_ 3 2 | 1 - - -',
      'LH: 4, - 5, - | 1, - 5, -',
      '[P2]',
      'RH: 3. 2_ 1 6, | 5, - - -',
      'LH: 6,, - 3, - | 5,, - 2, -',
      '[P3]',
      'RH: 5, 6, 5, 6, | 1 2 3 5 | 6. 5_ 3 2 | 1 - - -',
      'LH: 5,, - - - | 1, - 3, - | 4, - 5, - | 1, - - -',
    ].join('\n'),
  },
  {
    id: 'greensleeves',
    format: 'abc',
    notation: [
      'X:1',
      'M:6/8',
      'L:1/8',
      'Q:1/4=96',
      'K:Am',
      'A | "Am" c2 d e>fe | "G" d2 B G>AB | "Am" c2 A A>^GA | "E" B2 ^G E2 A |',
      '"Am" c2 d e>fe | "G" d2 B G>AB | "Am" c>BA "E" ^G>^FG | "Am" A3 A3 |',
      '"C" g3 g>fe | "G" d2 B G>AB | "Am" c2 A A>^GA | "E" B2 ^G E3 |',
      '"C" g3 g>fe | "G" d2 B G>AB | "Am" c>BA "E" ^G>^FG | "Am" A3 A2 |',
    ].join('\n'),
  },
  {
    id: 'auld_lang_syne',
    format: 'abc',
    notation: [
      'X:1',
      'M:4/4',
      'L:1/8',
      'Q:1/4=92',
      'K:F',
      'C2 | "F" F3 F F2 A2 | "C" G3 F G2 A2 | "F" F3 F A2 c2 | "Bb" d6 d2 |',
      '"F" c3 A A2 F2 | "C" G3 F G2 A2 | "Bb" F3 D D2 C2 | "F" F6 |',
    ].join('\n'),
  },
];
