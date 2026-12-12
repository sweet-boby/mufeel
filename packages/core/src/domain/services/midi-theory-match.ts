/**
 * 全站乐理模块的 MIDI 弹奏匹配服务（纯领域逻辑，无浏览器 API）。
 *
 * 让连接电钢琴的用户在「音程 / 和弦 / 音阶 / 音级」模块中不必点鼠标按钮，
 * 直接在琴键上把听到的音程、和弦（支持任意转位）、音阶或音级弹出来作答。
 */

import { CHORDS } from '../content/chords';
import { DEGREES } from '../content/degrees';
import { INTERVALS } from '../content/intervals';
import { SCALES } from '../content/scales';

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/**
 * 匹配 2 个 MIDI 音到允许的音程 id。
 * - `dir === 'a'`：要求第 2 音高于第 1 音（或和声同步输入时取绝对差）。
 * - `dir === 'd'`：要求第 2 音低于第 1 音（若按反则不误判）。
 * - `dir === 'h'`：取两音绝对半音差。
 * 支持从题目原根音出发，也允许用户在任意舒适八度/起始音上弹出相同半音距离。
 */
export function matchMidiToInterval(
  playedMidis: readonly number[],
  dir: 'a' | 'd' | 'h',
  allowedIds: readonly string[],
): string | null {
  if (playedMidis.length < 2) return null;
  const a = playedMidis[playedMidis.length - 2] as number;
  const b = playedMidis[playedMidis.length - 1] as number;
  const signed = b - a;
  let semis: number;
  if (dir === 'a') {
    if (signed < 0) return null;
    semis = signed;
  } else if (dir === 'd') {
    if (signed > 0) return null;
    semis = -signed;
  } else {
    semis = Math.abs(signed);
  }
  for (const id of allowedIds) {
    if (INTERVALS[id]?.semitones === semis) {
      return id;
    }
  }
  return null;
}

/**
 * 匹配一组 MIDI 音到允许的和弦 id（忽略八度与转位，仅看音级集合）。
 * 只有当用户按出的去重音级数与候选和弦完全一致、且存在唯一匹配时才返回该 id，避免三和弦在七和弦按满前被提前误判。
 */
export function matchMidiToChord(
  playedMidis: readonly number[],
  allowedIds: readonly string[],
): string | null {
  const pcs = [...new Set(playedMidis.map(mod12))];
  if (pcs.length < 3) return null;

  const matches: string[] = [];
  for (const id of allowedIds) {
    const chord = CHORDS[id];
    if (chord === undefined) continue;
    const expectedPcs = [...new Set(chord.semitones.map(mod12))];
    if (expectedPcs.length !== pcs.length) continue;

    let ok = false;
    for (const candidateRoot of pcs) {
      const normalized = new Set(pcs.map((p) => mod12(p - candidateRoot)));
      if (expectedPcs.every((e) => normalized.has(e))) {
        ok = true;
        break;
      }
    }
    if (ok) {
      matches.push(id);
    }
  }
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/**
 * 匹配一串上行弹出的 MIDI 音到允许的音阶 id。
 * 允许从任意起始音开始（以用户弹出的第一个音为音阶主音），按去重音级集合比对。
 */
export function matchMidiToScale(
  playedMidis: readonly number[],
  allowedIds: readonly string[],
): string | null {
  if (playedMidis.length < 5) return null;
  const first = playedMidis[0] as number;
  const playedPcs = new Set(playedMidis.map((m) => mod12(m - first)));

  for (const id of allowedIds) {
    const scale = SCALES[id];
    if (scale === undefined) continue;
    const expectedPcs = new Set(scale.semitones.map(mod12));
    if (playedPcs.size !== expectedPcs.size) continue;
    let allMatch = true;
    for (const pc of expectedPcs) {
      if (!playedPcs.has(pc)) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      return id;
    }
  }
  return null;
}

/**
 * 匹配单个 MIDI 音相对调性主音 `keyRoot` 的音级 id（支持跨八度）。
 */
export function matchMidiToDegree(
  playedMidi: number,
  keyRoot: number,
  allowedIds: readonly string[],
): string | null {
  const semi = mod12(playedMidi - keyRoot);
  for (const id of allowedIds) {
    if (DEGREES[id]?.semitones === semi) {
      return id;
    }
  }
  return null;
}
