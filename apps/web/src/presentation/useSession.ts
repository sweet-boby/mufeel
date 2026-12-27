/**
 * 练习会话状态机：一道题的完整生命周期（出题 → 播放 → 作答 → 判分 → 下一题）。
 *
 * 从 earpath-app 的 js/session.js 移植而来，形状从「命令式改 DOM」换成「reducer + 派生渲染」，
 * 但节奏与规则一字未改：首次要点一下才开始播、答完给反馈与对比重放、
 * 关卡达到目标就弹庆祝、Daily 模式固定题数后给小结。
 *
 * 排序题的作答规则仍然全部来自 core：`assignRank` 处理「档位被占」的互换语义（也是「已经选过还能再点」
 * 的实现——填满之后改答案就是一次互换）、`isDraftSubmittable` 决定能不能提交、`judge` 出判分明细——
 * 这里只存草稿。
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  advanceBlindStream,
  assignRank,
  buildRepertoirePracticeSession,
  correctRanks,
  createAnswerDraft,
  createBlindStreamState,
  effectiveBlindErrorMode,
  isDraftSubmittable,
  jumpBlindStreamToStep,
  releaseBlindStreamNote,
  undoBlindStream,
  type BlindErrorMode,
  type BlindGuidanceTier,
  type BlindHandFocus,
  type BlindStreamState,
  type BlindStreamSummary,
  type ChordPracticeHandsMode,
  type ChordVoicingStyle,
  type HandSize,
  type HarmonizeGradeSummary,
  type Judgment,
  type RankSequence,
  type RepertoireBarsPerPhrase,
  type RepertoireTextureMode,
  type RhythmSummary,
  chordIndexForDrillStep,
} from '@yuegan/core';
import { MODULES, levelRule, moduleById } from '../course/curriculum';
import {
  matchActiveBlindStage,
  stagesForBlindQuestion,
  type BlindStageParams,
  type StitchNextAction,
} from '../course/blind-progression';
import {
  clearBlindLevelScopes,
  clearChordDrillOverrides,
  generate,
  generateCustomMidiBlindPlay,
  generateOpenRepertoireBlindPlay,
  generateSongBridgeChordTransition,
  getSongChordDrillBridge,
  resetPickState,
  setChordDrillHandsMode,
  setChordDrillKeyRoot,
  setChordDrillVoicingStyle,
  type Question,
} from '../questions';
import {
  setBlindLevelBarsPerPhrase,
  setBlindLevelHandFocus,
  setBlindLevelRange,
  setBlindLevelScope,
  setBlindLevelSubset,
  setBlindLevelTempo,
  setBlindLevelTextureMode,
  setBlindLevelTranspose,
  setBlindPieceCursor,
} from '../questions/blindplay';
import { resetSingKeys } from '../questions/sing';
import type { BlindPlayQuestion, BlindPracticeScope, QuestionResult } from '../questions/types';
import { PianoEngineAudioPlayer } from '../infrastructure/audio/core-audio-player';
import { pianoEngine } from '../infrastructure/audio/piano-engine';
import { getCustomMidiPiece } from '../infrastructure/midi/custom-midi-store';
import { midiEngine } from '../infrastructure/midi/midi-engine';
import * as Progress from '../infrastructure/progress';
import {
  getLoadedPop909Song,
  loadPop909Song,
  normalizePop909Id,
} from '../infrastructure/repertoire/open-repertoire-store';
import { useT } from '../i18n';

export type SessionMode = 'level' | 'daily';

export interface SessionConfig {
  mode: SessionMode;
  moduleId?: string;
  levelIdx?: number;
  customMidiId?: string;
  pop909Id?: string;
  songChordBridge?: boolean;
  dailyTotal?: number;
}

interface SessionState {
  q: Question | null;
  questionSerial: number;
  answered: boolean;
  result: QuestionResult | null;
  judgment: Judgment | null;
  playing: boolean;
  fullDemoPlaying: boolean;
  /** 这一局答了几题、对了几题。 */
  answeredCount: number;
  correctCount: number;
  dailyDone: number;
  overlay: 'none' | 'level' | 'daily';
  /**
   * 这一答完成了本关，但庆祝浮层还没弹出来。
   *
   * 排序题走这条：它的反馈（真实顺序、逐音对照）是这道题最该看的东西，
   * 不该被浮层直接盖住；等用户点「看结果」再弹。
   */
  pendingCelebration: boolean;
  /** 排序题的作答草稿（core 的 AnswerDraft）。 */
  rankDraft: readonly (number | null)[];
  /** 连续测试交卷后的逐组判分（揭晓用）；其它题型为 null。 */
  testReveal: { judgments: readonly Judgment[]; correctGroups: number } | null;
  /** 模唱自评的结果：true 唱准了 / false 还差一点；还没评为 null。 */
  singRating: boolean | null;
  /** 主动重听用掉几次。 */
  replays: number;
  everPlayed: boolean;
  /** 用户点在哪个选项上（用于高亮与对比），以及序列/旋律的中间态。 */
  choicePick: string | null;
  seqPick: readonly (string | null)[];
  melodyPick: readonly number[];
  /** 盲听盲弹的流式游标状态机、结算与节拍计时。 */
  blindStream: BlindStreamState | null;
  blindSummary: BlindStreamSummary | null;
  blindFirstPressAt: number | null;
  blindLastPressAt: number | null;
  blindEventSeq: number;
  /** 节奏与拍感结算、听旋律配伴奏中间态与结算。 */
  rhythmSummary: RhythmSummary | null;
  harmonizePick: readonly (string | null)[];
  harmonizeSummary: HarmonizeGradeSummary | null;
}

type Action =
  | { type: 'question'; q: Question; blindErrorMode?: BlindErrorMode }
  | { type: 'playing'; value: boolean; fullDemo?: boolean }
  | { type: 'played' }
  | {
      type: 'answered';
      result: QuestionResult;
      judgment: Judgment | null;
      blindSummary?: BlindStreamSummary | null;
      rhythmSummary?: RhythmSummary | null;
      harmonizeSummary?: HarmonizeGradeSummary | null;
      justCompleted: boolean;
      testReveal?: { judgments: readonly Judgment[]; correctGroups: number };
      singRating?: boolean;
    }
  | { type: 'choice-pick'; id: string }
  | { type: 'seq-pick'; seq: readonly (string | null)[] }
  | { type: 'harmonize-pick'; barIdx: number; numeral: string }
  | { type: 'melody-pick'; notes: readonly number[] }
  | { type: 'rank-assign'; noteIndex: number; rank: number }
  | { type: 'blind-note'; midi: number; now: number; velocity?: number }
  | { type: 'blind-release'; midi: number; now: number; pedalHeld: boolean }
  | { type: 'blind-undo' }
  | { type: 'blind-jump'; cursor: number }
  | { type: 'blind-reset'; errorMode: BlindErrorMode }
  | { type: 'overlay'; value: SessionState['overlay'] }
  | { type: 'celebrate' }
  | { type: 'daily-done' };

const initialState: SessionState = {
  q: null,
  questionSerial: 0,
  answered: false,
  result: null,
  judgment: null,
  playing: false,
  fullDemoPlaying: false,
  answeredCount: 0,
  correctCount: 0,
  dailyDone: 0,
  overlay: 'none',
  pendingCelebration: false,
  rankDraft: [],
  testReveal: null,
  singRating: null,
  replays: 0,
  everPlayed: false,
  choicePick: null,
  seqPick: [],
  melodyPick: [],
  blindStream: null,
  blindSummary: null,
  blindFirstPressAt: null,
  blindLastPressAt: null,
  blindEventSeq: 0,
  rhythmSummary: null,
  harmonizePick: [],
  harmonizeSummary: null,
};

function reducer(state: SessionState, action: Action): SessionState {
  switch (action.type) {
    case 'question':
      return {
        ...initialState,
        // 局内累计的分数要跨题保留
        answeredCount: state.answeredCount,
        correctCount: state.correctCount,
        dailyDone: state.dailyDone,
        q: action.q,
        questionSerial: state.questionSerial + 1,
        rankDraft: action.q.kind === 'rank' ? createAnswerDraft(action.q.noteCount) : [],
        // 序列题一开始就要有「每槽都空着」的草稿，否则 fillSlot 找不到第一个空槽
        seqPick: action.q.kind === 'sequence' ? action.q.answerSeq.map(() => null) : [],
        harmonizePick: action.q.kind === 'harmonize' ? action.q.exercise.bars.map(() => null) : [],
        blindStream:
          action.q.kind === 'blindplay'
            ? (() => {
                let stream = createBlindStreamState(
                  action.q.plan.steps,
                  action.blindErrorMode ?? 'gate',
                );
                if (
                  (action.q.scope === 'follow' || action.q.scope === 'full') &&
                  action.q.phraseRange === null &&
                  !action.q.isSubsetDrill
                ) {
                  const savedIdx = Progress.getBlindPieceRecord(action.q.pieceId).lastPhraseIndex;
                  const seg = action.q.segments.find((s) => s.phraseIndex === savedIdx);
                  if (
                    seg !== undefined &&
                    seg.startStep > 0 &&
                    seg.startStep < action.q.plan.steps.length
                  ) {
                    stream = jumpBlindStreamToStep(stream, seg.startStep);
                  }
                }
                return stream;
              })()
            : action.q.kind === 'chordtransition'
              ? createBlindStreamState(action.q.plan.steps, 'gate')
              : null,
      };
    case 'playing':
      return {
        ...state,
        playing: action.value,
        fullDemoPlaying: action.value ? Boolean(action.fullDemo) : false,
      };
    case 'played':
      // 首次播放只负责「解锁作答」；之后每一次主动播放才算重听（排序题的 3 次上限按这个算）。
      return {
        ...state,
        everPlayed: true,
        replays: state.everPlayed ? state.replays + 1 : state.replays,
      };
    case 'choice-pick':
      return { ...state, choicePick: action.id };
    case 'seq-pick':
      return { ...state, seqPick: action.seq };
    case 'harmonize-pick':
      return {
        ...state,
        harmonizePick: state.harmonizePick.map((v, i) => (i === action.barIdx ? action.numeral : v)),
      };
    case 'melody-pick':
      return { ...state, melodyPick: action.notes };
    case 'rank-assign':
      // 在 reducer 里基于**最新**草稿计算：连点两个格子时，第二次不会再拿渲染期的旧草稿做基准。
      return { ...state, rankDraft: assignRank(state.rankDraft, action.noteIndex, action.rank) };
    case 'blind-note': {
      if (state.blindStream === null || state.answered) {
        return state;
      }
      const nextStream = advanceBlindStream(
        state.blindStream,
        action.midi,
        action.now,
        action.velocity,
      );
      return {
        ...state,
        blindStream: nextStream,
        blindFirstPressAt: state.blindFirstPressAt ?? action.now,
        blindLastPressAt: action.now,
        blindEventSeq: state.blindEventSeq + 1,
      };
    }
    case 'blind-release': {
      if (state.blindStream === null) {
        return state;
      }
      return {
        ...state,
        blindStream: releaseBlindStreamNote(
          state.blindStream,
          action.midi,
          action.now,
          action.pedalHeld,
        ),
      };
    }
    case 'blind-undo':
      if (state.blindStream === null || state.answered) {
        return state;
      }
      return {
        ...state,
        blindStream: undoBlindStream(state.blindStream),
        blindEventSeq: state.blindEventSeq + 1,
      };
    case 'blind-jump':
      if (state.blindStream === null || state.answered) {
        return state;
      }
      return {
        ...state,
        blindStream: jumpBlindStreamToStep(state.blindStream, action.cursor),
        blindEventSeq: state.blindEventSeq + 1,
      };
    case 'blind-reset':
      if (
        state.q === null ||
        (state.q.kind !== 'blindplay' && state.q.kind !== 'chordtransition') ||
        state.answered
      ) {
        return state;
      }
      return {
        ...state,
        blindStream: createBlindStreamState(
          state.q.plan.steps,
          state.q.kind === 'chordtransition' ? 'gate' : action.errorMode,
        ),
        blindFirstPressAt: null,
        blindLastPressAt: null,
        blindEventSeq: state.blindEventSeq + 1,
      };
    case 'answered': {
      // 排序题的反馈信息量最大（真实顺序 + 逐音你填/正确/真实音高），
      // 所以本关达成也不立刻盖浮层，改成等用户点「看结果」。
      const deferCelebration =
        action.justCompleted &&
        (state.q?.kind === 'rank' ||
          state.q?.kind === 'test' ||
          state.q?.kind === 'sing' ||
          state.q?.kind === 'blindplay' ||
          state.q?.kind === 'rhythm' ||
          state.q?.kind === 'harmonize');
      return {
        ...state,
        answered: true,
        result: action.result,
        judgment: action.judgment,
        blindSummary: action.blindSummary ?? null,
        rhythmSummary: action.rhythmSummary ?? null,
        harmonizeSummary: action.harmonizeSummary ?? null,
        testReveal: action.testReveal ?? null,
        singRating: action.singRating ?? null,
        answeredCount: state.answeredCount + 1,
        correctCount: state.correctCount + (action.result.correct ? 1 : 0),
        dailyDone: state.dailyDone + 1,
        pendingCelebration: deferCelebration,
        overlay: action.justCompleted && !deferCelebration ? 'level' : state.overlay,
      };
    }
    case 'celebrate':
      return { ...state, overlay: 'level', pendingCelebration: false };
    case 'daily-done':
      return { ...state, overlay: 'daily' };
    case 'overlay':
      return { ...state, overlay: action.value };
  }
}

export interface Session {
  state: SessionState;
  question: Question | null;
  /** 音频是否就绪；false 时界面显示「准备音色」。 */
  audioReady: boolean;
  loadProgress: number;
  /** 开源曲库原始 MIDI 是否仍在异步拉取解码中。 */
  repertoireLoading: boolean;
  repertoireError: string | null;
  retryRepertoire: () => void;
  /** 音频就绪后由界面调用，出第一题并自动播放。 */
  start: () => void;
  started: boolean;
  play: () => void;
  replayDisabled: boolean;
  replaysLeft: number | null;
  choose: (id: string) => void;
  fillSlot: (id: string) => void;
  undoSlot: () => void;
  playMelodyNote: (midi: number) => void;
  undoMelodyNote: () => void;
  assign: (noteIndex: number, rank: number) => void;
  submitTest: (answers: readonly RankSequence[]) => void;
  rateSing: (gotIt: boolean) => void;
  submitRank: () => void;
  submitRhythm: (tapOffsetsMs: readonly number[]) => void;
  pickHarmonizeBar: (barIdx: number, numeral: string) => void;
  submitHarmonize: () => void;
  canSubmitRank: boolean;
  pressBlindNote: (midi: number, velocity?: number) => void;
  releaseBlindNote: (midi: number, pedalHeld?: boolean) => void;
  undoBlindNote: () => void;
  resetBlindPhrase: () => void;
  resetBlindCurrentSegment: () => void;
  hearBlindCurrentNote: () => void;
  replayBlindCurrentPhrase: () => void;
  advanceBlindNextPhrase: () => void;
  goBlindPrevPhrase: () => void;
  setBlindGuidance: (tier: BlindGuidanceTier, l3Mode?: BlindErrorMode) => void;
  setBlindScope: (scope: BlindPracticeScope) => void;
  setBlindHandFocus: (handFocus: BlindHandFocus) => void;
  setBlindHandSize: (handSize: HandSize) => void;
  setBlindTempo: (tempoScale: Progress.BlindTempoScale, autoRamp?: boolean) => void;
  setBlindAutoRamp: (enabled: boolean) => void;
  setBlindBarsPerPhrase: (bars: RepertoireBarsPerPhrase) => void;
  setBlindTextureMode: (textureMode: RepertoireTextureMode) => void;
  applyBlindStagePreset: (preset: BlindStageParams) => void;
  applyBlindStitchAction: (action: StitchNextAction) => void;
  jumpBlindToPhrase: (phraseIndex: number) => void;
  setBlindTranspose: (semitones: number) => void;
  setBlindPhraseRange: (start: number, end: number) => void;
  clearBlindPhraseRange: () => void;
  drillWeakBlindPhrases: (phraseIndices: readonly number[]) => void;
  selectBlindPhrase: (phraseIndex: number) => void;
  drillBlindPhrase: (phraseIndex: number) => void;
  playFullBlindDemo: (fromStep?: number) => void;
  setChordVoicingStyle: (style: ChordVoicingStyle) => void;
  setChordHandsMode: (mode: ChordPracticeHandsMode) => void;
  setChordKeyRoot: (keyRoot: number) => void;
  setChordMasteryTier: (tier: Progress.ChordTransitionMasteryTier) => void;
  hearCurrentChord: (chordIdx?: number) => void;
  playFullChordDemo: (fromStep?: number) => void;
  jumpToChordIndex: (chordIdx: number) => void;
  stopPlayback: () => void;
  repeatBlindPhrase: () => void;
  next: () => void;
  keepPracticing: () => void;
  goalText: string | null;
}

export function useSession(cfg: SessionConfig): Session {
  const t = useT();
  const [state, dispatch] = useReducer(reducer, initialState);
  const [audioReady, setAudioReady] = useState(() => pianoEngine.isReady());
  const [loadProgress, setLoadProgress] = useState(() => pianoEngine.progress);
  const [started, setStarted] = useState(() => pianoEngine.hasGesture());
  const [repertoireLoading, setRepertoireLoading] = useState(false);
  const [repertoireError, setRepertoireError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const autoTimer = useRef<number | null>(null);
  const autoLeadTimerRef = useRef<number | null>(null);
  const prevFollowSegRef = useRef<{ q: Question | null; segIdx: number }>({ q: null, segIdx: 0 });
  const prevBlindCursorRef = useRef<{ q: Question | null; cursor: number }>({ q: null, cursor: 0 });
  const playTokenRef = useRef(0);
  const submittedQuestion = useRef<Question | null>(null);

  // 排序题的播放走 core 的 AudioPlayer 端口；其余题型直接给采样引擎事件（需要和弦与终止式）。
  const corePlayer = useMemo(() => new PianoEngineAudioPlayer(), []);

  const ctx = useMemo(
    () => ({
      t,
      weight: Progress.itemWeight,
      play: (events: Parameters<typeof pianoEngine.playEvents>[0]) => {
        const useMidiOut =
          Progress.getState().settings.midiOutPlayback && midiEngine.getSnapshot().hasOutput;
        return useMidiOut ? midiEngine.playEvents(events) : pianoEngine.playEvents(events);
      },
      playPitches: (pitches: Parameters<typeof corePlayer.playSequence>[0], timing?: Parameters<typeof corePlayer.playSequence>[1]) =>
        corePlayer.playSequence(pitches, timing),
      settings: {
        chordStyle: Progress.getState().settings.chordStyle,
        degreeLabels: Progress.getState().settings.degreeLabels,
        melodyTempo: Progress.getState().settings.melodyTempo,
      },
    }),
    [t],
  );

  const clearAutoLead = useCallback(() => {
    if (autoLeadTimerRef.current !== null) {
      window.clearTimeout(autoLeadTimerRef.current);
      autoLeadTimerRef.current = null;
    }
  }, []);

  const clearAuto = useCallback(() => {
    if (autoTimer.current !== null) {
      window.clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
    clearAutoLead();
  }, [clearAutoLead]);

  const stopPlayback = useCallback(() => {
    playTokenRef.current += 1;
    pianoEngine.stopNow();
    midiEngine.stopNow();
    dispatch({ type: 'playing', value: false });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 提前静默预取目标 POP909 曲目的 .mid 与小节标注（用户在点「开始」前即完成解码缓存）
  useEffect(() => {
    const directId = cfg.pop909Id;
    const levelObj =
      cfg.mode === 'level' && cfg.moduleId !== undefined && cfg.levelIdx !== undefined
        ? moduleById(cfg.moduleId)?.levels[cfg.levelIdx]
        : undefined;
    const levelPopId = levelObj?.kind === 'blindplay' ? levelObj.pop909Id : undefined;
    const targetId = directId ?? levelPopId;
    if (targetId === undefined) return;
    if (getLoadedPop909Song(targetId) !== undefined) return;
    void loadPop909Song(targetId).catch(() => undefined);
  }, [cfg.levelIdx, cfg.mode, cfg.moduleId, cfg.pop909Id]);

  /** 出下一题；第一题之前不会自动播（用户还没点过，浏览器也不让出声）。 */
  const nextQuestion = useCallback(() => {
    clearAuto();
    stopPlayback();

    const awaitAndRetryPop909 = (rawId: string): void => {
      const id = normalizePop909Id(rawId);
      setRepertoireLoading(true);
      setRepertoireError(null);
      void loadPop909Song(id)
        .then(() => {
          if (!mountedRef.current) return;
          setRepertoireLoading(false);
          setRepertoireError(null);
          nextQuestion();
        })
        .catch((err: unknown) => {
          if (!mountedRef.current) return;
          setRepertoireLoading(false);
          setRepertoireError(err instanceof Error ? err.message : String(err));
        });
    };

    let question: Question | null = null;
    if (cfg.songChordBridge === true) {
      const mod = moduleById('chordtransitions');
      const bridge = getSongChordDrillBridge();
      setRepertoireLoading(false);
      setRepertoireError(null);
      if (mod !== undefined && bridge !== null && bridge.rawChordSymbols.length > 0) {
        question = generateSongBridgeChordTransition(mod, bridge, ctx);
      } else {
        question = generate('chordtransitions', 5, ctx);
      }
    } else if (cfg.pop909Id !== undefined) {
      const mod = moduleById('blindplay');
      const loaded = getLoadedPop909Song(cfg.pop909Id);
      if (loaded === undefined) {
        awaitAndRetryPop909(cfg.pop909Id);
        return;
      }
      setRepertoireLoading(false);
      setRepertoireError(null);
      if (mod !== undefined) {
        question = generateOpenRepertoireBlindPlay(mod, loaded, {}, ctx);
      }
    } else if (cfg.customMidiId !== undefined) {
      const mod = moduleById('blindplay');
      const customEntry = getCustomMidiPiece(cfg.customMidiId);
      if (mod !== undefined && customEntry !== undefined) {
        question = generateCustomMidiBlindPlay(mod, customEntry, ctx);
      }
    } else {
      const moduleId =
        cfg.mode === 'level'
          ? (cfg.moduleId ?? 'pitch')
          : pickDailyModule();
      let levelIdx =
        cfg.mode === 'level'
          ? (cfg.levelIdx ?? 0)
          : Progress.currentLevelIndex(moduleId);
      if (cfg.mode === 'daily') {
        // 每日混合是十几道短题：整轮测试和模唱太重，往前退到最近一关普通题。
        const levels = moduleById(moduleId)?.levels ?? [];
        while (levelIdx > 0 && (levels[levelIdx]?.kind === 'test' || levels[levelIdx]?.kind === 'sing')) {
          levelIdx -= 1;
        }
      }
      const targetLevel = moduleById(moduleId)?.levels[levelIdx];
      if (
        targetLevel?.kind === 'blindplay' &&
        targetLevel.pop909Id !== undefined &&
        getLoadedPop909Song(targetLevel.pop909Id) === undefined
      ) {
        awaitAndRetryPop909(targetLevel.pop909Id);
        return;
      }
      setRepertoireLoading(false);
      setRepertoireError(null);
      question = generate(moduleId, levelIdx, ctx);
    }
    if (question === null) {
      return;
    }
    const blindErrorMode = resolveBlindErrorModeForQuestion(question);
    dispatch({ type: 'question', q: question, blindErrorMode });
  }, [
    cfg.customMidiId,
    cfg.levelIdx,
    cfg.mode,
    cfg.moduleId,
    cfg.pop909Id,
    cfg.songChordBridge,
    clearAuto,
    ctx,
    stopPlayback,
  ]);

  const play = useCallback(() => {
    const question = state.q;
    // 测试轮与模唱有各自的播放按钮（每组/每个阶段单独放），不走这条总入口。
    if (question === null || state.playing || question.kind === 'test' || question.kind === 'sing') {
      return;
    }
    // 重听上限对所有入口生效（按钮、键盘 R、自动播放之后的每一次主动播放）：
    // 排序题的规定来自 core 的规格，界面不额外放宽。
    if (
      question.kind === 'rank' &&
      !state.answered &&
      state.everPlayed &&
      state.replays >= question.replayLimit
    ) {
      return;
    }
    const token = playTokenRef.current + 1;
    playTokenRef.current = token;
    dispatch({ type: 'playing', value: true });
    dispatch({ type: 'played' });
    const promise =
      question.kind === 'blindplay' &&
      question.scope === 'follow' &&
      !state.answered
        ? state.everPlayed || (state.blindStream?.cursor ?? 0) > 0
          ? question.playAtStep(state.blindStream?.cursor ?? 0)
          : question.play()
        : question.play();
    void promise
      .catch((error: unknown) => console.warn('yuegan: 播放失败', error))
      .finally(() => {
        if (playTokenRef.current === token) {
          dispatch({ type: 'playing', value: false });
        }
      });
  }, [state.answered, state.blindStream?.cursor, state.everPlayed, state.playing, state.q, state.replays]);

  const playFullBlindDemo = useCallback(
    (fromStep = 0) => {
      const question = state.q;
      if (question === null || question.kind !== 'blindplay') {
        return;
      }
      if (state.fullDemoPlaying) {
        stopPlayback();
        return;
      }
      stopPlayback();
      const token = playTokenRef.current + 1;
      playTokenRef.current = token;
      dispatch({ type: 'playing', value: true, fullDemo: true });
      dispatch({ type: 'played' });
      void question
        .playFullDemo(fromStep)
        .catch((error: unknown) => console.warn('yuegan: 全曲示范播放失败', error))
        .finally(() => {
          if (playTokenRef.current === token) {
            dispatch({ type: 'playing', value: false });
          }
        });
    },
    [state.fullDemoPlaying, state.q, stopPlayback],
  );

  // 若已在页面交互（warmup）或刚点击「开始」，自动接管采样加载；已就绪时直接跳过加载页。
  useEffect(() => {
    if (!started || audioReady) {
      return;
    }
    pianoEngine.unlock();
    if (pianoEngine.isReady()) {
      setAudioReady(true);
      return;
    }
    let cancelled = false;
    void pianoEngine
      .load((ratio) => {
        if (!cancelled) {
          setLoadProgress(ratio);
        }
      })
      .then(() => {
        if (!cancelled) {
          setAudioReady(true);
        }
      })
      .catch((error: unknown) => console.warn('yuegan: 采样加载失败', error));
    return () => {
      cancelled = true;
    };
  }, [audioReady, started]);

  // 音频就绪且用户点过「开始」之后，才出第一题并自动播放。
  useEffect(() => {
    if (started && audioReady && state.q === null && !repertoireLoading && repertoireError === null) {
      resetPickState();
      clearBlindLevelScopes();
      clearChordDrillOverrides();
      resetSingKeys();
      nextQuestion();
    }
  }, [audioReady, nextQuestion, repertoireError, repertoireLoading, started, state.q]);

  useEffect(() => {
    if (started && audioReady && state.q !== null && !state.everPlayed && !state.playing) {
      play();
    }
    // 只在「新题 + 已开局」时自动播一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, started, audioReady]);

  // 每日混合练满固定题数后弹小结（关卡练习没有题数上限，不适用）。
  useEffect(() => {
    if (cfg.mode !== 'daily' || state.overlay !== 'none' || state.dailyDone === 0) {
      return;
    }
    if (state.dailyDone >= (cfg.dailyTotal ?? 15)) {
      dispatch({ type: 'daily-done' });
    }
  }, [cfg.dailyTotal, cfg.mode, state.dailyDone, state.overlay]);

  const finish = useCallback(
    (
      result: QuestionResult,
      judgment: Judgment | null,
      extra: {
        blindSummary?: BlindStreamSummary | null;
        rhythmSummary?: RhythmSummary | null;
        harmonizeSummary?: HarmonizeGradeSummary | null;
        testReveal?: { judgments: readonly Judgment[]; correctGroups: number };
        singRating?: boolean;
      } = {},
    ) => {
      const question = state.q;
      if (question === null || submittedQuestion.current === question) {
        return;
      }
      submittedQuestion.current = question;
      const { justCompleted } =
        cfg.customMidiId !== undefined ||
        cfg.pop909Id !== undefined ||
        cfg.songChordBridge === true ||
        question.levelIdx < 0
          ? { justCompleted: false }
          : Progress.recordAnswer(
              question.moduleId,
              question.levelIdx,
              result.itemResults,
              result.correct,
              result.confusion,
            );
      dispatch({ type: 'answered', result, judgment, justCompleted, ...extra });
    },
    [cfg.customMidiId, cfg.pop909Id, cfg.songChordBridge, state.q],
  );

  /** 连续测试交卷：一轮一次判分，只有整轮通过才算这一「题」答对。 */
  const submitTest = useCallback(
    (answers: readonly RankSequence[]) => {
      const current = state.q;
      if (current === null || current.kind !== 'test' || state.answered) {
        return;
      }
      const { result, judgments, correctGroups } = current.gradeRound(answers);
      finish(result, null, { testReveal: { judgments, correctGroups } });
    },
    [finish, state.answered, state.q],
  );

  const submitRhythm = useCallback(
    (tapOffsetsMs: readonly number[]) => {
      const current = state.q;
      if (current === null || current.kind !== 'rhythm' || state.answered) {
        return;
      }
      const { result, summary } = current.grade(tapOffsetsMs);
      finish(result, null, { rhythmSummary: summary });
    },
    [finish, state.answered, state.q],
  );

  const pickHarmonizeBar = useCallback(
    (barIdx: number, numeral: string) => {
      const current = state.q;
      if (current === null || current.kind !== 'harmonize' || state.answered) {
        return;
      }
      dispatch({ type: 'harmonize-pick', barIdx, numeral });
      void current.playBar(barIdx, numeral);
    },
    [state.answered, state.q],
  );

  const submitHarmonize = useCallback(() => {
    const current = state.q;
    if (
      current === null ||
      current.kind !== 'harmonize' ||
      state.answered ||
      state.harmonizePick.includes(null)
    ) {
      return;
    }
    const { result, summary } = current.grade(state.harmonizePick);
    finish(result, null, { harmonizeSummary: summary });
  }, [finish, state.answered, state.harmonizePick, state.q]);

  /** 模唱自评：唱准了 / 还差一点。自评也记进存档，但文案上写明不是客观判分。 */
  const rateSing = useCallback(
    (gotIt: boolean) => {
      const current = state.q;
      if (current === null || current.kind !== 'sing' || state.answered) {
        return;
      }
      finish(current.grade(gotIt), null, { singRating: gotIt });
    },
    [finish, state.answered, state.q],
  );

  const choose = useCallback(
    (id: string) => {
      const question = state.q;
      if (question === null || question.kind !== 'choice' || state.answered || !state.everPlayed) {
        return;
      }
      dispatch({ type: 'choice-pick', id });
      finish(question.grade(id), null);
    },
    [finish, state.answered, state.everPlayed, state.q],
  );

  const submitSequence = useCallback(
    (seq: readonly (string | null)[]) => {
      const question = state.q;
      if (question === null || question.kind !== 'sequence') {
        return;
      }
      finish(question.grade(seq), null);
    },
    [finish, state.q],
  );

  const fillSlot = useCallback(
    (id: string) => {
      const question = state.q;
      if (question === null || question.kind !== 'sequence' || state.answered || !state.everPlayed) {
        return;
      }
      const index = state.seqPick.findIndex((value) => value === null);
      if (index === -1) {
        return;
      }
      const next = state.seqPick.map((value, i) => (i === index ? id : value));
      dispatch({ type: 'seq-pick', seq: next });
      if (!next.includes(null)) {
        submitSequence(next);
      }
    },
    [state.answered, state.everPlayed, state.q, state.seqPick, submitSequence],
  );

  const undoSlot = useCallback(() => {
    if (state.answered || state.q?.kind !== 'sequence') {
      return;
    }
    const next = [...state.seqPick];
    for (let i = next.length - 1; i >= 0; i -= 1) {
      if (next[i] !== null) {
        next[i] = null;
        dispatch({ type: 'seq-pick', seq: next });
        return;
      }
    }
  }, [state.answered, state.q, state.seqPick]);

  const submitMelody = useCallback(
    (notes: readonly number[]) => {
      const question = state.q;
      if (question === null || question.kind !== 'melody') {
        return;
      }
      finish(question.grade(notes), null);
    },
    [finish, state.q],
  );

  const playMelodyNote = useCallback(
    (midi: number) => {
      const question = state.q;
      if (question === null || question.kind !== 'melody' || state.answered || !state.everPlayed) {
        return;
      }
      if (state.melodyPick.length >= question.targetMidis.length) {
        return;
      }
      const next = [...state.melodyPick, midi];
      dispatch({ type: 'melody-pick', notes: next });
      if (next.length === question.targetMidis.length) {
        submitMelody(next);
      }
    },
    [state.answered, state.everPlayed, state.melodyPick, state.q, submitMelody],
  );

  const undoMelodyNote = useCallback(() => {
    if (state.answered || state.q?.kind !== 'melody') {
      return;
    }
    dispatch({ type: 'melody-pick', notes: state.melodyPick.slice(0, -1) });
  }, [state.answered, state.melodyPick, state.q]);

  const assign = useCallback(
    (noteIndex: number, rank: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'rank' || state.answered || !state.everPlayed) {
        return;
      }
      // 档位被占用时的互换/置空语义由 core 的 assignRank 决定，这里只转发。
      // 界面不拦「已经被别人占着」的档位：那样填满之后就没法改答案了。
      dispatch({ type: 'rank-assign', noteIndex, rank });
    },
    [state.answered, state.everPlayed, state.q],
  );

  const question = state.q;
  const canSubmitRank =
    question !== null &&
    question.kind === 'rank' &&
    isDraftSubmittable(state.rankDraft, question.noteCount);

  const submitRank = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'rank' || state.answered) {
      return;
    }
    if (!isDraftSubmittable(state.rankDraft, current.noteCount)) {
      return;
    }
    const { result, judgment } = current.grade(state.rankDraft as RankSequence);
    finish(result, judgment);
  }, [finish, state.answered, state.q, state.rankDraft]);

  const pressBlindNote = useCallback(
    (midi: number, velocity?: number) => {
      const current = state.q;
      if (
        current === null ||
        (current.kind !== 'blindplay' && current.kind !== 'chordtransition') ||
        state.answered
      ) {
        return;
      }
      if (autoLeadTimerRef.current !== null) {
        window.clearTimeout(autoLeadTimerRef.current);
        autoLeadTimerRef.current = null;
      }
      if (state.playing) {
        stopPlayback();
      }
      dispatch({
        type: 'blind-note',
        midi,
        now: performance.now(),
        ...(velocity === undefined ? {} : { velocity }),
      });
    },
    [state.answered, state.playing, state.q, stopPlayback],
  );

  const releaseBlindNote = useCallback(
    (midi: number, pedalHeld = false) => {
      const current = state.q;
      if (
        current === null ||
        (current.kind !== 'blindplay' && current.kind !== 'chordtransition') ||
        state.answered
      ) {
        return;
      }
      dispatch({ type: 'blind-release', midi, now: performance.now(), pedalHeld });
    },
    [state.answered, state.q],
  );

  const undoBlindNote = useCallback(() => {
    if (
      state.answered ||
      (state.q?.kind !== 'blindplay' && state.q?.kind !== 'chordtransition')
    ) {
      return;
    }
    dispatch({ type: 'blind-undo' });
  }, [state.answered, state.q]);

  const resetBlindPhrase = useCallback(() => {
    if (
      state.answered ||
      (state.q?.kind !== 'blindplay' && state.q?.kind !== 'chordtransition')
    ) {
      return;
    }
    clearAutoLead();
    stopPlayback();
    const errorMode = resolveBlindErrorModeForQuestion(state.q);
    dispatch({ type: 'blind-reset', errorMode });
  }, [clearAutoLead, state.answered, state.q, stopPlayback]);

  const replayBlindSegmentAt = useCallback(
    (stepIndex: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      clearAutoLead();
      stopPlayback();
      const token = playTokenRef.current + 1;
      playTokenRef.current = token;
      dispatch({ type: 'playing', value: true });
      dispatch({ type: 'played' });
      void current
        .playCurrentSegmentOnly(stepIndex)
        .catch((error: unknown) => console.warn('yuegan: 乐句重听失败', error))
        .finally(() => {
          if (playTokenRef.current === token) {
            dispatch({ type: 'playing', value: false });
          }
        });
    },
    [clearAutoLead, state.q, stopPlayback],
  );

  const hearBlindCurrentNote = useCallback(() => {
    const current = state.q;
    if (
      current === null ||
      (current.kind !== 'blindplay' && current.kind !== 'chordtransition')
    ) {
      return;
    }
    stopPlayback();
    const cursor =
      state.answered || state.blindStream === null
        ? Math.max(0, current.plan.steps.length - 1)
        : Math.min(state.blindStream.cursor, current.plan.steps.length - 1);
    void current
      .playStepAudio(cursor)
      .catch((error: unknown) => console.warn('yuegan: 单音重听失败', error));
  }, [state.answered, state.blindStream, state.q, stopPlayback]);

  const replayBlindCurrentPhrase = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    const cursor =
      state.answered || state.blindStream === null
        ? 0
        : Math.min(state.blindStream.cursor, Math.max(0, current.plan.steps.length - 1));
    replayBlindSegmentAt(cursor);
  }, [replayBlindSegmentAt, state.answered, state.blindStream, state.q]);

  const maybeAutoRamp = useCallback(
    (current: Question | null) => {
      if (
        current === null ||
        current.kind !== 'blindplay' ||
        state.result?.correct !== true ||
        (state.blindSummary?.firstTryAccuracyPct ?? 0) < 95 ||
        current.tempoScale >= 1
      ) {
        return;
      }
      const autoRampEnabled =
        Progress.getBlindPieceRecord(current.pieceId).autoRamp || current.autoRamp;
      if (!autoRampEnabled) {
        return;
      }
      const ladder: readonly Progress.BlindTempoScale[] = [0.6, 0.75, 0.9, 1, 1.15];
      const curIdx = ladder.findIndex((s) => Math.abs(s - current.tempoScale) < 0.02);
      const nextScale = ladder[Math.min(3, curIdx >= 0 ? curIdx + 1 : 3)] ?? 1;
      setBlindLevelTempo(current.levelId, nextScale, true);
      Progress.updateBlindPiecePrefs(current.pieceId, { tempoScale: nextScale, autoRamp: true });
    },
    [state.blindSummary?.firstTryAccuracyPct, state.result?.correct],
  );

  const advanceBlindNextPhrase = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    clearAutoLead();
    if (state.answered) {
      clearAuto();
      maybeAutoRamp(current);
      if (state.pendingCelebration) {
        dispatch({ type: 'celebrate' });
        return;
      }
      dispatch({ type: 'overlay', value: 'none' });
      if (current.scope === 'phrase') {
        const nextIdx = (current.phraseIndex + 1) % current.totalPhrases;
        setBlindPieceCursor(current.pieceId, nextIdx);
        Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: nextIdx });
      }
      nextQuestion();
      return;
    }
    if (current.scope === 'phrase') {
      const nextIdx = (current.phraseIndex + 1) % current.totalPhrases;
      setBlindPieceCursor(current.pieceId, nextIdx);
      Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: nextIdx });
      nextQuestion();
      return;
    }
    const cursor = state.blindStream?.cursor ?? 0;
    let segIdx = current.segments.findIndex((s) => cursor >= s.startStep && cursor < s.endStep);
    if (segIdx < 0) segIdx = 0;
    const nextSegIdx = (segIdx + 1) % current.segments.length;
    const targetStart = current.segments[nextSegIdx]?.startStep ?? 0;
    prevFollowSegRef.current = { q: current, segIdx: nextSegIdx };
    dispatch({ type: 'blind-jump', cursor: targetStart });
    replayBlindSegmentAt(targetStart);
  }, [
    clearAuto,
    clearAutoLead,
    maybeAutoRamp,
    nextQuestion,
    replayBlindSegmentAt,
    state.answered,
    state.blindStream?.cursor,
    state.pendingCelebration,
    state.q,
  ]);

  const repeatBlindPhrase = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    clearAuto();
    if (state.answered) {
      maybeAutoRamp(current);
    }
    dispatch({ type: 'overlay', value: 'none' });
    if (current.scope === 'phrase') {
      setBlindPieceCursor(current.pieceId, current.phraseIndex);
    }
    nextQuestion();
  }, [clearAuto, maybeAutoRamp, nextQuestion, state.answered, state.q]);

  const goBlindPrevPhrase = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    clearAutoLead();
    if (state.answered || current.scope === 'phrase') {
      clearAuto();
      dispatch({ type: 'overlay', value: 'none' });
      const curPhraseIdx =
        current.scope === 'phrase'
          ? current.phraseIndex
          : (current.segments[current.segments.length - 1]?.phraseIndex ?? current.phraseIndex);
      const prevIdx = (curPhraseIdx - 1 + current.totalPhrases) % current.totalPhrases;
      setBlindPieceCursor(current.pieceId, prevIdx);
      Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: prevIdx });
      nextQuestion();
      return;
    }
    const cursor = state.blindStream?.cursor ?? 0;
    let segIdx = current.segments.findIndex((s) => cursor >= s.startStep && cursor < s.endStep);
    if (segIdx < 0) segIdx = 0;
    const prevSegIdx = (segIdx - 1 + current.segments.length) % current.segments.length;
    const targetStart = current.segments[prevSegIdx]?.startStep ?? 0;
    prevFollowSegRef.current = { q: current, segIdx: prevSegIdx };
    dispatch({ type: 'blind-jump', cursor: targetStart });
    replayBlindSegmentAt(targetStart);
  }, [
    clearAuto,
    clearAutoLead,
    nextQuestion,
    replayBlindSegmentAt,
    state.answered,
    state.blindStream?.cursor,
    state.q,
  ]);

  const resetBlindCurrentSegment = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    clearAutoLead();
    if (state.answered) {
      repeatBlindPhrase();
      return;
    }
    if (current.scope === 'phrase') {
      resetBlindPhrase();
      replayBlindSegmentAt(0);
      return;
    }
    const stream = state.blindStream;
    const cursor = stream?.cursor ?? 0;
    let segIdx = current.segments.findIndex((s) => cursor >= s.startStep && cursor < s.endStep);
    if (segIdx < 0) segIdx = 0;
    const segStart = current.segments[segIdx]?.startStep ?? 0;
    const atFreshSegmentStart =
      cursor === segStart &&
      segIdx > 0 &&
      (stream?.currentMatchedMidis.length ?? 0) === 0 &&
      (stream?.currentPickedMidis.length ?? 0) === 0 &&
      (stream?.mistakesByStep[cursor]?.length ?? 0) === 0;
    const targetIdx = atFreshSegmentStart ? segIdx - 1 : segIdx;
    const targetStart = current.segments[targetIdx]?.startStep ?? 0;
    prevFollowSegRef.current = { q: current, segIdx: targetIdx };
    dispatch({ type: 'blind-jump', cursor: targetStart });
    replayBlindSegmentAt(targetStart);
  }, [
    clearAutoLead,
    repeatBlindPhrase,
    replayBlindSegmentAt,
    resetBlindPhrase,
    state.answered,
    state.blindStream,
    state.q,
  ]);

  const setBlindGuidance = useCallback(
    (tier: BlindGuidanceTier, l3Mode?: BlindErrorMode) => {
      const current = state.q;
      if (current !== null && current.kind === 'blindplay') {
        const prevTier = Progress.getEffectiveBlindTier(current.pieceId, current.pieceHands);
        const prevL3 = Progress.getEffectiveBlindL3ErrorMode(current.pieceId);
        const nextL3 = l3Mode ?? prevL3;
        const prevErrorMode = effectiveBlindErrorMode(prevTier, prevL3);
        const nextErrorMode = effectiveBlindErrorMode(tier, nextL3);
        Progress.updateBlindPiecePrefs(current.pieceId, {
          tier,
          l3ErrorMode: nextL3,
        });
        if (!state.answered && nextErrorMode !== prevErrorMode) {
          stopPlayback();
          dispatch({
            type: 'blind-reset',
            errorMode: nextErrorMode,
          });
        }
        return;
      }
      const settings = Progress.getState().settings;
      const nextL3 = l3Mode ?? settings.blindL3ErrorMode;
      Progress.updateSettings({ blindTier: tier, blindL3ErrorMode: nextL3 });
    },
    [state.answered, state.q, stopPlayback],
  );

  const setBlindScope = useCallback(
    (scope: BlindPracticeScope) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      setBlindLevelRange(current.levelId, null);
      setBlindLevelSubset(current.levelId, null);
      setBlindLevelScope(current.levelId, scope);
      if (scope === 'phrase') {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
      }
      Progress.updateBlindPiecePrefs(current.pieceId, {
        scope,
        lastPhraseIndex: curPhraseIdx,
      });
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindHandFocus = useCallback(
    (handFocus: BlindHandFocus) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      setBlindLevelHandFocus(current.levelId, handFocus);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        handFocus,
        lastPhraseIndex: curPhraseIdx,
      });
      if (current.scope === 'phrase') {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
      }
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindHandSize = useCallback(
    (handSize: HandSize) => {
      Progress.setBlindHandSize(handSize);
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      setBlindPieceCursor(current.pieceId, curPhraseIdx);
      Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: curPhraseIdx });
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindTempo = useCallback(
    (tempoScale: Progress.BlindTempoScale, autoRamp?: boolean) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      const nextAuto = autoRamp ?? Progress.getBlindPieceRecord(current.pieceId).autoRamp;
      setBlindLevelTempo(current.levelId, tempoScale, nextAuto);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        tempoScale,
        autoRamp: nextAuto,
        lastPhraseIndex: curPhraseIdx,
      });
      if (current.scope === 'phrase') {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
      }
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindAutoRamp = useCallback(
    (enabled: boolean) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      setBlindLevelTempo(current.levelId, current.tempoScale as Progress.BlindTempoScale, enabled);
      Progress.updateBlindPiecePrefs(current.pieceId, { autoRamp: enabled });
    },
    [state.q],
  );

  const setBlindBarsPerPhrase = useCallback(
    (bars: RepertoireBarsPerPhrase) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      const curStartBar = resolveCurrentBlindStartBar(current, state.blindStream?.cursor);
      const mappedPhraseIdx = resolvePhraseIndexForTargetBars(
        current,
        bars,
        curStartBar,
        curPhraseIdx,
      );
      setBlindLevelBarsPerPhrase(current.levelId, bars);
      setBlindPieceCursor(current.pieceId, mappedPhraseIdx);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        barsPerPhrase: bars,
        lastPhraseIndex: mappedPhraseIdx,
      });
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindTextureMode = useCallback(
    (textureMode: RepertoireTextureMode) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      setBlindLevelTextureMode(current.levelId, textureMode);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        textureMode,
        lastPhraseIndex: curPhraseIdx,
      });
      if (current.scope === 'phrase') {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
      }
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const applyBlindStagePreset = useCallback(
    (preset: BlindStageParams) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      const curStartBar = resolveCurrentBlindStartBar(current, state.blindStream?.cursor);
      const nextAutoRamp = preset.autoRamp ?? false;

      setBlindLevelRange(current.levelId, null);
      setBlindLevelSubset(current.levelId, null);
      setBlindLevelScope(current.levelId, preset.scope);
      setBlindLevelHandFocus(current.levelId, preset.handFocus);
      setBlindLevelTempo(current.levelId, preset.tempoScale, nextAutoRamp);

      const prefsPatch: Parameters<typeof Progress.updateBlindPiecePrefs>[1] = {
        scope: preset.scope,
        handFocus: preset.handFocus,
        tempoScale: preset.tempoScale,
        autoRamp: nextAutoRamp,
        tier: preset.tier,
        ...(preset.l3ErrorMode !== undefined ? { l3ErrorMode: preset.l3ErrorMode } : {}),
      };

      if (current.textureMode !== undefined && preset.textureMode !== undefined) {
        setBlindLevelTextureMode(current.levelId, preset.textureMode);
        prefsPatch.textureMode = preset.textureMode;
      }

      if (current.barsPerPhrase !== undefined && preset.barsPerPhrase !== undefined) {
        const mappedPhraseIdx =
          preset.barsPerPhrase === current.barsPerPhrase
            ? curPhraseIdx
            : resolvePhraseIndexForTargetBars(
                current,
                preset.barsPerPhrase,
                curStartBar,
                curPhraseIdx,
              );
        setBlindLevelBarsPerPhrase(current.levelId, preset.barsPerPhrase);
        setBlindPieceCursor(current.pieceId, mappedPhraseIdx);
        prefsPatch.barsPerPhrase = preset.barsPerPhrase;
        prefsPatch.lastPhraseIndex = mappedPhraseIdx;
      } else {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
        prefsPatch.lastPhraseIndex = curPhraseIdx;
      }

      Progress.updateBlindPiecePrefs(current.pieceId, prefsPatch);
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const applyBlindStitchAction = useCallback(
    (action: StitchNextAction) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      clearAuto();
      dispatch({ type: 'overlay', value: 'none' });
      if (action.kind === 'stitch-4bar') {
        const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
        const mappedIdx = resolvePhraseIndexForTargetBars(
          current,
          4,
          action.startBar,
          curPhraseIdx,
        );
        setBlindLevelRange(current.levelId, null);
        setBlindLevelSubset(current.levelId, null);
        setBlindLevelScope(current.levelId, 'phrase');
        setBlindLevelBarsPerPhrase(current.levelId, 4);
        setBlindPieceCursor(current.pieceId, mappedIdx);
        Progress.updateBlindPiecePrefs(current.pieceId, {
          scope: 'phrase',
          barsPerPhrase: 4,
          lastPhraseIndex: mappedIdx,
        });
        nextQuestion();
        return;
      }
      if (action.kind === 'stitch-chorus') {
        setBlindLevelSubset(current.levelId, null);
        setBlindLevelRange(current.levelId, action.phraseRange);
        setBlindLevelScope(current.levelId, 'follow');
        Progress.updateBlindPiecePrefs(current.pieceId, {
          scope: 'follow',
          lastPhraseIndex: action.phraseRange.start,
        });
        nextQuestion();
        return;
      }
      // stitch-full
      setBlindLevelRange(current.levelId, null);
      setBlindLevelSubset(current.levelId, null);
      setBlindLevelScope(current.levelId, 'follow');
      Progress.updateBlindPiecePrefs(current.pieceId, {
        scope: 'follow',
        lastPhraseIndex: 0,
      });
      nextQuestion();
    },
    [clearAuto, nextQuestion, state.blindStream?.cursor, state.q],
  );

  const jumpBlindToPhrase = useCallback(
    (phraseIndex: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      clearAutoLead();
      const safeIdx = Math.max(0, Math.min(current.totalPhrases - 1, phraseIndex));
      Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: safeIdx });
      if (!state.answered && (current.scope === 'follow' || current.scope === 'full')) {
        const segIdx = current.segments.findIndex((s) => s.phraseIndex === safeIdx);
        if (segIdx >= 0) {
          const targetStart = current.segments[segIdx]?.startStep ?? 0;
          prevFollowSegRef.current = { q: current, segIdx };
          dispatch({ type: 'blind-jump', cursor: targetStart });
          replayBlindSegmentAt(targetStart);
          return;
        }
      }
      const inCurrentSegments = current.segments.some((s) => s.phraseIndex === safeIdx);
      if (!inCurrentSegments) {
        setBlindLevelRange(current.levelId, null);
        setBlindLevelSubset(current.levelId, null);
      }
      setBlindPieceCursor(current.pieceId, safeIdx);
      nextQuestion();
    },
    [clearAutoLead, nextQuestion, replayBlindSegmentAt, state.answered, state.q],
  );

  const selectBlindPhrase = useCallback(
    (phraseIndex: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      setBlindLevelScope(current.levelId, 'phrase');
      setBlindPieceCursor(current.pieceId, phraseIndex);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        scope: 'phrase',
        lastPhraseIndex: phraseIndex,
      });
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const drillBlindPhrase = useCallback(
    (phraseIndex: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      setBlindLevelScope(current.levelId, 'phrase');
      setBlindPieceCursor(current.pieceId, phraseIndex);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        scope: 'phrase',
        lastPhraseIndex: phraseIndex,
      });
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const setBlindTranspose = useCallback(
    (semitones: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const curPhraseIdx = resolveCurrentBlindPhraseIndex(current, state.blindStream?.cursor);
      setBlindLevelTranspose(current.levelId, semitones);
      Progress.updateBlindPiecePrefs(current.pieceId, {
        transposeSemitones: semitones,
        transposeExplicit: true,
        lastPhraseIndex: curPhraseIdx,
      });
      if (current.scope === 'phrase') {
        setBlindPieceCursor(current.pieceId, curPhraseIdx);
      }
      nextQuestion();
    },
    [nextQuestion, state.blindStream?.cursor, state.q],
  );

  const setBlindPhraseRange = useCallback(
    (start: number, end: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay') {
        return;
      }
      const lo = Math.max(0, Math.min(start, end));
      const hi = Math.max(lo, Math.max(start, end));
      setBlindLevelRange(current.levelId, { start: lo, end: hi });
      if (current.scope === 'phrase') {
        setBlindLevelScope(current.levelId, 'follow');
      }
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const clearBlindPhraseRange = useCallback(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay') {
      return;
    }
    setBlindLevelRange(current.levelId, null);
    if (current.scope === 'phrase') {
      setBlindPieceCursor(current.pieceId, current.phraseIndex);
    }
    nextQuestion();
  }, [nextQuestion, state.q]);

  const drillWeakBlindPhrases = useCallback(
    (phraseIndices: readonly number[]) => {
      const current = state.q;
      if (current === null || current.kind !== 'blindplay' || phraseIndices.length === 0) {
        return;
      }
      clearAuto();
      dispatch({ type: 'overlay', value: 'none' });
      setBlindLevelSubset(current.levelId, phraseIndices);
      setBlindLevelScope(current.levelId, 'follow');
      nextQuestion();
    },
    [clearAuto, nextQuestion, state.q],
  );

  const setChordVoicingStyle = useCallback(
    (style: ChordVoicingStyle) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      setChordDrillVoicingStyle(current.levelId, style);
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const setChordHandsMode = useCallback(
    (mode: ChordPracticeHandsMode) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      setChordDrillHandsMode(current.levelId, mode);
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const setChordKeyRoot = useCallback(
    (keyRoot: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      setChordDrillKeyRoot(current.levelId, keyRoot);
      nextQuestion();
    },
    [nextQuestion, state.q],
  );

  const setChordMasteryTier = useCallback(
    (tier: Progress.ChordTransitionMasteryTier) => {
      Progress.updateSettings({ chordTransitionTier: tier });
      if (state.q?.kind === 'chordtransition' && !state.answered) {
        dispatch({ type: 'blind-reset', errorMode: 'gate' });
      }
    },
    [state.answered, state.q],
  );

  const hearCurrentChord = useCallback(
    (explicitChordIdx?: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      stopPlayback();
      const cursor =
        state.answered || state.blindStream === null
          ? 0
          : Math.min(state.blindStream.cursor, Math.max(0, current.plan.steps.length - 1));
      const chordIdx =
        explicitChordIdx ?? chordIndexForDrillStep(current.plan, cursor);
      const token = playTokenRef.current + 1;
      playTokenRef.current = token;
      dispatch({ type: 'playing', value: true });
      dispatch({ type: 'played' });
      void current
        .playCurrentChord(chordIdx)
        .catch((error: unknown) => console.warn('yuegan: 和弦重听失败', error))
        .finally(() => {
          if (playTokenRef.current === token) {
            dispatch({ type: 'playing', value: false });
          }
        });
    },
    [state.answered, state.blindStream, state.q, stopPlayback],
  );

  const playFullChordDemo = useCallback(
    (fromStep = 0) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      if (state.playing) {
        stopPlayback();
        return;
      }
      stopPlayback();
      const token = playTokenRef.current + 1;
      playTokenRef.current = token;
      dispatch({ type: 'playing', value: true, fullDemo: true });
      dispatch({ type: 'played' });
      void current
        .playFullProgression(fromStep)
        .catch((error: unknown) => console.warn('yuegan: 和弦连接示范失败', error))
        .finally(() => {
          if (playTokenRef.current === token) {
            dispatch({ type: 'playing', value: false });
          }
        });
    },
    [state.playing, state.q, stopPlayback],
  );

  const jumpToChordIndex = useCallback(
    (chordIdx: number) => {
      const current = state.q;
      if (current === null || current.kind !== 'chordtransition') {
        return;
      }
      const node = current.plan.chords[chordIdx];
      if (node === undefined) return;
      if (!state.answered) {
        dispatch({ type: 'blind-jump', cursor: node.startStep });
      }
      hearCurrentChord(chordIdx);
    },
    [hearCurrentChord, state.answered, state.q],
  );

  // 分手伴奏模式：主手推进每一步时柔和叠加对侧伴奏音，并保存全曲实时断点句号
  useEffect(() => {
    const current = state.q;
    if (current === null || current.kind !== 'blindplay' || state.answered || state.blindStream === null) {
      return;
    }
    const cursor = state.blindStream.cursor;
    if (prevBlindCursorRef.current.q !== current) {
      prevBlindCursorRef.current = { q: current, cursor };
      return;
    }
    const prevCursor = prevBlindCursorRef.current.cursor;
    if (cursor > prevCursor) {
      prevBlindCursorRef.current = { q: current, cursor };
      if (
        cursor === prevCursor + 1 &&
        current.handFocus !== 'both' &&
        Progress.getState().settings.blindAutoAccompany
      ) {
        current.playStepAccompany(prevCursor);
      }
      if (current.scope === 'follow' || current.scope === 'full') {
        const seg = current.segments.find((item) => cursor >= item.startStep && cursor < item.endStep);
        if (seg !== undefined) {
          Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: seg.phraseIndex });
        }
      }
    } else if (cursor !== prevCursor) {
      prevBlindCursorRef.current = { q: current, cursor };
      if (current.scope === 'follow' || current.scope === 'full') {
        const seg = current.segments.find((item) => cursor >= item.startStep && cursor < item.endStep);
        if (seg !== undefined) {
          Progress.updateBlindPiecePrefs(current.pieceId, { lastPhraseIndex: seg.phraseIndex });
        }
      }
    }
  }, [state.answered, state.blindStream, state.q]);

  // 跟弹全曲模式（follow）：弹完上一句最后一个音后按速度缩放短呼吸，自动示范下一句。
  useEffect(() => {
    const current = state.q;
    if (
      current === null ||
      current.kind !== 'blindplay' ||
      current.scope !== 'follow' ||
      state.answered ||
      state.blindStream === null ||
      state.blindStream.completed ||
      current.segments.length === 0
    ) {
      return;
    }
    const cursor = state.blindStream.cursor;
    let segIdx = current.segments.findIndex((s) => cursor >= s.startStep && cursor < s.endStep);
    if (segIdx < 0) segIdx = 0;

    if (prevFollowSegRef.current.q !== current) {
      prevFollowSegRef.current = { q: current, segIdx };
      return;
    }
    if (segIdx > prevFollowSegRef.current.segIdx) {
      prevFollowSegRef.current = { q: current, segIdx };
      if (autoLeadTimerRef.current !== null) {
        window.clearTimeout(autoLeadTimerRef.current);
      }
      const startStep = current.segments[segIdx]?.startStep ?? cursor;
      const delayMs = Math.round(240 / Math.max(0.5, current.tempoScale));
      autoLeadTimerRef.current = window.setTimeout(() => {
        autoLeadTimerRef.current = null;
        replayBlindSegmentAt(startStep);
      }, delayMs);
      return;
    }
    if (segIdx !== prevFollowSegRef.current.segIdx) {
      prevFollowSegRef.current = { q: current, segIdx };
    }
  }, [replayBlindSegmentAt, state.answered, state.blindStream, state.q]);

  // 盲听盲弹与和弦转换完成最后一步时自动判分结算
  useEffect(() => {
    const current = state.q;
    if (
      current === null ||
      (current.kind !== 'blindplay' && current.kind !== 'chordtransition') ||
      state.answered ||
      state.blindStream === null ||
      !state.blindStream.completed
    ) {
      return;
    }
    const elapsedMs =
      state.blindFirstPressAt !== null && state.blindLastPressAt !== null
        ? Math.max(0, state.blindLastPressAt - state.blindFirstPressAt)
        : undefined;
    const { result, summary } = current.grade(state.blindStream, elapsedMs);
    if (current.kind === 'blindplay') {
      const stages = stagesForBlindQuestion({
        pieceHands: current.pieceHands,
        hasTexture: current.textureMode !== undefined,
        hasBars: current.barsPerPhrase !== undefined,
      });
      const matched = matchActiveBlindStage(
        {
          scope: current.scope,
          ...(current.barsPerPhrase !== undefined ? { barsPerPhrase: current.barsPerPhrase } : {}),
          ...(current.textureMode !== undefined ? { textureMode: current.textureMode } : {}),
          handFocus: current.handFocus,
          tempoScale: current.tempoScale,
          tier: Progress.getEffectiveBlindTier(current.pieceId, current.pieceHands),
        },
        stages,
      );
      if (matched !== null && summary.firstTryAccuracyPct >= matched.passAccuracyPct) {
        Progress.markBlindStageMastered(current.pieceId, matched.id);
      }
    }
    finish(result, null, { blindSummary: summary });
  }, [finish, state.answered, state.blindFirstPressAt, state.blindLastPressAt, state.blindStream, state.q]);

  const next = useCallback(() => {
    clearAuto();
    maybeAutoRamp(state.q);
    // 排序题与盲弹把庆祝留到这一刻：用户看完反馈点「看结果」，才弹关卡完成浮层。
    if (state.pendingCelebration) {
      dispatch({ type: 'celebrate' });
      return;
    }
    dispatch({ type: 'overlay', value: 'none' });
    if (state.q?.kind === 'blindplay' && state.q.scope === 'phrase' && state.answered) {
      const nextIdx = (state.q.phraseIndex + 1) % state.q.totalPhrases;
      setBlindPieceCursor(state.q.pieceId, nextIdx);
      Progress.updateBlindPiecePrefs(state.q.pieceId, { lastPhraseIndex: nextIdx });
    }
    nextQuestion();
  }, [clearAuto, maybeAutoRamp, nextQuestion, state.answered, state.pendingCelebration, state.q]);

  const keepPracticing = useCallback(() => {
    clearAuto();
    dispatch({ type: 'overlay', value: 'none' });
  }, [clearAuto]);

  // 答对且开了自动前进时，短延迟后自己走。
  useEffect(() => {
    if (
      state.answered &&
      state.overlay === 'none' &&
      state.result?.correct === true &&
      // 排序题与盲听盲弹不自动强跳：弹完一句留在当前句复盘，方便用踏板/Tab 重弹本句或单踩下一句
      state.q?.kind !== 'rank' &&
      state.q?.kind !== 'blindplay' &&
      state.q?.kind !== 'chordtransition' &&
      state.q?.kind !== 'test' &&
      state.q?.kind !== 'sing' &&
      !state.pendingCelebration &&
      Progress.getState().settings.autoAdvance
    ) {
      autoTimer.current = window.setTimeout(() => {
        dispatch({ type: 'overlay', value: 'none' });
        nextQuestion();
      }, 1100);
      return clearAuto;
    }
    return undefined;
  }, [clearAuto, nextQuestion, state.answered, state.overlay, state.pendingCelebration, state.q, state.result]);

  useEffect(
    () => () => {
      clearAuto();
      pianoEngine.stopNow();
      pianoEngine.stopMetronome();
      midiEngine.stopNow();
    },
    [clearAuto],
  );

  // 开发期后门：让浏览器控制台与自动化脚本读到**真实领域状态**，而不是从 DOM 反推。
  // `truth()` 给出当前排序题的真实音高与正确答案（等于旧版的 window.__yueganRunner.getState().forge）。
  const devState = useRef<{
    question: Question | null;
    answered: boolean;
    rankDraft: readonly (number | null)[];
    judgment: Judgment | null;
  }>({ question: null, answered: false, rankDraft: [], judgment: null });
  devState.current = {
    question,
    answered: state.answered,
    rankDraft: state.rankDraft,
    judgment: state.judgment,
  };
  useEffect(() => {
    if (!import.meta.env.DEV) {
      return;
    }
    const handle = {
      getState: () => devState.current,
      /** 当前排序题的真实音高与正确答案（等于旧版的 window.__yueganRunner.getState().forge）。 */
      truth: () => {
        const current = devState.current.question;
        if (current === null) {
          return null;
        }
        if (current.kind === 'rank') {
          return { pitches: current.exercise.pitches, correct: correctRanks(current.exercise) };
        }
        if (current.kind === 'blindplay') {
          return { anchors: current.plan.anchors, steps: current.plan.steps };
        }
        if (current.kind === 'chordtransition') {
          return {
            anchors: current.plan.anchors,
            steps: current.plan.steps,
            chords: current.plan.chords,
          };
        }
        return null;
      },
    };
    (window as unknown as { __yueganSession?: unknown }).__yueganSession = handle;
    return () => {
      delete (window as unknown as { __yueganSession?: unknown }).__yueganSession;
    };
    // 只在挂载时注册一次；handle 内部通过 devState 读最新值，避免闭包拿到首次渲染的状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaysLeft =
    question !== null && question.kind === 'rank' ? question.replayLimit - state.replays : null;

  const goalText = useMemo(() => {
    if (
      cfg.mode === 'daily' ||
      cfg.customMidiId !== undefined ||
      cfg.pop909Id !== undefined ||
      cfg.songChordBridge === true ||
      cfg.moduleId === undefined ||
      cfg.levelIdx === undefined
    ) {
      return null;
    }
    const mod = moduleById(cfg.moduleId);
    if (mod === undefined) {
      return null;
    }
    const stats = Progress.levelStats(cfg.moduleId, cfg.levelIdx);
    if (stats.completedAt !== null) {
      return t('practice.freePractice');
    }
    const rule = levelRule(mod, cfg.levelIdx);
    const got = stats.recent.slice(-rule.window).reduce((a, b) => a + b, 0);
    const kind = mod.levels[cfg.levelIdx]?.kind;
    const goalKey = kind === 'sing' ? 'sing.goal' : kind === 'test' ? 'test.goal' : 'practice.goal';
    return t(goalKey, { need: rule.need, window: rule.window, got });
  }, [cfg.levelIdx, cfg.mode, cfg.moduleId, state.answeredCount, t]);

  const retryRepertoire = useCallback(() => {
    setRepertoireError(null);
    nextQuestion();
  }, [nextQuestion]);

  return {
    state,
    question,
    audioReady,
    loadProgress,
    repertoireLoading,
    repertoireError,
    retryRepertoire,
    started,
    start: () => {
      pianoEngine.unlock();
      setStarted(true);
    },
    play,
    replayDisabled: state.playing || (replaysLeft !== null && replaysLeft <= 0 && !state.answered),
    replaysLeft,
    choose,
    fillSlot,
    undoSlot,
    playMelodyNote,
    undoMelodyNote,
    assign,
    submitTest,
    rateSing,
    submitRank,
    submitRhythm,
    pickHarmonizeBar,
    submitHarmonize,
    canSubmitRank,
    pressBlindNote,
    releaseBlindNote,
    undoBlindNote,
    resetBlindPhrase,
    resetBlindCurrentSegment,
    hearBlindCurrentNote,
    replayBlindCurrentPhrase,
    advanceBlindNextPhrase,
    goBlindPrevPhrase,
    setBlindGuidance,
    setBlindScope,
    setBlindHandFocus,
    setBlindHandSize,
    setBlindTempo,
    setBlindAutoRamp,
    setBlindBarsPerPhrase,
    setBlindTextureMode,
    applyBlindStagePreset,
    applyBlindStitchAction,
    jumpBlindToPhrase,
    setBlindTranspose,
    setBlindPhraseRange,
    clearBlindPhraseRange,
    drillWeakBlindPhrases,
    selectBlindPhrase,
    drillBlindPhrase,
    playFullBlindDemo,
    setChordVoicingStyle,
    setChordHandsMode,
    setChordKeyRoot,
    setChordMasteryTier,
    hearCurrentChord,
    playFullChordDemo,
    jumpToChordIndex,
    stopPlayback,
    repeatBlindPhrase,
    next,
    keepPracticing,
    goalText,
  };
}

/** Daily 模式：只在已经开始过的模块里随机挑一个。 */
function pickDailyModule(): string {
  const started = MODULES.filter((mod) => Progress.moduleStarted(mod.id));
  if (started.length === 0) {
    return 'pitch';
  }
  const picked = started[Math.floor(Math.random() * started.length)];
  return picked?.id ?? 'pitch';
}

function resolveBlindErrorModeForQuestion(question: Question | null): BlindErrorMode {
  if (question === null || question.kind !== 'blindplay') {
    const settings = Progress.getState().settings;
    return effectiveBlindErrorMode(settings.blindTier, settings.blindL3ErrorMode);
  }
  const tier = Progress.getEffectiveBlindTier(question.pieceId, question.pieceHands);
  const l3Mode = Progress.getEffectiveBlindL3ErrorMode(question.pieceId);
  return effectiveBlindErrorMode(tier, l3Mode);
}

function resolveCurrentBlindPhraseIndex(
  current: BlindPlayQuestion,
  cursor?: number,
): number {
  if (current.scope === 'phrase') {
    return current.phraseIndex;
  }
  const c = cursor ?? 0;
  const seg = current.segments.find((s) => c >= s.startStep && c < s.endStep);
  if (seg !== undefined) {
    return seg.phraseIndex;
  }
  if (c >= current.plan.steps.length && current.segments.length > 0) {
    return current.segments[current.segments.length - 1]!.phraseIndex;
  }
  return current.segments[0]?.phraseIndex ?? current.phraseIndex;
}

function resolveCurrentBlindStartBar(
  current: BlindPlayQuestion,
  cursor?: number,
): number | undefined {
  const phraseIdx = resolveCurrentBlindPhraseIndex(current, cursor);
  return current.segments.find((s) => s.phraseIndex === phraseIdx)?.startBar;
}

function resolvePhraseIndexForTargetBars(
  current: BlindPlayQuestion,
  targetBars: RepertoireBarsPerPhrase,
  targetStartBar: number | undefined,
  fallbackPhraseIdx: number,
): number {
  if (current.pop909Id !== undefined && targetStartBar !== undefined) {
    const loaded = getLoadedPop909Song(current.pop909Id);
    if (loaded !== undefined) {
      const probe = buildRepertoirePracticeSession(
        loaded.performance,
        loaded.meta,
        loaded.annotation,
        {
          barsPerPhrase: targetBars,
          handFocus: current.handFocus,
          textureMode: current.textureMode ?? 'melody',
          transposeSemitones: current.transposeSemitones,
          tempoScale: current.tempoScale,
          phraseIndices: [0],
        },
      );
      const containing = probe.allSlicesMeta.find(
        (s) => targetStartBar >= s.startBar && targetStartBar <= s.endBar,
      );
      if (containing !== undefined) {
        return containing.phraseIndex;
      }
      let best = probe.allSlicesMeta[0];
      let bestDist = Infinity;
      for (const s of probe.allSlicesMeta) {
        const dist = Math.abs(s.startBar - targetStartBar);
        if (dist < bestDist) {
          bestDist = dist;
          best = s;
        }
      }
      if (best !== undefined) {
        return best.phraseIndex;
      }
    }
  }
  const oldBars = current.barsPerPhrase ?? 2;
  return Math.max(0, Math.floor((fallbackPhraseIdx * oldBars) / targetBars));
}
