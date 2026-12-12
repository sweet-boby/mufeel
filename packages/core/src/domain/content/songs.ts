/**
 * 真实曲谱事实库（盲听盲弹模块使用，零浏览器 API，零面向用户的语言文案）。
 *
 * 遵循 ADR 0004：这里只存放曲目 / 乐句 id、相对主音的半音偏移与八分音符拍数（durBeats）；
 * 曲名与歌词分句提示放在平台的 i18n 字典中，由 i18n 门禁测试保证两边 id 一一对应。
 */

export interface SongStepSpec {
  /** 右手相对 keyRoot 的半音偏移（无右手音则省略）。 */
  readonly rh?: number;
  /** 左手相对 keyRoot 的半音偏移（无左手音则省略）。 */
  readonly lh?: number;
  /** 可选柱式和弦扩展内声部（仅外部导入启用保留多音和弦时填充）。 */
  readonly rhExtra?: readonly number[];
  readonly lhExtra?: readonly number[];
  /** 可选人工指定右手 1..5 指法（优先于动态规划）。 */
  readonly rhFinger?: 1 | 2 | 3 | 4 | 5;
  /** 可选人工指定左手 1..5 指法（优先于动态规划）。 */
  readonly lhFinger?: 1 | 2 | 3 | 4 | 5;
  /** 该步占多少个八分音符拍（用于真实节奏播放与琴上动态手指同步）。 */
  readonly durBeats: number;
}

export interface SongPhraseContent {
  readonly id: string;
  readonly steps: readonly SongStepSpec[];
}

export interface BlindPieceContent {
  readonly id: string;
  readonly songId: string;
  readonly keyRoot: number;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly phraseIds: readonly string[];
}

export const SONGS: Record<string, { readonly id: string; readonly defaultBpm: number }> = {
  qinghuaci: { id: 'qinghuaci', defaultBpm: 104 },
  qingtian: { id: 'qingtian', defaultBpm: 92 },
  dongfengpo: { id: 'dongfengpo', defaultBpm: 94 },
  juhuatai: { id: 'juhuatai', defaultBpm: 88 },
  yueliang: { id: 'yueliang', defaultBpm: 88 },
  tianmimi: { id: 'tianmimi', defaultBpm: 106 },
  shinian: { id: 'shinian', defaultBpm: 88 },
  shanghaitan: { id: 'shanghaitan', defaultBpm: 98 },
  yijianmei: { id: 'yijianmei', defaultBpm: 92 },
  canghai: { id: 'canghai', defaultBpm: 92 },
  songbie: { id: 'songbie', defaultBpm: 84 },
  ode_to_joy: { id: 'ode_to_joy', defaultBpm: 108 },
  minuet_g: { id: 'minuet_g', defaultBpm: 108 },
  canon_c: { id: 'canon_c', defaultBpm: 84 },
  fur_elise: { id: 'fur_elise', defaultBpm: 116 },
  molihua: { id: 'molihua', defaultBpm: 92 },
  greensleeves: { id: 'greensleeves', defaultBpm: 96 },
};

function rhPhrase(
  id: string,
  offsets: readonly number[],
  beats: readonly number[],
): SongPhraseContent {
  return {
    id,
    steps: offsets.map((rh, i) => ({ rh, durBeats: beats[i] ?? 1 })),
  };
}

function lhPhrase(
  id: string,
  offsets: readonly number[],
  beats: readonly number[],
): SongPhraseContent {
  return {
    id,
    steps: offsets.map((lh, i) => ({ lh, durBeats: beats[i] ?? 1 })),
  };
}

function withBass(
  id: string,
  rhSource: SongPhraseContent,
  bassByStep: Readonly<Record<number, number>>,
): SongPhraseContent {
  return {
    id,
    steps: rhSource.steps.map((step, i) => {
      const lh = bassByStep[i];
      return lh === undefined ? { ...step } : { ...step, lh };
    }),
  };
}

const QHC_INTRO_1 = rhPhrase('qhc_intro1', [9, 7, 4, 2, 4], [2, 1, 1, 2, 2]);
const QHC_INTRO_2 = rhPhrase('qhc_intro2', [4, 7, 9, 12, 9, 7], [1, 1, 1, 2, 1, 2]);
const QHC_INTRO_3 = rhPhrase('qhc_intro3', [7, 4, 2, 0, 2, 4], [2, 1, 1, 1, 1, 2]);
const QHC_INTRO_4 = rhPhrase('qhc_intro4', [2, 4, 2, 0, -3, 0], [1, 1, 1, 1, 2, 2]);

const QHC_V1 = rhPhrase('qhc_v1', [2, 0, -3, 0, 0, -3, 0], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V2 = rhPhrase('qhc_v2', [0, -3, 0, -3, -5], [1, 1, 2, 2, 2]);
const QHC_V3 = rhPhrase('qhc_v3', [2, 0, -3, 0, 0, -3, 0], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V4 = rhPhrase('qhc_v4', [0, 4, 2, 0, 0], [1, 1, 2, 2, 2]);
const QHC_V5 = rhPhrase('qhc_v5', [-5, -3, 4, 4, 4, 2, 4], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V6 = rhPhrase('qhc_v6', [4, 2, 4, 7, 4], [1, 1, 2, 2, 2]);
const QHC_V7 = rhPhrase('qhc_v7', [4, 4, 4, 4, 2, 2, 2], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V8 = rhPhrase('qhc_v8', [2, 0, 4, 2], [1, 1, 2, 4]);

const QHC_V2_1 = rhPhrase('qhc_v2_1', [2, 0, -3, 0, 0, -3, 0], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V2_2 = rhPhrase('qhc_v2_2', [0, -3, 0, -3, -5], [1, 1, 2, 2, 2]);
const QHC_V2_3 = rhPhrase('qhc_v2_3', [2, 0, -3, 0, 0, -3, 0], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V2_4 = rhPhrase('qhc_v2_4', [0, 4, 2, 0, 0], [1, 1, 2, 2, 2]);
const QHC_V2_5 = rhPhrase('qhc_v2_5', [-5, -3, 4, 4, 4, 2, 4], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V2_6 = rhPhrase('qhc_v2_6', [4, 2, 4, 7, 4], [1, 1, 2, 2, 2]);
const QHC_V2_7 = rhPhrase('qhc_v2_7', [4, 4, 4, 4, 2, 2, 2], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V2_8 = rhPhrase('qhc_v2_8', [2, 4, 2, 0, 0], [1, 1, 2, 2, 2]);

const QHC_C2_3 = rhPhrase('qhc_c2_3', [7, 7, 4, 2, 4, -5], [1, 1, 1, 1, 1, 3]);
const QHC_C2_4 = rhPhrase('qhc_c2_4', [2, 4, 7, 2, 0], [1, 1, 2, 1, 3]);
const QHC_C2_5 = rhPhrase('qhc_c2_5', [0, 2, 4, 7, 9, 7], [1, 1, 1, 1, 1, 3]);
const QHC_C2_6 = rhPhrase('qhc_c2_6', [4, 7, 4, 7, 4, 2], [1, 1, 1, 1, 1, 3]);

const QHC_INTER_1 = rhPhrase('qhc_inter1', [4, 7, 9, 7, 4, 2, 4], [1, 1, 2, 1, 1, 1, 1]);
const QHC_INTER_2 = rhPhrase('qhc_inter2', [7, 4, 2, 0, -3, 0], [2, 1, 1, 1, 1, 2]);

const QHC_V3_1 = rhPhrase('qhc_v3_1', [-5, -3, 4, 4, 4, 2, 4], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V3_2 = rhPhrase('qhc_v3_2', [4, 2, 4, 7, 4], [1, 1, 2, 2, 2]);
const QHC_V3_3 = rhPhrase('qhc_v3_3', [4, 4, 4, 4, 2, 2, 2], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V3_4 = rhPhrase('qhc_v3_4', [2, 2, 0, 4, 2], [1, 1, 2, 2, 2]);
const QHC_V3_5 = rhPhrase('qhc_v3_5', [-5, -3, 4, 7, 7, 4, 7], [1, 1, 1, 1, 1, 1, 2]);
const QHC_V3_6 = rhPhrase('qhc_v3_6', [4, 4, 4, 2, 2, 2, 4, 2, 0, 0], [1, 1, 2, 1, 1, 2, 1, 1, 2, 4]);

const QHC_OUTRO_1 = rhPhrase('qhc_outro1', [9, 7, 4, 2, 4, 7, 4], [2, 1, 1, 1, 1, 1, 1]);
const QHC_OUTRO_2 = rhPhrase('qhc_outro2', [2, 4, 2, 0, -3, 0], [1, 1, 1, 1, 2, 2]);

const QHC_FULL_RH_PHRASES: readonly string[] = [
  'qhc_intro1',
  'qhc_intro2',
  'qhc_intro3',
  'qhc_intro4',
  'qhc_v1',
  'qhc_v2',
  'qhc_v3',
  'qhc_v4',
  'qhc_v5',
  'qhc_v6',
  'qhc_v7',
  'qhc_v8',
  'qhc_v2_1',
  'qhc_v2_2',
  'qhc_v2_3',
  'qhc_v2_4',
  'qhc_v2_5',
  'qhc_v2_6',
  'qhc_v2_7',
  'qhc_v2_8',
  'qhc_c1',
  'qhc_c2',
  'qhc_c3',
  'qhc_c4',
  'qhc_c5',
  'qhc_c6',
  'qhc_c7',
  'qhc_c1',
  'qhc_c2',
  'qhc_c2_3',
  'qhc_c2_4',
  'qhc_c2_5',
  'qhc_c2_6',
  'qhc_c8',
  'qhc_inter1',
  'qhc_inter2',
  'qhc_v3_1',
  'qhc_v3_2',
  'qhc_v3_3',
  'qhc_v3_4',
  'qhc_v3_5',
  'qhc_v3_6',
  'qhc_c1',
  'qhc_c2',
  'qhc_c3',
  'qhc_c4',
  'qhc_c5',
  'qhc_c6',
  'qhc_c7',
  'qhc_c1',
  'qhc_c2',
  'qhc_c2_3',
  'qhc_c2_4',
  'qhc_c2_5',
  'qhc_c2_6',
  'qhc_c8',
  'qhc_outro1',
  'qhc_outro2',
];

const QHC_FULL_BOTH_PHRASES: readonly string[] = [
  'qhc_intro_both1',
  'qhc_intro_both2',
  'qhc_intro_both3',
  'qhc_intro_both4',
  'qhc_v_both1',
  'qhc_v_both2',
  'qhc_v_both3',
  'qhc_v_both4',
  'qhc_v_both5',
  'qhc_v_both6',
  'qhc_v_both7',
  'qhc_v_both8',
  'qhc_v2_both1',
  'qhc_v2_both2',
  'qhc_v2_both3',
  'qhc_v2_both4',
  'qhc_v2_both5',
  'qhc_v2_both6',
  'qhc_v2_both7',
  'qhc_v2_both8',
  'qhc_both1',
  'qhc_both2',
  'qhc_both3',
  'qhc_both4',
  'qhc_both5',
  'qhc_both6',
  'qhc_both7',
  'qhc_both1',
  'qhc_both2',
  'qhc_both2_3',
  'qhc_both2_4',
  'qhc_both2_5',
  'qhc_both2_6',
  'qhc_both8',
  'qhc_inter_both1',
  'qhc_inter_both2',
  'qhc_v3_both1',
  'qhc_v3_both2',
  'qhc_v3_both3',
  'qhc_v3_both4',
  'qhc_v3_both5',
  'qhc_v3_both6',
  'qhc_both1',
  'qhc_both2',
  'qhc_both3',
  'qhc_both4',
  'qhc_both5',
  'qhc_both6',
  'qhc_both7',
  'qhc_both1',
  'qhc_both2',
  'qhc_both2_3',
  'qhc_both2_4',
  'qhc_both2_5',
  'qhc_both2_6',
  'qhc_both8',
  'qhc_outro_both1',
  'qhc_outro_both2',
];

export const SONG_PHRASES: Record<string, SongPhraseContent> = {
  // ── 《青花瓷》古风前奏 ──
  qhc_intro1: QHC_INTRO_1,
  qhc_intro2: QHC_INTRO_2,
  qhc_intro3: QHC_INTRO_3,
  qhc_intro4: QHC_INTRO_4,
  qhc_intro_both1: withBass('qhc_intro_both1', QHC_INTRO_1, { 0: -15, 4: -19 }),
  qhc_intro_both2: withBass('qhc_intro_both2', QHC_INTRO_2, { 0: -17, 3: -12 }),
  qhc_intro_both3: withBass('qhc_intro_both3', QHC_INTRO_3, { 0: -19, 5: -20 }),
  qhc_intro_both4: withBass('qhc_intro_both4', QHC_INTRO_4, { 0: -22, 4: -17, 5: -12 }),

  // ── 《青花瓷》主歌第一段右手旋律（相对 keyRoot 半音，大调五声 -5=5,, -3=6,, 0=1, 2=2, 4=3, 7=5, 9=6）──
  qhc_v1: QHC_V1,
  qhc_v2: QHC_V2,
  qhc_v3: QHC_V3,
  qhc_v4: QHC_V4,
  qhc_v5: QHC_V5,
  qhc_v6: QHC_V6,
  qhc_v7: QHC_V7,
  qhc_v8: QHC_V8,

  // ── 《青花瓷》主歌第一段双手齐奏 ──
  qhc_v_both1: withBass('qhc_v_both1', QHC_V1, { 0: -12, 6: -12 }),
  qhc_v_both2: withBass('qhc_v_both2', QHC_V2, { 0: -17, 4: -17 }),
  qhc_v_both3: withBass('qhc_v_both3', QHC_V3, { 0: -15, 6: -15 }),
  qhc_v_both4: withBass('qhc_v_both4', QHC_V4, { 0: -20, 4: -20 }),
  qhc_v_both5: withBass('qhc_v_both5', QHC_V5, { 2: -19, 6: -19 }),
  qhc_v_both6: withBass('qhc_v_both6', QHC_V6, { 0: -12, 4: -20 }),
  qhc_v_both7: withBass('qhc_v_both7', QHC_V7, { 0: -22, 4: -22 }),
  qhc_v_both8: withBass('qhc_v_both8', QHC_V8, { 0: -19, 3: -17 }),

  // ── 《青花瓷》主歌第二段（色白花青的锦鲤…极细腻犹如绣花针落地）──
  qhc_v2_1: QHC_V2_1,
  qhc_v2_2: QHC_V2_2,
  qhc_v2_3: QHC_V2_3,
  qhc_v2_4: QHC_V2_4,
  qhc_v2_5: QHC_V2_5,
  qhc_v2_6: QHC_V2_6,
  qhc_v2_7: QHC_V2_7,
  qhc_v2_8: QHC_V2_8,
  qhc_v2_both1: withBass('qhc_v2_both1', QHC_V2_1, { 0: -12, 6: -12 }),
  qhc_v2_both2: withBass('qhc_v2_both2', QHC_V2_2, { 0: -17, 4: -17 }),
  qhc_v2_both3: withBass('qhc_v2_both3', QHC_V2_3, { 0: -15, 6: -15 }),
  qhc_v2_both4: withBass('qhc_v2_both4', QHC_V2_4, { 0: -20, 4: -20 }),
  qhc_v2_both5: withBass('qhc_v2_both5', QHC_V2_5, { 2: -19, 6: -19 }),
  qhc_v2_both6: withBass('qhc_v2_both6', QHC_V2_6, { 0: -12, 4: -20 }),
  qhc_v2_both7: withBass('qhc_v2_both7', QHC_V2_7, { 0: -22, 4: -22 }),
  qhc_v2_both8: withBass('qhc_v2_both8', QHC_V2_8, { 0: -17, 4: -12 }),

  // ── 《青花瓷》副歌右手旋律（严格 4/4 八分拍流淌，每小节 8 个八分音符，告别碎拍断续）──
  qhc_c1: rhPhrase('qhc_c1', [7, 7, 4, 2, 4, -3], [1, 1, 1, 1, 1, 3]),
  qhc_c2: rhPhrase('qhc_c2', [2, 4, 7, 4, 2], [1, 1, 2, 1, 3]),
  qhc_c3: rhPhrase('qhc_c3', [7, 7, 4, 2, 4, -5], [1, 1, 1, 1, 1, 3]),
  qhc_c4: rhPhrase('qhc_c4', [2, 4, 7, 2, 0], [1, 1, 2, 1, 3]),
  qhc_c5: rhPhrase('qhc_c5', [0, 2, 4, 7, 9, 7], [1, 1, 1, 1, 1, 3]),
  qhc_c6: rhPhrase('qhc_c6', [4, 7, 4, 7, 4, 2], [1, 1, 1, 1, 1, 3]),
  qhc_c7: rhPhrase('qhc_c7', [0, 2, 0, 2, 0, 2, 4, 7, 4], [1, 1, 1, 1, 1, 1, 2, 4, 4]),
  qhc_c8: rhPhrase('qhc_c8', [7, 4, 2, 2, 0], [1, 1, 1, 1, 4]),

  // ── 《青花瓷》副歌下半段（月色被打捞起…自顾自美丽）──
  qhc_c2_3: QHC_C2_3,
  qhc_c2_4: QHC_C2_4,
  qhc_c2_5: QHC_C2_5,
  qhc_c2_6: QHC_C2_6,
  qhc_both2_3: withBass('qhc_both2_3', QHC_C2_3, { 3: -19, 5: -20 }),
  qhc_both2_4: withBass('qhc_both2_4', QHC_C2_4, { 2: -22, 4: -12 }),
  qhc_both2_5: withBass('qhc_both2_5', QHC_C2_5, { 0: -19, 3: -17 }),
  qhc_both2_6: withBass('qhc_both2_6', QHC_C2_6, { 0: -20, 2: -15, 4: -22 }),

  // ── 《青花瓷》古风间奏 ──
  qhc_inter1: QHC_INTER_1,
  qhc_inter2: QHC_INTER_2,
  qhc_inter_both1: withBass('qhc_inter_both1', QHC_INTER_1, { 0: -19, 3: -17, 6: -15 }),
  qhc_inter_both2: withBass('qhc_inter_both2', QHC_INTER_2, { 0: -22, 3: -17, 5: -12 }),

  // ── 《青花瓷》主歌第三段（帘外芭蕉惹骤雨…你从墨色深处被隐去）──
  qhc_v3_1: QHC_V3_1,
  qhc_v3_2: QHC_V3_2,
  qhc_v3_3: QHC_V3_3,
  qhc_v3_4: QHC_V3_4,
  qhc_v3_5: QHC_V3_5,
  qhc_v3_6: QHC_V3_6,
  qhc_v3_both1: withBass('qhc_v3_both1', QHC_V3_1, { 2: -19, 6: -19 }),
  qhc_v3_both2: withBass('qhc_v3_both2', QHC_V3_2, { 0: -12, 4: -20 }),
  qhc_v3_both3: withBass('qhc_v3_both3', QHC_V3_3, { 0: -22, 4: -22 }),
  qhc_v3_both4: withBass('qhc_v3_both4', QHC_V3_4, { 0: -19, 4: -17 }),
  qhc_v3_both5: withBass('qhc_v3_both5', QHC_V3_5, { 2: -15, 6: -20 }),
  qhc_v3_both6: withBass('qhc_v3_both6', QHC_V3_6, { 0: -22, 6: -17, 9: -12 }),

  // ── 《青花瓷》古风尾奏 ──
  qhc_outro1: QHC_OUTRO_1,
  qhc_outro2: QHC_OUTRO_2,
  qhc_outro_both1: withBass('qhc_outro_both1', QHC_OUTRO_1, { 0: -19, 5: -17 }),
  qhc_outro_both2: withBass('qhc_outro_both2', QHC_OUTRO_2, { 0: -22, 3: -17, 5: -12 }),

  // ── 《青花瓷》副歌左手古风五度分解琶音独奏（C 调全白键，严格 4/4 八分拍流淌）──
  qhc_arp1: {
    id: 'qhc_arp1',
    steps: [
      { lh: -19, rh: 7, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 7, lhFinger: 1, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, lhFinger: 5, durBeats: 1 },
      { lh: -10, rh: 4, lhFinger: 2, durBeats: 1 },
      { lh: -15, rh: -3, lhFinger: 5, durBeats: 3 },
    ],
  },
  qhc_arp2: {
    id: 'qhc_arp2',
    steps: [
      { lh: -8, rh: 2, lhFinger: 1, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 7, lhFinger: 5, durBeats: 2 },
      { lh: -15, rh: 4, lhFinger: 1, durBeats: 1 },
      { lh: -17, rh: 2, lhFinger: 4, durBeats: 3 },
    ],
  },
  qhc_arp3: {
    id: 'qhc_arp3',
    steps: [
      { lh: -19, rh: 7, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 7, lhFinger: 1, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, lhFinger: 5, durBeats: 1 },
      { lh: -10, rh: 4, lhFinger: 2, durBeats: 1 },
      { lh: -20, rh: -5, lhFinger: 5, durBeats: 3 },
    ],
  },
  qhc_arp4: {
    id: 'qhc_arp4',
    steps: [
      { lh: -12, rh: 2, lhFinger: 1, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 7, lhFinger: 5, durBeats: 2 },
      { lh: -15, rh: 2, lhFinger: 1, durBeats: 1 },
      { lh: -12, rh: 0, lhFinger: 3, durBeats: 3 },
    ],
  },
  qhc_arp5: {
    id: 'qhc_arp5',
    steps: [
      { lh: -19, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 2, lhFinger: 1, durBeats: 1 },
      { lh: -7, rh: 4, lhFinger: 1, durBeats: 1 },
      { lh: -17, rh: 7, lhFinger: 5, durBeats: 1 },
      { lh: -10, rh: 9, lhFinger: 2, durBeats: 1 },
      { rh: 7, durBeats: 3 },
    ],
  },
  qhc_arp6: {
    id: 'qhc_arp6',
    steps: [
      { lh: -20, rh: 4, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 7, lhFinger: 1, durBeats: 1 },
      { lh: -15, rh: 4, lhFinger: 4, durBeats: 1 },
      { lh: -8, rh: 7, lhFinger: 1, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 2, lhFinger: 5, durBeats: 3 },
    ],
  },
  qhc_arp7: {
    id: 'qhc_arp7',
    steps: [
      { lh: -19, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 2, lhFinger: 1, durBeats: 1 },
      { lh: -7, rh: 0, lhFinger: 1, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -10, rh: 2, lhFinger: 2, durBeats: 1 },
      { rh: 4, durBeats: 2 },
      { lh: -20, rh: 7, lhFinger: 5, durBeats: 4 },
      { lh: -12, rh: 4, lhFinger: 1, durBeats: 4 },
    ],
  },
  qhc_arp8: {
    id: 'qhc_arp8',
    steps: [
      { lh: -15, rh: 7, lhFinger: 5, durBeats: 1 },
      { lh: -19, rh: 4, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 2, lhFinger: 1, durBeats: 1 },
      { lh: -17, rh: 2, lhFinger: 5, durBeats: 1 },
      { lh: -12, rh: 0, lhFinger: 1, durBeats: 4 },
    ],
  },

  // ── 《青花瓷》左手古风分解和声（配合 keyRoot = 48，C3）──
  qhc_lh1: lhPhrase('qhc_lh1', [-7, -3, 0, -5, -1, 2], [1, 1, 2, 1, 1, 2]),
  qhc_lh2: lhPhrase('qhc_lh2', [-8, -5, -1, -3, 0, 4], [1, 1, 2, 1, 1, 2]),
  qhc_lh3: lhPhrase('qhc_lh3', [-10, -7, -3, -5, -1, 2, 0], [1, 1, 1, 1, 1, 1, 2]),
  qhc_lh4: lhPhrase('qhc_lh4', [-7, -5, -8, -3, -10, -5, 0], [1, 1, 1, 1, 1, 1, 2]),

  // ── 《青花瓷》前奏与主歌双手交替接力 ──
  qhc_alt1: {
    id: 'qhc_alt1',
    steps: [
      { lh: -15, durBeats: 1 },
      { lh: -8, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: 4, durBeats: 2 },
      { rh: 2, durBeats: 2 },
    ],
  },
  qhc_alt2: {
    id: 'qhc_alt2',
    steps: [
      { lh: -19, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 2 },
      { rh: 4, durBeats: 2 },
    ],
  },
  qhc_alt3: {
    id: 'qhc_alt3',
    steps: [
      { lh: -12, durBeats: 1 },
      { lh: -5, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
    ],
  },
  qhc_alt4: {
    id: 'qhc_alt4',
    steps: [
      { lh: -19, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: -3, durBeats: 1 },
      { rh: -5, durBeats: 2 },
    ],
  },

  // ── 《青花瓷》副歌双手齐奏（严格 4/4 八分拍流淌，句间无缝衔接）──
  qhc_both1: {
    id: 'qhc_both1',
    steps: [
      { lh: -19, rh: 7, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -15, rh: -3, durBeats: 3 },
    ],
  },
  qhc_both2: {
    id: 'qhc_both2',
    steps: [
      { rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 7, durBeats: 2 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 3 },
    ],
  },
  qhc_both3: {
    id: 'qhc_both3',
    steps: [
      { lh: -19, rh: 7, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -20, rh: -5, durBeats: 3 },
    ],
  },
  qhc_both4: {
    id: 'qhc_both4',
    steps: [
      { rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 7, durBeats: 2 },
      { rh: 2, durBeats: 1 },
      { lh: -12, rh: 0, durBeats: 3 },
    ],
  },
  qhc_both5: {
    id: 'qhc_both5',
    steps: [
      { lh: -19, rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { rh: 7, durBeats: 3 },
    ],
  },
  qhc_both6: {
    id: 'qhc_both6',
    steps: [
      { lh: -20, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { lh: -15, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -22, rh: 2, durBeats: 3 },
    ],
  },
  qhc_both7: {
    id: 'qhc_both7',
    steps: [
      { lh: -19, rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 2 },
      { lh: -20, rh: 7, durBeats: 4 },
      { rh: 4, durBeats: 4 },
    ],
  },
  qhc_both8: {
    id: 'qhc_both8',
    steps: [
      { rh: 7, durBeats: 1 },
      { lh: -19, rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 1 },
      { lh: -12, rh: 0, durBeats: 4 },
    ],
  },

  // ── 经典阶梯曲库 1：贝多芬《欢乐颂》（C 大调五指原位，最适合首次盲摸手型） ──
  ode_rh1: rhPhrase('ode_rh1', [4, 4, 5, 7, 7, 5, 4, 2], [2, 2, 2, 2, 2, 2, 2, 2]),
  ode_rh2: rhPhrase('ode_rh2', [0, 0, 2, 4, 4, 2, 2], [2, 2, 2, 2, 3, 1, 4]),
  ode_rh3: rhPhrase('ode_rh3', [4, 4, 5, 7, 7, 5, 4, 2], [2, 2, 2, 2, 2, 2, 2, 2]),
  ode_rh4: rhPhrase('ode_rh4', [0, 0, 2, 4, 2, 0, 0], [2, 2, 2, 2, 3, 1, 4]),

  ode_both1: withBass('ode_both1', rhPhrase('ode_both1', [4, 4, 5, 7, 7, 5, 4, 2], [2, 2, 2, 2, 2, 2, 2, 2]), { 0: -12, 2: -17, 4: -17, 6: -12 }),
  ode_both2: withBass('ode_both2', rhPhrase('ode_both2', [0, 0, 2, 4, 4, 2, 2], [2, 2, 2, 2, 3, 1, 4]), { 0: -12, 2: -17, 4: -17, 6: -17 }),
  ode_both3: withBass('ode_both3', rhPhrase('ode_both3', [4, 4, 5, 7, 7, 5, 4, 2], [2, 2, 2, 2, 2, 2, 2, 2]), { 0: -12, 2: -17, 4: -17, 6: -12 }),
  ode_both4: withBass('ode_both4', rhPhrase('ode_both4', [0, 0, 2, 4, 2, 0, 0], [2, 2, 2, 2, 3, 1, 4]), { 0: -12, 2: -17, 4: -17, 6: -12 }),

  // ── 经典阶梯曲库 2：巴赫《G大调小步舞曲》（BWV Anh.114，keyRoot=67，独立双手复调与 F# 黑键） ──
  minuet_1: {
    id: 'minuet_1',
    steps: [
      { lh: -12, rh: 7, rhFinger: 5, durBeats: 2 },
      { rh: 0, rhFinger: 1, durBeats: 1 },
      { rh: 2, rhFinger: 2, durBeats: 1 },
      { lh: -10, rh: 4, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { lh: -8, rh: 7, durBeats: 2 },
      { rh: 0, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },
  minuet_2: {
    id: 'minuet_2',
    steps: [
      { lh: -7, rh: 9, durBeats: 2 },
      { rh: 5, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { rh: 11, durBeats: 1 },
      { lh: -8, rh: 12, durBeats: 2 },
      { rh: 0, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },
  minuet_3: {
    id: 'minuet_3',
    steps: [
      { lh: -19, rh: 5, durBeats: 2 },
      { rh: 7, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -15, rh: 4, durBeats: 2 },
      { rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 0, durBeats: 1 },
    ],
  },
  minuet_4: {
    id: 'minuet_4',
    steps: [
      { lh: -17, rh: 2, durBeats: 2 },
      { rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { rh: -1, durBeats: 1 },
      { lh: -15, rh: 2, durBeats: 6 },
    ],
  },
  minuet_5: {
    id: 'minuet_5',
    steps: [
      { lh: -12, rh: 7, durBeats: 2 },
      { rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -10, rh: 4, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { lh: -8, rh: 7, durBeats: 2 },
      { rh: 0, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },
  minuet_6: {
    id: 'minuet_6',
    steps: [
      { lh: -7, rh: 9, durBeats: 2 },
      { rh: 5, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { rh: 11, durBeats: 1 },
      { lh: -8, rh: 12, durBeats: 2 },
      { rh: 0, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },
  minuet_7: {
    id: 'minuet_7',
    steps: [
      { lh: -19, rh: 5, durBeats: 2 },
      { rh: 7, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -15, rh: 4, durBeats: 2 },
      { rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { rh: 0, durBeats: 1 },
    ],
  },
  minuet_8: {
    id: 'minuet_8',
    steps: [
      { lh: -17, rh: 2, durBeats: 2 },
      { rh: 4, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { lh: -17, rh: -1, durBeats: 2 },
      { lh: -24, rh: 0, durBeats: 6 },
    ],
  },

  // ── 经典阶梯曲库 3：帕赫贝尔《卡农》（C 大调卡农和弦进行与分解琶音） ──
  canon_rh1: rhPhrase('canon_rh1', [16, 14, 12, 11], [2, 2, 2, 2]),
  canon_rh2: rhPhrase('canon_rh2', [9, 7, 9, 11], [2, 2, 2, 2]),
  canon_rh3: rhPhrase('canon_rh3', [12, 11, 9, 7], [2, 2, 2, 2]),
  canon_rh4: rhPhrase('canon_rh4', [5, 4, 5, 7], [2, 2, 2, 2]),
  canon_rh5: rhPhrase('canon_rh5', [4, 7, 12, 11, 9, 12, 9, 7], [1, 1, 1, 1, 1, 1, 1, 1]),
  canon_rh6: rhPhrase('canon_rh6', [5, 4, 2, 5, 4, 2, 0, -1], [1, 1, 1, 1, 1, 1, 1, 1]),
  canon_rh7: rhPhrase('canon_rh7', [-3, 0, 5, 4, 2, 5, 4, 7], [1, 1, 1, 1, 1, 1, 1, 1]),
  canon_rh8: rhPhrase('canon_rh8', [9, 7, 5, 4, 2, 7, 12], [1, 1, 1, 1, 1, 1, 2]),

  canon_both1: {
    id: 'canon_both1',
    steps: [
      { lh: -24, rh: 16, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, rh: 14, lhFinger: 1, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -17, rh: 12, lhFinger: 5, durBeats: 1 },
      { lh: -10, durBeats: 1 },
      { lh: -5, rh: 11, lhFinger: 1, durBeats: 1 },
      { lh: -10, durBeats: 1 },
    ],
  },
  canon_both2: {
    id: 'canon_both2',
    steps: [
      { lh: -15, rh: 9, lhFinger: 5, durBeats: 1 },
      { lh: -8, durBeats: 1 },
      { lh: -3, rh: 7, lhFinger: 1, durBeats: 1 },
      { lh: -8, durBeats: 1 },
      { lh: -20, rh: 9, lhFinger: 5, durBeats: 1 },
      { lh: -13, durBeats: 1 },
      { lh: -8, rh: 11, lhFinger: 1, durBeats: 1 },
      { lh: -13, durBeats: 1 },
    ],
  },
  canon_both3: {
    id: 'canon_both3',
    steps: [
      { lh: -19, rh: 12, lhFinger: 5, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { lh: -7, rh: 11, lhFinger: 1, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { lh: -24, rh: 9, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, rh: 7, lhFinger: 1, durBeats: 1 },
      { lh: -17, durBeats: 1 },
    ],
  },
  canon_both4: {
    id: 'canon_both4',
    steps: [
      { lh: -19, rh: 5, lhFinger: 5, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { lh: -7, rh: 4, lhFinger: 1, durBeats: 1 },
      { lh: -12, durBeats: 1 },
      { lh: -17, rh: 5, lhFinger: 5, durBeats: 1 },
      { lh: -10, durBeats: 1 },
      { lh: -5, rh: 7, lhFinger: 1, durBeats: 1 },
      { lh: -10, durBeats: 1 },
    ],
  },
  canon_both5: {
    id: 'canon_both5',
    steps: [
      { lh: -24, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { lh: -17, rh: 12, durBeats: 1 },
      { rh: 11, durBeats: 1 },
      { lh: -17, rh: 9, durBeats: 1 },
      { rh: 12, durBeats: 1 },
      { lh: -10, rh: 9, durBeats: 1 },
      { rh: 7, durBeats: 1 },
    ],
  },
  canon_both6: {
    id: 'canon_both6',
    steps: [
      { lh: -15, rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -8, rh: 2, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { lh: -20, rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -13, rh: 0, durBeats: 1 },
      { rh: -1, durBeats: 1 },
    ],
  },
  canon_both7: {
    id: 'canon_both7',
    steps: [
      { lh: -19, rh: -3, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { lh: -12, rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -24, rh: 2, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { lh: -17, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
    ],
  },
  canon_both8: {
    id: 'canon_both8',
    steps: [
      { lh: -19, rh: 9, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { lh: -12, rh: 5, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { lh: -12, rh: 12, durBeats: 2 },
    ],
  },

  // ── 经典阶梯曲库 4：贝多芬《致爱丽丝》（3/8 拍无缝流淌，每句小节拍数严格对齐） ──
  elise_rh1: {
    id: 'elise_rh1',
    steps: [
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 2, rhFinger: 2, durBeats: 1 },
      { rh: 5, rhFinger: 4, durBeats: 1 },
      { rh: 3, rhFinger: 3, durBeats: 1 },
      { rh: 0, rhFinger: 1, durBeats: 3 },
    ],
  },
  elise_rh2: rhPhrase('elise_rh2', [-9, -5, 0, 2], [1, 1, 1, 3]),
  elise_rh3: rhPhrase('elise_rh3', [-5, -1, 2, 3], [1, 1, 1, 3]),
  elise_rh4: {
    id: 'elise_rh4',
    steps: [
      { rh: -5, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 2, rhFinger: 2, durBeats: 1 },
      { rh: 5, rhFinger: 4, durBeats: 1 },
      { rh: 3, rhFinger: 3, durBeats: 1 },
      { rh: 0, rhFinger: 1, durBeats: 3 },
    ],
  },
  elise_rh5: rhPhrase('elise_rh5', [-9, -5, 0, 2], [1, 1, 1, 3]),
  elise_rh6: rhPhrase('elise_rh6', [-5, 3, 2, 0], [1, 1, 1, 3]),

  elise_both1: {
    id: 'elise_both1',
    steps: [
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 2, rhFinger: 2, durBeats: 1 },
      { rh: 5, rhFinger: 4, durBeats: 1 },
      { rh: 3, rhFinger: 3, durBeats: 1 },
      { lh: -24, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, durBeats: 1 },
    ],
  },
  elise_both2: {
    id: 'elise_both2',
    steps: [
      { rh: -9, durBeats: 1 },
      { rh: -5, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { lh: -29, rh: 2, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -13, durBeats: 1 },
    ],
  },
  elise_both3: {
    id: 'elise_both3',
    steps: [
      { rh: -5, durBeats: 1 },
      { rh: -1, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -24, rh: 3, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, durBeats: 1 },
    ],
  },
  elise_both4: {
    id: 'elise_both4',
    steps: [
      { rh: -5, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 6, rhFinger: 4, durBeats: 1 },
      { rh: 7, rhFinger: 5, durBeats: 1 },
      { rh: 2, rhFinger: 2, durBeats: 1 },
      { rh: 5, rhFinger: 4, durBeats: 1 },
      { rh: 3, rhFinger: 3, durBeats: 1 },
      { lh: -24, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, durBeats: 1 },
    ],
  },
  elise_both5: {
    id: 'elise_both5',
    steps: [
      { rh: -9, durBeats: 1 },
      { rh: -5, durBeats: 1 },
      { rh: 0, durBeats: 1 },
      { lh: -29, rh: 2, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -13, durBeats: 1 },
    ],
  },
  elise_both6: {
    id: 'elise_both6',
    steps: [
      { rh: -5, durBeats: 1 },
      { rh: 3, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -24, rh: 0, lhFinger: 5, durBeats: 1 },
      { lh: -17, durBeats: 1 },
      { lh: -12, durBeats: 1 },
    ],
  },
  elise_both7: {
    id: 'elise_both7',
    steps: [
      { lh: -24, rh: 2, durBeats: 1 },
      { rh: 3, durBeats: 1 },
      { rh: 5, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 2 },
      { rh: 0, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { rh: 7, durBeats: 2 },
    ],
  },
  elise_both8: {
    id: 'elise_both8',
    steps: [
      { lh: -29, rh: 5, durBeats: 1 },
      { rh: 3, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 0, durBeats: 1 },
      { lh: -24, rh: 0, durBeats: 2 },
    ],
  },

  // ── 经典阶梯曲库 5：《茉莉花》（C 大调严格四分拍对齐，句间无缝呼吸） ──
  molihua_1: {
    id: 'molihua_1',
    steps: [
      { lh: -12, rh: 4, durBeats: 2 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -12, rh: 12, durBeats: 1 },
      { rh: 12, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 2 },
    ],
  },
  molihua_2: {
    id: 'molihua_2',
    steps: [
      { lh: -19, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -12, rh: 7, durBeats: 2 },
      { lh: -17, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 2 },
      { lh: -12, rh: 2, durBeats: 2 },
    ],
  },
  molihua_3: {
    id: 'molihua_3',
    steps: [
      { lh: -12, rh: 4, durBeats: 2 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -12, rh: 12, durBeats: 1 },
      { rh: 12, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 2 },
    ],
  },
  molihua_4: {
    id: 'molihua_4',
    steps: [
      { lh: -19, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -17, rh: 7, durBeats: 2 },
      { lh: -12, rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 4, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },
  molihua_5: {
    id: 'molihua_5',
    steps: [
      { lh: -17, rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -12, rh: 7, durBeats: 1 },
      { rh: 9, durBeats: 1 },
      { lh: -19, rh: 7, durBeats: 2 },
      { rh: 4, durBeats: 2 },
    ],
  },
  molihua_6: {
    id: 'molihua_6',
    steps: [
      { lh: -17, rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -12, rh: 7, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 2 },
    ],
  },
  molihua_7: {
    id: 'molihua_7',
    steps: [
      { lh: -12, rh: 4, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 0, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -19, rh: 2, durBeats: 1 },
      { rh: 4, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 2 },
    ],
  },
  molihua_8: {
    id: 'molihua_8',
    steps: [
      { lh: -12, rh: 0, durBeats: 1 },
      { rh: 2, durBeats: 1 },
      { lh: -17, rh: 4, durBeats: 1 },
      { rh: 7, durBeats: 1 },
      { lh: -17, rh: 2, durBeats: 2 },
      { lh: -12, rh: 0, durBeats: 2 },
    ],
  },

  // ── GitHub POP909 #516：周杰伦《晴天》（G 大调 keyRoot=67，原谱分轨校准） ──
  qt_1: withBass('qt_1', rhPhrase('qt_1', [7, 7, 0, 0, 2, 4], [1, 1, 1, 2, 1, 2]), { 0: -15, 3: -19 }),
  qt_2: withBass('qt_2', rhPhrase('qt_2', [7, 7, 0, 0, 2, 4, 2, 0, -5], [1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5, 2]), { 0: -12, 8: -17 }),
  qt_3: withBass('qt_3', rhPhrase('qt_3', [7, 7, 0, 0, 2, 4], [1, 1, 1, 2, 1, 2]), { 0: -15, 3: -19 }),
  qt_4: withBass('qt_4', rhPhrase('qt_4', [4, 2, 4, 5, 4, 2, 5, 4, 2, 0], [2, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 2]), { 0: -12, 9: -17 }),
  qt_5: withBass('qt_5', rhPhrase('qt_5', [4, 2, 5, 4, 0, 7, 11, 12, 11, 7, 0, 0], [1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 3, 2]), { 0: -17, 3: -12, 7: -15 }),
  qt_6: withBass('qt_6', rhPhrase('qt_6', [9, 9, 9, 7, 7, 7, 5, 4, 2, 4, 5, 4], [1, 2, 1, 1, 2, 1, 1, 1, 1, 1, 1, 3]), { 0: -19, 4: -17, 11: -12 }),
  qt_7: withBass('qt_7', rhPhrase('qt_7', [4, 6, 8, 4, 6, 8, 11, 14, 11, 12, 12], [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 4]), { 0: -15, 9: -22 }),
  qt_8: withBass('qt_8', rhPhrase('qt_8', [12, 12, 7, 7, 9, 7, 5, 2, 4, 5, 7, 9, 0, 9, 7], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]), { 0: -19, 7: -17, 14: -12 }),

  // ── GitHub POP909 #074：周杰伦《东风破》（G 大调 keyRoot=67，原谱五声国风校准） ──
  dfp_1: withBass('dfp_1', rhPhrase('dfp_1', [2, 0, 2, 4, 2, 0, 2, 0, 0, -3, 2], [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 4]), { 0: -12, 5: -15, 10: -19 }),
  dfp_2: withBass('dfp_2', rhPhrase('dfp_2', [2, 0, 2, 4, 2, 0, 2, 0, 0, -3, -5], [1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 4]), { 0: -22, 5: -17, 10: -12 }),
  dfp_3: withBass('dfp_3', rhPhrase('dfp_3', [7, 7, 7, 4, 4, 4, 5, 7, 5, 5], [1, 1, 1, 1, 1, 1, 1, 2, 3, 4]), { 0: -15, 6: -22, 9: -19 }),
  dfp_4: withBass('dfp_4', rhPhrase('dfp_4', [2, 2, 4, 2, 0, -3, 0, 9, 9, 9, 7, 7], [1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 4]), { 0: -19, 7: -17 }),
  dfp_5: withBass('dfp_5', rhPhrase('dfp_5', [7, 7, 7, 9, 11, 9, 7, 4, 4, 4, 2, 2], [1, 1, 1, 1.5, 0.5, 1, 1, 1, 1, 1, 2, 4]), { 0: -12, 6: -13, 10: -19 }),
  dfp_6: withBass('dfp_6', rhPhrase('dfp_6', [7, 7, 7, 4, 2, 2, 0, 2, 0, 2, 4, 4], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 4]), { 0: -22, 6: -17, 10: -12 }),
  dfp_7: withBass('dfp_7', rhPhrase('dfp_7', [-1, 0, 2, 4, 2, 4, 7, 4, 2, 0, 2, -3], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 4]), { 0: -15, 6: -20, 11: -22 }),
  dfp_8: withBass('dfp_8', rhPhrase('dfp_8', [0, 0, 2, 4, 2, 4, 7, 9, 7, 7, 4, 7], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 4]), { 0: -19, 6: -17, 11: -12 }),

  // ── GitHub POP909 #757：周杰伦《菊花台》（移置 C 大调 keyRoot=60 中央黄金音区） ──
  jht_1: withBass('jht_1', rhPhrase('jht_1', [4, 4, 2, 4, 4, 7, 4, 2, 4], [2, 1, 1, 4, 1, 1, 1, 1, 4]), { 0: -12, 4: -15 }),
  jht_2: withBass('jht_2', rhPhrase('jht_2', [0, 0, 2, 4, 7, 4, 2, 2, 2, 0, 2], [2, 1, 1, 1, 1, 2, 2, 1, 1, 1, 3]), { 0: -19, 6: -17 }),
  jht_3: withBass('jht_3', rhPhrase('jht_3', [4, 7, 4, 9, 7, 9, 7, 7, 4, 7], [3, 0.5, 0.5, 1, 3, 1, 1, 1, 1, 4]), { 0: -15, 5: -20 }),
  jht_4: withBass('jht_4', rhPhrase('jht_4', [4, 2, 4, 7, 4, 2, 2, 0], [2, 1, 1, 2, 2, 2, 2, 4]), { 0: -19, 5: -17, 7: -12 }),
  jht_5: withBass('jht_5', rhPhrase('jht_5', [0, 2, 4, 4, 7, 9, 9, 16, 14, 12, 12, 9, 7], [1, 1, 2, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2]), { 2: -12, 6: -15, 12: -20 }),
  jht_6: withBass('jht_6', rhPhrase('jht_6', [9, 7, 4, 2, 0, -3, 0, 0, 2, 2, 0, 2], [1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 4]), { 0: -19, 6: -22, 11: -17 }),
  jht_7: withBass('jht_7', rhPhrase('jht_7', [0, 2, 4, 4, 7, 9, 9, 16, 14, 12, 12, 14, 12], [1, 1, 2, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2]), { 2: -12, 6: -15, 12: -19 }),
  jht_8: withBass('jht_8', rhPhrase('jht_8', [7, 7, 4, 11, 12, 0, 2, 4, 2, 0], [2, 1, 1, 1, 3, 1, 1, 2, 2, 2]), { 0: -17, 4: -15, 7: -19, 9: -12 }),

  // ── GitHub POP909 #526：《月亮代表我的心》（C 大调 keyRoot=60 抒情双手版） ──
  yl_1: withBass('yl_1', rhPhrase('yl_1', [-5, 0, 4, 7, 0, -1, 4, 7], [2, 3, 1, 2, 2, 3, 1, 2]), { 1: -12, 5: -15 }),
  yl_2: withBass('yl_2', rhPhrase('yl_2', [7, 9, 11, 12, 9, 7, 4, 2, 0], [1, 2, 1, 2, 1, 3, 2, 2, 2]), { 1: -19, 5: -12, 7: -17 }),
  yl_3: withBass('yl_3', rhPhrase('yl_3', [4, 2, 0, 0, 2, 4, 2, -1, -5, 2, 0], [2, 1, 1, 2, 1, 1, 2, 1, 1, 2, 2]), { 0: -12, 3: -15, 6: -22, 10: -12 }),
  yl_4: withBass('yl_4', rhPhrase('yl_4', [7, 4, 2, 0, 7, -1, -3, -1, -3, -5, 4], [2, 2, 1, 1, 2, 2, 1, 1, 1, 1, 2]), { 0: -12, 5: -15, 10: -19 }),
  yl_5: withBass('yl_5', rhPhrase('yl_5', [7, 4, 2, 0, 7, -1, -3, -1, 0, 0, 4, 2], [2, 2, 1, 1, 2, 2, 1, 1, 1, 1, 1, 1]), { 0: -12, 5: -20, 11: -17 }),
  yl_6: withBass('yl_6', rhPhrase('yl_6', [-5, 0, 4, 7, 0, -1, 4, 7, 9, 11, 12, 9, 7, 2, 4, 0], [1, 2, 1, 2, 1, 1, 2, 2, 1, 1, 2, 1, 3, 1, 1, 2]), { 1: -12, 6: -15, 10: -19, 13: -17, 15: -12 }),

  // ── GitHub POP909 #640：邓丽君《甜蜜蜜》（C 大调 keyRoot=60 轻快五声双手版） ──
  tmm_1: withBass('tmm_1', rhPhrase('tmm_1', [4, 7, 9, 4, 0, 2, 0, 2, 7, 4], [2, 1, 1, 4, 1, 1.5, 0.5, 1, 1, 3]), { 0: -12, 4: -12, 9: -15 }),
  tmm_2: withBass('tmm_2', rhPhrase('tmm_2', [2, 4, 2, 4, 2, 0, -3, -5, 0, 2, 4, 2, 4, 7, 2], [1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1]), { 0: -22, 8: -12, 14: -17 }),
  tmm_3: withBass('tmm_3', rhPhrase('tmm_3', [4, 7, 9, 4, 0, 2, 0, 2, 7, 4], [2, 1, 1, 4, 1, 1.5, 0.5, 1, 1, 3]), { 0: -12, 4: -12, 9: -15 }),
  tmm_4: withBass('tmm_4', rhPhrase('tmm_4', [2, 4, 2, 4, 2, 0, -3, -5, 0, 4, 2, 0, -3, -5, 0], [1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1]), { 0: -22, 8: -17, 14: -12 }),
  tmm_5: withBass('tmm_5', rhPhrase('tmm_5', [4, -5, -3, -5, -3, 0, -3, 0, -3, 0, -3, -5, 4], [4, 2, 1, 0.5, 0.5, 2, 1, 1, 1, 1, 0.5, 0.5, 1]), { 0: -15, 5: -12, 12: -19 }),
  tmm_6: withBass('tmm_6', rhPhrase('tmm_6', [9, 7, 9, 7, 4, 7, 4, 2, 0, 2, 4, 0], [1, 3, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1]), { 0: -19, 2: -17, 8: -17, 11: -12 }),

  // ── GitHub POP909 #220：陈奕迅《十年》（C 大调 keyRoot=60 叙事双手版） ──
  sn_1: withBass('sn_1', rhPhrase('sn_1', [0, 2, 4, 4, 2, 4, 2, 0, 0, -3], [1, 1, 2, 2, 2, 2, 1, 1, 1, 3]), { 2: -12, 6: -15 }),
  sn_2: withBass('sn_2', rhPhrase('sn_2', [-8, -3, -5, -3, -1, -3, -5, -3, 0, -1, -3, -1, -3], [1, 1, 2, 1, 1, 1, 1, 2, 1, 1, 1, 1, 2]), { 2: -19, 8: -17 }),
  sn_3: withBass('sn_3', rhPhrase('sn_3', [0, 2, 7, 4, 4, 5, 7, 9, 2, 2, 5, 4, 2, 0], [1, 1, 3, 3, 2, 1, 1, 1, 3, 2, 1, 1, 1, 3]), { 2: -12, 4: -13, 8: -22, 13: -15 }),
  sn_4: withBass('sn_4', rhPhrase('sn_4', [-8, 2, 0, -1, -1, -3, 0, -1, -3, -1, 5, 4, 2, -1, 0], [2, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 2, 6]), { 1: -19, 6: -17, 14: -12 }),
  sn_5: withBass('sn_5', rhPhrase('sn_5', [0, 2, 4, 9, 4, 5, 7, 4, 2], [1, 1, 1, 3, 2, 2, 1, 2, 3]), { 3: -19, 6: -17 }),
  sn_6: withBass('sn_6', rhPhrase('sn_6', [0, 2, 7, 4, 4, 5, 7, 9, 2, 2, 5, 4, 2, 0], [1, 1, 3, 3, 2, 1, 1, 1, 3, 2, 1, 1, 1, 3]), { 2: -12, 4: -13, 8: -22, 13: -15 }),
  sn_7: withBass('sn_7', rhPhrase('sn_7', [-8, 2, 0, -1, 0, -3, 0, -1, -3, -1, 5, 4, 2, 4, 2, 0], [1, 2, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 1, 2, 5]), { 1: -19, 6: -17, 15: -15 }),
  sn_8: withBass('sn_8', rhPhrase('sn_8', [0, 2, 4, 9, 7, 4, 0, 2, 0, -1, 0], [1, 1, 1, 3, 2, 2, 1, 2, 1, 1, 1]), { 3: -19, 7: -17, 10: -12 }),

  // ── GitHub impishian/80s_chinese_songs：《上海滩》（C 大调 keyRoot=60 磅礴双手版） ──
  sht_1: withBass('sht_1', rhPhrase('sht_1', [4, 7, 9, 4, 7, 2], [1, 1, 6, 1, 1, 6]), { 2: -15, 5: -22 }),
  sht_2: withBass('sht_2', rhPhrase('sht_2', [4, 7, 9, 12, 9, 7, 0, 4, 2], [1, 1, 1, 2, 1, 2, 1, 1, 6]), { 2: -15, 5: -12, 8: -17 }),
  sht_3: withBass('sht_3', rhPhrase('sht_3', [2, 4, 7, 2, 4, -3], [1, 1, 6, 1, 1, 6]), { 2: -17, 5: -15 }),
  sht_4: withBass('sht_4', rhPhrase('sht_4', [-3, 0, 2, 4, 2, -1, -3, -5, 0], [1, 1, 3, 1, 1, 1, 1, 1, 6]), { 2: -22, 5: -17, 8: -12 }),
  sht_5: withBass('sht_5', rhPhrase('sht_5', [12, 12, 9, 12, 9, 12, 9, 7], [1, 1, 1, 5, 1, 1, 1, 5]), { 3: -15, 7: -20 }),
  sht_6: withBass('sht_6', rhPhrase('sht_6', [7, 4, 9, 7, 0, 2, 2, 4], [1, 1, 3, 1, 2, 1, 1, 6]), { 2: -19, 7: -20 }),
  sht_7: withBass('sht_7', rhPhrase('sht_7', [4, 2, 4, 12, 12, 11, 9], [1, 1, 5, 1, 1, 1, 6]), { 2: -20, 6: -15 }),
  sht_8: withBass('sht_8', rhPhrase('sht_8', [4, 4, 2, 4, 2, -1, -3, -5, 0], [1, 1, 3, 1, 1, 1, 1, 1, 6]), { 2: -22, 5: -17, 8: -12 }),

  // ── GitHub impishian/80s_chinese_songs：《一剪梅》（C 大调 / A 羽五声 keyRoot=60） ──
  yjm_1: withBass('yjm_1', rhPhrase('yjm_1', [4, 7, 9, 12, 11, 9, 7, 4, 7, 4], [1, 1, 5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 6]), { 2: -15, 9: -20 }),
  yjm_2: withBass('yjm_2', rhPhrase('yjm_2', [-3, 0, 2, 4, 2, 0, 2, 0, -1, -3], [1, 1, 5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 6]), { 2: -22, 9: -15 }),
  yjm_3: withBass('yjm_3', rhPhrase('yjm_3', [-3, 4, 2, 0, -1, 0, -1, -3, -5, -3], [1, 2, 0.5, 0.5, 1, 1, 1, 0.5, 0.5, 8]), { 1: -20, 4: -17, 9: -15 }),
  yjm_4: withBass('yjm_4', rhPhrase('yjm_4', [0, -3, 0, 2, 2, 4, 5, 4, 2, 4], [3, 0.5, 0.5, 1, 1, 0.5, 0.5, 0.5, 0.5, 8]), { 0: -19, 3: -17, 9: -20 }),
  yjm_5: withBass('yjm_5', rhPhrase('yjm_5', [-3, 9, 7, 4, 7, 4, 7, 9, 7, 2, 2, 4, 7, 4], [1, 2, 1, 0.5, 0.5, 0.5, 0.5, 2, 1, 1, 1, 0.5, 0.5, 4]), { 1: -15, 8: -17, 13: -20 }),
  yjm_6: withBass('yjm_6', rhPhrase('yjm_6', [-1, -3, -3, -1, -3, -3, 7, 9, 4, 2, 4], [0.5, 0.5, 3, 0.5, 0.5, 2, 0.5, 0.5, 0.5, 0.5, 7]), { 2: -15, 10: -20 }),
  yjm_7: withBass('yjm_7', rhPhrase('yjm_7', [-3, 9, 7, 4, 7, 4, 7, 9, 7, 2, 2, 4, 7, 4], [1, 2, 1, 0.5, 0.5, 0.5, 0.5, 2, 1, 1, 1, 0.5, 0.5, 4]), { 1: -15, 8: -17, 13: -20 }),
  yjm_8: withBass('yjm_8', rhPhrase('yjm_8', [0, -3, -3, 4, 2, 4, 7, 4, -3], [0.5, 0.5, 3, 0.5, 0.5, 2, 1, 2, 6]), { 2: -15, 6: -17, 8: -15 }),

  // ── 经典侠客五声：《沧海一声笑》（C 宫五声 keyRoot=60，双手古风低音） ──
  ch_1: withBass('ch_1', rhPhrase('ch_1', [9, 7, 4, 2, 0], [3, 1, 2, 2, 8]), { 0: -19, 3: -17, 4: -12 }),
  ch_2: withBass('ch_2', rhPhrase('ch_2', [4, 2, 0, -3, -5], [3, 1, 2, 2, 8]), { 0: -15, 3: -20, 4: -17 }),
  ch_3: withBass('ch_3', rhPhrase('ch_3', [-5, -3, -5, -3, 0, 2, 4, 7], [2, 2, 2, 2, 2, 2, 2, 2]), { 0: -17, 4: -12 }),
  ch_4: withBass('ch_4', rhPhrase('ch_4', [9, 7, 4, 2, 0], [3, 1, 2, 2, 8]), { 0: -19, 2: -17, 4: -12 }),

  // ── 公版学堂乐歌：《送别 · 长亭外古道边》（C 大调 keyRoot=60，双手温润和声） ──
  sb_1: withBass('sb_1', rhPhrase('sb_1', [7, 4, 7, 12, 9, 12, 7], [2, 1, 1, 4, 2, 2, 4]), { 0: -12, 4: -19, 6: -12 }),
  sb_2: withBass('sb_2', rhPhrase('sb_2', [7, 0, 2, 4, 2, 0, 2], [2, 1, 1, 2, 1, 1, 8]), { 0: -12, 3: -15, 6: -17 }),
  sb_3: withBass('sb_3', rhPhrase('sb_3', [7, 4, 7, 12, 11, 9, 12, 7], [2, 1, 1, 3, 1, 2, 2, 4]), { 0: -12, 5: -19, 7: -12 }),
  sb_4: withBass('sb_4', rhPhrase('sb_4', [7, 2, 4, 5, -1, 0], [2, 1, 1, 3, 1, 8]), { 0: -22, 3: -17, 5: -12 }),

  // ── 16 世纪英国公版经典：《绿袖子 Greensleeves》（A 小调 keyRoot=69，6/8 拍每句严格 12 个八分拍） ──
  gs_1: withBass('gs_1', rhPhrase('gs_1', [3, 5, 7, 8, 7, 5, 2, -2, 0, 2], [2, 1, 1.5, 0.5, 1, 2, 1, 1.5, 0.5, 1]), { 0: -12, 5: -14 }),
  gs_2: withBass('gs_2', rhPhrase('gs_2', [3, 0, 0, -1, 0, 2, -1, -5, 0], [2, 1, 1.5, 0.5, 1, 2, 1, 2, 1]), { 0: -12, 5: -17 }),
  gs_3: withBass('gs_3', rhPhrase('gs_3', [3, 5, 7, 8, 7, 5, 2, -2, 0, 2], [2, 1, 1.5, 0.5, 1, 2, 1, 1.5, 0.5, 1]), { 0: -12, 5: -14 }),
  gs_4: withBass('gs_4', rhPhrase('gs_4', [3, 2, 0, -1, -3, -1, 0, 0], [1.5, 0.5, 1, 1.5, 0.5, 1, 3, 3]), { 0: -12, 3: -17, 6: -12 }),
  gs_5: withBass('gs_5', rhPhrase('gs_5', [10, 10, 8, 7, 5, 2, -2, 0, 2], [3, 1.5, 0.5, 1, 2, 1, 1.5, 0.5, 1]), { 0: -9, 4: -14 }),
  gs_6: withBass('gs_6', rhPhrase('gs_6', [3, 2, 0, -1, -3, -1, 0], [1.5, 0.5, 1, 1.5, 0.5, 1, 6]), { 0: -12, 3: -17, 6: -12 }),
};

export const BLIND_PIECES: Record<string, BlindPieceContent> = {
  'qhc-verse-rh': {
    id: 'qhc-verse-rh',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'rh',
    phraseIds: ['qhc_v1', 'qhc_v2', 'qhc_v3', 'qhc_v4', 'qhc_v5', 'qhc_v6', 'qhc_v7', 'qhc_v8'],
  },
  'qhc-chorus-rh': {
    id: 'qhc-chorus-rh',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'rh',
    phraseIds: ['qhc_c1', 'qhc_c2', 'qhc_c3', 'qhc_c4', 'qhc_c5', 'qhc_c6', 'qhc_c7', 'qhc_c8'],
  },
  'qhc-bass-lh': {
    id: 'qhc-bass-lh',
    songId: 'qinghuaci',
    keyRoot: 48,
    hands: 'lh',
    phraseIds: ['qhc_lh1', 'qhc_lh2', 'qhc_lh3', 'qhc_lh4'],
  },
  'qhc-chorus-a-rh': {
    id: 'qhc-chorus-a-rh',
    songId: 'qinghuaci',
    keyRoot: 69,
    hands: 'rh',
    phraseIds: ['qhc_c1', 'qhc_c2', 'qhc_c3', 'qhc_c4', 'qhc_c5', 'qhc_c6', 'qhc_c7', 'qhc_c8'],
  },
  'qhc-intro-alt': {
    id: 'qhc-intro-alt',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['qhc_alt1', 'qhc_alt2', 'qhc_alt3', 'qhc_alt4'],
  },
  'qhc-chorus-both-c': {
    id: 'qhc-chorus-both-c',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'both',
    phraseIds: [
      'qhc_both1',
      'qhc_both2',
      'qhc_both3',
      'qhc_both4',
      'qhc_both5',
      'qhc_both6',
      'qhc_both7',
      'qhc_both8',
    ],
  },
  'qhc-chorus-both-a': {
    id: 'qhc-chorus-both-a',
    songId: 'qinghuaci',
    keyRoot: 69,
    hands: 'both',
    phraseIds: [
      'qhc_both1',
      'qhc_both2',
      'qhc_both3',
      'qhc_both4',
      'qhc_both5',
      'qhc_both6',
      'qhc_both7',
      'qhc_both8',
    ],
  },
  'qhc-full-rh-c': {
    id: 'qhc-full-rh-c',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'rh',
    phraseIds: QHC_FULL_RH_PHRASES,
  },
  'qhc-full-both-c': {
    id: 'qhc-full-both-c',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'both',
    phraseIds: QHC_FULL_BOTH_PHRASES,
  },
  'qhc-full-both-a': {
    id: 'qhc-full-both-a',
    songId: 'qinghuaci',
    keyRoot: 69,
    hands: 'both',
    phraseIds: QHC_FULL_BOTH_PHRASES,
  },
  'qhc-chorus-arp-c': {
    id: 'qhc-chorus-arp-c',
    songId: 'qinghuaci',
    keyRoot: 60,
    hands: 'both',
    phraseIds: [
      'qhc_arp1',
      'qhc_arp2',
      'qhc_arp3',
      'qhc_arp4',
      'qhc_arp5',
      'qhc_arp6',
      'qhc_arp7',
      'qhc_arp8',
    ],
  },
  'ode-rh-c': {
    id: 'ode-rh-c',
    songId: 'ode_to_joy',
    keyRoot: 60,
    hands: 'rh',
    phraseIds: ['ode_rh1', 'ode_rh2', 'ode_rh3', 'ode_rh4'],
  },
  'ode-both-c': {
    id: 'ode-both-c',
    songId: 'ode_to_joy',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['ode_both1', 'ode_both2', 'ode_both3', 'ode_both4'],
  },
  'minuet-g-both': {
    id: 'minuet-g-both',
    songId: 'minuet_g',
    keyRoot: 67,
    hands: 'both',
    phraseIds: [
      'minuet_1',
      'minuet_2',
      'minuet_3',
      'minuet_4',
      'minuet_5',
      'minuet_6',
      'minuet_7',
      'minuet_8',
    ],
  },
  'canon-c-rh': {
    id: 'canon-c-rh',
    songId: 'canon_c',
    keyRoot: 60,
    hands: 'rh',
    phraseIds: [
      'canon_rh1',
      'canon_rh2',
      'canon_rh3',
      'canon_rh4',
      'canon_rh5',
      'canon_rh6',
      'canon_rh7',
      'canon_rh8',
    ],
  },
  'canon-c-both': {
    id: 'canon-c-both',
    songId: 'canon_c',
    keyRoot: 60,
    hands: 'both',
    phraseIds: [
      'canon_both1',
      'canon_both2',
      'canon_both3',
      'canon_both4',
      'canon_both5',
      'canon_both6',
      'canon_both7',
      'canon_both8',
    ],
  },
  'elise-rh-am': {
    id: 'elise-rh-am',
    songId: 'fur_elise',
    keyRoot: 69,
    hands: 'rh',
    phraseIds: ['elise_rh1', 'elise_rh2', 'elise_rh3', 'elise_rh4', 'elise_rh5', 'elise_rh6'],
  },
  'elise-both-am': {
    id: 'elise-both-am',
    songId: 'fur_elise',
    keyRoot: 69,
    hands: 'both',
    phraseIds: [
      'elise_both1',
      'elise_both2',
      'elise_both3',
      'elise_both4',
      'elise_both5',
      'elise_both6',
      'elise_both7',
      'elise_both8',
    ],
  },
  'molihua-both-c': {
    id: 'molihua-both-c',
    songId: 'molihua',
    keyRoot: 60,
    hands: 'both',
    phraseIds: [
      'molihua_1',
      'molihua_2',
      'molihua_3',
      'molihua_4',
      'molihua_5',
      'molihua_6',
      'molihua_7',
      'molihua_8',
    ],
  },
  'qingtian-both-g': {
    id: 'qingtian-both-g',
    songId: 'qingtian',
    keyRoot: 67,
    hands: 'both',
    phraseIds: ['qt_1', 'qt_2', 'qt_3', 'qt_4', 'qt_5', 'qt_6', 'qt_7', 'qt_8'],
  },
  'dongfengpo-both-g': {
    id: 'dongfengpo-both-g',
    songId: 'dongfengpo',
    keyRoot: 67,
    hands: 'both',
    phraseIds: ['dfp_1', 'dfp_2', 'dfp_3', 'dfp_4', 'dfp_5', 'dfp_6', 'dfp_7', 'dfp_8'],
  },
  'juhuatai-both-c': {
    id: 'juhuatai-both-c',
    songId: 'juhuatai',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['jht_1', 'jht_2', 'jht_3', 'jht_4', 'jht_5', 'jht_6', 'jht_7', 'jht_8'],
  },
  'yueliang-both-c': {
    id: 'yueliang-both-c',
    songId: 'yueliang',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['yl_1', 'yl_2', 'yl_3', 'yl_4', 'yl_5', 'yl_6'],
  },
  'tianmimi-both-c': {
    id: 'tianmimi-both-c',
    songId: 'tianmimi',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['tmm_1', 'tmm_2', 'tmm_3', 'tmm_4', 'tmm_5', 'tmm_6'],
  },
  'shinian-both-c': {
    id: 'shinian-both-c',
    songId: 'shinian',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['sn_1', 'sn_2', 'sn_3', 'sn_4', 'sn_5', 'sn_6', 'sn_7', 'sn_8'],
  },
  'shanghaitan-both-c': {
    id: 'shanghaitan-both-c',
    songId: 'shanghaitan',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['sht_1', 'sht_2', 'sht_3', 'sht_4', 'sht_5', 'sht_6', 'sht_7', 'sht_8'],
  },
  'yijianmei-both-c': {
    id: 'yijianmei-both-c',
    songId: 'yijianmei',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['yjm_1', 'yjm_2', 'yjm_3', 'yjm_4', 'yjm_5', 'yjm_6', 'yjm_7', 'yjm_8'],
  },
  'canghai-both-c': {
    id: 'canghai-both-c',
    songId: 'canghai',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['ch_1', 'ch_2', 'ch_3', 'ch_4'],
  },
  'songbie-both-c': {
    id: 'songbie-both-c',
    songId: 'songbie',
    keyRoot: 60,
    hands: 'both',
    phraseIds: ['sb_1', 'sb_2', 'sb_3', 'sb_4'],
  },
  'greensleeves-both-am': {
    id: 'greensleeves-both-am',
    songId: 'greensleeves',
    keyRoot: 69,
    hands: 'both',
    phraseIds: ['gs_1', 'gs_2', 'gs_3', 'gs_4', 'gs_5', 'gs_6'],
  },
};

export function songPhraseContent(phraseId: string): SongPhraseContent {
  const phrase = SONG_PHRASES[phraseId];
  if (phrase === undefined) {
    throw new Error(`未知曲谱乐句：${phraseId}`);
  }
  return phrase;
}

export function blindPieceContent(pieceId: string): BlindPieceContent {
  const piece = BLIND_PIECES[pieceId];
  if (piece === undefined) {
    throw new Error(`未知盲弹曲目编配：${pieceId}`);
  }
  return piece;
}
