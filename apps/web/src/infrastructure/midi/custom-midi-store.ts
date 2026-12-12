/**
 * 用户导入的标准 MIDI 曲谱（.mid）本地曲库（基础设施层）。
 *
 * 二进制解析调用 `@yuegan/core` 的 `parseMidiBytesToPiece`，这里只负责读写 `localStorage`
 * 并通过 `useSyncExternalStore` 通知界面刷新自定义曲目列表。
 */

import {
  inspectMidiBytes,
  parseMidiBytesToPiece,
  type MidiInspection,
  type MidiParseOptions,
  type ParsedMidiPiece,
} from '@yuegan/core';

const STORAGE_KEY = 'yuegan.customMidi.v1';

export interface CustomMidiEntry {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly piece: ParsedMidiPiece;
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
  const piece = parseMidiBytesToPiece(new Uint8Array(buffer), { ...options, id });
  const entry: CustomMidiEntry = {
    id,
    title: cleanTitle,
    createdAt: Date.now(),
    piece,
  };
  saveToDisk([entry, ...getCustomMidiSnapshot()]);
  return entry;
}

export function removeCustomMidiPiece(id: string): void {
  saveToDisk(getCustomMidiSnapshot().filter((entry) => entry.id !== id));
}
