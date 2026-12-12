/**
 * 用户导入的标准 MIDI 曲谱（.mid）本地曲库（基础设施层）。
 *
 * 二进制解析调用 `@yuegan/core` 的 `parseMidiBytesToPiece`，这里只负责读写 `localStorage`
 * 并通过 `useSyncExternalStore` 通知界面刷新自定义曲目列表。
 */

import {
  createSampleSongPack,
  inspectMidiBytes,
  midiToSongPack,
  parseMidiBytesToPiece,
  parseTextNotationToSongPack,
  resolveLocalizedText,
  songPackToParsedPiece,
  validateSongPack,
  type MidiInspection,
  type MidiParseOptions,
  type ParsedMidiPiece,
  type SongPackSpec,
  type TextNotationFormat,
} from '@yuegan/core';

const STORAGE_KEY = 'yuegan.customMidi.v1';

export interface CustomMidiEntry {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly piece: ParsedMidiPiece;
  /** 标准声明式曲谱配置（.song.json 导入或由 .mid 自动转换生成）。 */
  readonly songPack?: SongPackSpec;
}

const listeners = new Set<() => void>();
let cachedEntries: CustomMidiEntry[] | null = null;

function loadFromDisk(): CustomMidiEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomMidiEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as CustomMidiEntry).id === 'string' &&
        typeof (item as CustomMidiEntry).title === 'string' &&
        typeof (item as CustomMidiEntry).piece === 'object' &&
        Array.isArray((item as CustomMidiEntry).piece?.phrases),
    );
  } catch {
    return [];
  }
}

function saveToDisk(entries: CustomMidiEntry[]): void {
  cachedEntries = entries;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch (error) {
    console.warn('yuegan: 保存自定义 MIDI 曲谱失败', error);
  }
  for (const listener of listeners) {
    listener();
  }
}

export function getCustomMidiSnapshot(): readonly CustomMidiEntry[] {
  if (cachedEntries === null) {
    cachedEntries = loadFromDisk();
  }
  return cachedEntries;
}

export function subscribeCustomMidi(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCustomMidiPiece(id: string): CustomMidiEntry | undefined {
  return getCustomMidiSnapshot().find((entry) => entry.id === id);
}

export function inspectCustomMidiBuffer(buffer: ArrayBuffer): MidiInspection {
  return inspectMidiBytes(new Uint8Array(buffer));
}

export function importCustomMidiFile(
  fileName: string,
  buffer: ArrayBuffer,
  options?: Omit<MidiParseOptions, 'id'>,
): CustomMidiEntry {
  const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const cleanTitle = fileName.replace(/\.(mid|midi)$/i, '').trim() || id;
  const bytes = new Uint8Array(buffer);
  const piece = parseMidiBytesToPiece(bytes, { ...options, id });
  const songPack = midiToSongPack(bytes, cleanTitle, { ...options, id });
  const entry: CustomMidiEntry = {
    id,
    title: cleanTitle,
    createdAt: Date.now(),
    piece,
    songPack,
  };
  saveToDisk([entry, ...getCustomMidiSnapshot()]);
  return entry;
}

export function importSongPackJson(jsonText: string, lang: 'zh' | 'en' = 'zh'): CustomMidiEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch {
    throw new Error('JSON 语法错误，请检查大括号与逗号格式');
  }
  const checked = validateSongPack(raw);
  if (!checked.ok) {
    throw new Error(checked.errors.slice(0, 2).join('；'));
  }
  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const spec: SongPackSpec = { ...checked.spec, id };
  const piece = songPackToParsedPiece(spec);
  const title = resolveLocalizedText(spec.title, lang);
  const entry: CustomMidiEntry = {
    id,
    title,
    createdAt: Date.now(),
    piece,
    songPack: spec,
  };
  saveToDisk([entry, ...getCustomMidiSnapshot()]);
  return entry;
}

export function importTextNotation(
  notationText: string,
  options?: { title?: string; format?: TextNotationFormat; lang?: 'zh' | 'en' },
): CustomMidiEntry {
  const id = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const rawSpec = parseTextNotationToSongPack(notationText, {
    id,
    ...(options?.title !== undefined && options.title.trim().length > 0
      ? { title: options.title.trim() }
      : {}),
    ...(options?.format !== undefined ? { format: options.format } : {}),
  });
  const checked = validateSongPack(rawSpec);
  if (!checked.ok) {
    throw new Error(checked.errors.slice(0, 2).join('；'));
  }
  const piece = songPackToParsedPiece(checked.spec);
  const title = resolveLocalizedText(checked.spec.title, options?.lang ?? 'zh');
  const entry: CustomMidiEntry = {
    id,
    title,
    createdAt: Date.now(),
    piece,
    songPack: checked.spec,
  };
  saveToDisk([entry, ...getCustomMidiSnapshot()]);
  return entry;
}

export function serializeEntryToSongPackJson(entry: CustomMidiEntry): string {
  const spec: SongPackSpec =
    entry.songPack ??
    ({
      schemaVersion: 1,
      id: entry.id,
      title: { zh: entry.title, en: entry.title },
      key: { root: entry.piece.keyRoot, mode: 'major' },
      meter: { timeSig: '4/4', bpm: Math.round(entry.piece.estimatedBpm), beatUnit: 'eighth' },
      hands: entry.piece.hands,
      performance: { preset: 'pop-ballad' },
      phrases: entry.piece.phrases.map((p, idx) => ({
        id: p.id,
        cue: { zh: `第 ${idx + 1} 句`, en: `Phrase ${idx + 1}` },
        steps: p.steps.map((st) => ({
          ...(st.rh === undefined ? {} : { rh: entry.piece.keyRoot + st.rh }),
          ...(st.lh === undefined ? {} : { lh: entry.piece.keyRoot + st.lh }),
          dur: st.durBeats,
        })),
      })),
    } satisfies SongPackSpec);
  return JSON.stringify(spec, null, 2);
}

export function sampleSongPackJson(): string {
  return JSON.stringify(createSampleSongPack(), null, 2);
}

export function removeCustomMidiPiece(id: string): void {
  saveToDisk(getCustomMidiSnapshot().filter((entry) => entry.id !== id));
}
