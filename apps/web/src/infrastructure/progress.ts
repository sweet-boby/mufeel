/**
 * 进度与设置的唯一存档（基础设施层）。
 *
 * 从 earpath-app 的 js/state.js 移植，语义保持一致：按「技能项」和「关卡」两级记录
 * 答题历史，最近若干题的对错决定关卡是否完成、以及下一题该偏向哪个薄弱项。
 *
 * 与 React 的接缝只有一处：`useProgressVersion()`。状态本身故意做成可变对象
 * （和 earpath 一样），每次写入后 version 自增，订阅者据此重新渲染——
 * 这样答题热路径上不需要深拷贝整棵状态树。
 */

import { MODULES, levelRule, moduleById } from '../course/curriculum';
import type {
  BlindErrorMode,
  BlindGuidanceTier,
  BlindHandFocus,
  FingeringEngineId,
  HandSize,
  RepertoireBarsPerPhrase,
  RepertoireTextureMode,
} from '@yuegan/core';
import type { Lang } from '../i18n/types';
import { DEFAULT_LANG, isLang } from '../i18n/languages';

const KEY = 'yuegan.progress.v1';

export interface ItemStats {
  a: number;
  c: number;
  recent: number[];
}

export interface LevelStats extends ItemStats {
  completedAt: number | null;
}

export type BlindPedalMode = 'smart' | 'phrase-first' | 'sustain-only';

export type ChordTransitionMasteryTier = 'learn' | 'symbol' | 'ear';

export interface Settings {
  volume: number;
  autoAdvance: boolean;
  chordStyle: 'block' | 'block+arp' | 'arp';
  degreeLabels: 'solfege' | 'number';
  /** 旋律题的速度：每个音多少秒。 */
  melodyTempo: number;
  /** 自由模式：所有关卡解锁。 */
  freeRoam: boolean;
  language: Lang;
  /** 盲听盲弹的视觉脚手架梯度：L1 引导 / L2 半盲 / L3 纯盲。 */
  blindTier: BlindGuidanceTier;
  /** L3 纯盲模式下的错音处理：卡位纠错 vs 连续弹完。 */
  blindL3ErrorMode: BlindErrorMode;
  /** 连接 MIDI 电钢琴时的网页端发声模式：仅电钢琴发声 vs 网页叠加回响。 */
  midiSoundMode: 'piano-only' | 'web-echo';
  /** 是否通过 MIDI Out 让连接的电钢琴自己弹奏题目。 */
  midiOutPlayback: boolean;
  /** 琴上双手材质：全息半透明 / 极简线框 / 自然暖肤。 */
  handStyle: 'holo' | 'wire' | 'skin';
  /** 手部不透明度 0.15..0.90（默认 0.38 透视不挡键）。 */
  handOpacity: number;
  /** 手掌大小倍率 0.75..1.35。 */
  handScale: number;
  /** 五指舒展张角倍率 0.80..1.25。 */
  fingerSpread: number;
  /** 舞台镜头模式：全局琴键 vs 特写跟随。 */
  stageZoom: 'fit' | 'focus';
  /** L1 是否显示下一音预备轨迹与准星。 */
  blindNextPreview: boolean;
  /** 盲弹踏板快捷模式：智能脚踏 / 单踩听句 / 纯延音防误触。 */
  blindPedalMode: BlindPedalMode;
  /** 电脑端快捷键：听当前音 / 听当前句 / 下一句 / 重弹本句。 */
  blindKeyHearNote: string;
  blindKeyHearPhrase: string;
  blindKeyNextPhrase: string;
  blindKeyResetPhrase: string;
  /** 电钢琴边角琴键快捷键（MIDI 音高，默认 A0=21 / B0=23 / C1=24 / A#0=22）。 */
  blindMidiHearNote: number;
  blindMidiHearPhrase: number;
  blindMidiNextPhrase: number;
  blindMidiResetPhrase: number;
  /** 已连接 MIDI 电钢琴时，是否仍保留电脑字母键（Z-/ Q-=）虚拟弹音（默认关以防误触算错）。 */
  blindQwertyPianoWhenMidi: boolean;
  /** 开源曲库默认每句切分小节数（1 / 2 / 4 / 8 小节，默认 2 小节）。 */
  blindBarsPerPhrase: RepertoireBarsPerPhrase;
  /** 开源曲库默认进入练习模式（分散小节精练 vs 跟弹全曲，默认分散小节精练 'phrase'）。 */
  blindRepertoireScope: 'phrase' | 'follow';
  /** 迁移标记：确保旧版默认 'follow' 自动平滑升级为分散小节精练 'phrase'。 */
  repertoireScopeV2?: boolean;
  /** 和弦转换练习默认掌握阶段：L1 识弦跟按 ('learn') / L2 看名盲按 ('symbol') / L3 纯听盲按 ('ear')。 */
  chordTransitionTier: ChordTransitionMasteryTier;
  /** 单手练习时是否自动叠加另一只手的背景伴奏（默认关，避免干扰听音与节奏）。 */
  blindAutoAccompany: boolean;
  /** 盲弹指法求解引擎。 */
  blindFingeringEngine: FingeringEngineId;
  /** 盲弹手掌跨度档位（small / medium / large）。 */
  blindHandSize: HandSize;
}

export type BlindTempoScale = 0.6 | 0.75 | 0.9 | 1 | 1.15;

export interface BlindPieceRecord {
  lastPhraseIndex: number;
  phraseCursorExplicit?: boolean;
  transposeSemitones: number;
  transposeExplicit?: boolean;
  tempoScale: BlindTempoScale;
  tempoExplicit?: boolean;
  autoRamp: boolean;
  scope?: 'phrase' | 'follow' | 'full';
  handFocus?: BlindHandFocus;
  barsPerPhrase?: RepertoireBarsPerPhrase;
  textureMode?: RepertoireTextureMode;
  tier?: BlindGuidanceTier;
  l3ErrorMode?: BlindErrorMode;
  bestTier: BlindGuidanceTier | null;
  bestAccuracyPct: number;
  bestSpeedNpm: number | null;
  bestRhythmPct: number | null;
  phraseMastery: Record<string, 0 | 1>;
  stageMastery?: Record<string, 0 | 1>;
}

export interface SongJourneyRecord {
  songId: string;
  keyMode: 'beginner-white' | 'original' | 'custom';
  customTranspose: number;
  currentStep: 1 | 2 | 3 | 4 | 5;
  stepCompleted: [boolean, boolean, boolean, boolean, boolean];
  masteredBlockIds: string[];
  selectedGroove: string;
  bestFlowAccuracyPct: number;
  bestBlindAccuracyPct: number;
  melodyVolume: number;
  drumEnabled: boolean;
  lastPlayedAt: number;
}

export interface ProgressState {
  version: 1;
  onboarded: boolean;
  settings: Settings;
  /** moduleId -> 入门路径预解锁的关卡数。 */
  preUnlock: Record<string, number>;
  items: Record<string, ItemStats>;
  levels: Record<string, LevelStats>;
  blindRecords: Record<string, BlindPieceRecord>;
  confusions: Record<string, number>;
  activity: Record<string, { a: number; c: number }>;
  streak: { current: number; best: number; lastDay: string | null };
  lastPracticed: string | null;
  totals: { a: number; c: number };
  songJourneys?: Record<string, SongJourneyRecord>;
  unlockedChordMask?: number;
  unlockedGrooves?: string[];
  songLrc?: Record<string, string>;
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 0.9,
  autoAdvance: true,
  chordStyle: 'block+arp',
  degreeLabels: 'solfege',
  melodyTempo: 0.55,
  freeRoam: false,
  language: DEFAULT_LANG,
  blindTier: 'anchor',
  blindL3ErrorMode: 'gate',
  midiSoundMode: 'piano-only',
  midiOutPlayback: false,
  handStyle: 'holo',
  handOpacity: 0.38,
  handScale: 1.0,
  fingerSpread: 1.0,
  stageZoom: 'fit',
  blindNextPreview: true,
  blindPedalMode: 'smart',
  blindKeyHearNote: '1',
  blindKeyHearPhrase: ' ',
  blindKeyNextPhrase: 'Enter',
  blindKeyResetPhrase: 'Tab',
  blindMidiHearNote: 21,
  blindMidiHearPhrase: 23,
  blindMidiNextPhrase: 24,
  blindMidiResetPhrase: 22,
  blindQwertyPianoWhenMidi: false,
  blindBarsPerPhrase: 2,
  blindRepertoireScope: 'phrase',
  repertoireScopeV2: true,
  chordTransitionTier: 'learn',
  blindAutoAccompany: false,
  blindFingeringEngine: 'ergonomic-v3',
  blindHandSize: 'medium',
};

function blank(): ProgressState {
  return {
    version: 1,
    onboarded: false,
    settings: { ...DEFAULT_SETTINGS },
    preUnlock: {},
    items: {},
    levels: {},
    blindRecords: {},
    confusions: {},
    activity: {},
    streak: { current: 0, best: 0, lastDay: null },
    lastPracticed: null,
    totals: { a: 0, c: 0 },
  };
}

let state: ProgressState = blank();
let version = 0;
const listeners = new Set<() => void>();

export function getState(): ProgressState {
  return state;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getVersion(): number {
  return version;
}

function emit(): void {
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}

function normalizeSettings(raw: unknown): Settings {
  const input = (raw ?? {}) as Partial<Settings>;
  const blindTier: BlindGuidanceTier =
    input.blindTier === 'guided' ||
    input.blindTier === 'anchor' ||
    input.blindTier === 'fingering' ||
    input.blindTier === 'blind'
      ? input.blindTier
      : DEFAULT_SETTINGS.blindTier;
  const blindL3ErrorMode: BlindErrorMode =
    input.blindL3ErrorMode === 'gate' || input.blindL3ErrorMode === 'flow'
      ? input.blindL3ErrorMode
      : DEFAULT_SETTINGS.blindL3ErrorMode;
  const midiSoundMode: 'piano-only' | 'web-echo' =
    input.midiSoundMode === 'piano-only' || input.midiSoundMode === 'web-echo'
      ? input.midiSoundMode
      : DEFAULT_SETTINGS.midiSoundMode;
  const handStyle: 'holo' | 'wire' | 'skin' =
    input.handStyle === 'holo' || input.handStyle === 'wire' || input.handStyle === 'skin'
      ? input.handStyle
      : DEFAULT_SETTINGS.handStyle;
  const clampNum = (val: unknown, min: number, max: number, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val)
      ? Math.min(max, Math.max(min, val))
      : fallback;
  const stageZoom: 'fit' | 'focus' =
    input.stageZoom === 'fit' || input.stageZoom === 'focus'
      ? input.stageZoom
      : DEFAULT_SETTINGS.stageZoom;
  const blindPedalMode: BlindPedalMode =
    input.blindPedalMode === 'smart' ||
    input.blindPedalMode === 'phrase-first' ||
    input.blindPedalMode === 'sustain-only'
      ? input.blindPedalMode
      : DEFAULT_SETTINGS.blindPedalMode;
  const strKey = (val: unknown, fallback: string): string =>
    typeof val === 'string' && val.length > 0 ? val : fallback;
  const midiKey = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isInteger(val) && val >= 21 && val <= 108 ? val : fallback;
  return {
    ...DEFAULT_SETTINGS,
    ...input,
    language: isLang(input.language) ? input.language : DEFAULT_SETTINGS.language,
    blindTier,
    blindL3ErrorMode,
    midiSoundMode,
    midiOutPlayback:
      typeof input.midiOutPlayback === 'boolean'
        ? input.midiOutPlayback
        : DEFAULT_SETTINGS.midiOutPlayback,
    handStyle,
    handOpacity: clampNum(input.handOpacity, 0.15, 0.9, DEFAULT_SETTINGS.handOpacity),
    handScale: clampNum(input.handScale, 0.75, 1.35, DEFAULT_SETTINGS.handScale),
    fingerSpread: clampNum(input.fingerSpread, 0.8, 1.25, DEFAULT_SETTINGS.fingerSpread),
    stageZoom,
    blindNextPreview:
      typeof input.blindNextPreview === 'boolean'
        ? input.blindNextPreview
        : DEFAULT_SETTINGS.blindNextPreview,
    blindPedalMode,
    blindKeyHearNote: strKey(input.blindKeyHearNote, DEFAULT_SETTINGS.blindKeyHearNote),
    blindKeyHearPhrase: strKey(input.blindKeyHearPhrase, DEFAULT_SETTINGS.blindKeyHearPhrase),
    blindKeyNextPhrase: strKey(input.blindKeyNextPhrase, DEFAULT_SETTINGS.blindKeyNextPhrase),
    blindKeyResetPhrase: strKey(input.blindKeyResetPhrase, DEFAULT_SETTINGS.blindKeyResetPhrase),
    blindMidiHearNote: midiKey(input.blindMidiHearNote, DEFAULT_SETTINGS.blindMidiHearNote),
    blindMidiHearPhrase: midiKey(input.blindMidiHearPhrase, DEFAULT_SETTINGS.blindMidiHearPhrase),
    blindMidiNextPhrase: midiKey(input.blindMidiNextPhrase, DEFAULT_SETTINGS.blindMidiNextPhrase),
    blindMidiResetPhrase: midiKey(input.blindMidiResetPhrase, DEFAULT_SETTINGS.blindMidiResetPhrase),
    blindQwertyPianoWhenMidi:
      typeof input.blindQwertyPianoWhenMidi === 'boolean'
        ? input.blindQwertyPianoWhenMidi
        : DEFAULT_SETTINGS.blindQwertyPianoWhenMidi,
    blindBarsPerPhrase:
      input.blindBarsPerPhrase === 1 ||
      input.blindBarsPerPhrase === 2 ||
      input.blindBarsPerPhrase === 4 ||
      input.blindBarsPerPhrase === 8
        ? input.blindBarsPerPhrase
        : DEFAULT_SETTINGS.blindBarsPerPhrase,
    blindRepertoireScope:
      input.repertoireScopeV2 === true &&
      (input.blindRepertoireScope === 'phrase' || input.blindRepertoireScope === 'follow')
        ? input.blindRepertoireScope
        : DEFAULT_SETTINGS.blindRepertoireScope,
    repertoireScopeV2: true,
    chordTransitionTier:
      input.chordTransitionTier === 'learn' ||
      input.chordTransitionTier === 'symbol' ||
      input.chordTransitionTier === 'ear'
        ? input.chordTransitionTier
        : DEFAULT_SETTINGS.chordTransitionTier,
    blindAutoAccompany:
      typeof input.blindAutoAccompany === 'boolean'
        ? input.blindAutoAccompany
        : DEFAULT_SETTINGS.blindAutoAccompany,
    blindFingeringEngine: normalizeFingeringEngine(input.blindFingeringEngine),
    blindHandSize: normalizeHandSize(input.blindHandSize),
  };
}

function normalizeFingeringEngine(raw: unknown): FingeringEngineId {
  return raw === 'classic-v2' ||
    raw === 'ergonomic-v3' ||
    raw === 'ackit-beam' ||
    raw === 'lumikey-ai'
    ? raw
    : DEFAULT_SETTINGS.blindFingeringEngine;
}

function normalizeHandSize(raw: unknown): HandSize {
  return raw === 'small' || raw === 'medium' || raw === 'large'
    ? raw
    : DEFAULT_SETTINGS.blindHandSize;
}

const TEMPO_SCALES: readonly BlindTempoScale[] = [0.6, 0.75, 0.9, 1, 1.15];

function clampTempoScale(val: unknown): BlindTempoScale {
  if (typeof val === 'number') {
    for (const s of TEMPO_SCALES) {
      if (Math.abs(val - s) < 0.02) return s;
    }
  }
  return 1;
}

function defaultBlindRecord(): BlindPieceRecord {
  return {
    lastPhraseIndex: 0,
    transposeSemitones: 0,
    tempoScale: 1,
    autoRamp: false,
    bestTier: null,
    bestAccuracyPct: 0,
    bestSpeedNpm: null,
    bestRhythmPct: null,
    phraseMastery: {},
  };
}

function normalizeBlindRecords(raw: unknown): Record<string, BlindPieceRecord> {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Record<string, BlindPieceRecord> = {};
  for (const [k, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val !== 'object' || val === null) continue;
    const r = val as Partial<BlindPieceRecord>;
    const base = defaultBlindRecord();
    const tierRank = r.bestTier;
    const validTier: BlindGuidanceTier | null =
      tierRank === 'guided' || tierRank === 'anchor' || tierRank === 'fingering' || tierRank === 'blind'
        ? tierRank
        : null;
    const validScope =
      r.scope === 'phrase' || r.scope === 'follow' || r.scope === 'full' ? r.scope : undefined;
    const validHand: BlindHandFocus | undefined =
      r.handFocus === 'rh' || r.handFocus === 'lh' || r.handFocus === 'both' ? r.handFocus : undefined;
    const validBars: RepertoireBarsPerPhrase | undefined =
      r.barsPerPhrase === 1 || r.barsPerPhrase === 2 || r.barsPerPhrase === 4 || r.barsPerPhrase === 8
        ? r.barsPerPhrase
        : undefined;
    const validTexture: RepertoireTextureMode | undefined =
      r.textureMode === 'melody' || r.textureMode === 'chords' || r.textureMode === 'full'
        ? r.textureMode
        : undefined;
    const validPieceTier: BlindGuidanceTier | undefined =
      r.tier === 'guided' || r.tier === 'anchor' || r.tier === 'fingering' || r.tier === 'blind'
        ? r.tier
        : undefined;
    const validL3ErrorMode: BlindErrorMode | undefined =
      r.l3ErrorMode === 'gate' || r.l3ErrorMode === 'flow' ? r.l3ErrorMode : undefined;
    const mastery: Record<string, 0 | 1> = {};
    if (typeof r.phraseMastery === 'object' && r.phraseMastery !== null) {
      for (const [idx, m] of Object.entries(r.phraseMastery)) {
        if (m === 0 || m === 1) mastery[idx] = m;
      }
    }
    const stageMastery: Record<string, 0 | 1> = {};
    if (typeof r.stageMastery === 'object' && r.stageMastery !== null) {
      for (const [sid, m] of Object.entries(r.stageMastery)) {
        if (m === 0 || m === 1) stageMastery[sid] = m;
      }
    }
    const lastPhraseIndex =
      typeof r.lastPhraseIndex === 'number' && r.lastPhraseIndex >= 0
        ? Math.trunc(r.lastPhraseIndex)
        : 0;
    const transposeSemitones =
      typeof r.transposeSemitones === 'number'
        ? Math.max(-5, Math.min(6, Math.trunc(r.transposeSemitones)))
        : 0;
    const phraseCursorExplicit =
      typeof r.phraseCursorExplicit === 'boolean'
        ? r.phraseCursorExplicit
        : lastPhraseIndex > 0 || Object.keys(mastery).length > 0
          ? true
          : undefined;
    const transposeExplicit =
      typeof r.transposeExplicit === 'boolean'
        ? r.transposeExplicit
        : transposeSemitones !== 0
          ? true
          : undefined;
    const clampedTempo = clampTempoScale(r.tempoScale);
    const tempoExplicit =
      typeof r.tempoExplicit === 'boolean'
        ? r.tempoExplicit
        : Math.abs(clampedTempo - 1) > 0.02
          ? true
          : undefined;
    out[k] = {
      ...base,
      lastPhraseIndex,
      ...(phraseCursorExplicit === undefined ? {} : { phraseCursorExplicit }),
      transposeSemitones,
      ...(transposeExplicit === undefined ? {} : { transposeExplicit }),
      tempoScale: clampedTempo,
      ...(tempoExplicit === undefined ? {} : { tempoExplicit }),
      autoRamp: typeof r.autoRamp === 'boolean' ? r.autoRamp : false,
      ...(validScope === undefined ? {} : { scope: validScope }),
      ...(validHand === undefined ? {} : { handFocus: validHand }),
      ...(validBars === undefined ? {} : { barsPerPhrase: validBars }),
      ...(validTexture === undefined ? {} : { textureMode: validTexture }),
      ...(validPieceTier === undefined ? {} : { tier: validPieceTier }),
      ...(validL3ErrorMode === undefined ? {} : { l3ErrorMode: validL3ErrorMode }),
      bestTier: validTier,
      bestAccuracyPct:
        typeof r.bestAccuracyPct === 'number'
          ? Math.max(0, Math.min(100, Math.round(r.bestAccuracyPct)))
          : 0,
      bestSpeedNpm: typeof r.bestSpeedNpm === 'number' ? Math.round(r.bestSpeedNpm) : null,
      bestRhythmPct: typeof r.bestRhythmPct === 'number' ? Math.round(r.bestRhythmPct) : null,
      phraseMastery: mastery,
      ...(Object.keys(stageMastery).length === 0 ? {} : { stageMastery }),
    };
  }
  return out;
}

export function load(): void {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw !== null) {
      const data = JSON.parse(raw) as Partial<ProgressState>;
      const normalizedJourneys = normalizeSongJourneys(data.songJourneys);
      const normalizedMask = normalizeChordMask(data.unlockedChordMask);
      const normalizedGrooves = normalizeGrooves(data.unlockedGrooves);
      const normalizedLrc = normalizeSongLrc(data.songLrc);
      state = {
        ...blank(),
        ...data,
        settings: normalizeSettings(data.settings),
        blindRecords: normalizeBlindRecords(data.blindRecords),
        ...(normalizedJourneys === undefined ? {} : { songJourneys: normalizedJourneys }),
        ...(normalizedMask === undefined ? {} : { unlockedChordMask: normalizedMask }),
        ...(normalizedGrooves === undefined ? {} : { unlockedGrooves: normalizedGrooves }),
        ...(normalizedLrc === undefined ? {} : { songLrc: normalizedLrc }),
      };
    }
  } catch (error) {
    console.warn('yuegan: 读取存档失败', error);
  }
}

export function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('yuegan: 写入存档失败', error);
  }
}

export function resetAll(): void {
  state = blank();
  save();
  emit();
}

export function updateSettings(patch: Partial<Settings>): void {
  state.settings = { ...state.settings, ...patch };
  save();
  emit();
}

export function setBlindFingeringEngine(engine: FingeringEngineId): void {
  updateSettings({ blindFingeringEngine: normalizeFingeringEngine(engine) });
}

export function setBlindHandSize(handSize: HandSize): void {
  updateSettings({ blindHandSize: normalizeHandSize(handSize) });
}

const today = (): string => new Date().toISOString().slice(0, 10);

function bumpStreak(): void {
  const day = today();
  const streak = state.streak;
  if (streak.lastDay === day) {
    return;
  }
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  streak.current = streak.lastDay === yesterday ? streak.current + 1 : 1;
  streak.best = Math.max(streak.best, streak.current);
  streak.lastDay = day;
}

// ── 技能项与关卡统计 ──────────────────────────────────────────────────────────

const RECENT_CAP = 20;

export function itemStats(key: string): ItemStats {
  return state.items[key] ?? { a: 0, c: 0, recent: [] };
}

export function levelKey(moduleId: string, idx: number): string {
  return `${moduleId}:${idx}`;
}

export function levelStats(moduleId: string, idx: number): LevelStats {
  return state.levels[levelKey(moduleId, idx)] ?? { a: 0, c: 0, recent: [], completedAt: null };
}

/** 最近 n 题的正确率；没答过时返回 null（由权重函数负责优先出没见过的题）。 */
export function itemRecentAccuracy(key: string, n = 10): number | null {
  const recent = itemStats(key).recent.slice(-n);
  if (recent.length === 0) {
    return null;
  }
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

/** 出题权重：没见过和最近老错的技能项更常出现。 */
export function itemWeight(key: string): number {
  const stats = itemStats(key);
  if (stats.a < 3) {
    return 3;
  }
  const accuracy = itemRecentAccuracy(key) ?? 0;
  return 1 + 4 * (1 - accuracy);
}

export interface ItemResult {
  key: string;
  correct: boolean;
}

export interface Confusion {
  correctId: string;
  answeredId: string;
}

/**
 * 记录一道题。`itemResults` 是这道题练到的每个技能项（序列题按槽位记多条），
 * `correct` 是整题对错，用来判断关卡是否完成。
 */
export function recordAnswer(
  moduleId: string,
  levelIdx: number,
  itemResults: readonly ItemResult[],
  correct: boolean,
  confusion: Confusion | null = null,
): { justCompleted: boolean } {
  for (const { key, correct: ok } of itemResults) {
    const stats = state.items[key] ?? { a: 0, c: 0, recent: [] };
    stats.a += 1;
    if (ok) {
      stats.c += 1;
    }
    stats.recent.push(ok ? 1 : 0);
    if (stats.recent.length > RECENT_CAP) {
      stats.recent.shift();
    }
    state.items[key] = stats;
  }

  const key = levelKey(moduleId, levelIdx);
  const stats = state.levels[key] ?? { a: 0, c: 0, recent: [], completedAt: null };
  stats.a += 1;
  if (correct) {
    stats.c += 1;
  }
  stats.recent.push(correct ? 1 : 0);
  if (stats.recent.length > RECENT_CAP) {
    stats.recent.shift();
  }
  state.levels[key] = stats;

  if (confusion !== null && confusion.correctId !== confusion.answeredId) {
    const confusionKey = `${moduleId}|${confusion.correctId}>${confusion.answeredId}`;
    state.confusions[confusionKey] = (state.confusions[confusionKey] ?? 0) + 1;
  }

  // 模唱的自评保留在关卡和 sg: 技能项，但不混入全站客观正确率。
  const selfAssessed = moduleById(moduleId)?.levels[levelIdx]?.kind === 'sing';
  const day = today();
  const activity = state.activity[day] ?? { a: 0, c: 0 };
  activity.a += 1;
  if (correct) {
    activity.c += 1;
  }
  state.activity[day] = activity;

  if (!selfAssessed) {
    state.totals.a += 1;
    if (correct) {
      state.totals.c += 1;
    }
  }
  state.lastPracticed = moduleId;
  bumpStreak();

  // 关卡完成口径：答满 window 题之后，最近 window 题里对够 need 题。
  const mod = moduleById(moduleId);
  let justCompleted = false;
  if (mod !== undefined) {
    const rule = levelRule(mod, levelIdx);
    if (stats.completedAt === null && stats.a >= rule.window) {
      const window = stats.recent.slice(-rule.window);
      const got = window.reduce((a, b) => a + b, 0);
      if (got >= rule.need) {
        stats.completedAt = Date.now();
        justCompleted = true;
      }
    }
  }

  save();
  emit();
  return { justCompleted };
}

/** 最近十二次客观作答不超过五次正确时，建议退回上一关；不强制倒退、不用于模唱自评。 */
export function shouldReviewPrevious(moduleId: string, idx: number): boolean {
  if (idx <= 0 || moduleById(moduleId)?.levels[idx]?.kind === 'sing') return false;
  const recent = levelStats(moduleId, idx).recent.slice(-12);
  return recent.length === 12 && recent.reduce((sum, value) => sum + value, 0) <= 5;
}

/** 关卡进度 0..1，用于圆环。 */
export function levelProgress(moduleId: string, idx: number): number {
  const mod = moduleById(moduleId);
  if (mod === undefined) {
    return 0;
  }
  const stats = levelStats(moduleId, idx);
  if (stats.completedAt !== null) {
    return 1;
  }
  const rule = levelRule(mod, idx);
  const window = stats.recent.slice(-rule.window);
  const got = window.reduce((a, b) => a + b, 0);
  return Math.min(got / rule.need, 0.97); // 完成之前永远不显示满环
}

export function isLevelComplete(moduleId: string, idx: number): boolean {
  return levelStats(moduleId, idx).completedAt !== null;
}

export function isLevelUnlocked(moduleId: string, idx: number): boolean {
  if (state.settings.freeRoam || moduleId === 'blindplay' || moduleId === 'chordtransitions') {
    return true;
  }
  if (idx === 0) {
    return true;
  }
  if ((state.preUnlock[moduleId] ?? 0) > idx) {
    return true;
  }
  return isLevelComplete(moduleId, idx - 1);
}

/** 「继续练习」该去哪一关：前沿之后第一个没完成且已解锁的关卡。 */
export function currentLevelIndex(moduleId: string): number {
  const mod = moduleById(moduleId);
  if (mod === undefined) {
    return 0;
  }
  const pre = Math.min(state.preUnlock[moduleId] ?? 0, mod.levels.length) - 1;
  let active = -1;
  for (let i = 0; i < mod.levels.length; i += 1) {
    if (levelStats(moduleId, i).a > 0) {
      active = i;
    }
  }
  const start = Math.max(0, pre, active);
  for (let i = start; i < mod.levels.length; i += 1) {
    if (!isLevelComplete(moduleId, i) && isLevelUnlocked(moduleId, i)) {
      return i;
    }
  }
  for (let i = 0; i < mod.levels.length; i += 1) {
    if (!isLevelComplete(moduleId, i) && isLevelUnlocked(moduleId, i)) {
      return i;
    }
  }
  return mod.levels.length - 1;
}

export function moduleCompletedCount(moduleId: string): number {
  const mod = moduleById(moduleId);
  if (mod === undefined) {
    return 0;
  }
  let done = 0;
  for (let i = 0; i < mod.levels.length; i += 1) {
    if (isLevelComplete(moduleId, i)) {
      done += 1;
    }
  }
  return done;
}

export function moduleStarted(moduleId: string): boolean {
  const mod = moduleById(moduleId);
  if (mod === undefined) {
    return false;
  }
  for (let i = 0; i < mod.levels.length; i += 1) {
    if (levelStats(moduleId, i).a > 0) {
      return true;
    }
  }
  return false;
}

/** 首页「继续」卡片推荐哪一关。 */
export function recommendation(): { moduleId: string; levelIdx: number } {
  const last = state.lastPracticed;
  if (last !== null && moduleById(last) !== undefined) {
    return { moduleId: last, levelIdx: currentLevelIndex(last) };
  }
  for (const mod of MODULES) {
    if ((state.preUnlock[mod.id] ?? 0) < mod.levels.length) {
      return { moduleId: mod.id, levelIdx: currentLevelIndex(mod.id) };
    }
  }
  return { moduleId: 'pitch', levelIdx: 0 };
}

export interface ConfusionRow {
  moduleId: string;
  correctId: string;
  answeredId: string;
  count: number;
}

export function topConfusions(limit = 8): ConfusionRow[] {
  return Object.entries(state.confusions)
    .map(([key, count]) => {
      const [moduleId = '', pair = ''] = key.split('|');
      const [correctId = '', answeredId = ''] = pair.split('>');
      return { moduleId, correctId, answeredId, count };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export function getBlindPieceRecord(pieceId: string): BlindPieceRecord {
  const rec = state.blindRecords[pieceId];
  return rec ?? defaultBlindRecord();
}

export function getEffectiveBlindTier(
  pieceId: string,
  pieceHands?: 'rh' | 'lh' | 'both',
): BlindGuidanceTier {
  const rec = state.blindRecords[pieceId];
  if (rec?.tier !== undefined) return rec.tier;
  if (
    pieceHands !== undefined &&
    pieceHands !== 'both' &&
    state.settings.blindTier === DEFAULT_SETTINGS.blindTier
  ) {
    return 'guided';
  }
  return state.settings.blindTier;
}

export function getEffectiveBlindL3ErrorMode(pieceId: string): BlindErrorMode {
  const rec = state.blindRecords[pieceId];
  return rec?.l3ErrorMode ?? state.settings.blindL3ErrorMode;
}

export function getEffectiveBlindTempoScale(
  pieceId: string,
  pieceHands?: 'rh' | 'lh' | 'both',
): BlindTempoScale {
  const rec = state.blindRecords[pieceId];
  if (rec?.tempoExplicit === true) return rec.tempoScale;
  if (rec !== undefined && Math.abs(rec.tempoScale - 1) > 0.02) return rec.tempoScale;
  if (pieceHands !== undefined && pieceHands !== 'both') {
    return 0.75;
  }
  return rec?.tempoScale ?? 1;
}

export function updateBlindPiecePrefs(
  pieceId: string,
  patch: Partial<
    Pick<
      BlindPieceRecord,
      | 'lastPhraseIndex'
      | 'phraseCursorExplicit'
      | 'transposeSemitones'
      | 'transposeExplicit'
      | 'tempoScale'
      | 'tempoExplicit'
      | 'autoRamp'
      | 'scope'
      | 'handFocus'
      | 'barsPerPhrase'
      | 'textureMode'
      | 'tier'
      | 'l3ErrorMode'
    >
  >,
): void {
  const prev = state.blindRecords[pieceId] ?? defaultBlindRecord();
  state.blindRecords[pieceId] = {
    ...prev,
    ...patch,
    ...(patch.lastPhraseIndex !== undefined
      ? { phraseCursorExplicit: patch.phraseCursorExplicit ?? true }
      : {}),
    ...(patch.tempoScale !== undefined
      ? {
          tempoScale: clampTempoScale(patch.tempoScale),
          tempoExplicit: patch.tempoExplicit ?? true,
        }
      : {}),
    ...(patch.transposeSemitones !== undefined
      ? {
          transposeSemitones: Math.max(-5, Math.min(6, Math.trunc(patch.transposeSemitones))),
        }
      : {}),
  };
  save();
  emit();
}

const TIER_ORDER: Record<BlindGuidanceTier, number> = {
  guided: 1,
  anchor: 2,
  fingering: 3,
  blind: 4,
};

export function recordBlindAttempt(
  pieceId: string,
  input: {
    readonly tier: BlindGuidanceTier;
    readonly accuracyPct: number;
    readonly speedNpm: number | null;
    readonly rhythmPct: number | null;
    readonly phraseResults: readonly { readonly phraseIndex: number; readonly clean: boolean }[];
  },
): void {
  const prev = state.blindRecords[pieceId] ?? defaultBlindRecord();
  const nextMastery = { ...prev.phraseMastery };
  for (const pr of input.phraseResults) {
    const key = String(pr.phraseIndex);
    if (pr.clean) {
      nextMastery[key] = 1;
    } else if (nextMastery[key] !== 1) {
      nextMastery[key] = 0;
    }
  }
  let nextBestTier = prev.bestTier;
  if (input.accuracyPct >= 85) {
    if (nextBestTier === null || TIER_ORDER[input.tier] > TIER_ORDER[nextBestTier]) {
      nextBestTier = input.tier;
    }
  }
  state.blindRecords[pieceId] = {
    ...prev,
    bestTier: nextBestTier,
    bestAccuracyPct: Math.max(prev.bestAccuracyPct, input.accuracyPct),
    bestSpeedNpm:
      input.speedNpm === null
        ? prev.bestSpeedNpm
        : prev.bestSpeedNpm === null
          ? input.speedNpm
          : Math.max(prev.bestSpeedNpm, input.speedNpm),
    bestRhythmPct:
      input.rhythmPct === null
        ? prev.bestRhythmPct
        : prev.bestRhythmPct === null
          ? input.rhythmPct
          : Math.max(prev.bestRhythmPct, input.rhythmPct),
    phraseMastery: nextMastery,
  };
  save();
  emit();
}

export function markBlindStageMastered(pieceId: string, stageId: string): void {
  const prev = state.blindRecords[pieceId] ?? defaultBlindRecord();
  if (prev.stageMastery?.[stageId] === 1) return;
  state.blindRecords[pieceId] = {
    ...prev,
    stageMastery: { ...(prev.stageMastery ?? {}), [stageId]: 1 },
  };
  save();
  emit();
}

export function applyOnboarding(unlocks: Record<string, number>): void {
  state.preUnlock = { ...unlocks };
  state.onboarded = true;
  save();
  emit();
}

// ── 导出 / 导入 ───────────────────────────────────────────────────────────────

export function exportJSON(): string {
  return JSON.stringify(state, null, 2);
}

export function importJSON(text: string): void {
  const data = JSON.parse(text) as Partial<ProgressState>;
  if (typeof data !== 'object' || data === null || data.version !== 1) {
    throw new Error('invalid-backup');
  }
  const normalizedJourneys = normalizeSongJourneys(data.songJourneys);
  const normalizedMask = normalizeChordMask(data.unlockedChordMask);
  const normalizedGrooves = normalizeGrooves(data.unlockedGrooves);
  const normalizedLrc = normalizeSongLrc(data.songLrc);
  state = {
    ...blank(),
    ...data,
    settings: normalizeSettings(data.settings),
    blindRecords: normalizeBlindRecords(data.blindRecords),
    ...(normalizedJourneys === undefined ? {} : { songJourneys: normalizedJourneys }),
    ...(normalizedMask === undefined ? {} : { unlockedChordMask: normalizedMask }),
    ...(normalizedGrooves === undefined ? {} : { unlockedGrooves: normalizedGrooves }),
    ...(normalizedLrc === undefined ? {} : { songLrc: normalizedLrc }),
  };
  save();
  emit();
}

// ── 歌曲主线 5 步旅程存档（Song-First Pop Journey v1） ──────────────────────

function defaultSongJourney(songId: string): SongJourneyRecord {
  return {
    songId,
    keyMode: 'beginner-white',
    customTranspose: 0,
    currentStep: 1,
    stepCompleted: [false, false, false, false, false],
    masteredBlockIds: [],
    selectedGroove: 'pop-ballad',
    bestFlowAccuracyPct: 0,
    bestBlindAccuracyPct: 0,
    melodyVolume: 0.75,
    drumEnabled: true,
    lastPlayedAt: Date.now(),
  };
}

function normalizeStepNumber(val: unknown): 1 | 2 | 3 | 4 | 5 {
  if (val === 1 || val === 2 || val === 3 || val === 4 || val === 5) return val;
  if (typeof val === 'number' && Number.isFinite(val)) {
    const n = Math.max(1, Math.min(5, Math.trunc(val)));
    return n as 1 | 2 | 3 | 4 | 5;
  }
  return 1;
}

function normalizeSongJourneyRecord(songId: string, raw: unknown): SongJourneyRecord {
  const base = defaultSongJourney(songId);
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<SongJourneyRecord>;
  const keyMode: SongJourneyRecord['keyMode'] =
    r.keyMode === 'beginner-white' || r.keyMode === 'original' || r.keyMode === 'custom'
      ? r.keyMode
      : base.keyMode;
  const rawSteps = Array.isArray(r.stepCompleted) ? r.stepCompleted : [];
  const stepCompleted: [boolean, boolean, boolean, boolean, boolean] = [
    Boolean(rawSteps[0]),
    Boolean(rawSteps[1]),
    Boolean(rawSteps[2]),
    Boolean(rawSteps[3]),
    Boolean(rawSteps[4]),
  ];
  const masteredBlockIds = Array.isArray(r.masteredBlockIds)
    ? Array.from(
        new Set(r.masteredBlockIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
      )
    : [];
  const clampPct = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;

  return {
    songId,
    keyMode,
    customTranspose:
      typeof r.customTranspose === 'number' && Number.isFinite(r.customTranspose)
        ? Math.max(-11, Math.min(11, Math.trunc(r.customTranspose)))
        : 0,
    currentStep: normalizeStepNumber(r.currentStep),
    stepCompleted,
    masteredBlockIds,
    selectedGroove:
      typeof r.selectedGroove === 'string' && r.selectedGroove.length > 0
        ? r.selectedGroove
        : base.selectedGroove,
    bestFlowAccuracyPct: clampPct(r.bestFlowAccuracyPct),
    bestBlindAccuracyPct: clampPct(r.bestBlindAccuracyPct),
    melodyVolume:
      typeof r.melodyVolume === 'number' && Number.isFinite(r.melodyVolume)
        ? Math.max(0, Math.min(1, r.melodyVolume))
        : base.melodyVolume,
    drumEnabled: typeof r.drumEnabled === 'boolean' ? r.drumEnabled : base.drumEnabled,
    lastPlayedAt:
      typeof r.lastPlayedAt === 'number' && Number.isFinite(r.lastPlayedAt) ? r.lastPlayedAt : 0,
  };
}

function normalizeSongJourneys(raw: unknown): Record<string, SongJourneyRecord> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const out: Record<string, SongJourneyRecord> = {};
  for (const [songId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof songId === 'string' && songId.length > 0 && typeof val === 'object' && val !== null) {
      out[songId] = normalizeSongJourneyRecord(songId, val);
    }
  }
  return out;
}

function normalizeChordMask(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.trunc(raw)) >>> 0;
}

function normalizeGrooves(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return Array.from(
    new Set(raw.filter((g): g is string => typeof g === 'string' && g.length > 0)),
  );
}

function normalizeSongLrc(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const out: Record<string, string> = {};
  for (const [songId, lrc] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof songId === 'string' && songId.length > 0 && typeof lrc === 'string') {
      out[songId] = lrc;
    }
  }
  return out;
}

export function getSongJourney(songId: string): SongJourneyRecord | null {
  const rec = state.songJourneys?.[songId];
  if (rec === undefined) return null;
  return normalizeSongJourneyRecord(songId, rec);
}

export function getActiveSongJourney(): SongJourneyRecord | null {
  const journeys = state.songJourneys;
  if (journeys === undefined) return null;
  let best: SongJourneyRecord | null = null;
  for (const [songId, raw] of Object.entries(journeys)) {
    const normalized = normalizeSongJourneyRecord(songId, raw);
    if (best === null || normalized.lastPlayedAt > best.lastPlayedAt) {
      best = normalized;
    }
  }
  return best;
}

export function updateSongJourney(
  songId: string,
  patch: Partial<SongJourneyRecord>,
): SongJourneyRecord {
  state.songJourneys ??= {};
  const prev = getSongJourney(songId) ?? defaultSongJourney(songId);
  const next = normalizeSongJourneyRecord(songId, {
    ...prev,
    ...patch,
    songId,
    lastPlayedAt: patch.lastPlayedAt ?? Date.now(),
  });
  state.songJourneys[songId] = next;
  save();
  emit();
  return next;
}

export function completeSongJourneyStep(
  songId: string,
  step: 1 | 2 | 3 | 4 | 5,
): SongJourneyRecord {
  state.songJourneys ??= {};
  const prev = getSongJourney(songId) ?? defaultSongJourney(songId);
  const stepCompleted: [boolean, boolean, boolean, boolean, boolean] = [...prev.stepCompleted];
  stepCompleted[step - 1] = true;
  const nextStep = Math.min(5, Math.max(prev.currentStep, step + 1)) as 1 | 2 | 3 | 4 | 5;
  const next: SongJourneyRecord = {
    ...prev,
    stepCompleted,
    currentStep: nextStep,
    lastPlayedAt: Date.now(),
  };
  state.songJourneys[songId] = next;
  save();
  emit();
  return next;
}

export function markSongBlockMastered(songId: string, blockId: string): SongJourneyRecord {
  state.songJourneys ??= {};
  const prev = getSongJourney(songId) ?? defaultSongJourney(songId);
  const masteredBlockIds =
    blockId.length > 0 && !prev.masteredBlockIds.includes(blockId)
      ? [...prev.masteredBlockIds, blockId]
      : [...prev.masteredBlockIds];
  const next: SongJourneyRecord = {
    ...prev,
    masteredBlockIds,
    lastPlayedAt: Date.now(),
  };
  state.songJourneys[songId] = next;
  save();
  emit();
  return next;
}

export function recordUnlockedChordsAndGroove(chordMask: number, grooveId?: string): void {
  const safeMask = Number.isFinite(chordMask) ? Math.max(0, Math.trunc(chordMask)) >>> 0 : 0;
  state.unlockedChordMask = (getUnlockedChordMask() | safeMask) >>> 0;
  const prevGrooves = [...getUnlockedGrooves()];
  if (grooveId !== undefined && grooveId.length > 0 && !prevGrooves.includes(grooveId)) {
    prevGrooves.push(grooveId);
  }
  state.unlockedGrooves = prevGrooves;
  save();
  emit();
}

export function getUnlockedChordMask(): number {
  return normalizeChordMask(state.unlockedChordMask) ?? 0;
}

export function getUnlockedGrooves(): readonly string[] {
  return normalizeGrooves(state.unlockedGrooves) ?? [];
}

export function getSongLrc(songId: string): string {
  const lrc = state.songLrc?.[songId];
  return typeof lrc === 'string' ? lrc : '';
}

export function setSongLrc(songId: string, lrcText: string): void {
  state.songLrc ??= {};
  state.songLrc[songId] = lrcText;
  save();
  emit();
}

// ── React 接线 ────────────────────────────────────────────────────────────────

export const progressStore = { getState, subscribe, getVersion };
