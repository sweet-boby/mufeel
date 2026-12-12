/**
 * 开源钢琴曲库基础设施层（GitHub `music-x-lab/POP909-Dataset` 全量 909 首原始多轨 MIDI）：
 *
 *   1. 轻量加载并缓存 `${BASE_URL}repertoire/pop909/index.json`（全量 909 首元数据检索目录）；
 *   2. 按需并行拉取单曲微文件 `${BASE_URL}repertoire/pop909/<id>.mid`（~12 KB）与
 *      `<id>.ann.json`（~1.5 KB 小节强拍与和弦标注，零 3MB 整包阻塞！），
 *      调用 `@yuegan/core` 的 `decodeRawMidiPerformance` 解码并常驻内存 `Map`，
 *      支持悬停预取（`prefetchPop909Song`）与空闲期批量预热，点入即秒开；
 *   3. 通过 `useSyncExternalStore` 向模块浏览页（内联小节拆解抽屉）与练习会话提供响应式快照。
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  decodeRawMidiPerformance,
  type OpenRepertoireAnnotation,
  type OpenRepertoireSongMeta,
  type RawMidiPerformance,
  type RepertoireBarsPerPhrase,
} from '@yuegan/core';
import * as Progress from '../progress';

export interface LoadedOpenRepertoireSong {
  readonly id: string;
  readonly pieceId: string;
  readonly meta: OpenRepertoireSongMeta;
  readonly annotation: OpenRepertoireAnnotation | undefined;
  readonly performance: RawMidiPerformance;
}

export interface OpenRepertoireCatalogSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly songs: readonly OpenRepertoireSongMeta[];
  readonly byId: ReadonlyMap<string, OpenRepertoireSongMeta>;
  readonly error: string | null;
}

export interface OpenRepertoireSongSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly song: LoadedOpenRepertoireSong | undefined;
  readonly error: string | null;
}

interface Pop909IndexPayload {
  readonly version?: number;
  readonly count?: number;
  readonly songs?: readonly OpenRepertoireSongMeta[];
}

const IDLE_SONG_SNAPSHOT: OpenRepertoireSongSnapshot = {
  status: 'idle',
  song: undefined,
  error: null,
};

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function normalizePop909Id(rawId: string): string {
  const trimmed = rawId.trim().replace(/^pop909-/i, '');
  if (/^\d+$/.test(trimmed)) {
    return trimmed.padStart(3, '0');
  }
  return trimmed;
}

export function pop909PieceId(id: string): string {
  return `pop909-${normalizePop909Id(id)}`;
}

function baseRepertoireUrl(): string {
  const base = import.meta.env.BASE_URL ?? '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}repertoire/pop909`;
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeOpenRepertoire(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let catalogSnapshot: OpenRepertoireCatalogSnapshot = {
  status: 'idle',
  songs: [],
  byId: new Map(),
  error: null,
};

let catalogPromise: Promise<readonly OpenRepertoireSongMeta[]> | null = null;

const performanceCache = new Map<string, RawMidiPerformance>();
const annotationCache = new Map<string, OpenRepertoireAnnotation | undefined>();
const songSnapshots = new Map<string, OpenRepertoireSongSnapshot>();
const songPromises = new Map<string, Promise<LoadedOpenRepertoireSong>>();

export function getPop909CatalogSnapshot(): OpenRepertoireCatalogSnapshot {
  return catalogSnapshot;
}

export function ensurePop909Catalog(): Promise<readonly OpenRepertoireSongMeta[]> {
  if (catalogSnapshot.status === 'ready') {
    return Promise.resolve(catalogSnapshot.songs);
  }
  if (catalogPromise !== null) {
    return catalogPromise;
  }
  catalogSnapshot = {
    ...catalogSnapshot,
    status: 'loading',
    error: null,
  };
  emit();

  catalogPromise = fetch(`${baseRepertoireUrl()}/index.json`)
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as Pop909IndexPayload;
      const rawSongs = Array.isArray(data.songs) ? data.songs : [];
      const songs: OpenRepertoireSongMeta[] = rawSongs.map((item) => ({
        ...item,
        id: normalizePop909Id(item.id),
        title: decodeEntities(item.title),
        artist: decodeEntities(item.artist),
      }));
      const byId = new Map<string, OpenRepertoireSongMeta>();
      for (const s of songs) {
        byId.set(s.id, s);
      }
      catalogSnapshot = {
        status: 'ready',
        songs,
        byId,
        error: null,
      };
      emit();
      return songs;
    })
    .catch((err: unknown) => {
      catalogPromise = null;
      const msg = err instanceof Error ? err.message : String(err);
      catalogSnapshot = {
        status: 'error',
        songs: [],
        byId: new Map(),
        error: msg,
      };
      emit();
      throw err;
    });

  return catalogPromise;
}

async function fetchSongAnnotation(id: string): Promise<OpenRepertoireAnnotation | undefined> {
  if (annotationCache.has(id)) {
    return annotationCache.get(id);
  }
  try {
    const res = await fetch(`${baseRepertoireUrl()}/${id}.ann.json`);
    if (!res.ok) {
      return undefined;
    }
    const data = (await res.json()) as OpenRepertoireAnnotation;
    if (Array.isArray(data.downbeats)) {
      annotationCache.set(id, data);
      return data;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function getPop909SongSnapshot(rawId: string | undefined): OpenRepertoireSongSnapshot {
  if (rawId === undefined || rawId.length === 0) {
    return IDLE_SONG_SNAPSHOT;
  }
  const id = normalizePop909Id(rawId);
  return songSnapshots.get(id) ?? IDLE_SONG_SNAPSHOT;
}

export function getLoadedPop909Song(rawId: string): LoadedOpenRepertoireSong | undefined {
  return songSnapshots.get(normalizePop909Id(rawId))?.song;
}

export function loadPop909Song(rawId: string): Promise<LoadedOpenRepertoireSong> {
  const id = normalizePop909Id(rawId);
  const existing = songSnapshots.get(id);
  if (existing?.status === 'ready' && existing.song !== undefined) {
    return Promise.resolve(existing.song);
  }
  const pending = songPromises.get(id);
  if (pending !== undefined) {
    return pending;
  }

  songSnapshots.set(id, {
    status: 'loading',
    song: undefined,
    error: null,
  });
  emit();

  const promise = Promise.all([
    ensurePop909Catalog().catch(() => [] as readonly OpenRepertoireSongMeta[]),
    fetchSongAnnotation(id),
    (async () => {
      const cachedPerf = performanceCache.get(id);
      if (cachedPerf !== undefined) {
        return cachedPerf;
      }
      const res = await fetch(`${baseRepertoireUrl()}/${id}.mid`);
      if (!res.ok) {
        throw new Error(`MIDI #${id} HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      const perf = decodeRawMidiPerformance(new Uint8Array(buf));
      performanceCache.set(id, perf);
      return perf;
    })(),
  ])
    .then(([_songs, annotation, performance]) => {
      const meta: OpenRepertoireSongMeta = catalogSnapshot.byId.get(id) ?? {
        id,
        title: `POP909 #${id}`,
        artist: 'POP909',
        bpm: Math.round(performance.initialBpm),
        beatsPerBar: performance.timeSigNumerator,
        barCount: performance.inferredDownbeatsSec.length,
        durationSec: Math.round(performance.durationSec * 10) / 10,
      };
      const loaded: LoadedOpenRepertoireSong = {
        id,
        pieceId: pop909PieceId(id),
        meta,
        annotation,
        performance,
      };
      songPromises.delete(id);
      songSnapshots.set(id, {
        status: 'ready',
        song: loaded,
        error: null,
      });
      emit();
      return loaded;
    })
    .catch((err: unknown) => {
      songPromises.delete(id);
      const msg = err instanceof Error ? err.message : String(err);
      songSnapshots.set(id, {
        status: 'error',
        song: undefined,
        error: msg,
      });
      emit();
      throw err;
    });

  songPromises.set(id, promise);
  return promise;
}

/** 鼠标悬停或键盘聚焦曲目卡片时静默预取（~14 KB），点击瞬间 0ms 直达练习页。 */
export function prefetchPop909Song(rawId: string): void {
  const id = normalizePop909Id(rawId);
  const existing = songSnapshots.get(id);
  if (existing?.status === 'ready' || songPromises.has(id)) {
    return;
  }
  void loadPop909Song(id).catch(() => undefined);
}

/** 空闲期静默预热首批热门/可见曲目，避免竞争主界面首屏加载。 */
export function prefetchPop909Batch(rawIds: readonly string[]): void {
  if (typeof window === 'undefined' || rawIds.length === 0) return;
  const targets = rawIds
    .map(normalizePop909Id)
    .filter((id) => songSnapshots.get(id)?.status !== 'ready' && !songPromises.has(id))
    .slice(0, 6);
  if (targets.length === 0) return;

  const run = (): void => {
    let idx = 0;
    const step = (): void => {
      if (idx >= targets.length) return;
      const next = targets[idx]!;
      idx += 1;
      void loadPop909Song(next)
        .catch(() => undefined)
        .finally(() => {
          window.setTimeout(step, 60);
        });
    };
    step();
  };

  const ric = (
    window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof ric === 'function') {
    ric(run, { timeout: 900 });
  } else {
    window.setTimeout(run, 250);
  }
}

export function retryPop909Catalog(): void {
  catalogPromise = null;
  catalogSnapshot = {
    status: 'idle',
    songs: [],
    byId: new Map(),
    error: null,
  };
  void ensurePop909Catalog().catch(() => undefined);
}

export function usePop909Catalog(): OpenRepertoireCatalogSnapshot {
  const snap = useSyncExternalStore(
    subscribeOpenRepertoire,
    getPop909CatalogSnapshot,
    getPop909CatalogSnapshot,
  );
  useEffect(() => {
    if (snap.status === 'idle') {
      void ensurePop909Catalog().catch(() => undefined);
    }
  }, [snap.status]);
  return snap;
}

export function usePop909Song(
  rawId: string | undefined,
): OpenRepertoireSongSnapshot & { readonly retry: () => void } {
  const getSnap = useCallback(() => getPop909SongSnapshot(rawId), [rawId]);
  const snap = useSyncExternalStore(subscribeOpenRepertoire, getSnap, getSnap);

  useEffect(() => {
    if (rawId !== undefined && rawId.length > 0 && snap.status === 'idle') {
      void loadPop909Song(rawId).catch(() => undefined);
    }
  }, [rawId, snap.status]);

  const retry = useCallback(() => {
    if (rawId === undefined || rawId.length === 0) return;
    const id = normalizePop909Id(rawId);
    songPromises.delete(id);
    songSnapshots.delete(id);
    void loadPop909Song(id).catch(() => undefined);
  }, [rawId]);

  return {
    ...snap,
    retry,
  };
}

export function getPreferredBarsPerPhrase(): RepertoireBarsPerPhrase {
  return Progress.getState().settings.blindBarsPerPhrase;
}

export function setPreferredBarsPerPhrase(bars: RepertoireBarsPerPhrase): void {
  Progress.updateSettings({ blindBarsPerPhrase: bars });
}

export function getPreferredRepertoireScope(): 'phrase' | 'follow' {
  return Progress.getState().settings.blindRepertoireScope;
}

export function setPreferredRepertoireScope(scope: 'phrase' | 'follow'): void {
  Progress.updateSettings({ blindRepertoireScope: scope });
}
