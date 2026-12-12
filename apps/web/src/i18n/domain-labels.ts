/**
 * 领域 id → 用户可见文字的映射（Web 侧的显示层）。
 *
 * core 只提供音乐事实（有哪些音程/和弦/音阶，各自的半音结构），**不含任何面向用户的名字**；
 * 这里补上「这个名字在中文/英文里叫什么」。所以：
 *   - 加一条内容（比如新音阶）要动两处：core 的内容表 + 这里的名字映射与两份字典；
 *   - core 的内容表里没有的 id，这里查不到就会回落成 id 本身（方便一眼看出漏配）。
 *
 * 另外收在同一个文件里的还有音名与 MIDI 的换算：它们也是「把人看得懂的东西给出去」，
 * 与音乐事实/规则无关。
 */

import type { Semitones } from '@yuegan/core';

// ── 音名与 MIDI ───────────────────────────────────────────────────────────────

/** 界面里的音名用 ♯ / ♭ 拼写；core 内部用 # / b，差别只在展示层。 */
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export const midiName = (midi: number): string =>
  `${NOTE_NAMES[((midi % 12) + 12) % 12] ?? 'C'}${Math.floor(midi / 12) - 1}`;

const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

/**
 * 一整句旋律统一一种拼写：从升号起点就全用 ♯，从降号起点就全用 ♭。
 * 单音的 `midiName` 对每个黑键固定一种写法，放进同一段音阶里会出现「C♯ E♭ F♯ A♭」这种混排，
 * 看着像是音错了。这里只管显示，不涉及任何音乐判断。
 */
export function midiNamesFrom(root: number, midis: readonly number[]): string[] {
  const flatRoots = new Set([3, 5, 8, 10]); // E♭ F A♭ B♭
  const table = flatRoots.has(((root % 12) + 12) % 12) ? FLAT_NAMES : SHARP_NAMES;
  return midis.map((midi) => `${table[((midi % 12) + 12) % 12] ?? 'C'}${Math.floor(midi / 12) - 1}`);
}

/**
 * core 的音高（C4 = 0）与 MIDI（C4 = 60）之间的换算。
 * 规则跑在 core 的半音坐标里，而播放事件与屏幕键盘用 MIDI 号；
 * 两套坐标只在出题与播放的边界上换算，界面不参与。
 */
export const MIDI_MIDDLE_C = 60;
export const midiFromPitch = (pitch: Semitones): number => pitch + MIDI_MIDDLE_C;
export const pitchFromMidi = (midi: number): number => midi - MIDI_MIDDLE_C;

// ── 音程 ──────────────────────────────────────────────────────────────────────

export const INTERVAL_NAME_KEYS: Record<string, string> = {
  m2: 'theory.interval.m2',
  M2: 'theory.interval.M2',
  m3: 'theory.interval.m3',
  M3: 'theory.interval.M3',
  P4: 'theory.interval.P4',
  TT: 'theory.interval.TT',
  P5: 'theory.interval.P5',
  m6: 'theory.interval.m6',
  M6: 'theory.interval.M6',
  m7: 'theory.interval.m7',
  M7: 'theory.interval.M7',
  P8: 'theory.interval.P8',
  m9: 'theory.interval.m9',
  M9: 'theory.interval.M9',
  P11: 'theory.interval.P11',
  P12: 'theory.interval.P12',
};

/** 参考曲目（提示用）：答错时显示的那句「想想 XXX」。 */
export const INTERVAL_SONG_KEYS: Record<string, { asc?: string; desc?: string }> = {
  m2: { asc: 'song.jaws', desc: 'song.furElise' },
  M2: { asc: 'song.happyBirthday', desc: 'song.maryLamb' },
  m3: { asc: 'song.greensleeves', desc: 'song.heyJude' },
  M3: { asc: 'song.saints', desc: 'song.swingLow' },
  P4: { asc: 'song.bridal', desc: 'song.eineKleine' },
  TT: { asc: 'song.simpsons', desc: 'song.evenFlow' },
  P5: { asc: 'song.starWars', desc: 'song.flintstones' },
  m6: { asc: 'song.entertainer', desc: 'song.loveStory' },
  M6: { asc: 'song.myBonnie', desc: 'song.nobodyKnows' },
  m7: { asc: 'song.somewhere', desc: 'song.watermelonMan' },
  M7: { asc: 'song.takeOnMe', desc: 'song.iLoveYou' },
  P8: { asc: 'song.rainbow', desc: 'song.willowWeep' },
};

export const intervalNameKey = (id: string): string => INTERVAL_NAME_KEYS[id] ?? id;

/** 题目播放方向：earpath 侧问「上行 / 下行 / 同时响」，所以它属于出题层而不是内容层。 */
export const DIRECTIONS: Record<string, { nameKey: string; symbol: string }> = {
  a: { nameKey: 'theory.direction.a', symbol: '↑' },
  d: { nameKey: 'theory.direction.d', symbol: '↓' },
  h: { nameKey: 'theory.direction.h', symbol: '⇈' },
};

// ── 和弦 ──────────────────────────────────────────────────────────────────────

export const CHORD_NAME_KEYS: Record<string, string> = {
  maj: 'theory.chord.maj',
  min: 'theory.chord.min',
  dim: 'theory.chord.dim',
  aug: 'theory.chord.aug',
  sus2: 'theory.chord.sus2',
  sus4: 'theory.chord.sus4',
  dom7: 'theory.chord.dom7',
  maj7: 'theory.chord.maj7',
  min7: 'theory.chord.min7',
  m7b5: 'theory.chord.m7b5',
  dim7: 'theory.chord.dim7',
  mM7: 'theory.chord.mM7',
  maj6: 'theory.chord.maj6',
  min6: 'theory.chord.min6',
  dom9: 'theory.chord.dom9',
  maj9: 'theory.chord.maj9',
  min9: 'theory.chord.min9',
  maj_1: 'theory.chord.majInv1',
  maj_2: 'theory.chord.majInv2',
  min_1: 'theory.chord.minInv1',
  min_2: 'theory.chord.minInv2',
};

export const chordNameKey = (id: string): string => CHORD_NAME_KEYS[id] ?? id;

// ── 音阶 ──────────────────────────────────────────────────────────────────────

export const SCALE_NAME_KEYS: Record<string, string> = {
  major: 'theory.scale.major',
  natmin: 'theory.scale.natmin',
  harmmin: 'theory.scale.harmmin',
  melmin: 'theory.scale.melmin',
  majpent: 'theory.scale.majpent',
  minpent: 'theory.scale.minpent',
  blues: 'theory.scale.blues',
  dorian: 'theory.scale.dorian',
  phrygian: 'theory.scale.phrygian',
  lydian: 'theory.scale.lydian',
  mixolydian: 'theory.scale.mixolydian',
  locrian: 'theory.scale.locrian',
  wholetone: 'theory.scale.wholetone',
  dimhw: 'theory.scale.dimhw',
  phrygdom: 'theory.scale.phrygdom',
};

export const SCALE_SUB_KEYS: Record<string, string> = {
  major: 'theory.scale.sub.ionian',
  natmin: 'theory.scale.sub.aeolian',
  melmin: 'theory.scale.sub.ascending',
  dimhw: 'theory.scale.sub.halfWhole',
};

export const scaleNameKey = (id: string): string => SCALE_NAME_KEYS[id] ?? id;

// ── 盲听盲弹真实曲目与歌词分句 ────────────────────────────────────────────────

export const SONG_TITLE_KEYS: Record<string, string> = {
  qinghuaci: 'blindplay.song.qinghuaci',
  qingtian: 'blindplay.song.qingtian',
  dongfengpo: 'blindplay.song.dongfengpo',
  juhuatai: 'blindplay.song.juhuatai',
  yueliang: 'blindplay.song.yueliang',
  tianmimi: 'blindplay.song.tianmimi',
  shinian: 'blindplay.song.shinian',
  shanghaitan: 'blindplay.song.shanghaitan',
  yijianmei: 'blindplay.song.yijianmei',
  canghai: 'blindplay.song.canghai',
  songbie: 'blindplay.song.songbie',
  ode_to_joy: 'blindplay.song.ode_to_joy',
  minuet_g: 'blindplay.song.minuet_g',
  canon_c: 'blindplay.song.canon_c',
  fur_elise: 'blindplay.song.fur_elise',
  molihua: 'blindplay.song.molihua',
  greensleeves: 'blindplay.song.greensleeves',
};

export const SONG_PHRASE_CUE_KEYS: Record<string, string> = {
  qhc_intro1: 'blindplay.phrase.qhc_intro1',
  qhc_intro2: 'blindplay.phrase.qhc_intro2',
  qhc_intro3: 'blindplay.phrase.qhc_intro3',
  qhc_intro4: 'blindplay.phrase.qhc_intro4',
  qhc_intro_both1: 'blindplay.phrase.qhc_intro_both1',
  qhc_intro_both2: 'blindplay.phrase.qhc_intro_both2',
  qhc_intro_both3: 'blindplay.phrase.qhc_intro_both3',
  qhc_intro_both4: 'blindplay.phrase.qhc_intro_both4',
  qhc_v1: 'blindplay.phrase.qhc_v1',
  qhc_v2: 'blindplay.phrase.qhc_v2',
  qhc_v3: 'blindplay.phrase.qhc_v3',
  qhc_v4: 'blindplay.phrase.qhc_v4',
  qhc_v5: 'blindplay.phrase.qhc_v5',
  qhc_v6: 'blindplay.phrase.qhc_v6',
  qhc_v7: 'blindplay.phrase.qhc_v7',
  qhc_v8: 'blindplay.phrase.qhc_v8',
  qhc_v_both1: 'blindplay.phrase.qhc_v_both1',
  qhc_v_both2: 'blindplay.phrase.qhc_v_both2',
  qhc_v_both3: 'blindplay.phrase.qhc_v_both3',
  qhc_v_both4: 'blindplay.phrase.qhc_v_both4',
  qhc_v_both5: 'blindplay.phrase.qhc_v_both5',
  qhc_v_both6: 'blindplay.phrase.qhc_v_both6',
  qhc_v_both7: 'blindplay.phrase.qhc_v_both7',
  qhc_v_both8: 'blindplay.phrase.qhc_v_both8',
  qhc_v2_1: 'blindplay.phrase.qhc_v2_1',
  qhc_v2_2: 'blindplay.phrase.qhc_v2_2',
  qhc_v2_3: 'blindplay.phrase.qhc_v2_3',
  qhc_v2_4: 'blindplay.phrase.qhc_v2_4',
  qhc_v2_5: 'blindplay.phrase.qhc_v2_5',
  qhc_v2_6: 'blindplay.phrase.qhc_v2_6',
  qhc_v2_7: 'blindplay.phrase.qhc_v2_7',
  qhc_v2_8: 'blindplay.phrase.qhc_v2_8',
  qhc_v2_both1: 'blindplay.phrase.qhc_v2_both1',
  qhc_v2_both2: 'blindplay.phrase.qhc_v2_both2',
  qhc_v2_both3: 'blindplay.phrase.qhc_v2_both3',
  qhc_v2_both4: 'blindplay.phrase.qhc_v2_both4',
  qhc_v2_both5: 'blindplay.phrase.qhc_v2_both5',
  qhc_v2_both6: 'blindplay.phrase.qhc_v2_both6',
  qhc_v2_both7: 'blindplay.phrase.qhc_v2_both7',
  qhc_v2_both8: 'blindplay.phrase.qhc_v2_both8',
  qhc_c1: 'blindplay.phrase.qhc_c1',
  qhc_c2: 'blindplay.phrase.qhc_c2',
  qhc_c3: 'blindplay.phrase.qhc_c3',
  qhc_c4: 'blindplay.phrase.qhc_c4',
  qhc_c5: 'blindplay.phrase.qhc_c5',
  qhc_c6: 'blindplay.phrase.qhc_c6',
  qhc_c7: 'blindplay.phrase.qhc_c7',
  qhc_c8: 'blindplay.phrase.qhc_c8',
  qhc_c2_3: 'blindplay.phrase.qhc_c2_3',
  qhc_c2_4: 'blindplay.phrase.qhc_c2_4',
  qhc_c2_5: 'blindplay.phrase.qhc_c2_5',
  qhc_c2_6: 'blindplay.phrase.qhc_c2_6',
  qhc_both2_3: 'blindplay.phrase.qhc_both2_3',
  qhc_both2_4: 'blindplay.phrase.qhc_both2_4',
  qhc_both2_5: 'blindplay.phrase.qhc_both2_5',
  qhc_both2_6: 'blindplay.phrase.qhc_both2_6',
  qhc_inter1: 'blindplay.phrase.qhc_inter1',
  qhc_inter2: 'blindplay.phrase.qhc_inter2',
  qhc_inter_both1: 'blindplay.phrase.qhc_inter_both1',
  qhc_inter_both2: 'blindplay.phrase.qhc_inter_both2',
  qhc_v3_1: 'blindplay.phrase.qhc_v3_1',
  qhc_v3_2: 'blindplay.phrase.qhc_v3_2',
  qhc_v3_3: 'blindplay.phrase.qhc_v3_3',
  qhc_v3_4: 'blindplay.phrase.qhc_v3_4',
  qhc_v3_5: 'blindplay.phrase.qhc_v3_5',
  qhc_v3_6: 'blindplay.phrase.qhc_v3_6',
  qhc_v3_both1: 'blindplay.phrase.qhc_v3_both1',
  qhc_v3_both2: 'blindplay.phrase.qhc_v3_both2',
  qhc_v3_both3: 'blindplay.phrase.qhc_v3_both3',
  qhc_v3_both4: 'blindplay.phrase.qhc_v3_both4',
  qhc_v3_both5: 'blindplay.phrase.qhc_v3_both5',
  qhc_v3_both6: 'blindplay.phrase.qhc_v3_both6',
  qhc_outro1: 'blindplay.phrase.qhc_outro1',
  qhc_outro2: 'blindplay.phrase.qhc_outro2',
  qhc_outro_both1: 'blindplay.phrase.qhc_outro_both1',
  qhc_outro_both2: 'blindplay.phrase.qhc_outro_both2',
  qhc_lh1: 'blindplay.phrase.qhc_lh1',
  qhc_lh2: 'blindplay.phrase.qhc_lh2',
  qhc_lh3: 'blindplay.phrase.qhc_lh3',
  qhc_lh4: 'blindplay.phrase.qhc_lh4',
  qhc_alt1: 'blindplay.phrase.qhc_alt1',
  qhc_alt2: 'blindplay.phrase.qhc_alt2',
  qhc_alt3: 'blindplay.phrase.qhc_alt3',
  qhc_alt4: 'blindplay.phrase.qhc_alt4',
  qhc_both1: 'blindplay.phrase.qhc_both1',
  qhc_both2: 'blindplay.phrase.qhc_both2',
  qhc_both3: 'blindplay.phrase.qhc_both3',
  qhc_both4: 'blindplay.phrase.qhc_both4',
  qhc_both5: 'blindplay.phrase.qhc_both5',
  qhc_both6: 'blindplay.phrase.qhc_both6',
  qhc_both7: 'blindplay.phrase.qhc_both7',
  qhc_both8: 'blindplay.phrase.qhc_both8',
  qhc_arp1: 'blindplay.phrase.qhc_arp1',
  qhc_arp2: 'blindplay.phrase.qhc_arp2',
  qhc_arp3: 'blindplay.phrase.qhc_arp3',
  qhc_arp4: 'blindplay.phrase.qhc_arp4',
  qhc_arp5: 'blindplay.phrase.qhc_arp5',
  qhc_arp6: 'blindplay.phrase.qhc_arp6',
  qhc_arp7: 'blindplay.phrase.qhc_arp7',
  qhc_arp8: 'blindplay.phrase.qhc_arp8',
  ode_rh1: 'blindplay.phrase.ode_rh1',
  ode_rh2: 'blindplay.phrase.ode_rh2',
  ode_rh3: 'blindplay.phrase.ode_rh3',
  ode_rh4: 'blindplay.phrase.ode_rh4',
  ode_both1: 'blindplay.phrase.ode_both1',
  ode_both2: 'blindplay.phrase.ode_both2',
  ode_both3: 'blindplay.phrase.ode_both3',
  ode_both4: 'blindplay.phrase.ode_both4',
  minuet_1: 'blindplay.phrase.minuet_1',
  minuet_2: 'blindplay.phrase.minuet_2',
  minuet_3: 'blindplay.phrase.minuet_3',
  minuet_4: 'blindplay.phrase.minuet_4',
  minuet_5: 'blindplay.phrase.minuet_5',
  minuet_6: 'blindplay.phrase.minuet_6',
  minuet_7: 'blindplay.phrase.minuet_7',
  minuet_8: 'blindplay.phrase.minuet_8',
  canon_rh1: 'blindplay.phrase.canon_rh1',
  canon_rh2: 'blindplay.phrase.canon_rh2',
  canon_rh3: 'blindplay.phrase.canon_rh3',
  canon_rh4: 'blindplay.phrase.canon_rh4',
  canon_rh5: 'blindplay.phrase.canon_rh5',
  canon_rh6: 'blindplay.phrase.canon_rh6',
  canon_rh7: 'blindplay.phrase.canon_rh7',
  canon_rh8: 'blindplay.phrase.canon_rh8',
  canon_both1: 'blindplay.phrase.canon_both1',
  canon_both2: 'blindplay.phrase.canon_both2',
  canon_both3: 'blindplay.phrase.canon_both3',
  canon_both4: 'blindplay.phrase.canon_both4',
  canon_both5: 'blindplay.phrase.canon_both5',
  canon_both6: 'blindplay.phrase.canon_both6',
  canon_both7: 'blindplay.phrase.canon_both7',
  canon_both8: 'blindplay.phrase.canon_both8',
  elise_rh1: 'blindplay.phrase.elise_rh1',
  elise_rh2: 'blindplay.phrase.elise_rh2',
  elise_rh3: 'blindplay.phrase.elise_rh3',
  elise_rh4: 'blindplay.phrase.elise_rh4',
  elise_rh5: 'blindplay.phrase.elise_rh5',
  elise_rh6: 'blindplay.phrase.elise_rh6',
  elise_both1: 'blindplay.phrase.elise_both1',
  elise_both2: 'blindplay.phrase.elise_both2',
  elise_both3: 'blindplay.phrase.elise_both3',
  elise_both4: 'blindplay.phrase.elise_both4',
  elise_both5: 'blindplay.phrase.elise_both5',
  elise_both6: 'blindplay.phrase.elise_both6',
  elise_both7: 'blindplay.phrase.elise_both7',
  elise_both8: 'blindplay.phrase.elise_both8',
  molihua_1: 'blindplay.phrase.molihua_1',
  molihua_2: 'blindplay.phrase.molihua_2',
  molihua_3: 'blindplay.phrase.molihua_3',
  molihua_4: 'blindplay.phrase.molihua_4',
  molihua_5: 'blindplay.phrase.molihua_5',
  molihua_6: 'blindplay.phrase.molihua_6',
  molihua_7: 'blindplay.phrase.molihua_7',
  molihua_8: 'blindplay.phrase.molihua_8',
  qt_1: 'blindplay.phrase.qt_1',
  qt_2: 'blindplay.phrase.qt_2',
  qt_3: 'blindplay.phrase.qt_3',
  qt_4: 'blindplay.phrase.qt_4',
  qt_5: 'blindplay.phrase.qt_5',
  qt_6: 'blindplay.phrase.qt_6',
  qt_7: 'blindplay.phrase.qt_7',
  qt_8: 'blindplay.phrase.qt_8',
  dfp_1: 'blindplay.phrase.dfp_1',
  dfp_2: 'blindplay.phrase.dfp_2',
  dfp_3: 'blindplay.phrase.dfp_3',
  dfp_4: 'blindplay.phrase.dfp_4',
  dfp_5: 'blindplay.phrase.dfp_5',
  dfp_6: 'blindplay.phrase.dfp_6',
  dfp_7: 'blindplay.phrase.dfp_7',
  dfp_8: 'blindplay.phrase.dfp_8',
  jht_1: 'blindplay.phrase.jht_1',
  jht_2: 'blindplay.phrase.jht_2',
  jht_3: 'blindplay.phrase.jht_3',
  jht_4: 'blindplay.phrase.jht_4',
  jht_5: 'blindplay.phrase.jht_5',
  jht_6: 'blindplay.phrase.jht_6',
  jht_7: 'blindplay.phrase.jht_7',
  jht_8: 'blindplay.phrase.jht_8',
  yl_1: 'blindplay.phrase.yl_1',
  yl_2: 'blindplay.phrase.yl_2',
  yl_3: 'blindplay.phrase.yl_3',
  yl_4: 'blindplay.phrase.yl_4',
  yl_5: 'blindplay.phrase.yl_5',
  yl_6: 'blindplay.phrase.yl_6',
  tmm_1: 'blindplay.phrase.tmm_1',
  tmm_2: 'blindplay.phrase.tmm_2',
  tmm_3: 'blindplay.phrase.tmm_3',
  tmm_4: 'blindplay.phrase.tmm_4',
  tmm_5: 'blindplay.phrase.tmm_5',
  tmm_6: 'blindplay.phrase.tmm_6',
  sn_1: 'blindplay.phrase.sn_1',
  sn_2: 'blindplay.phrase.sn_2',
  sn_3: 'blindplay.phrase.sn_3',
  sn_4: 'blindplay.phrase.sn_4',
  sn_5: 'blindplay.phrase.sn_5',
  sn_6: 'blindplay.phrase.sn_6',
  sn_7: 'blindplay.phrase.sn_7',
  sn_8: 'blindplay.phrase.sn_8',
  sht_1: 'blindplay.phrase.sht_1',
  sht_2: 'blindplay.phrase.sht_2',
  sht_3: 'blindplay.phrase.sht_3',
  sht_4: 'blindplay.phrase.sht_4',
  sht_5: 'blindplay.phrase.sht_5',
  sht_6: 'blindplay.phrase.sht_6',
  sht_7: 'blindplay.phrase.sht_7',
  sht_8: 'blindplay.phrase.sht_8',
  yjm_1: 'blindplay.phrase.yjm_1',
  yjm_2: 'blindplay.phrase.yjm_2',
  yjm_3: 'blindplay.phrase.yjm_3',
  yjm_4: 'blindplay.phrase.yjm_4',
  yjm_5: 'blindplay.phrase.yjm_5',
  yjm_6: 'blindplay.phrase.yjm_6',
  yjm_7: 'blindplay.phrase.yjm_7',
  yjm_8: 'blindplay.phrase.yjm_8',
  ch_1: 'blindplay.phrase.ch_1',
  ch_2: 'blindplay.phrase.ch_2',
  ch_3: 'blindplay.phrase.ch_3',
  ch_4: 'blindplay.phrase.ch_4',
  sb_1: 'blindplay.phrase.sb_1',
  sb_2: 'blindplay.phrase.sb_2',
  sb_3: 'blindplay.phrase.sb_3',
  sb_4: 'blindplay.phrase.sb_4',
  gs_1: 'blindplay.phrase.gs_1',
  gs_2: 'blindplay.phrase.gs_2',
  gs_3: 'blindplay.phrase.gs_3',
  gs_4: 'blindplay.phrase.gs_4',
  gs_5: 'blindplay.phrase.gs_5',
  gs_6: 'blindplay.phrase.gs_6',
};

export const songTitleKey = (id: string): string => SONG_TITLE_KEYS[id] ?? id;
export const songPhraseCueKey = (id: string): string => SONG_PHRASE_CUE_KEYS[id] ?? id;
