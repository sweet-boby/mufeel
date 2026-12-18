/**
 * 流行歌曲五步学习法——不卡顿节奏流式伴奏评估器（Flow Evaluator，纯领域逻辑，零浏览器 API）。
 *
 * 设计要点：
 *   1. 绝不卡顿等待：错音记录 `wrongNoteCount`、漏拍自动标 `'miss'`，播放时钟永远顺滑前行；
 *   2. 120ms 滚动和弦音簇匹配窗口（`CLUSTER_WINDOW_MS = 120`）：双手/多指齐奏不必同毫秒落下；
 *   3. 宽容模式（`forgiving: true`）支持同音高八度/等音级匹配（pitch-class match）；
 *   4. 实时追踪连续弹对小节数（`streakBars`）与最弱段落（`weakestBlockId`）。
 */

import type { GrooveArrangement } from './groove-arranger';

export type FlowVerdict = 'perfect' | 'early' | 'late' | 'miss';

export interface FlowSlotResult {
  readonly slotIndex: number;
  readonly barIndex: number;
  readonly blockId: string;
  readonly expectedMidis: readonly number[];
  readonly matchedMidis: readonly number[];
  readonly verdict: FlowVerdict | null;
  readonly timingErrorMs: number | null;
}

export interface FlowClusterHit {
  readonly midi: number;
  readonly atMs: number;
}

export interface FlowSessionState {
  readonly slots: readonly FlowSlotResult[];
  readonly nextUnresolvedSlotIndex: number;
  readonly pendingCluster: readonly FlowClusterHit[];
  readonly currentStreakBars: number;
  readonly bestStreakBars: number;
  readonly lastResolvedBarIndex: number;
  readonly wrongNoteCount: number;
  readonly completed: boolean;
}

export interface FlowHitFeedback {
  readonly verdict: FlowVerdict | 'wrong-note' | 'ignored';
  readonly slotIndex: number | null;
  readonly timingErrorMs: number | null;
  readonly matchedMidi: number | null;
  readonly isSlotComplete: boolean;
}

export interface FlowSummary {
  readonly accuracyPct: number;
  readonly rhythmPct: number;
  readonly streakBars: number;
  readonly avgTimingBiasMs: number;
  readonly weakestBlockId: string | null;
  readonly blockAccuracy: Readonly<Record<string, number>>;
  readonly totalSlots: number;
  readonly resolvedSlots: number;
  readonly perfectCount: number;
  readonly earlyCount: number;
  readonly lateCount: number;
  readonly missCount: number;
}

export interface FlowEvaluateOptions {
  readonly forgiving?: boolean | undefined;
  readonly perfectWindowMs?: number | undefined;
  readonly hitWindowMs?: number | undefined;
}

const CLUSTER_WINDOW_MS = 120;
const DEFAULT_PERFECT_WINDOW_MS = 120;
const DEFAULT_HIT_WINDOW_MS = 280;

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function classifyTimingVerdict(timingErrorMs: number, perfectWindowMs: number): FlowVerdict {
  if (Math.abs(timingErrorMs) <= perfectWindowMs) return 'perfect';
  return timingErrorMs < 0 ? 'early' : 'late';
}

function findMatchingExpectedMidi(
  expectedMidis: readonly number[],
  matchedMidis: readonly number[],
  playedMidi: number,
  forgiving: boolean,
): number | null {
  const matchedSet = new Set(matchedMidis);
  for (const exp of expectedMidis) {
    if (!matchedSet.has(exp) && exp === playedMidi) {
      return exp;
    }
  }
  if (forgiving) {
    const playedPc = mod12(playedMidi);
    for (const exp of expectedMidis) {
      if (!matchedSet.has(exp) && mod12(exp) === playedPc) {
        return exp;
      }
    }
  }
  return null;
}

function recomputeBarStreaks(
  slots: readonly FlowSlotResult[],
): {
  readonly currentStreakBars: number;
  readonly bestStreakBars: number;
  readonly lastResolvedBarIndex: number;
} {
  const byBar = new Map<number, FlowSlotResult[]>();
  const barOrder: number[] = [];
  for (const sl of slots) {
    let list = byBar.get(sl.barIndex);
    if (list === undefined) {
      list = [];
      byBar.set(sl.barIndex, list);
      barOrder.push(sl.barIndex);
    }
    list.push(sl);
  }

  let currentStreak = 0;
  let bestStreak = 0;
  let lastResolvedBarIndex = -1;

  for (const barIdx of barOrder) {
    const barSlots = byBar.get(barIdx)!;
    const allResolved = barSlots.every((s) => s.verdict !== null);
    if (!allResolved) break;
    lastResolvedBarIndex = barIdx;
    const hasMiss = barSlots.some((s) => s.verdict === 'miss');
    if (hasMiss) {
      currentStreak = 0;
    } else {
      currentStreak += 1;
      if (currentStreak > bestStreak) {
        bestStreak = currentStreak;
      }
    }
  }

  return { currentStreakBars: currentStreak, bestStreakBars: bestStreak, lastResolvedBarIndex };
}

function nextUnresolvedIndex(slots: readonly FlowSlotResult[]): number {
  for (let i = 0; i < slots.length; i += 1) {
    if (slots[i]!.verdict === null) return i;
  }
  return slots.length;
}

/**
 * 创建 `FlowSessionState` 初始状态。
 */
export function createFlowSession(arrangement: GrooveArrangement): FlowSessionState {
  const slots: FlowSlotResult[] = arrangement.slots.map((slot) => ({
    slotIndex: slot.slotIndex,
    barIndex: slot.barIndex,
    blockId: slot.blockId,
    expectedMidis: slot.allMidis,
    matchedMidis: [],
    verdict: null,
    timingErrorMs: null,
  }));

  return {
    slots,
    nextUnresolvedSlotIndex: 0,
    pendingCluster: [],
    currentStreakBars: 0,
    bestStreakBars: 0,
    lastResolvedBarIndex: -1,
    wrongNoteCount: 0,
    completed: slots.length === 0,
  };
}

/**
 * 推进播放时钟，将已超过 `startMs + hitWindowMs` 且未命中的槽位标记为 `'miss'`，
 * 并自动更新小节连击与完成状态。
 */
export function advanceFlowClock(
  state: FlowSessionState,
  arrangement: GrooveArrangement,
  songElapsedMs: number,
  options?: Pick<FlowEvaluateOptions, 'hitWindowMs'>,
): FlowSessionState {
  const hitWindowMs = options?.hitWindowMs ?? DEFAULT_HIT_WINDOW_MS;
  let changed = false;

  const updatedSlots = state.slots.map((res, idx) => {
    if (res.verdict !== null) return res;
    const slot = arrangement.slots[idx];
    if (slot === undefined) return res;
    if (songElapsedMs > slot.startMs + hitWindowMs) {
      changed = true;
      // 若已命中部分音符但超时未弹齐，仅当完全未命中时标 'miss'，部分命中保留其已判 timing
      if (res.matchedMidis.length === 0) {
        return { ...res, verdict: 'miss' as const };
      }
      return {
        ...res,
        verdict: classifyTimingVerdict(res.timingErrorMs ?? 0, DEFAULT_PERFECT_WINDOW_MS),
      };
    }
    return res;
  });

  if (!changed) {
    return state;
  }

  const streaks = recomputeBarStreaks(updatedSlots);
  const nextIdx = nextUnresolvedIndex(updatedSlots);
  const completed = nextIdx >= updatedSlots.length;

  return {
    ...state,
    slots: updatedSlots,
    nextUnresolvedSlotIndex: nextIdx,
    currentStreakBars: streaks.currentStreakBars,
    bestStreakBars: Math.max(state.bestStreakBars, streaks.bestStreakBars),
    lastResolvedBarIndex: streaks.lastResolvedBarIndex,
    completed,
  };
}

/**
 * 处理 Flow 模式下的一次实时琴键按下（永不阻塞播放推进）。
 */
export function recordFlowNoteOn(
  state: FlowSessionState,
  arrangement: GrooveArrangement,
  midi: number,
  songElapsedMs: number,
  options?: FlowEvaluateOptions,
): {
  readonly state: FlowSessionState;
  readonly feedback: FlowHitFeedback;
} {
  const forgiving = options?.forgiving ?? false;
  const perfectWindowMs = options?.perfectWindowMs ?? DEFAULT_PERFECT_WINDOW_MS;
  const hitWindowMs = options?.hitWindowMs ?? DEFAULT_HIT_WINDOW_MS;

  const clocked = advanceFlowClock(state, arrangement, songElapsedMs, { hitWindowMs });
  if (clocked.completed) {
    return {
      state: clocked,
      feedback: {
        verdict: 'ignored',
        slotIndex: null,
        timingErrorMs: null,
        matchedMidi: null,
        isSlotComplete: false,
      },
    };
  }

  // 仅保留尚未被任何槽位消耗的 120ms 滚动候选音簇
  const priorCluster = clocked.pendingCluster.filter(
    (c) => songElapsedMs - c.atMs <= CLUSTER_WINDOW_MS,
  );

  // 在命中窗 [startMs - hitWindowMs, startMs + hitWindowMs] 内寻找最佳待匹配槽位
  let targetSlotIdx: number | null = null;
  let matchedExpectedMidi: number | null = null;
  let bestDistance = Infinity;

  for (let i = clocked.nextUnresolvedSlotIndex; i < clocked.slots.length; i += 1) {
    const slotMeta = arrangement.slots[i];
    const slotRes = clocked.slots[i];
    if (slotMeta === undefined || slotRes === undefined) continue;
    if (slotRes.verdict !== null && slotRes.matchedMidis.length >= slotRes.expectedMidis.length) {
      continue;
    }

    const delta = songElapsedMs - slotMeta.startMs;
    if (delta < -hitWindowMs) break;
    if (delta > hitWindowMs) continue;

    const match = findMatchingExpectedMidi(
      slotRes.expectedMidis,
      slotRes.matchedMidis,
      midi,
      forgiving,
    );
    if (match !== null) {
      const dist = Math.abs(delta);
      if (dist < bestDistance) {
        bestDistance = dist;
        targetSlotIdx = i;
        matchedExpectedMidi = match;
      }
    }
  }

  if (targetSlotIdx === null || matchedExpectedMidi === null) {
    return {
      state: {
        ...clocked,
        pendingCluster: [...priorCluster, { midi, atMs: songElapsedMs }],
        wrongNoteCount: clocked.wrongNoteCount + 1,
      },
      feedback: {
        verdict: 'wrong-note',
        slotIndex: null,
        timingErrorMs: null,
        matchedMidi: null,
        isSlotComplete: false,
      },
    };
  }

  const targetMeta = arrangement.slots[targetSlotIdx]!;
  const targetRes = clocked.slots[targetSlotIdx]!;

  // 若 priorCluster 中有未被消耗的早到同簇音符，也一并匹配并从待消耗池移除
  const nextMatched = [...targetRes.matchedMidis, matchedExpectedMidi];
  let firstHitTimingMs =
    targetRes.timingErrorMs ?? Math.round(songElapsedMs - targetMeta.startMs);
  const remainingCluster: FlowClusterHit[] = [];

  for (const clusterHit of priorCluster) {
    if (Math.abs(songElapsedMs - clusterHit.atMs) <= CLUSTER_WINDOW_MS) {
      const bonusMatch = findMatchingExpectedMidi(
        targetRes.expectedMidis,
        nextMatched,
        clusterHit.midi,
        forgiving,
      );
      if (bonusMatch !== null) {
        nextMatched.push(bonusMatch);
        if (targetRes.timingErrorMs === null) {
          const clusterErr = Math.round(clusterHit.atMs - targetMeta.startMs);
          if (Math.abs(clusterErr) <= hitWindowMs) {
            firstHitTimingMs = clusterErr;
          }
        }
        continue;
      }
    }
    remainingCluster.push(clusterHit);
  }

  const isSlotComplete = nextMatched.length >= targetRes.expectedMidis.length;
  const slotVerdict = classifyTimingVerdict(firstHitTimingMs, perfectWindowMs);

  const updatedSlots = clocked.slots.map((res, idx) =>
    idx === targetSlotIdx
      ? {
          ...res,
          matchedMidis: nextMatched,
          timingErrorMs: firstHitTimingMs,
          verdict: isSlotComplete ? slotVerdict : res.verdict,
        }
      : res,
  );

  const streaks = recomputeBarStreaks(updatedSlots);
  const nextIdx = nextUnresolvedIndex(updatedSlots);
  const completed = nextIdx >= updatedSlots.length;

  return {
    state: {
      ...clocked,
      slots: updatedSlots,
      nextUnresolvedSlotIndex: nextIdx,
      pendingCluster: remainingCluster,
      currentStreakBars: streaks.currentStreakBars,
      bestStreakBars: Math.max(clocked.bestStreakBars, streaks.bestStreakBars),
      lastResolvedBarIndex: streaks.lastResolvedBarIndex,
      completed,
    },
    feedback: {
      verdict: slotVerdict,
      slotIndex: targetSlotIdx,
      timingErrorMs: firstHitTimingMs,
      matchedMidi: matchedExpectedMidi,
      isSlotComplete,
    },
  };
}

/**
 * 汇总整轮 Flow 伴奏表现：命中率、节奏精准度、最佳连续小节数、时序偏差与最弱段落。
 */
export function summarizeFlowSession(
  state: FlowSessionState,
  arrangement: GrooveArrangement,
): FlowSummary {
  const totalSlots = state.slots.length;
  if (totalSlots === 0) {
    return {
      accuracyPct: 100,
      rhythmPct: 100,
      streakBars: 0,
      avgTimingBiasMs: 0,
      weakestBlockId: null,
      blockAccuracy: {},
      totalSlots: 0,
      resolvedSlots: 0,
      perfectCount: 0,
      earlyCount: 0,
      lateCount: 0,
      missCount: 0,
    };
  }

  let perfectCount = 0;
  let earlyCount = 0;
  let lateCount = 0;
  let missCount = 0;
  let resolvedSlots = 0;
  let timingSum = 0;
  let timingCount = 0;

  const blockTotals = new Map<string, { hit: number; total: number }>();

  for (let i = 0; i < state.slots.length; i += 1) {
    const sl = state.slots[i]!;
    const blockId = arrangement.slots[i]?.blockId ?? sl.blockId;
    const stats = blockTotals.get(blockId) ?? { hit: 0, total: 0 };
    stats.total += 1;

    if (sl.verdict !== null) {
      resolvedSlots += 1;
      if (sl.verdict === 'perfect') {
        perfectCount += 1;
        stats.hit += 1;
      } else if (sl.verdict === 'early') {
        earlyCount += 1;
        stats.hit += 1;
      } else if (sl.verdict === 'late') {
        lateCount += 1;
        stats.hit += 1;
      } else {
        missCount += 1;
      }
    } else if (sl.matchedMidis.length > 0) {
      stats.hit += 1;
    }

    if (sl.timingErrorMs !== null) {
      timingSum += sl.timingErrorMs;
      timingCount += 1;
    }

    blockTotals.set(blockId, stats);
  }

  const hitSlots = perfectCount + earlyCount + lateCount;
  const accuracyPct = Math.round((hitSlots / totalSlots) * 100);
  const rhythmScore =
    perfectCount * 1.0 + (earlyCount + lateCount) * 0.65;
  const rhythmPct = Math.round((rhythmScore / totalSlots) * 100);
  const avgTimingBiasMs =
    timingCount > 0 ? Math.round(timingSum / timingCount) : 0;

  const blockAccuracy: Record<string, number> = {};
  let weakestBlockId: string | null = null;
  let weakestPct = Infinity;

  for (const [blockId, stats] of blockTotals) {
    const pct = stats.total > 0 ? Math.round((stats.hit / stats.total) * 100) : 100;
    blockAccuracy[blockId] = pct;
    if (pct < weakestPct) {
      weakestPct = pct;
      weakestBlockId = blockId;
    }
  }

  return {
    accuracyPct,
    rhythmPct,
    streakBars: state.bestStreakBars,
    avgTimingBiasMs,
    weakestBlockId,
    blockAccuracy,
    totalSlots,
    resolvedSlots,
    perfectCount,
    earlyCount,
    lateCount,
    missCount,
  };
}
