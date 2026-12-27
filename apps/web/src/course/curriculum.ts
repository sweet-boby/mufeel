/**
 * 课程表：模块、关卡与解锁规则。
 *
 * 与 earpath-app 的 js/curriculum.js 同构，两处差别是有意的：
 *   1. 所有文案换成 i18n key（`nameKey` / `hintKey` / …），界面按当前语言翻译；
 *   2. Pitch 模块在原来 4 个「两个音比高低」关卡之后，接着 yuegan 的 n 音排序关卡
 *      （`kind: 'rank'`）——排序的难度由「音数 + 难度档」两个维度拉开，
 *      这两项直接映射到 @yuegan/core 的 DrillSpec 与 DIFFICULTY_TIERS，本文件不复制规则。
 *
 * 设计原则（沿袭 earpath，见其 README）：
 *   * 每个技能从「差别最大」的二选一开始，一次只多放进一两个选项；
 *   * 先旋律后和声、先大调后小调、先自然音后变化音；
 *   * 功能听觉（音级、级数）永远先给终止式，练的是调性上下文而不是绝对音高；
 *   * 每关的目标都用一句人话说清：「最近 WINDOW 题里答对 NEED 题」。
 */

import type {
  AccompanimentDistance,
  AccompanimentSide,
  AccompanimentTexture,
  ChordPracticeHandsMode,
  ChordTransitionPresetId,
  ChordVoicingStyle,
  DifficultyTier,
  HarmonizeTier,
  ProgressionStyle,
  RepertoireBarsPerPhrase,
  RepertoireTextureMode,
  RhythmLevelTier,
} from '@yuegan/core';

export type ModuleId =
  | 'pitch'
  | 'intervals'
  | 'chords'
  | 'scales'
  | 'degrees'
  | 'progressions'
  | 'melodies'
  | 'blindplay'
  | 'chordtransitions'
  | 'rhythm'
  | 'harmonize';

/**
 * 题型：三种沿袭 earpath，`rank` 是 yuegan 的排序题，`test` 是六组连续测试，
 * `sing` 是示范后自唱自评，`blindplay` 是电钢琴盲听盲弹，`chordtransition` 是和弦指法与平滑转换，
 * `rhythm` 是节奏拍感，`harmonize` 是听旋律配伴奏。
 */
export type QuestionKind =
  | 'choice'
  | 'sequence'
  | 'melody'
  | 'rank'
  | 'test'
  | 'sing'
  | 'blindplay'
  | 'chordtransition'
  | 'rhythm'
  | 'harmonize';

export type ModuleColor = 'sky' | 'violet' | 'amber' | 'emerald' | 'rose' | 'cyan' | 'fuchsia' | 'teal';

interface LevelCommon {
  /** 稳定 id，用于 i18n key 命名与将来的成绩统计。 */
  readonly id: string;
  readonly nameKey: string;
  readonly hintKey: string;
  /** 覆盖模块级题面/做法说明（排序关卡用它，因为题面与「比高低」不同）。 */
  readonly promptKey?: string;
  readonly howToKey?: string;
  /**
   * 单独覆盖模块的完成口径（最近 window 题里答对 need 题）。
   *
   * 模唱与连续测试的「一题」是一整轮，比普通排序题重得多，套用模块默认的 12/10
   * 会让一关要练十轮。口径本身仍是产品规则（ADR 0003），所以留在这里而不是 core。
   */
  readonly window?: number;
  readonly need?: number;
  /**
   * 分段：同一段里的关卡在模块页归为一组，显示段的标题与要点。
   * 段只影响呈现顺序与文案，不改变解锁规则——解锁仍然是「上一关完成」。
   */
  readonly sectionKey?: string;
  readonly sectionTipKey?: string;
}

/** 两个音比高低（earpath 的 Pitch 前四关）。 */
export interface CompareLevel extends LevelCommon {
  readonly kind: 'compare';
  readonly gap: readonly [number, number];
  readonly allowSame?: boolean;
}

export interface IntervalLevel extends LevelCommon {
  readonly kind: 'intervals';
  readonly dirs: readonly string[];
  readonly items: readonly string[];
}

export interface ChordLevel extends LevelCommon {
  readonly kind: 'chords';
  readonly items: readonly string[];
}

export interface ScaleLevel extends LevelCommon {
  readonly kind: 'scales';
  readonly items: readonly string[];
}

export interface DegreeLevel extends LevelCommon {
  readonly kind: 'degrees';
  readonly mode: 'major' | 'minor';
  readonly items: readonly string[];
  readonly wide?: boolean;
}

export interface ProgressionLevel extends LevelCommon {
  readonly kind: 'progressions';
  readonly mode: 'major' | 'minor';
  readonly length: number;
  readonly startTonic: boolean;
  readonly pool: readonly string[];
}

export interface MelodyLevel extends LevelCommon {
  readonly kind: 'melodies';
  readonly length: number;
  readonly degrees: readonly string[];
  readonly firstGiven: boolean;
  readonly leapy?: boolean;
  readonly chromatic?: number;
  readonly upperDo?: boolean;
}

/**
 * n 个音的排序题（yuegan 的核心练习）。
 *
 * 一关固定「音数 + 难度档」两项：音数决定几个滑块、几个档位，
 * 难度档决定出题音域与跨度规则——两者都原样交给 core 的 `createDrillSpecForTier`，
 * 这里只是把某一档摆到课程的哪一级台阶上。
 */
export interface RankLevel extends LevelCommon {
  readonly kind: 'rank';
  readonly noteCount: number;
  readonly tier: DifficultyTier;
  /**
   * 有伴奏的干扰关：目标音取同一调的五声音阶，伴奏按这一项规划（规则在 core 的 accompaniment.ts）。
   * 没有这一项就是原来的纯排序关，出题与判分完全不变。
   */
  readonly accompaniment?: {
    readonly side: AccompanimentSide;
    readonly texture: AccompanimentTexture;
    readonly distance: AccompanimentDistance;
    readonly progression: ProgressionStyle;
  };
}

/** 连续测试：一轮若干组，中途不给反馈，全部交完才揭晓。 */
export interface TestLevel extends LevelCommon {
  readonly kind: 'test';
  readonly noteCount: number;
  readonly groupCount: number;
  /** 一轮里至少排对几组才算这一轮通过（产品规则，视频没有给出确切数字）。 */
  readonly passNeed: number;
  /** 这一轮用哪种干扰；mixed 表示两种交替出现。 */
  readonly interference: 'none' | AccompanimentSide | 'mixed';
  readonly texture: AccompanimentTexture;
  readonly distance: AccompanimentDistance;
  readonly progression: ProgressionStyle;
}

/** 模唱：听示范 → 留白自唱 → 重听校对，自评。材料 id 由 core 的内容表给出。 */
export interface SingLevel extends LevelCommon {
  readonly kind: 'sing';
  readonly material: 'memory' | 'scale' | 'interval';
  readonly ids: readonly string[];
  readonly noteCount: number;
  /** 一轮要做几遍；起始音由这一轮自动轮流给出，用户不选。 */
  readonly rounds: number;
}

/** 盲听盲弹关卡：基于开源 POP909 原始多轨 MIDI 按小节切分或公版古典练习曲（连接电钢琴 MIDI 或键盘盲弹）。 */
export interface BlindPlayLevel extends LevelCommon {
  readonly kind: 'blindplay';
  readonly pieceId: string;
  readonly hands: 'rh' | 'lh' | 'both';
  /** 默认练习范围：分句精练 ('phrase') / 跟弹全曲 ('follow') / 独奏 ('full')。 */
  readonly defaultScope?: 'phrase' | 'follow' | 'full';
  /** 首次进入默认手部焦点（与第 1 阶对齐，不覆盖曲目本身的双手能力）。 */
  readonly defaultHands?: 'rh' | 'lh' | 'both';
  /** 首次进入默认伴奏密度模式（与第 1 阶对齐）。 */
  readonly defaultTextureMode?: RepertoireTextureMode;
  /** 关联 GitHub `music-x-lab/POP909-Dataset` 原始 MIDI 曲目三位数编号（如 `'516'`）。 */
  readonly pop909Id?: string;
  /** 默认每句切分小节数（1 / 2 / 4 / 8 小节，练习中可随时动态重切）。 */
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
}

/** 和弦指法与平滑转换关卡：原位/一转/二转指法口诀、共同音锚点与华语流行黄金和弦连接。 */
export interface ChordTransitionLevel extends LevelCommon {
  readonly kind: 'chordtransition';
  readonly presetId: ChordTransitionPresetId;
  readonly defaultHandsMode?: ChordPracticeHandsMode;
  readonly defaultVoicingStyle?: ChordVoicingStyle;
  readonly defaultKeyRoot?: number;
}

/** 节奏与拍感关卡：按节拍器预备拍听节奏型并敲回。 */
export interface RhythmLevel extends LevelCommon {
  readonly kind: 'rhythm';
  readonly tier: RhythmLevelTier;
}

/** 听旋律配伴奏关卡：为每小节右手旋律盲配左手和声级数。 */
export interface HarmonizeLevel extends LevelCommon {
  readonly kind: 'harmonize';
  readonly tier: HarmonizeTier;
}

export type LevelDef =
  | CompareLevel
  | IntervalLevel
  | ChordLevel
  | ScaleLevel
  | DegreeLevel
  | ProgressionLevel
  | MelodyLevel
  | RankLevel
  | TestLevel
  | SingLevel
  | BlindPlayLevel
  | ChordTransitionLevel
  | RhythmLevel
  | HarmonizeLevel;

export interface ModuleDef {
  readonly id: ModuleId;
  readonly icon: string;
  readonly color: ModuleColor;
  readonly kind: QuestionKind;
  readonly titleKey: string;
  readonly promptKey: string;
  readonly howToKey?: string;
  readonly blurbKey: string;
  readonly tipKey: string;
  /** 关卡完成口径：最近 window 题里答对 need 题。 */
  readonly window: number;
  readonly need: number;
  readonly levels: readonly LevelDef[];
}

const compareLevel = (
  id: string,
  gap: readonly [number, number],
  allowSame = false,
): CompareLevel => ({
  kind: 'compare',
  id,
  nameKey: `module.pitch.level.${id}.name`,
  hintKey: `module.pitch.level.${id}.hint`,
  sectionKey: 'pitch.section.compare',
  sectionTipKey: 'pitch.section.compare.tip',
  gap,
  ...(allowSame ? { allowSame: true } : {}),
});

const rankLevel = (
  id: string,
  noteCount: number,
  tier: DifficultyTier,
): RankLevel => ({
  kind: 'rank',
  id,
  noteCount,
  tier,
  nameKey: `module.pitch.level.${id}.name`,
  hintKey: `module.pitch.level.${id}.hint`,
  promptKey: 'module.pitch.rank.prompt',
  howToKey: 'module.pitch.rank.howTo',
  sectionKey: 'pitch.section.rank',
  sectionTipKey: 'pitch.section.rank.tip',
});

const nameKey = (id: string): string => `module.pitch.level.${id}.name`;
const hintKey = (id: string): string => `module.pitch.level.${id}.hint`;

/** 带伴奏的干扰关：五声音阶目标音 + 同调伴奏。先立低音干扰，再立高音干扰。 */
const accompaniedLevel = (
  id: string,
  noteCount: number,
  side: AccompanimentSide,
  texture: AccompanimentTexture,
  distance: AccompanimentDistance,
  progression: ProgressionStyle,
): RankLevel => ({
  kind: 'rank',
  id,
  noteCount,
  tier: 'standard',
  nameKey: nameKey(id),
  hintKey: hintKey(id),
  promptKey: `module.pitch.accompanied.${side}.prompt`,
  howToKey: `module.pitch.accompanied.${side}.howTo`,
  sectionKey: `pitch.section.${side}`,
  sectionTipKey: `pitch.section.${side}.tip`,
  accompaniment: { side, texture, distance, progression },
});

const testLevel = (
  id: string,
  interference: TestLevel['interference'],
  texture: AccompanimentTexture,
  progression: ProgressionStyle,
): TestLevel => ({
  kind: 'test',
  id,
  noteCount: 5,
  groupCount: 6,
  passNeed: 5,
  interference,
  texture,
  distance: 'near',
  progression,
  nameKey: nameKey(id),
  hintKey: hintKey(id),
  promptKey: 'module.pitch.test.prompt',
  howToKey: 'module.pitch.test.howTo',
  sectionKey: 'pitch.section.test',
  sectionTipKey: 'pitch.section.test.tip',
  // 一「题」是一整轮：最近 3 轮里通过 2 轮。
  window: 3,
  need: 2,
});

const singLevel = (
  id: string,
  material: SingLevel['material'],
  ids: readonly string[],
  noteCount: number,
): SingLevel => ({
  kind: 'sing',
  id,
  material,
  ids,
  noteCount,
  rounds: 6,
  nameKey: nameKey(id),
  hintKey: hintKey(id),
  promptKey: 'module.pitch.sing.prompt',
  howToKey: 'module.pitch.sing.howTo',
  sectionKey: 'pitch.section.sing',
  sectionTipKey: 'pitch.section.sing.tip',
  // 自评：每一遍自己判「唱准了」，最近 6 遍里 5 遍。口径仍是产品规则，不是客观判分。
  window: 6,
  need: 5,
});

export const MODULES: readonly ModuleDef[] = [
  {
    id: 'pitch',
    icon: '⇅',
    color: 'sky',
    kind: 'choice',
    titleKey: 'module.pitch.title',
    promptKey: 'module.pitch.prompt',
    howToKey: 'module.pitch.howTo',
    blurbKey: 'module.pitch.blurb',
    tipKey: 'module.pitch.tip',
    window: 12,
    need: 10,
    levels: [
      compareLevel('bigLeaps', [7, 12]),
      compareLevel('mediumSteps', [3, 6]),
      compareLevel('smallSteps', [1, 2]),
      compareLevel('fineTuning', [1, 1], true),
      // ↓ yuegan：从两个音升级到「一串音排出相对高低」。台阶按「音数变多 / 跨度变窄」两条轴走。
      rankLevel('order3', 3, 'standard'),
      rankLevel('order3Octave', 3, 'octave'),
      rankLevel('order4', 4, 'standard'),
      rankLevel('order5Wide', 5, 'wide'),
      rankLevel('order4Octave', 4, 'octave'),
      rankLevel('order5Octave', 5, 'octave'),
      // ↓ 视频 006/007：干扰下听目标声部。一关只升一级——距离、质感、音数轮流加。
      accompaniedLevel('lowDroneFar', 3, 'low', 'drone', 'far', 'classic'),
      accompaniedLevel('lowDroneNear', 3, 'low', 'drone', 'near', 'classic'),
      accompaniedLevel('lowDrone5', 5, 'low', 'drone', 'near', 'classic'),
      accompaniedLevel('lowChordsFar', 5, 'low', 'chords', 'far', 'pop'),
      accompaniedLevel('lowChordsNear', 5, 'low', 'chords', 'near', 'classic'),
      accompaniedLevel('lowArpeggio', 5, 'low', 'arpeggio', 'near', 'pop'),
      accompaniedLevel('highDroneFar', 3, 'high', 'drone', 'far', 'classic'),
      accompaniedLevel('highDroneNear', 3, 'high', 'drone', 'near', 'classic'),
      accompaniedLevel('highDrone5', 5, 'high', 'drone', 'near', 'classic'),
      accompaniedLevel('highChordsFar', 5, 'high', 'chords', 'far', 'pop'),
      accompaniedLevel('highChordsNear', 5, 'high', 'chords', 'near', 'classic'),
      accompaniedLevel('highMelody', 5, 'high', 'melody', 'near', 'pop'),
      // ↓ 视频 008–010：连续测试轮，中途不揭晓。
      testLevel('testNone', 'none', 'drone', 'classic'),
      testLevel('testLow', 'low', 'arpeggio', 'pop'),
      testLevel('testHigh', 'high', 'melody', 'pop'),
      testLevel('testMixed', 'mixed', 'arpeggio', 'pop'),
      // ↓ 视频 011–019：示范 → 留白自唱 → 重听校对。起始音由系统在十二个调里轮流给出。
      singLevel('singMemory3', 'memory', [], 3),
      singLevel('singInput6', 'memory', [], 6),
      singLevel('singMajor', 'scale', ['major'], 8),
      singLevel('singMinor', 'scale', ['natmin'], 8),
      singLevel('singOctave', 'interval', ['P8'], 2),
      singLevel('singPerfect', 'interval', ['P4', 'P5', 'P8'], 2),
      singLevel('singSixths', 'interval', ['M6', 'm6'], 2),
      singLevel('singMajorSeventh', 'interval', ['M7', 'M3'], 2),
      singLevel('singMinorSeventh', 'interval', ['m7', 'm3'], 2),
      singLevel('singSeconds', 'interval', ['m2', 'M2', 'TT'], 2),
    ],
  },
  {
    id: 'intervals',
    icon: '⌒',
    color: 'violet',
    kind: 'choice',
    titleKey: 'module.intervals.title',
    promptKey: 'module.intervals.prompt',
    blurbKey: 'module.intervals.blurb',
    tipKey: 'module.intervals.tip',
    window: 12,
    need: 10,
    levels: [
      { kind: 'intervals', id: 'firstSteps', nameKey: 'module.intervals.level.firstSteps.name', hintKey: 'module.intervals.level.firstSteps.hint', dirs: ['a'], items: ['P8', 'P5'] },
      { kind: 'intervals', id: 'perfect4th', nameKey: 'module.intervals.level.perfect4th.name', hintKey: 'module.intervals.level.perfect4th.hint', dirs: ['a'], items: ['P8', 'P5', 'P4'] },
      { kind: 'intervals', id: 'seconds', nameKey: 'module.intervals.level.seconds.name', hintKey: 'module.intervals.level.seconds.hint', dirs: ['a'], items: ['P8', 'P5', 'P4', 'M2', 'm2'] },
      { kind: 'intervals', id: 'thirds', nameKey: 'module.intervals.level.thirds.name', hintKey: 'module.intervals.level.thirds.hint', dirs: ['a'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3'] },
      { kind: 'intervals', id: 'tritone', nameKey: 'module.intervals.level.tritone.name', hintKey: 'module.intervals.level.tritone.hint', dirs: ['a'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT'] },
      { kind: 'intervals', id: 'sixths', nameKey: 'module.intervals.level.sixths.name', hintKey: 'module.intervals.level.sixths.hint', dirs: ['a'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT', 'M6', 'm6'] },
      { kind: 'intervals', id: 'sevenths', nameKey: 'module.intervals.level.sevenths.name', hintKey: 'module.intervals.level.sevenths.hint', dirs: ['a'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT', 'M6', 'm6', 'M7', 'm7'] },
      { kind: 'intervals', id: 'descendingI', nameKey: 'module.intervals.level.descendingI.name', hintKey: 'module.intervals.level.descendingI.hint', dirs: ['d'], items: ['P8', 'P5', 'P4', 'M3', 'm3'] },
      { kind: 'intervals', id: 'descendingII', nameKey: 'module.intervals.level.descendingII.name', hintKey: 'module.intervals.level.descendingII.hint', dirs: ['d'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT', 'M6', 'm6', 'M7', 'm7'] },
      { kind: 'intervals', id: 'harmonicI', nameKey: 'module.intervals.level.harmonicI.name', hintKey: 'module.intervals.level.harmonicI.hint', dirs: ['h'], items: ['P8', 'P5', 'P4', 'M3', 'm3', 'TT'] },
      { kind: 'intervals', id: 'harmonicII', nameKey: 'module.intervals.level.harmonicII.name', hintKey: 'module.intervals.level.harmonicII.hint', dirs: ['h'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT', 'M6', 'm6', 'M7', 'm7'] },
      { kind: 'intervals', id: 'allDirections', nameKey: 'module.intervals.level.allDirections.name', hintKey: 'module.intervals.level.allDirections.hint', dirs: ['a', 'd', 'h'], items: ['P8', 'P5', 'P4', 'M2', 'm2', 'M3', 'm3', 'TT', 'M6', 'm6', 'M7', 'm7'] },
      { kind: 'intervals', id: 'compound', nameKey: 'module.intervals.level.compound.name', hintKey: 'module.intervals.level.compound.hint', dirs: ['a'], items: ['M7', 'P8', 'm9', 'M9', 'P11', 'P12'] },
    ],
  },
  {
    id: 'chords',
    icon: '♬',
    color: 'amber',
    kind: 'choice',
    titleKey: 'module.chords.title',
    promptKey: 'module.chords.prompt',
    blurbKey: 'module.chords.blurb',
    tipKey: 'module.chords.tip',
    window: 12,
    need: 10,
    levels: [
      { kind: 'chords', id: 'majorMinor', nameKey: 'module.chords.level.majorMinor.name', hintKey: 'module.chords.level.majorMinor.hint', items: ['maj', 'min'] },
      { kind: 'chords', id: 'diminished', nameKey: 'module.chords.level.diminished.name', hintKey: 'module.chords.level.diminished.hint', items: ['maj', 'min', 'dim'] },
      { kind: 'chords', id: 'augmented', nameKey: 'module.chords.level.augmented.name', hintKey: 'module.chords.level.augmented.hint', items: ['maj', 'min', 'dim', 'aug'] },
      { kind: 'chords', id: 'sevenths', nameKey: 'module.chords.level.sevenths.name', hintKey: 'module.chords.level.sevenths.hint', items: ['dom7', 'maj7', 'min7'] },
      { kind: 'chords', id: 'darkerSevenths', nameKey: 'module.chords.level.darkerSevenths.name', hintKey: 'module.chords.level.darkerSevenths.hint', items: ['dom7', 'maj7', 'min7', 'm7b5', 'dim7'] },
      { kind: 'chords', id: 'triadsSevenths', nameKey: 'module.chords.level.triadsSevenths.name', hintKey: 'module.chords.level.triadsSevenths.hint', items: ['maj', 'min', 'dim', 'aug', 'dom7', 'maj7', 'min7', 'm7b5', 'dim7'] },
      { kind: 'chords', id: 'suspended', nameKey: 'module.chords.level.suspended.name', hintKey: 'module.chords.level.suspended.hint', items: ['maj', 'min', 'sus2', 'sus4'] },
      { kind: 'chords', id: 'inversions', nameKey: 'module.chords.level.inversions.name', hintKey: 'module.chords.level.inversions.hint', items: ['maj', 'maj_1', 'maj_2', 'min', 'min_1', 'min_2'] },
      { kind: 'chords', id: 'colourChords', nameKey: 'module.chords.level.colourChords.name', hintKey: 'module.chords.level.colourChords.hint', items: ['maj6', 'min6', 'maj7', 'min7', 'mM7'] },
      { kind: 'chords', id: 'ninths', nameKey: 'module.chords.level.ninths.name', hintKey: 'module.chords.level.ninths.hint', items: ['dom7', 'dom9', 'maj7', 'maj9', 'min7', 'min9'] },
      { kind: 'chords', id: 'gauntlet', nameKey: 'module.chords.level.gauntlet.name', hintKey: 'module.chords.level.gauntlet.hint', items: ['maj', 'min', 'dim', 'aug', 'sus4', 'dom7', 'maj7', 'min7', 'm7b5', 'dim7', 'mM7', 'maj6', 'min6'] },
    ],
  },
  {
    id: 'scales',
    icon: '𝄚',
    color: 'emerald',
    kind: 'choice',
    titleKey: 'module.scales.title',
    promptKey: 'module.scales.prompt',
    blurbKey: 'module.scales.blurb',
    tipKey: 'module.scales.tip',
    window: 12,
    need: 10,
    levels: [
      { kind: 'scales', id: 'majorMinor', nameKey: 'module.scales.level.majorMinor.name', hintKey: 'module.scales.level.majorMinor.hint', items: ['major', 'natmin'] },
      { kind: 'scales', id: 'threeMinors', nameKey: 'module.scales.level.threeMinors.name', hintKey: 'module.scales.level.threeMinors.hint', items: ['natmin', 'harmmin', 'melmin'] },
      { kind: 'scales', id: 'pentatonic', nameKey: 'module.scales.level.pentatonic.name', hintKey: 'module.scales.level.pentatonic.hint', items: ['majpent', 'minpent', 'blues'] },
      { kind: 'scales', id: 'modesI', nameKey: 'module.scales.level.modesI.name', hintKey: 'module.scales.level.modesI.hint', items: ['major', 'dorian', 'mixolydian', 'natmin'] },
      { kind: 'scales', id: 'modesII', nameKey: 'module.scales.level.modesII.name', hintKey: 'module.scales.level.modesII.hint', items: ['dorian', 'phrygian', 'lydian', 'mixolydian', 'locrian'] },
      { kind: 'scales', id: 'allModes', nameKey: 'module.scales.level.allModes.name', hintKey: 'module.scales.level.allModes.hint', items: ['major', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'natmin', 'locrian'] },
      { kind: 'scales', id: 'exotic', nameKey: 'module.scales.level.exotic.name', hintKey: 'module.scales.level.exotic.hint', items: ['harmmin', 'phrygdom', 'wholetone', 'dimhw'] },
      { kind: 'scales', id: 'grandMix', nameKey: 'module.scales.level.grandMix.name', hintKey: 'module.scales.level.grandMix.hint', items: ['major', 'natmin', 'harmmin', 'melmin', 'majpent', 'minpent', 'blues', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'wholetone'] },
    ],
  },
  {
    id: 'degrees',
    icon: '◉',
    color: 'rose',
    kind: 'choice',
    titleKey: 'module.degrees.title',
    promptKey: 'module.degrees.prompt',
    howToKey: 'module.degrees.howTo',
    blurbKey: 'module.degrees.blurb',
    tipKey: 'module.degrees.tip',
    window: 12,
    need: 10,
    levels: [
      { kind: 'degrees', id: 'homeBase', nameKey: 'module.degrees.level.homeBase.name', hintKey: 'module.degrees.level.homeBase.hint', mode: 'major', items: ['do', 'mi', 'sol'] },
      { kind: 'degrees', id: 'reAndFa', nameKey: 'module.degrees.level.reAndFa.name', hintKey: 'module.degrees.level.reAndFa.hint', mode: 'major', items: ['do', 're', 'mi', 'fa', 'sol'] },
      { kind: 'degrees', id: 'fullMajor', nameKey: 'module.degrees.level.fullMajor.name', hintKey: 'module.degrees.level.fullMajor.hint', mode: 'major', items: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'] },
      { kind: 'degrees', id: 'wideRange', nameKey: 'module.degrees.level.wideRange.name', hintKey: 'module.degrees.level.wideRange.hint', mode: 'major', items: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], wide: true },
      { kind: 'degrees', id: 'minorKey', nameKey: 'module.degrees.level.minorKey.name', hintKey: 'module.degrees.level.minorKey.hint', mode: 'minor', items: ['do', 're', 'me', 'fa', 'sol', 'le', 'te'] },
      { kind: 'degrees', id: 'chromatic', nameKey: 'module.degrees.level.chromatic.name', hintKey: 'module.degrees.level.chromatic.hint', mode: 'major', items: ['do', 'ra', 're', 'me', 'mi', 'fa', 'fi', 'sol', 'le', 'la', 'te', 'ti'] },
    ],
  },
  {
    id: 'progressions',
    icon: '⛓',
    color: 'cyan',
    kind: 'sequence',
    titleKey: 'module.progressions.title',
    promptKey: 'module.progressions.prompt',
    howToKey: 'module.progressions.howTo',
    blurbKey: 'module.progressions.blurb',
    tipKey: 'module.progressions.tip',
    window: 10,
    need: 7,
    levels: [
      { kind: 'progressions', id: 'primaryChords', nameKey: 'module.progressions.level.primaryChords.name', hintKey: 'module.progressions.level.primaryChords.hint', mode: 'major', length: 3, startTonic: true, pool: ['I', 'IV', 'V'] },
      { kind: 'progressions', id: 'popVi', nameKey: 'module.progressions.level.popVi.name', hintKey: 'module.progressions.level.popVi.hint', mode: 'major', length: 4, startTonic: true, pool: ['I', 'IV', 'V', 'vi'] },
      { kind: 'progressions', id: 'addIi', nameKey: 'module.progressions.level.addIi.name', hintKey: 'module.progressions.level.addIi.hint', mode: 'major', length: 4, startTonic: true, pool: ['I', 'ii', 'IV', 'V', 'vi'] },
      { kind: 'progressions', id: 'anyStart', nameKey: 'module.progressions.level.anyStart.name', hintKey: 'module.progressions.level.anyStart.hint', mode: 'major', length: 4, startTonic: false, pool: ['I', 'ii', 'iii', 'IV', 'V', 'vi'] },
      { kind: 'progressions', id: 'minorKey', nameKey: 'module.progressions.level.minorKey.name', hintKey: 'module.progressions.level.minorKey.hint', mode: 'minor', length: 4, startTonic: true, pool: ['i', 'iv', 'V', 'VI', 'VII'] },
      { kind: 'progressions', id: 'longerLines', nameKey: 'module.progressions.level.longerLines.name', hintKey: 'module.progressions.level.longerLines.hint', mode: 'major', length: 5, startTonic: false, pool: ['I', 'ii', 'iii', 'IV', 'V', 'vi'] },
    ],
  },
  {
    id: 'melodies',
    icon: '♪',
    color: 'fuchsia',
    kind: 'melody',
    titleKey: 'module.melodies.title',
    promptKey: 'module.melodies.prompt',
    howToKey: 'module.melodies.howTo',
    blurbKey: 'module.melodies.blurb',
    tipKey: 'module.melodies.tip',
    window: 10,
    need: 7,
    levels: [
      { kind: 'melodies', id: 'threeNotes', nameKey: 'module.melodies.level.threeNotes.name', hintKey: 'module.melodies.level.threeNotes.hint', length: 3, degrees: ['do', 're', 'mi'], firstGiven: true },
      { kind: 'melodies', id: 'fiveNoteRange', nameKey: 'module.melodies.level.fiveNoteRange.name', hintKey: 'module.melodies.level.fiveNoteRange.hint', length: 4, degrees: ['do', 're', 'mi', 'fa', 'sol'], firstGiven: true },
      { kind: 'melodies', id: 'fullScale', nameKey: 'module.melodies.level.fullScale.name', hintKey: 'module.melodies.level.fullScale.hint', length: 4, degrees: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], firstGiven: true, upperDo: true },
      { kind: 'melodies', id: 'leaps', nameKey: 'module.melodies.level.leaps.name', hintKey: 'module.melodies.level.leaps.hint', length: 5, degrees: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], firstGiven: true, leapy: true, upperDo: true },
      { kind: 'melodies', id: 'longerLines', nameKey: 'module.melodies.level.longerLines.name', hintKey: 'module.melodies.level.longerLines.hint', length: 6, degrees: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], firstGiven: false, upperDo: true },
      { kind: 'melodies', id: 'chromaticTouches', nameKey: 'module.melodies.level.chromaticTouches.name', hintKey: 'module.melodies.level.chromaticTouches.hint', length: 7, degrees: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], firstGiven: false, chromatic: 0.18, upperDo: true },
    ],
  },
  {
    id: 'blindplay',
    icon: '🎹',
    color: 'teal',
    kind: 'blindplay',
    titleKey: 'module.blindplay.title',
    promptKey: 'module.blindplay.prompt',
    howToKey: 'module.blindplay.howTo',
    blurbKey: 'module.blindplay.blurb',
    tipKey: 'module.blindplay.tip',
    window: 10,
    need: 7,
    levels: [
      { kind: 'blindplay', id: 'pop640Tianmimi', sectionKey: 'module.blindplay.section.pop909Starter', nameKey: 'module.blindplay.level.pop640Tianmimi.name', hintKey: 'module.blindplay.level.pop640Tianmimi.hint', pieceId: 'pop909-640', pop909Id: '640', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop905Xiaocheng', nameKey: 'module.blindplay.level.pop905Xiaocheng.name', hintKey: 'module.blindplay.level.pop905Xiaocheng.hint', pieceId: 'pop909-905', pop909Id: '905', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop526Yueliang', nameKey: 'module.blindplay.level.pop526Yueliang.name', hintKey: 'module.blindplay.level.pop526Yueliang.hint', pieceId: 'pop909-526', pop909Id: '526', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop428Wozhizaihu', nameKey: 'module.blindplay.level.pop428Wozhizaihu.name', hintKey: 'module.blindplay.level.pop428Wozhizaihu.hint', pieceId: 'pop909-428', pop909Id: '428', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop893Danyuan', nameKey: 'module.blindplay.level.pop893Danyuan.name', hintKey: 'module.blindplay.level.pop893Danyuan.hint', pieceId: 'pop909-893', pop909Id: '893', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop702Jiandanai', sectionKey: 'module.blindplay.section.pop909Jay', nameKey: 'module.blindplay.level.pop702Jiandanai.name', hintKey: 'module.blindplay.level.pop702Jiandanai.hint', pieceId: 'pop909-702', pop909Id: '702', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop516Qingtian', nameKey: 'module.blindplay.level.pop516Qingtian.name', hintKey: 'module.blindplay.level.pop516Qingtian.hint', pieceId: 'pop909-516', pop909Id: '516', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop074Dongfengpo', nameKey: 'module.blindplay.level.pop074Dongfengpo.name', hintKey: 'module.blindplay.level.pop074Dongfengpo.hint', pieceId: 'pop909-074', pop909Id: '074', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop236Faruxue', nameKey: 'module.blindplay.level.pop236Faruxue.name', hintKey: 'module.blindplay.level.pop236Faruxue.hint', pieceId: 'pop909-236', pop909Id: '236', hands: 'both', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop757Juhuatai', nameKey: 'module.blindplay.level.pop757Juhuatai.name', hintKey: 'module.blindplay.level.pop757Juhuatai.hint', pieceId: 'pop909-757', pop909Id: '757', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop761Pugongying', nameKey: 'module.blindplay.level.pop761Pugongying.name', hintKey: 'module.blindplay.level.pop761Pugongying.hint', pieceId: 'pop909-761', pop909Id: '761', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop063Mimi', nameKey: 'module.blindplay.level.pop063Mimi.name', hintKey: 'module.blindplay.level.pop063Mimi.hint', pieceId: 'pop909-063', pop909Id: '063', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop292Yequ', nameKey: 'module.blindplay.level.pop292Yequ.name', hintKey: 'module.blindplay.level.pop292Yequ.hint', pieceId: 'pop909-292', pop909Id: '292', hands: 'both', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop714Hongdou', sectionKey: 'module.blindplay.section.pop909Mandopop', nameKey: 'module.blindplay.level.pop714Hongdou.name', hintKey: 'module.blindplay.level.pop714Hongdou.hint', pieceId: 'pop909-714', pop909Id: '714', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop220Shinian', nameKey: 'module.blindplay.level.pop220Shinian.name', hintKey: 'module.blindplay.level.pop220Shinian.hint', pieceId: 'pop909-220', pop909Id: '220', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop609Aiqing', nameKey: 'module.blindplay.level.pop609Aiqing.name', hintKey: 'module.blindplay.level.pop609Aiqing.hint', pieceId: 'pop909-609', pop909Id: '609', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop210Yongqi', nameKey: 'module.blindplay.level.pop210Yongqi.name', hintKey: 'module.blindplay.level.pop210Yongqi.hint', pieceId: 'pop909-210', pop909Id: '210', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop019Yiqiannian', nameKey: 'module.blindplay.level.pop019Yiqiannian.name', hintKey: 'module.blindplay.level.pop019Yiqiannian.hint', pieceId: 'pop909-019', pop909Id: '019', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop149Xiulian', nameKey: 'module.blindplay.level.pop149Xiulian.name', hintKey: 'module.blindplay.level.pop149Xiulian.hint', pieceId: 'pop909-149', pop909Id: '149', hands: 'both', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop684Turan', nameKey: 'module.blindplay.level.pop684Turan.name', hintKey: 'module.blindplay.level.pop684Turan.hint', pieceId: 'pop909-684', pop909Id: '684', hands: 'rh', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'pop412Chengdu', nameKey: 'module.blindplay.level.pop412Chengdu.name', hintKey: 'module.blindplay.level.pop412Chengdu.hint', pieceId: 'pop909-412', pop909Id: '412', hands: 'both', defaultHands: 'rh', defaultTextureMode: 'melody', defaultScope: 'phrase', barsPerPhrase: 2 },
      { kind: 'blindplay', id: 'odeRHC', sectionKey: 'module.blindplay.section.classics', nameKey: 'module.blindplay.level.odeRHC.name', hintKey: 'module.blindplay.level.odeRHC.hint', pieceId: 'ode-rh-c', hands: 'rh', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'odeBothC', nameKey: 'module.blindplay.level.odeBothC.name', hintKey: 'module.blindplay.level.odeBothC.hint', pieceId: 'ode-both-c', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'minuetGBoth', nameKey: 'module.blindplay.level.minuetGBoth.name', hintKey: 'module.blindplay.level.minuetGBoth.hint', pieceId: 'minuet-g-both', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'canonCRH', nameKey: 'module.blindplay.level.canonCRH.name', hintKey: 'module.blindplay.level.canonCRH.hint', pieceId: 'canon-c-rh', hands: 'rh', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'canonCBoth', nameKey: 'module.blindplay.level.canonCBoth.name', hintKey: 'module.blindplay.level.canonCBoth.hint', pieceId: 'canon-c-both', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'eliseRHAm', nameKey: 'module.blindplay.level.eliseRHAm.name', hintKey: 'module.blindplay.level.eliseRHAm.hint', pieceId: 'elise-rh-am', hands: 'rh', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'eliseBothAm', nameKey: 'module.blindplay.level.eliseBothAm.name', hintKey: 'module.blindplay.level.eliseBothAm.hint', pieceId: 'elise-both-am', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'molihuaBothC', nameKey: 'module.blindplay.level.molihuaBothC.name', hintKey: 'module.blindplay.level.molihuaBothC.hint', pieceId: 'molihua-both-c', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
      { kind: 'blindplay', id: 'greensleevesBothAm', nameKey: 'module.blindplay.level.greensleevesBothAm.name', hintKey: 'module.blindplay.level.greensleevesBothAm.hint', pieceId: 'greensleeves-both-am', hands: 'both', defaultHands: 'rh', defaultScope: 'phrase' },
    ],
  },
  {
    id: 'chordtransitions',
    icon: '❖',
    color: 'violet',
    kind: 'chordtransition',
    titleKey: 'module.chordtransitions.title',
    promptKey: 'module.chordtransitions.prompt',
    howToKey: 'module.chordtransitions.howTo',
    blurbKey: 'module.chordtransitions.blurb',
    tipKey: 'module.chordtransitions.tip',
    window: 6,
    need: 5,
    levels: [
      {
        kind: 'chordtransition',
        id: 'triadsRoot',
        sectionKey: 'module.chordtransitions.section.basics',
        sectionTipKey: 'module.chordtransitions.section.basics.tip',
        nameKey: 'module.chordtransitions.level.triadsRoot.name',
        hintKey: 'module.chordtransitions.level.triadsRoot.hint',
        presetId: 'triads-root',
        defaultHandsMode: 'rh-triad',
        defaultVoicingStyle: 'root-only',
      },
      {
        kind: 'chordtransition',
        id: 'inversionsCycle',
        nameKey: 'module.chordtransitions.level.inversionsCycle.name',
        hintKey: 'module.chordtransitions.level.inversionsCycle.hint',
        presetId: 'inversions-cycle',
        defaultHandsMode: 'rh-triad',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'tonicSubdominant',
        sectionKey: 'module.chordtransitions.section.voiceLeading',
        sectionTipKey: 'module.chordtransitions.section.voiceLeading.tip',
        nameKey: 'module.chordtransitions.level.tonicSubdominant.name',
        hintKey: 'module.chordtransitions.level.tonicSubdominant.hint',
        presetId: 'tonic-subdominant',
        defaultHandsMode: 'rh-triad',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'tonicDominant',
        nameKey: 'module.chordtransitions.level.tonicDominant.name',
        hintKey: 'module.chordtransitions.level.tonicDominant.hint',
        presetId: 'tonic-dominant',
        defaultHandsMode: 'rh-triad',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'neighborSwitches',
        nameKey: 'module.chordtransitions.level.neighborSwitches.name',
        hintKey: 'module.chordtransitions.level.neighborSwitches.hint',
        presetId: 'neighbor-switches',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'pop1564',
        sectionKey: 'module.chordtransitions.section.popLoops',
        sectionTipKey: 'module.chordtransitions.section.popLoops.tip',
        nameKey: 'module.chordtransitions.level.pop1564.name',
        hintKey: 'module.chordtransitions.level.pop1564.hint',
        presetId: 'pop-1564',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'canonLoop',
        nameKey: 'module.chordtransitions.level.canonLoop.name',
        hintKey: 'module.chordtransitions.level.canonLoop.hint',
        presetId: 'canon-loop',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'mandopop4536',
        nameKey: 'module.chordtransitions.level.mandopop4536.name',
        hintKey: 'module.chordtransitions.level.mandopop4536.hint',
        presetId: 'mandopop-4536251',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
      },
      {
        kind: 'chordtransition',
        id: 'blackKeyTonalities',
        nameKey: 'module.chordtransitions.level.blackKeyTonalities.name',
        hintKey: 'module.chordtransitions.level.blackKeyTonalities.hint',
        presetId: 'black-key-tonalities',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
        defaultKeyRoot: 67,
      },
      {
        kind: 'chordtransition',
        id: 'seventhsAndSus',
        nameKey: 'module.chordtransitions.level.seventhsAndSus.name',
        hintKey: 'module.chordtransitions.level.seventhsAndSus.hint',
        presetId: 'sevenths-and-sus',
        defaultHandsMode: 'both-pop',
        defaultVoicingStyle: 'smooth',
      },
    ],
  },
  {
    id: 'rhythm',
    icon: '🥁',
    color: 'amber',
    kind: 'rhythm',
    titleKey: 'module.rhythm.title',
    promptKey: 'module.rhythm.prompt',
    howToKey: 'module.rhythm.howTo',
    blurbKey: 'module.rhythm.blurb',
    tipKey: 'module.rhythm.tip',
    window: 8,
    need: 6,
    levels: [
      { kind: 'rhythm', id: 'quarters', tier: 'quarters', nameKey: 'module.rhythm.level.quarters.name', hintKey: 'module.rhythm.level.quarters.hint' },
      { kind: 'rhythm', id: 'eighths', tier: 'eighths', nameKey: 'module.rhythm.level.eighths.name', hintKey: 'module.rhythm.level.eighths.hint' },
      { kind: 'rhythm', id: 'waltz', tier: 'waltz', nameKey: 'module.rhythm.level.waltz.name', hintKey: 'module.rhythm.level.waltz.hint' },
      { kind: 'rhythm', id: 'syncopated', tier: 'syncopated', nameKey: 'module.rhythm.level.syncopated.name', hintKey: 'module.rhythm.level.syncopated.hint' },
      { kind: 'rhythm', id: 'sixteenths', tier: 'sixteenths', nameKey: 'module.rhythm.level.sixteenths.name', hintKey: 'module.rhythm.level.sixteenths.hint' },
      { kind: 'rhythm', id: 'compound', tier: 'compound', nameKey: 'module.rhythm.level.compound.name', hintKey: 'module.rhythm.level.compound.hint' },
    ],
  },
  {
    id: 'harmonize',
    icon: '🎹',
    color: 'emerald',
    kind: 'harmonize',
    titleKey: 'module.harmonize.title',
    promptKey: 'module.harmonize.prompt',
    howToKey: 'module.harmonize.howTo',
    blurbKey: 'module.harmonize.blurb',
    tipKey: 'module.harmonize.tip',
    window: 8,
    need: 6,
    levels: [
      { kind: 'harmonize', id: 'twoChord', tier: 'two-chord', nameKey: 'module.harmonize.level.twoChord.name', hintKey: 'module.harmonize.level.twoChord.hint' },
      { kind: 'harmonize', id: 'threeChord', tier: 'three-chord', nameKey: 'module.harmonize.level.threeChord.name', hintKey: 'module.harmonize.level.threeChord.hint' },
      { kind: 'harmonize', id: 'popFour', tier: 'pop-four', nameKey: 'module.harmonize.level.popFour.name', hintKey: 'module.harmonize.level.popFour.hint' },
      { kind: 'harmonize', id: 'fullDiatonic', tier: 'full-diatonic', nameKey: 'module.harmonize.level.fullDiatonic.name', hintKey: 'module.harmonize.level.fullDiatonic.hint' },
      { kind: 'harmonize', id: 'minorBasic', tier: 'minor-basic', nameKey: 'module.harmonize.level.minorBasic.name', hintKey: 'module.harmonize.level.minorBasic.hint' },
    ],
  },
];

/** 一关的完成口径：关卡自己有就用关卡的，否则用模块的。 */
export function levelRule(mod: ModuleDef, idx: number): { window: number; need: number } {
  const level = mod.levels[idx];
  return { window: level?.window ?? mod.window, need: level?.need ?? mod.need };
}

export const moduleById = (id: string): ModuleDef | undefined => MODULES.find((m) => m.id === id);

/**
 * 入门路径：预解锁若干关卡，让有基础的人不必从头刷「比高低」。
 *
 * pitch 现在不只是「比高低」了，所以两条进阶路径都不再整块跳过它：
 * `basics` 只解锁前 4 关（比高低），`experienced` 才一路开到排序关卡。
 */
export const ONBOARDING_PATHS = {
  fresh: { labelKey: 'onboarding.path.fresh.label', descKey: 'onboarding.path.fresh.desc', unlocks: {} },
  basics: {
    labelKey: 'onboarding.path.basics.label',
    descKey: 'onboarding.path.basics.desc',
    unlocks: { pitch: 4, intervals: 4, chords: 3, scales: 1, degrees: 1, progressions: 1, melodies: 1, blindplay: 2, chordtransitions: 3 },
  },
  experienced: {
    labelKey: 'onboarding.path.experienced.label',
    descKey: 'onboarding.path.experienced.desc',
    unlocks: { pitch: 8, intervals: 9, chords: 7, scales: 4, degrees: 3, progressions: 3, melodies: 3, blindplay: 5, chordtransitions: 6 },
  },
} as const;

export type OnboardingPathId = keyof typeof ONBOARDING_PATHS;
