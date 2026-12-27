/**
 * 题型协议：一道题在界面上长什么样、怎么判、怎么放音。
 *
 * 三种题型沿袭 earpath-app（choice / sequence / melody），`rank` 是 yuegan 的排序题。
 * 生成器负责把一切算好并闭包住（题目自带音频、正确答案、判分函数），
 * 界面只按协议渲染、把用户操作交回去——界面里不出现任何音乐判断。
 */

import type {
  BlindHandFocus,
  BlindPhrasePlan,
  BlindStep,
  BlindStreamState,
  BlindStreamSummary,
  ChordPracticeHandsMode,
  ChordTransitionDrillPlan,
  ChordTransitionPresetId,
  ChordVoicingStyle,
  DrillSpec,
  Exercise,
  HarmonizeExercise,
  HarmonizeGradeSummary,
  Judgment,
  PlaybackTiming,
  RankSequence,
  RepertoireBarsPerPhrase,
  RepertoireDemoFrame,
  RepertoireMusicalSection,
  RepertoireTextureMode,
  RhythmPattern,
  RhythmSummary,
  Semitones,
} from '@yuegan/core';
import type { TFunc } from '../i18n/types';
import type { PlaybackEvent } from './playback';

/** 一个技能项的一次对错，交给存档层累计（薄弱项据此加权）。 */
export interface ItemResult {
  key: string;
  correct: boolean;
}

/** 「把 A 听成了 B」，用于统计页的「最容易混淆」。 */
export interface Confusion {
  correctId: string;
  answeredId: string;
}

export interface QuestionResult {
  correct: boolean;
  itemResults: ItemResult[];
  confusion: Confusion | null;
}

export interface ChoiceOption {
  id: string;
  label: string;
  sub?: string;
}

export interface QuestionCommon {
  readonly moduleId: string;
  readonly levelIdx: number;
  readonly prompt: string;
  /** 做法说明，显示在题面下方。 */
  readonly howTo: string;
  /** 播放这道题（重听也走它）。 */
  play(): Promise<void>;
}

export interface ChoiceMidiInput {
  readonly kind: 'interval' | 'chord' | 'scale' | 'degree';
  readonly rootMidi: number;
  readonly dir?: 'a' | 'd' | 'h';
  readonly allowedIds: readonly string[];
}

export interface ChoiceQuestion extends QuestionCommon {
  readonly kind: 'choice';
  readonly options: readonly ChoiceOption[];
  readonly answerId: string;
  /** 参考曲目提示，答错时显示。 */
  readonly mnemonic: string | null;
  /** 从同一个根音重放某个选项，便于对比（没有就返回 null）。 */
  readonly playOption: ((id: string) => Promise<void>) | null;
  /** 可选电钢琴 MIDI 弹奏作答元数据（音程/和弦/音阶/音级）。 */
  readonly midiInput?: ChoiceMidiInput;
  grade(answeredId: string): QuestionResult;
}

export interface SequenceQuestion extends QuestionCommon {
  readonly kind: 'sequence';
  readonly options: readonly ChoiceOption[];
  /** 正确级数序列。 */
  readonly answerSeq: readonly string[];
  /** 哪些槽位是给定的提示（用户仍要自己按一遍）。 */
  readonly given: readonly boolean[];
  playProgressionOnly(): Promise<void>;
  grade(userSeq: readonly (string | null)[]): QuestionResult;
}

export interface MelodyQuestion extends QuestionCommon {
  readonly kind: 'melody';
  readonly targetMidis: readonly number[];
  /** 是否把第一个音作为提示显示。 */
  readonly firstGiven: boolean;
  readonly tonicMidi: number;
  /** 键盘范围，保证所有可能的答案都画得下。 */
  readonly keyRange: readonly [number, number];
  playMelodyOnly(): Promise<void>;
  grade(userMidis: readonly number[]): QuestionResult;
}

/**
 * 排序题：听一串音，把每个音放到正确的相对高低位置。
 *
 * 规则一行都不在这里：题目由 core 的出题器生成，正确答案由 `correctRanks` 唯一确定，
 * 判分由 core 的判分器给出。这一层只负责翻译成界面要的形状。
 */
export interface RankQuestion extends QuestionCommon {
  readonly kind: 'rank';
  readonly exercise: Exercise;
  readonly spec: DrillSpec;
  readonly noteCount: number;
  /** 本题允许主动重听几次（首次播放不算）。 */
  readonly replayLimit: number;
  /** 仅反馈阶段使用：每个音的真实音名。 */
  readonly noteNames: readonly string[];
  /** 仅反馈阶段使用：整题跨度（半音）。 */
  readonly spanSemitones: number;
  /** 相邻两个目标音的起音间隔（毫秒）：界面据此在播放时轮流点亮「第几个音」，只提示序号、不泄露音高。 */
  readonly noteStepMs: number;
  /** 干扰关的一句提示（「现在是低音干扰，只排上方的高声部」）；纯排序关为 null。 */
  readonly cue: string | null;
  grade(ranks: RankSequence): { result: QuestionResult; judgment: Judgment };
}

export interface BlindStepTiming {
  readonly startMs: number;
  readonly durMs: number;
  /** 双手模式下左手独立持续时长（毫秒，受左手自身下一击起音间隔约束）。 */
  readonly lhDurMs?: number;
  /** 双手模式下右手独立持续时长（毫秒，受右手自身下一击起音间隔约束）。 */
  readonly rhDurMs?: number;
}

export type BlindPracticeScope = 'phrase' | 'follow' | 'full';

// TODO-MERGE: import HandSize, CoreFingeringEngineId, FingeringEngineId directly from '@yuegan/core'
export type HandSize = 'small' | 'medium' | 'large';
export type CoreFingeringEngineId = 'classic-v2' | 'ergonomic-v3';
export type FingeringEngineId = CoreFingeringEngineId | 'ackit-beam' | 'lumikey-ai';

export interface BlindPhraseRange {
  readonly start: number;
  readonly end: number;
}

export interface BlindSongSegmentView {
  readonly phraseIndex: number;
  readonly phraseId: string;
  readonly cue: string;
  readonly startStep: number;
  readonly endStep: number;
  readonly startBar?: number;
  readonly endBar?: number;
  readonly musicalSection?: RepertoireMusicalSection;
  readonly noteCount?: number;
  readonly difficulty?: 1 | 2 | 3;
  readonly isChorusHighlight?: boolean;
  readonly shortChords?: string;
}

export interface BlindPlayWindow {
  readonly fromStep: number;
  readonly toStepExclusive: number;
  readonly phraseStartOffsetMs: number;
  readonly baseStartMs: number;
  readonly startedAtPerfMs: number;
}

export interface BlindPlayQuestion extends QuestionCommon {
  readonly kind: 'blindplay';
  readonly levelId: string;
  readonly pieceId: string;
  readonly scope: BlindPracticeScope;
  readonly songTitle: string;
  readonly phraseCue: string;
  readonly phraseIndex: number;
  readonly totalPhrases: number;
  readonly segments: readonly BlindSongSegmentView[];
  readonly phraseStartOffsetMs: number;
  readonly stepTimingsMs: readonly BlindStepTiming[];
  readonly plan: BlindPhrasePlan;
  readonly hands: 'rh' | 'lh' | 'both';
  /** 原编配的真实声部模式（支持在 both 曲目下切换 rh/lh 单手伴奏练习）。 */
  readonly pieceHands: 'rh' | 'lh' | 'both';
  readonly handFocus: BlindHandFocus;
  readonly tempoScale: number;
  readonly autoRamp: boolean;
  /** 相对原编配的移调半音数（-5..+6）及移调后实际生效主音 MIDI。 */
  readonly transposeSemitones: number;
  readonly effectiveKeyRoot: number;
  /** 原曲未移调主音 MIDI（默认等于 `effectiveKeyRoot - transposeSemitones`）。 */
  readonly rawKeyRoot?: number;
  /** 原曲调号标记（如 `'C:maj'` / `'A:min'`），供小调关系首调级数对齐。 */
  readonly keySignature?: string;
  /** 开源曲库每一步对应的原谱和弦标注（如 `'C:maj'`、`'A:min'`、`'D:maj/3'`），供实时和弦级数教练解析。 */
  readonly stepChords?: readonly (string | null)[];
  readonly phraseRange: BlindPhraseRange | null;
  readonly isSubsetDrill: boolean;
  /** 构建题目时读取的持久化指法引擎与手型偏好。 */
  readonly initialFingeringEngine?: FingeringEngineId;
  readonly initialHandSize?: HandSize;
  /** 针对当前精确乐句、移调、声部与织体，同步重算 core 内置指法变体（V2 / V3）。 */
  computeCoreFingeringVariant(
    engine: CoreFingeringEngineId,
    handSize: HandSize,
  ): readonly BlindStep[];
  /** 开源曲库（POP909）当前动态小节切分粒度（1 / 2 / 4 / 8 小节）；传统固定分句曲目为 undefined。 */
  readonly barsPerPhrase?: RepertoireBarsPerPhrase;
  /** 开源曲库（POP909）织体密度模式：主旋律 ('melody') / 双手和弦 ('chords') / 原谱全音 ('full')。 */
  readonly textureMode?: RepertoireTextureMode;
  /** 开源曲库（POP909）曲目编号（如 '516'），非曲库曲目为 undefined。 */
  readonly pop909Id?: string;
  /** 八分音符拍长（秒），已按 `tempoScale` 缩放，供柔和木鱼节拍器按四分拍 `beatSec * 2` 打拍。 */
  readonly beatSec: number;
  /** 标准化每小节拍数（如 4/4 为 4、华尔兹 3/4 为 3），供节奏轨小节线与重拍节拍器锁相。 */
  readonly beatsPerBar?: number;
  /** 第一个强拍（beat 1）相对乐句起点的偏移毫秒数（>0 表示存在弱起音或前奏引子）。 */
  readonly firstDownbeatOffsetMs?: number;
  getPlayWindow(): BlindPlayWindow | null;
  /** 当前示范播放片段的 10 指全复音高帧率时间轴（供 <canvas> 60fps 直接渲染原谱多指和弦与琶音）。 */
  getDemoFrames?(): readonly RepertoireDemoFrame[];
  /** 基于硬件音频时钟读取当前示范帧毫秒位置（零 React 状态重渲染）。 */
  getDemoElapsedMs?(): number | null;
  playAtStep(stepIndex: number): Promise<void>;
  /** 零前奏等待，立即直接从当前乐句开头示范播放一遍（用于高频重听当前句）。 */
  playCurrentSegmentOnly(stepIndex: number): Promise<void>;
  playFullDemo(fromStep?: number): Promise<void>;
  playPhraseOnly(): Promise<void>;
  /** 仅弹响起始手位基准音，帮助用户盲摸定位手掌位置。 */
  playAnchorOnly(): Promise<void>;
  /** 卡位卡壳时的纯听觉救济：只响当前步目标音，不泄音名。 */
  playStepAudio(stepIndex: number): Promise<void>;
  /** 分手模式下由系统柔和叠加对侧伴奏音，不打断主旋律发声。 */
  playStepAccompany(stepIndex: number): void;
  grade(stream: BlindStreamState, elapsedMs?: number): { result: QuestionResult; summary: BlindStreamSummary };
}

/** 连续测试里的一组：一道排序题，自带整段播放（目标音 + 伴奏）与只放目标音的校对重放。 */
export interface TestGroup {
  readonly exercise: Exercise;
  readonly noteNames: readonly string[];
  readonly play: () => Promise<void>;
  readonly playTargetsOnly: () => Promise<void>;
  /** 这一组的干扰描述（揭晓时显示）。 */
  readonly cue: string | null;
}

/**
 * 连续测试：一轮若干组，每组排一次序，中途不给对错，全部交完才揭晓。
 * 每组的出题、判分仍是 core 的那一份；这里只负责把一轮的结果汇总成一道「题」。
 */
export interface TestQuestion extends QuestionCommon {
  readonly kind: 'test';
  readonly noteCount: number;
  readonly groups: readonly TestGroup[];
  /** 每组最多听几遍（含第一遍）。 */
  readonly playLimit: number;
  readonly passNeed: number;
  readonly noteStepMs: number;
  gradeRound(answers: readonly RankSequence[]): {
    result: QuestionResult;
    judgments: Judgment[];
    correctGroups: number;
  };
}

/** 模唱：示范 → 留白自唱 → 重听校对。支持可选纯本地实时音准仪辅助，仍保留自评口径。 */
export interface SingQuestion extends QuestionCommon {
  readonly kind: 'sing';
  /** 这一遍的起始音名（反馈阶段才显示）。 */
  readonly rootName: string;
  readonly noteNames: readonly string[];
  /** 供纯本地实时音准仪比对用的目标 MIDI 集合（不向界面泄音名）。 */
  readonly targetMidis: readonly number[];
  /** 这一遍练的材料名（「大六度」「大调音阶」…）；记忆类为 null。 */
  readonly materialLabel: string | null;
  /** 起始音是十二个调里的第几个（用于「本轮第 n/12 个起始音」）。 */
  readonly keyIndex: number;
  grade(gotIt: boolean): QuestionResult;
}

/** 节奏与拍感：听 1 小节预备拍 + 示范节奏型，随后用电钢琴/空格/打击垫敲回。 */
export interface RhythmQuestion extends QuestionCommon {
  readonly kind: 'rhythm';
  readonly pattern: RhythmPattern;
  grade(tapOffsetsMs: readonly number[]): { result: QuestionResult; summary: RhythmSummary };
}

/** 听旋律配伴奏：听每小节右手旋律，用电钢琴或级数面板为每小节配上合适的左手和声。 */
export interface HarmonizeQuestion extends QuestionCommon {
  readonly kind: 'harmonize';
  readonly exercise: HarmonizeExercise;
  readonly options: readonly ChoiceOption[];
  playBar(barIdx: number, chosenNumeral?: string | null): Promise<void>;
  playWithHarmony(chosenNumerals: readonly (string | null)[]): Promise<void>;
  grade(chosenNumerals: readonly (string | null)[]): {
    result: QuestionResult;
    summary: HarmonizeGradeSummary;
  };
}

/** 和弦与转换专项训练：认识和弦构成音、掌握原位与转位标准指法（1-3-5 / 1-2-5 / 5-2-1）与保留共同音平滑连接。 */
export interface ChordTransitionQuestion extends QuestionCommon {
  readonly kind: 'chordtransition';
  readonly levelId: string;
  readonly presetId?: ChordTransitionPresetId;
  readonly plan: ChordTransitionDrillPlan;
  readonly hands: 'rh' | 'lh' | 'both';
  readonly handsMode: ChordPracticeHandsMode;
  readonly voicingStyle: ChordVoicingStyle;
  readonly keyRoot: number;
  readonly stepTimingsMs: readonly BlindStepTiming[];
  readonly phraseStartOffsetMs: number;
  readonly backBridge?: {
    readonly songTitle: string;
    readonly backHash: string;
  };
  getPlayWindow(): BlindPlayWindow | null;
  getDemoFrames(): readonly RepertoireDemoFrame[];
  getDemoElapsedMs(): number | null;
  playCurrentChord(chordIndex: number): Promise<void>;
  playFullProgression(fromStep?: number): Promise<void>;
  playAnchorOnly(): Promise<void>;
  playStepAudio(stepIndex: number): Promise<void>;
  grade(
    stream: BlindStreamState,
    elapsedMs?: number,
  ): { result: QuestionResult; summary: BlindStreamSummary };
}

export type Question =
  | ChoiceQuestion
  | SequenceQuestion
  | MelodyQuestion
  | RankQuestion
  | BlindPlayQuestion
  | ChordTransitionQuestion
  | TestQuestion
  | SingQuestion
  | RhythmQuestion
  | HarmonizeQuestion;

/** 出题上下文：语言、权重、播放、以及几个影响出题的设置项。 */
export interface GenerateContext {
  readonly t: TFunc;
  /** 技能项出题权重（薄弱项更常出现）。 */
  weight(key: string): number;
  /**
   * 播放一串事件（由基础设施的采样引擎实现）。
   * earpath 侧的题型需要和弦、终止式这类带精确时间轴的材料，所以直接给事件。
   */
  play(events: readonly PlaybackEvent[]): Promise<void>;
  /**
   * 走 core 的 `AudioPlayer` 端口播放一串音高（排序题专用）。
   * 时序由 core 的领域配置给出，播放器不写死节奏——这是 ADR 0001 那条端口边界在 web 上的落点。
   */
  playPitches(pitches: readonly Semitones[], timing?: PlaybackTiming): Promise<void>;
  readonly settings: {
    readonly chordStyle: 'block' | 'block+arp' | 'arp';
    readonly degreeLabels: 'solfege' | 'number';
    readonly melodyTempo: number;
  };
}
