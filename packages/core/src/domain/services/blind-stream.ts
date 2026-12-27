/**
 * 盲听盲弹（blindplay）的流式游标状态机与判分统计（纯领域逻辑，零浏览器 API）。
 *
 * 对标 dazidazi.com 的盲打体验，按难度梯度收起脚手架：
 *   - L1（guided）与 L2（fingering）强制卡位纠错（gate）：按错停在原地，按对才推进游标；
 *   - L3（blind）支持切换「卡位纠错（gate）」或「连续弹完（flow）」统一判分；
 *   - 双音齐奏步内不要求左右手严格的毫秒先后顺序，两只手都按下后推进下一步。
 */

import type { BlindStep } from './fingering';

export type BlindGuidanceTier = 'guided' | 'anchor' | 'fingering' | 'blind';
export type BlindErrorMode = 'gate' | 'flow';
export type BlindTimingTag = 'steady' | 'rushed' | 'dragged' | 'clipped';
export type BlindVoicingBalance = 'melody-clear' | 'balanced' | 'bass-heavy';
export type BlindPressOutcome =
  | 'hit'
  | 'partial'
  | 'miss'
  | 'recorded'
  | 'already-matched'
  | 'ignored';

export interface ActiveNotePress {
  readonly midi: number;
  readonly stepIndex: number;
  readonly downAtMs: number;
}

export interface BlindMissHint {
  readonly semitoneDelta: number;
  readonly whiteKeyDelta: number;
  readonly targetIsBlack: boolean;
  readonly playedIsBlack: boolean;
}

export interface StepNoteVelocity {
  readonly midi: number;
  readonly hand: 'L' | 'R';
  readonly velocity: number;
}

export interface BlindStreamState {
  readonly steps: readonly BlindStep[];
  readonly errorMode: BlindErrorMode;
  readonly cursor: number;
  /** 本次盲弹实际起弹的游标步索引（默认 0；未落键前跳至某小节时同步更新，以便中段起弹仅评已弹区间）。 */
  readonly startedAtStep: number;
  /** 当前步连续按错次数（每次 miss +1；游标推进、重置或跳转时归零）。 */
  readonly consecutiveMissesOnStep: number;
  /** 卡位模式下当前步已经按对的 MIDI 集合（用于双手齐奏步）。 */
  readonly currentMatchedMidis: readonly number[];
  /** 连续模式下当前步已经收集到的 MIDI 集合（用于双手齐奏步）。 */
  readonly currentPickedMidis: readonly number[];
  /** 每一步最终确认的按键 MIDI 列表。 */
  readonly playedByStep: readonly (readonly number[])[];
  /** 每一步卡位按错记录。 */
  readonly mistakesByStep: readonly (readonly number[])[];
  /** 每一步首次落键命中的时间戳（ms），用于自适应节奏稳度评估。 */
  readonly onsetMsByStep: readonly (number | null)[];
  /** 每一步实际保持按下的最久时长（ms，踩住延音时记为长保持）。 */
  readonly heldMsByStep: readonly (number | null)[];
  /** 每一步采集到的真实触键力度（1..127），用于声部平衡分析。 */
  readonly velocitiesByStep: readonly (readonly StepNoteVelocity[])[];
  /** 当前仍按住尚未抬起的琴键，用于配对 NoteOff / keyup 计算时值。 */
  readonly activePresses: readonly ActiveNotePress[];
  readonly totalMistakes: number;
  readonly completed: boolean;
  readonly lastOutcome: BlindPressOutcome | null;
  readonly lastMidi: number | null;
  readonly lastMissHint: BlindMissHint | null;
}

export interface BlindStepResult {
  readonly stepIndex: number;
  readonly targetMidis: readonly number[];
  readonly playedMidis: readonly number[];
  readonly wrongMidis: readonly number[];
  readonly clean: boolean;
  readonly skipped?: boolean;
  readonly timingTag: BlindTimingTag | null;
}

export interface BlindStreamSummaryOptions {
  /** 可选目标八分拍时长（ms，已包含 `tempoScale`）；传入后即使短句也能准确评估快慢与早松。 */
  readonly expectedEighthBeatMs?: number;
  /** 可选逐拍物理期望按键时值（ms，已包含 `tempoScale`），避免休止/跳音步被误判为 `clipped`。 */
  readonly expectedHoldMsByStep?: readonly (number | null)[];
}

export interface BlindStreamSummary {
  readonly isCorrect: boolean;
  readonly totalSteps: number;
  readonly cleanSteps: number;
  readonly totalNotes: number;
  readonly totalMistakes: number;
  readonly firstTryAccuracyPct: number;
  readonly rhythmScorePct: number | null;
  readonly meanVelocity: number | null;
  readonly voicingBalance: BlindVoicingBalance | null;
  readonly notesPerMinute: number | null;
  readonly stepResults: readonly BlindStepResult[];
}

/** L1 / L1+ 首音 / L2 强制卡位纠错；只有 L3 纯盲模式支持选择连续弹完或卡位纠错。 */
export function effectiveBlindErrorMode(
  tier: BlindGuidanceTier,
  l3ErrorMode: BlindErrorMode,
): BlindErrorMode {
  return tier === 'blind' ? l3ErrorMode : 'gate';
}

export function createBlindStreamState(
  steps: readonly BlindStep[],
  errorMode: BlindErrorMode,
): BlindStreamState {
  return {
    steps,
    errorMode,
    cursor: 0,
    startedAtStep: 0,
    consecutiveMissesOnStep: 0,
    currentMatchedMidis: [],
    currentPickedMidis: [],
    playedByStep: steps.map(() => []),
    mistakesByStep: steps.map(() => []),
    onsetMsByStep: steps.map(() => null),
    heldMsByStep: steps.map(() => null),
    velocitiesByStep: steps.map(() => []),
    activePresses: [],
    totalMistakes: 0,
    completed: steps.length === 0,
    lastOutcome: null,
    lastMidi: null,
    lastMissHint: null,
  };
}

const BLACK_CHROMA_SET = new Set([1, 3, 6, 8, 10]);

function isBlackKeyMidi(midi: number): boolean {
  return BLACK_CHROMA_SET.has(((midi % 12) + 12) % 12);
}

/** 计算两个 MIDI 音高之间带符号的白键个数差（played - target）。 */
function signedWhiteKeyDelta(targetMidi: number, playedMidi: number): number {
  if (targetMidi === playedMidi) return 0;
  const lo = Math.min(targetMidi, playedMidi);
  const hi = Math.max(targetMidi, playedMidi);
  let whites = 0;
  for (let m = lo + 1; m <= hi; m += 1) {
    if (!isBlackKeyMidi(m)) {
      whites += 1;
    }
  }
  return playedMidi > targetMidi ? whites : -whites;
}

function sameMidiSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x - y);
  const sortedB = [...b].sort((x, y) => x - y);
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false;
  }
  return true;
}

/** 处理一次琴键按下，返回下一帧不可变状态（须在 reducer 内调用以防双手同时按下丢状态）。 */
export function advanceBlindStream(
  state: BlindStreamState,
  midi: number,
  nowMs?: number,
  velocity?: number,
): BlindStreamState {
  if (state.completed || state.cursor >= state.steps.length) {
    return { ...state, lastOutcome: 'ignored', lastMidi: midi };
  }

  const step = state.steps[state.cursor];
  if (step === undefined) {
    return { ...state, lastOutcome: 'ignored', lastMidi: midi };
  }

  const targets = step.notes.map((n) => n.midi);
  const stamp = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : null;
  const clampedVel =
    velocity !== undefined && Number.isFinite(velocity)
      ? Math.max(1, Math.min(127, Math.round(velocity)))
      : 80;

  const recordOnsetAndPress = (stepIdx: number) => {
    const nextOnset =
      stamp === null
        ? state.onsetMsByStep
        : state.onsetMsByStep.map((v, i) => (i === stepIdx && v === null ? stamp : v));
    // 同音重触发时先清理并结算旧的未松键记录，防止 activePresses 跨步泄漏
    const prevSame = state.activePresses.find((p) => p.midi === midi);
    const nextHeld =
      prevSame !== undefined && stamp !== null && stamp >= prevSame.downAtMs
        ? state.heldMsByStep.map((prev, i) =>
            i === prevSame.stepIndex ? Math.max(prev ?? 0, stamp - prevSame.downAtMs) : prev,
          )
        : state.heldMsByStep;
    const withoutSame = state.activePresses.filter((p) => p.midi !== midi);
    const nextActive =
      stamp === null
        ? withoutSame
        : [...withoutSame, { midi, stepIndex: stepIdx, downAtMs: stamp }];
    const matchedNote = step.notes.find((n) => n.midi === midi);
    const hand = matchedNote?.hand ?? (midi < 60 ? 'L' : 'R');
    const nextVels = state.velocitiesByStep.map((arr, i) =>
      i === stepIdx ? [...arr, { midi, hand, velocity: clampedVel }] : arr,
    );
    return { nextOnset, nextHeld, nextActive, nextVels };
  };

  if (state.errorMode === 'gate') {
    if (state.currentMatchedMidis.includes(midi)) {
      return { ...state, lastOutcome: 'already-matched', lastMidi: midi };
    }
    if (targets.includes(midi)) {
      const { nextOnset, nextHeld, nextActive, nextVels } = recordOnsetAndPress(state.cursor);
      const nextMatched = [...state.currentMatchedMidis, midi];
      if (nextMatched.length >= targets.length) {
        const nextPlayed = state.playedByStep.map((arr, idx) =>
          idx === state.cursor ? targets : arr,
        );
        const nextCursor = state.cursor + 1;
        return {
          ...state,
          cursor: nextCursor,
          consecutiveMissesOnStep: 0,
          currentMatchedMidis: [],
          playedByStep: nextPlayed,
          onsetMsByStep: nextOnset,
          heldMsByStep: nextHeld,
          velocitiesByStep: nextVels,
          activePresses: nextActive,
          completed: nextCursor >= state.steps.length,
          lastOutcome: 'hit',
          lastMidi: midi,
          lastMissHint: null,
        };
      }
      return {
        ...state,
        currentMatchedMidis: nextMatched,
        onsetMsByStep: nextOnset,
        heldMsByStep: nextHeld,
        velocitiesByStep: nextVels,
        activePresses: nextActive,
        lastOutcome: 'partial',
        lastMidi: midi,
        lastMissHint: null,
      };
    }

    // 盲摸方向性纠偏：找到最近尚未命中的目标音，生成纯相对位移提示（不泄露音名）
    const remaining = targets.filter((m) => !state.currentMatchedMidis.includes(m));
    const pool = remaining.length > 0 ? remaining : targets;
    let closestTarget = pool[0] ?? midi;
    let bestDist = Infinity;
    for (const candidate of pool) {
      const d = Math.abs(midi - candidate);
      if (d < bestDist) {
        bestDist = d;
        closestTarget = candidate;
      }
    }
    const missHint: BlindMissHint = {
      semitoneDelta: midi - closestTarget,
      whiteKeyDelta: signedWhiteKeyDelta(closestTarget, midi),
      targetIsBlack: isBlackKeyMidi(closestTarget),
      playedIsBlack: isBlackKeyMidi(midi),
    };

    const nextMistakes = state.mistakesByStep.map((arr, idx) =>
      idx === state.cursor ? [...arr, midi] : arr,
    );
    return {
      ...state,
      consecutiveMissesOnStep: state.consecutiveMissesOnStep + 1,
      mistakesByStep: nextMistakes,
      totalMistakes: state.totalMistakes + 1,
      lastOutcome: 'miss',
      lastMidi: midi,
      lastMissHint: missHint,
    };
  }

  // flow 模式（L3 纯盲连续弹完）：不管对错，凑满本步音数就推进游标
  if (state.currentPickedMidis.includes(midi)) {
    return { ...state, lastOutcome: 'already-matched', lastMidi: midi };
  }
  const { nextOnset, nextHeld, nextActive, nextVels } = recordOnsetAndPress(state.cursor);
  const nextPicked = [...state.currentPickedMidis, midi];
  if (nextPicked.length < targets.length) {
    return {
      ...state,
      currentPickedMidis: nextPicked,
      onsetMsByStep: nextOnset,
      heldMsByStep: nextHeld,
      velocitiesByStep: nextVels,
      activePresses: nextActive,
      lastOutcome: 'partial',
      lastMidi: midi,
      lastMissHint: null,
    };
  }
  const nextPlayed = state.playedByStep.map((arr, idx) =>
    idx === state.cursor ? nextPicked : arr,
  );
  const nextCursor = state.cursor + 1;
  return {
    ...state,
    cursor: nextCursor,
    consecutiveMissesOnStep: 0,
    currentPickedMidis: [],
    playedByStep: nextPlayed,
    onsetMsByStep: nextOnset,
    heldMsByStep: nextHeld,
    velocitiesByStep: nextVels,
    activePresses: nextActive,
    completed: nextCursor >= state.steps.length,
    lastOutcome: 'recorded',
    lastMidi: midi,
    lastMissHint: null,
  };
}

/** 记录一次琴键松开时值（用于判定附点/二分等长音是否提前早松；踩住延音踏板时不判早松）。 */
export function releaseBlindStreamNote(
  state: BlindStreamState,
  midi: number,
  nowMs?: number,
  pedalHeld = false,
): BlindStreamState {
  if (state.activePresses.length === 0) {
    return state;
  }
  const matchIdx = state.activePresses.findIndex((p) => p.midi === midi);
  if (matchIdx < 0) {
    return state;
  }
  const entry = state.activePresses[matchIdx]!;
  const nextActive = state.activePresses.filter((_, i) => i !== matchIdx);
  if (nowMs === undefined || !Number.isFinite(nowMs)) {
    return {
      ...state,
      activePresses: nextActive,
    };
  }
  const rawHeld = Math.max(0, nowMs - entry.downAtMs);
  // 延音踏板踩下期间松键视为充分延音
  const effectiveHeld = pedalHeld ? Math.max(rawHeld, 4000) : rawHeld;
  const nextHeld = state.heldMsByStep.map((prev, i) =>
    i === entry.stepIndex ? Math.max(prev ?? 0, effectiveHeld) : prev,
  );
  return {
    ...state,
    heldMsByStep: nextHeld,
    activePresses: nextActive,
  };
}

/** 仅 L3 flow 模式支持撤销上一个动作，方便连续盲弹时回退微调。 */
export function undoBlindStream(state: BlindStreamState): BlindStreamState {
  if (state.completed || state.errorMode !== 'flow') {
    return state;
  }
  if (state.currentPickedMidis.length > 0) {
    const undoneMidi = state.currentPickedMidis[state.currentPickedMidis.length - 1]!;
    const nextPicked = state.currentPickedMidis.slice(0, -1);
    const nextActive = state.activePresses.filter(
      (p) => !(p.stepIndex === state.cursor && p.midi === undoneMidi),
    );
    const nextVels = state.velocitiesByStep.map((arr, idx) => {
      if (idx !== state.cursor) return arr;
      for (let k = arr.length - 1; k >= 0; k -= 1) {
        if (arr[k]!.midi === undoneMidi) {
          return arr.filter((_, j) => j !== k);
        }
      }
      return arr;
    });
    const nextOnset =
      nextPicked.length === 0
        ? state.onsetMsByStep.map((v, idx) => (idx === state.cursor ? null : v))
        : state.onsetMsByStep;
    const nextHeld =
      nextPicked.length === 0
        ? state.heldMsByStep.map((v, idx) => (idx === state.cursor ? null : v))
        : state.heldMsByStep;
    return {
      ...state,
      currentPickedMidis: nextPicked,
      onsetMsByStep: nextOnset,
      heldMsByStep: nextHeld,
      velocitiesByStep: nextVels,
      activePresses: nextActive,
      lastOutcome: null,
      lastMidi: null,
    };
  }
  if (state.cursor <= state.startedAtStep) {
    return state;
  }
  const prevCursor = state.cursor - 1;
  const nextPlayed = state.playedByStep.map((arr, idx) => (idx === prevCursor ? [] : arr));
  const nextOnset = state.onsetMsByStep.map((v, idx) => (idx === prevCursor ? null : v));
  const nextHeld = state.heldMsByStep.map((v, idx) => (idx === prevCursor ? null : v));
  const nextVels = state.velocitiesByStep.map((arr, idx) => (idx === prevCursor ? [] : arr));
  const nextActive = state.activePresses.filter((p) => p.stepIndex < prevCursor);
  return {
    ...state,
    cursor: prevCursor,
    consecutiveMissesOnStep: 0,
    playedByStep: nextPlayed,
    onsetMsByStep: nextOnset,
    heldMsByStep: nextHeld,
    velocitiesByStep: nextVels,
    activePresses: nextActive,
    lastOutcome: null,
    lastMidi: null,
  };
}

/**
 * 在流内跳转到指定游标步（支持整曲连弹时跳到下一句、退回上一句或只重弹当前这一句）。
 * 若向回跳或重置当前步，会清理 [clamped, prevCursor] 区间的落键、失误与时间戳记录，前面已完成的乐句保留不变。
 */
export function jumpBlindStreamToStep(
  state: BlindStreamState,
  targetCursor: number,
): BlindStreamState {
  if (state.steps.length === 0) {
    return state;
  }
  const clamped = Math.max(0, Math.min(state.steps.length - 1, Math.trunc(targetCursor)));
  const clearEnd = clamped <= state.cursor ? state.cursor : clamped - 1;
  const nextPlayed = state.playedByStep.map((arr, idx) =>
    idx >= clamped && idx <= clearEnd ? [] : arr,
  );
  const nextMistakes = state.mistakesByStep.map((arr, idx) =>
    idx >= clamped && idx <= clearEnd ? [] : arr,
  );
  const nextOnset = state.onsetMsByStep.map((v, idx) =>
    idx >= clamped && idx <= clearEnd ? null : v,
  );
  const nextHeld = state.heldMsByStep.map((v, idx) =>
    idx >= clamped && idx <= clearEnd ? null : v,
  );
  const nextVels = state.velocitiesByStep.map((arr, idx) =>
    idx >= clamped && idx <= clearEnd ? [] : arr,
  );
  const totalMistakes = nextMistakes.reduce((sum, arr) => sum + arr.length, 0);
  const hasPlayedBeforeJump =
    state.totalMistakes > 0 ||
    state.currentMatchedMidis.length > 0 ||
    state.currentPickedMidis.length > 0 ||
    state.playedByStep.some((arr) => arr.length > 0);
  const nextStartedAtStep =
    !state.completed && !hasPlayedBeforeJump && state.cursor === state.startedAtStep
      ? clamped
      : clamped < state.startedAtStep
        ? clamped
        : state.startedAtStep;

  return {
    ...state,
    cursor: clamped,
    startedAtStep: nextStartedAtStep,
    consecutiveMissesOnStep: 0,
    currentMatchedMidis: [],
    currentPickedMidis: [],
    playedByStep: nextPlayed,
    mistakesByStep: nextMistakes,
    onsetMsByStep: nextOnset,
    heldMsByStep: nextHeld,
    velocitiesByStep: nextVels,
    activePresses: [],
    totalMistakes,
    completed: false,
    lastOutcome: null,
    lastMidi: null,
    lastMissHint: null,
  };
}

function evaluateTimingTags(
  steps: readonly BlindStep[],
  onsetMsByStep: readonly (number | null)[],
  heldMsByStep: readonly (number | null)[],
  options?: BlindStreamSummaryOptions,
): { tags: (BlindTimingTag | null)[]; scorePct: number | null } {
  const explicitBeatMs =
    options?.expectedEighthBeatMs !== undefined &&
    Number.isFinite(options.expectedEighthBeatMs) &&
    options.expectedEighthBeatMs > 0
      ? Math.max(120, Math.min(2400, options.expectedEighthBeatMs))
      : null;

  let baselineBeatMs: number;
  if (explicitBeatMs !== null) {
    baselineBeatMs = explicitBeatMs;
  } else {
    const perBeatSamples: number[] = [];
    for (let i = 0; i < steps.length - 1; i += 1) {
      const a = onsetMsByStep[i];
      const b = onsetMsByStep[i + 1];
      if (a === null || a === undefined || b === null || b === undefined) continue;
      const dt = b - a;
      const beats = steps[i]?.durBeats ?? 1;
      if (dt >= 80 && dt <= 8000 && beats > 0) {
        perBeatSamples.push(dt / beats);
      }
    }

    if (perBeatSamples.length === 0) {
      return { tags: steps.map(() => null), scorePct: null };
    }

    perBeatSamples.sort((a, b) => a - b);
    const roughMedian = perBeatSamples[Math.floor(perBeatSamples.length / 2)] ?? 400;
    // 二次剔除超长换气离群样本，防止短句中单次停顿拉偏基准速度
    const inliers = perBeatSamples.filter(
      (s) => s >= roughMedian * 0.35 && s <= roughMedian * 3.2,
    );
    const chosen = inliers.length >= 3 ? inliers : perBeatSamples;
    baselineBeatMs = Math.max(
      120,
      Math.min(2400, chosen[Math.floor(chosen.length / 2)] ?? roughMedian),
    );
  }

  let evaluated = 0;
  let scoreSum = 0;
  const tags: (BlindTimingTag | null)[] = steps.map((step, i) => {
    const tCurr = onsetMsByStep[i];
    const tNext = onsetMsByStep[i + 1];
    const beats = step.durBeats ?? 1;
    const expectedMs = beats * baselineBeatMs;
    const explicitHold = options?.expectedHoldMsByStep?.[i];
    const targetHoldMs =
      explicitHold !== null && explicitHold !== undefined && Number.isFinite(explicitHold) && explicitHold > 0
        ? Math.min(expectedMs, explicitHold)
        : expectedMs;
    // 若物理期望按住时长显著短于 IOI（如跳音或后接休止符），不对正常松键误判 clipped
    const checkClipped = beats >= 2 && targetHoldMs >= Math.min(expectedMs, 350);

    if (tCurr !== null && tCurr !== undefined && tNext !== null && tNext !== undefined) {
      const ratio = (tNext - tCurr) / Math.max(120, expectedMs);
      evaluated += 1;
      // 剔除乐句间超长换气停顿（ratio > 3.2 不计入拖拍扣分）
      if (ratio > 3.2) {
        scoreSum += 0.9;
        return 'steady';
      }
      if (ratio < 0.62) {
        scoreSum += 0.45;
        return 'rushed';
      }
      if (ratio > 1.55) {
        scoreSum += 0.45;
        return 'dragged';
      }
      // 长音（>= 2 八分音符拍）若记录到了松键，检查是否按足期望物理时长约 42% 以上
      const held = heldMsByStep[i];
      if (checkClipped && held !== null && held !== undefined && held < targetHoldMs * 0.42) {
        scoreSum += 0.65;
        return 'clipped';
      }
      scoreSum += 1;
      return 'steady';
    }

    const held = heldMsByStep[i];
    if (checkClipped && held !== null && held !== undefined) {
      evaluated += 1;
      if (held < targetHoldMs * 0.42) {
        scoreSum += 0.65;
        return 'clipped';
      }
      scoreSum += 1;
      return 'steady';
    }

    return null;
  });

  const scorePct = evaluated === 0 ? null : Math.round((scoreSum / evaluated) * 100);
  return { tags, scorePct };
}

/** 计算整句盲弹总结（准确率、速度、自适应律动稳度、逐音对错明细）。 */
export function summarizeBlindStream(
  state: BlindStreamState,
  elapsedMs?: number,
  options?: BlindStreamSummaryOptions,
): BlindStreamSummary {
  const { tags, scorePct } = evaluateTimingTags(
    state.steps,
    state.onsetMsByStep,
    state.heldMsByStep,
    options,
  );

  const stepResults: BlindStepResult[] = state.steps.map((step, index) => {
    const targetMidis = step.notes.map((n) => n.midi);
    const playedMidis = state.playedByStep[index] ?? [];
    const wrongMidis = state.mistakesByStep[index] ?? [];
    const timingTag = tags[index] ?? null;

    if (index < state.startedAtStep && playedMidis.length === 0 && wrongMidis.length === 0) {
      return {
        stepIndex: index,
        targetMidis,
        playedMidis,
        wrongMidis,
        clean: true,
        skipped: true,
        timingTag: null,
      };
    }

    if (state.errorMode === 'gate') {
      const clean = sameMidiSet(playedMidis, targetMidis) && wrongMidis.length === 0;
      return { stepIndex: index, targetMidis, playedMidis, wrongMidis, clean, timingTag };
    }

    const clean = sameMidiSet(playedMidis, targetMidis);
    const targetSet = new Set(targetMidis);
    const flowWrong = playedMidis.filter((m) => !targetSet.has(m));
    return {
      stepIndex: index,
      targetMidis,
      playedMidis,
      wrongMidis: flowWrong,
      clean,
      timingTag,
    };
  });

  const attemptedResults = stepResults.filter((r) => !r.skipped);
  const totalSteps = attemptedResults.length;
  const cleanSteps = attemptedResults.filter((r) => r.clean).length;
  const totalNotes = attemptedResults.reduce((sum, r) => sum + r.targetMidis.length, 0);
  const totalMistakes =
    state.errorMode === 'gate'
      ? attemptedResults.reduce((sum, r) => sum + r.wrongMidis.length, 0)
      : attemptedResults.reduce(
          (sum, r) => sum + (r.clean ? 0 : Math.max(1, r.wrongMidis.length)),
          0,
        );

  const firstTryAccuracyPct =
    totalSteps === 0 ? 100 : Math.round((cleanSteps / totalSteps) * 100);

  const isCorrect = state.completed && attemptedResults.every((r) => r.clean);

  const notesPerMinute =
    elapsedMs !== undefined && elapsedMs >= 400 && totalNotes >= 2
      ? Math.min(600, Math.round((totalNotes / (elapsedMs / 1000)) * 60))
      : null;

  const allVels = state.velocitiesByStep.flat();
  const hasRealDynamicVels = allVels.some((v) => v.velocity !== 80);
  const meanVelocity =
    allVels.length > 0 && hasRealDynamicVels
      ? Math.round(allVels.reduce((s, v) => s + v.velocity, 0) / allVels.length)
      : null;

  const lhVels = allVels.filter((v) => v.hand === 'L').map((v) => v.velocity);
  const rhVels = allVels.filter((v) => v.hand === 'R').map((v) => v.velocity);
  let voicingBalance: BlindVoicingBalance | null = null;
  if (hasRealDynamicVels && lhVels.length >= 3 && rhVels.length >= 3) {
    const lhMean = lhVels.reduce((s, v) => s + v, 0) / lhVels.length;
    const rhMean = rhVels.reduce((s, v) => s + v, 0) / rhVels.length;
    const diff = rhMean - lhMean;
    voicingBalance = diff >= 6 ? 'melody-clear' : diff >= -6 ? 'balanced' : 'bass-heavy';
  }

  return {
    isCorrect,
    totalSteps,
    cleanSteps,
    totalNotes,
    totalMistakes,
    firstTryAccuracyPct,
    rhythmScorePct: scorePct,
    meanVelocity,
    voicingBalance,
    notesPerMinute,
    stepResults,
  };
}

/**
 * 构建中音区温暖的调性锚定终止式和弦序列（[I, V, I] 或小调 [i, V, i]），
 * 所有和弦音均规范在舒适的中音钢琴音区（MIDI 48..72），供盲听开弹前建立调性主音感。
 */
export function buildCadenceAnchorMidis(
  keyRoot: number,
  isMinor = false,
): readonly (readonly number[])[] {
  let root = Number.isFinite(keyRoot) ? Math.round(keyRoot) : 60;
  while (root - 5 < 48) root += 12;
  while (root + 7 > 72) root -= 12;
  const third = isMinor ? 3 : 4;
  const tonic: readonly number[] = [root, root + third, root + 7];
  const dominant: readonly number[] = [root - 5, root - 1, root + 2];
  return [tonic, dominant, tonic];
}
