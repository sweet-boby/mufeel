/**
 * 流行歌曲五步学习法——律动编曲器（纯领域逻辑，零浏览器 API）。
 *
 * 核心职责：
 *   1. 通过 `planChordTransitionDrill`（`keyRoot = blueprint.effectiveKeyRoot`）求解平滑转位把位，
 *      保证 Step 1 和弦过渡练习的手型与 Step 2/3/4 伴奏槽位手型完全一致；
 *   2. 支持 6 种演奏律动（`step2-whole` / `step2-quarter` / `ballad-arp-158` / `pop-syncopated` / `waltz-34` / `section-dynamic`），
 *      完整兼容 3/4 与 6/8 拍曲目；
 *   3. 自动前置一小节倒拍预备拍（count-in），统一平移 `slots`、`drumHits`、`melodyEvents`、`pedalChangeTimesMs`；
 *   4. 对每个槽位硬性校验解剖学跨度（`STRICT_PAIR_MAX`）与双手不交叉约束（`max(LH) <= min(RH) - 2`）。
 */

import {
  planChordTransitionDrill,
  type PlannedChordNode,
} from './chord-transitions';
import {
  buildHandAnchor,
  type BlindStep,
  type FingerNoteTarget,
  type HandAnchor,
} from './fingering';
import {
  solveAnatomicalChordFingering,
  type RepertoireMusicalSection,
} from './open-repertoire';
import type { SongBlueprint, SongBlock, SongChordSpan } from './song-blueprint';

export type GroovePatternId =
  | 'step2-whole'
  | 'step2-quarter'
  | 'ballad-arp-158'
  | 'pop-syncopated'
  | 'waltz-34'
  | 'section-dynamic';

export type AppliedGrooveId = Exclude<GroovePatternId, 'section-dynamic'>;

export interface DrumHitEvent {
  readonly atSec: number;
  readonly kind: 'kick' | 'snare' | 'hihat' | 'count-accent' | 'count-click';
  readonly vel: number;
}

export interface GrooveBeatSlot {
  readonly slotIndex: number;
  readonly blockId: string;
  readonly section: RepertoireMusicalSection;
  readonly barIndex: number;
  readonly beatInBar: number;
  readonly startSec: number;
  readonly durSec: number;
  readonly startMs: number;
  readonly durMs: number;
  readonly chordSpanIndex: number;
  readonly chordNode: PlannedChordNode;
  readonly lhMidis: readonly number[];
  readonly rhMidis: readonly number[];
  readonly allMidis: readonly number[];
  readonly step: BlindStep;
  readonly pedalAction: 'lift-press' | 'hold' | 'none';
  readonly appliedGroove: AppliedGrooveId;
  readonly isDownbeat: boolean;
}

export interface GrooveArrangement {
  readonly grooveId: GroovePatternId;
  readonly bpm: number;
  readonly beatsPerBar: number;
  readonly tempoScale: number;
  readonly countInSec: number;
  readonly totalDurationSec: number;
  readonly totalDurationMs: number;
  readonly slots: readonly GrooveBeatSlot[];
  readonly anchors: readonly HandAnchor[];
  readonly keyRange: readonly [number, number];
  readonly drumHits: readonly DrumHitEvent[];
  readonly melodyEvents: readonly {
    readonly midi: number;
    readonly atSec: number;
    readonly durSec: number;
    readonly vel: number;
  }[];
  readonly pedalChangeTimesMs: readonly number[];
}

export interface ArrangeSongGrooveOptions {
  readonly grooveId: GroovePatternId;
  readonly blockIds?: readonly string[] | undefined;
  readonly tempoScale?: number | undefined;
  readonly includeCountIn?: boolean | undefined;
  readonly handsMode?: 'both' | 'rh' | 'lh' | undefined;
}

const MIN_PIANO_MIDI = 21;
const MAX_PIANO_MIDI = 108;

function resolveAppliedGroove(
  grooveId: GroovePatternId,
  section: RepertoireMusicalSection,
  beatsPerBar: number,
): AppliedGrooveId {
  if (grooveId !== 'section-dynamic') {
    if ((beatsPerBar === 3 || beatsPerBar === 6) && grooveId !== 'step2-whole' && grooveId !== 'step2-quarter') {
      return 'waltz-34';
    }
    return grooveId;
  }
  if (beatsPerBar === 3 || beatsPerBar === 6) {
    return 'waltz-34';
  }
  switch (section) {
    case 'intro':
    case 'outro':
      return 'step2-whole';
    case 'verse':
      return 'ballad-arp-158';
    case 'chorus':
      return 'pop-syncopated';
    case 'interlude':
      return 'step2-quarter';
  }
}

function buildPlannedChordNodesForSpans(
  spans: readonly SongChordSpan[],
  effectiveKeyRoot: number,
): readonly PlannedChordNode[] {
  if (spans.length === 0) return [];

  // 先建立 Step 1 代表和弦序列的参考把位映射，再逐段通过 planChordTransitionDrill 求解平滑连接
  const uniqueRuns: { symbol: string; spanIndices: number[] }[] = [];
  for (let i = 0; i < spans.length; i += 1) {
    const sym = spans[i]!.simplifiedSymbol;
    const prev = uniqueRuns[uniqueRuns.length - 1];
    if (prev !== undefined && prev.symbol === sym) {
      prev.spanIndices.push(i);
    } else {
      uniqueRuns.push({ symbol: sym, spanIndices: [i] });
    }
  }

  const result = new Array<PlannedChordNode>(spans.length);
  const CHUNK_SIZE = 16;

  for (let start = 0; start < uniqueRuns.length; start += CHUNK_SIZE) {
    const slice = uniqueRuns.slice(start, start + CHUNK_SIZE);
    const symbols = slice.map((r) => r.symbol);
    const drill = planChordTransitionDrill({
      rawChordSymbols: symbols,
      keyRoot: effectiveKeyRoot,
      voicingStyle: 'smooth',
      handsMode: 'both-pop',
      loops: 1,
    });
    for (let j = 0; j < slice.length; j += 1) {
      const node = drill.chords[Math.min(j, drill.chords.length - 1)]!;
      for (const spanIdx of slice[j]!.spanIndices) {
        result[spanIdx] = node;
      }
    }
  }

  return result;
}

function enforceHandsSeparationAndFingering(
  rawLh: readonly number[],
  rawRh: readonly number[],
  durBeats: number,
): {
  readonly lhMidis: readonly number[];
  readonly rhMidis: readonly number[];
  readonly step: BlindStep;
} {
  let lh = [...new Set(rawLh)].sort((a, b) => a - b);
  let rh = [...new Set(rawRh)].sort((a, b) => a - b);

  if (lh.length > 0 && rh.length > 0) {
    while (lh.length > 0 && lh[lh.length - 1]! > rh[0]! - 2) {
      if (lh.length > 1) {
        lh.pop();
      } else if (lh[0]! - 12 >= MIN_PIANO_MIDI) {
        lh[0] = lh[0]! - 12;
      } else if (rh[rh.length - 1]! + 12 <= MAX_PIANO_MIDI) {
        rh = rh.map((m) => m + 12);
      } else {
        lh = [];
      }
    }
  }

  const lhTargets: readonly FingerNoteTarget[] =
    lh.length > 0 ? solveAnatomicalChordFingering('L', lh) : [];
  const rhTargets: readonly FingerNoteTarget[] =
    rh.length > 0 ? solveAnatomicalChordFingering('R', rh) : [];

  const finalLh = lhTargets.map((t) => t.midi);
  const finalRh = rhTargets.map((t) => t.midi);
  const step: BlindStep = {
    notes: [...lhTargets, ...rhTargets],
    durBeats,
  };

  return { lhMidis: finalLh, rhMidis: finalRh, step };
}

interface RawPatternSubSlot {
  readonly offsetBeats: number;
  readonly durBeats: number;
  readonly lh: readonly number[];
  readonly rh: readonly number[];
}

function generatePatternSubSlots(
  appliedGroove: AppliedGrooveId,
  chordNode: PlannedChordNode,
  beatDur: number,
  beatsPerBar: number,
  handsMode: 'both' | 'rh' | 'lh',
): readonly RawPatternSubSlot[] {
  const lhBase = chordNode.lhAssignments.map((a) => a.midi);
  const rhBase = chordNode.rhAssignments.map((a) => a.midi);
  const rootMidi = lhBase[0] ?? Math.max(MIN_PIANO_MIDI, (rhBase[0] ?? 60) - 12);
  const rhFloor = rhBase[0] ?? rootMidi + 14;
  const candidateFifth = lhBase[1] ?? rootMidi + 7;
  const fifthMidi = candidateFifth <= rhFloor - 2 ? candidateFifth : rootMidi;
  const candidateOctave = rootMidi + 12;
  const octaveMidi = candidateOctave <= rhFloor - 2 ? candidateOctave : fifthMidi;

  const subSlots: RawPatternSubSlot[] = [];

  if (appliedGroove === 'step2-whole') {
    subSlots.push({
      offsetBeats: 0,
      durBeats: beatDur,
      lh: lhBase,
      rh: rhBase,
    });
  } else if (appliedGroove === 'step2-quarter') {
    const count = Math.max(1, Math.floor(beatDur));
    for (let b = 0; b < count; b += 1) {
      const nextB = b + 1 < count ? b + 1 : beatDur;
      subSlots.push({
        offsetBeats: b,
        durBeats: Math.max(0.5, nextB - b),
        lh: b === 0 ? lhBase : [],
        rh: rhBase,
      });
    }
  } else if (appliedGroove === 'waltz-34') {
    if (beatsPerBar === 6 && beatDur >= 5) {
      const pattern = [
        { off: 0, dur: 1, lh: [rootMidi], rh: rhBase },
        { off: 1, dur: 1, lh: [], rh: rhBase },
        { off: 2, dur: 1, lh: [], rh: rhBase },
        { off: 3, dur: 1, lh: [fifthMidi], rh: rhBase },
        { off: 4, dur: 1, lh: [], rh: rhBase },
        { off: 5, dur: Math.max(0.5, beatDur - 5), lh: [], rh: rhBase },
      ];
      for (const p of pattern) {
        subSlots.push({ offsetBeats: p.off, durBeats: p.dur, lh: p.lh, rh: p.rh });
      }
    } else {
      const count = Math.max(1, Math.floor(beatDur));
      for (let b = 0; b < count; b += 1) {
        const nextB = b + 1 < count ? b + 1 : beatDur;
        subSlots.push({
          offsetBeats: b,
          durBeats: Math.max(0.5, nextB - b),
          lh: b === 0 ? [rootMidi] : [],
          rh: b === 0 ? (handsMode === 'rh' ? rhBase : []) : rhBase,
        });
      }
    }
  } else if (appliedGroove === 'ballad-arp-158') {
    if (beatDur >= 3.5) {
      subSlots.push(
        { offsetBeats: 0, durBeats: 1, lh: [rootMidi], rh: rhBase },
        { offsetBeats: 1, durBeats: 1, lh: [fifthMidi], rh: [] },
        { offsetBeats: 2, durBeats: 1, lh: [octaveMidi], rh: rhBase.slice(0, 2) },
        { offsetBeats: 3, durBeats: Math.max(0.5, beatDur - 3), lh: [fifthMidi], rh: rhBase.slice(-1) },
      );
    } else if (beatDur >= 1.8) {
      subSlots.push(
        { offsetBeats: 0, durBeats: 1, lh: [rootMidi], rh: rhBase },
        { offsetBeats: 1, durBeats: Math.max(0.5, beatDur - 1), lh: [fifthMidi], rh: [] },
      );
    } else {
      subSlots.push({
        offsetBeats: 0,
        durBeats: beatDur,
        lh: [rootMidi],
        rh: rhBase,
      });
    }
  } else {
    // 'pop-syncopated'
    if (beatDur >= 3.5) {
      subSlots.push(
        { offsetBeats: 0, durBeats: 1.5, lh: lhBase, rh: rhBase },
        { offsetBeats: 1.5, durBeats: 1, lh: [], rh: rhBase },
        { offsetBeats: 2.5, durBeats: 1, lh: [rootMidi], rh: [] },
        { offsetBeats: 3.5, durBeats: Math.max(0.5, beatDur - 3.5), lh: [], rh: rhBase },
      );
    } else if (beatDur >= 1.8) {
      subSlots.push(
        { offsetBeats: 0, durBeats: 1.5, lh: lhBase, rh: rhBase },
        { offsetBeats: 1.5, durBeats: Math.max(0.5, beatDur - 1.5), lh: [], rh: rhBase },
      );
    } else {
      subSlots.push({
        offsetBeats: 0,
        durBeats: beatDur,
        lh: lhBase,
        rh: rhBase,
      });
    }
  }

  // 根据 handsMode 兜底确保目标手每个槽位均非空
  return subSlots.map((sub, idx) => {
    if (handsMode === 'rh') {
      const rhFallback =
        sub.rh.length > 0
          ? sub.rh
          : rhBase.length > 0
            ? [rhBase[idx % rhBase.length]!]
            : [rootMidi + 12];
      return { ...sub, lh: [], rh: rhFallback };
    }
    if (handsMode === 'lh') {
      const lhFallback =
        sub.lh.length > 0
          ? sub.lh
          : idx % 2 === 1
            ? [fifthMidi]
            : [rootMidi];
      return { ...sub, lh: lhFallback, rh: [] };
    }
    if (sub.lh.length === 0 && sub.rh.length === 0) {
      return { ...sub, lh: [rootMidi], rh: rhBase };
    }
    return sub;
  });
}

/**
 * 将 `SongBlueprint` 编排为可实时跟弹、附带预备拍、鼓点与踏板时序的 `GrooveArrangement`。
 */
export function arrangeSongGroove(
  blueprint: SongBlueprint,
  options: ArrangeSongGrooveOptions,
): GrooveArrangement {
  const tempoScale =
    options.tempoScale !== undefined &&
    Number.isFinite(options.tempoScale) &&
    options.tempoScale > 0
      ? options.tempoScale
      : 1;
  const includeCountIn = options.includeCountIn !== false;
  const handsMode = options.handsMode ?? 'both';
  const effectiveBpm = blueprint.bpm * tempoScale;
  const beatsPerBar = blueprint.beatsPerBar;
  const beatSec = 60 / effectiveBpm;
  const countInSec = includeCountIn ? beatsPerBar * beatSec : 0;

  let selectedBlocks: readonly SongBlock[];
  if (options.blockIds !== undefined && options.blockIds.length > 0) {
    const wanted = new Set(options.blockIds);
    selectedBlocks = blueprint.blocks.filter((b) => wanted.has(b.blockId));
    if (selectedBlocks.length === 0) {
      selectedBlocks = blueprint.blocks;
    }
  } else {
    selectedBlocks = blueprint.blocks;
  }

  // 计算所选段落到虚拟时间轴（0 起算，再统一叠加 countInSec）的平移映射
  const blockVirtualOffsetRawSec: number[] = [];
  let cursorRawSec = 0;
  for (let i = 0; i < selectedBlocks.length; i += 1) {
    const blk = selectedBlocks[i]!;
    if (i === 0) {
      blockVirtualOffsetRawSec.push(0);
    } else {
      const prev = selectedBlocks[i - 1]!;
      const isContig =
        blk.orderIndex === prev.orderIndex + 1 &&
        Math.abs(blk.startSec - prev.endSec) <= 0.08;
      if (isContig) {
        blockVirtualOffsetRawSec.push(blockVirtualOffsetRawSec[i - 1]! + (blk.startSec - prev.startSec));
      } else {
        blockVirtualOffsetRawSec.push(cursorRawSec);
      }
    }
    cursorRawSec =
      blockVirtualOffsetRawSec[i]! + Math.max(0.2, blk.endSec - blk.startSec);
  }

  interface SpanWithBlock {
    readonly span: SongChordSpan;
    readonly block: SongBlock;
    readonly blockVirtualStartRawSec: number;
  }

  const orderedSpans: SpanWithBlock[] = [];
  for (let i = 0; i < selectedBlocks.length; i += 1) {
    const blk = selectedBlocks[i]!;
    const vStart = blockVirtualOffsetRawSec[i]!;
    for (const sp of blk.chordSpans) {
      orderedSpans.push({
        span: sp,
        block: blk,
        blockVirtualStartRawSec: vStart,
      });
    }
  }

  const plannedNodes = buildPlannedChordNodesForSpans(
    orderedSpans.map((o) => o.span),
    blueprint.effectiveKeyRoot,
  );

  const slots: GrooveBeatSlot[] = [];
  const pedalChangeTimesMs: number[] = [];
  const drumHits: DrumHitEvent[] = [];

  if (includeCountIn) {
    for (let b = 0; b < beatsPerBar; b += 1) {
      drumHits.push({
        atSec: b * beatSec,
        kind: b === 0 ? 'count-accent' : 'count-click',
        vel: b === 0 ? 0.92 : 0.65,
      });
    }
  }

  // 按所选段落小节生成鼓点
  for (let i = 0; i < selectedBlocks.length; i += 1) {
    const blk = selectedBlocks[i]!;
    const blkDurScaledSec = Math.max(0.2, blk.endSec - blk.startSec) / tempoScale;
    const blkStartSec = countInSec + blockVirtualOffsetRawSec[i]! / tempoScale;
    const barScaledDur = blkDurScaledSec / Math.max(1, blk.barCount);

    for (let b = 0; b < blk.barCount; b += 1) {
      const barStart = blkStartSec + b * barScaledDur;
      const barBeatSec = barScaledDur / Math.max(1, beatsPerBar);
      const groove = resolveAppliedGroove(options.grooveId, blk.section, beatsPerBar);

      if (groove === 'waltz-34') {
        for (let beat = 0; beat < beatsPerBar; beat += 1) {
          drumHits.push({
            atSec: barStart + beat * barBeatSec,
            kind: beat === 0 ? 'kick' : beatsPerBar === 6 && beat === 3 ? 'snare' : 'hihat',
            vel: beat === 0 ? 0.85 : 0.55,
          });
        }
      } else {
        for (let beat = 0; beat < beatsPerBar; beat += 1) {
          drumHits.push({
            atSec: barStart + beat * barBeatSec,
            kind: beat === 0 ? 'kick' : beat === 2 ? 'snare' : 'hihat',
            vel: beat === 0 ? 0.85 : beat === 2 ? 0.75 : 0.5,
          });
          if (groove === 'pop-syncopated' && beat < beatsPerBar - 1) {
            drumHits.push({
              atSec: barStart + (beat + 0.5) * barBeatSec,
              kind: 'hihat',
              vel: 0.35,
            });
          }
        }
      }
    }
  }

  let prevChordSym: string | null = null;

  for (let i = 0; i < orderedSpans.length; i += 1) {
    const { span, block, blockVirtualStartRawSec } = orderedSpans[i]!;
    const chordNode = plannedNodes[i]!;
    const appliedGroove = resolveAppliedGroove(options.grooveId, block.section, beatsPerBar);
    const subSlots = generatePatternSubSlots(
      appliedGroove,
      chordNode,
      span.beatDur,
      beatsPerBar,
      handsMode,
    );

    const spanRelRawSec = Math.max(0, span.startSec - block.startSec);
    const spanScaledStartSec = countInSec + (blockVirtualStartRawSec + spanRelRawSec) / tempoScale;
    const spanScaledDurSec = Math.max(0.08, (span.endSec - span.startSec) / tempoScale);
    const spanBeatScaledSec = spanScaledDurSec / Math.max(0.5, span.beatDur);

    for (let sIdx = 0; sIdx < subSlots.length; sIdx += 1) {
      const sub = subSlots[sIdx]!;
      const startSec = spanScaledStartSec + sub.offsetBeats * spanBeatScaledSec;
      const durSec = Math.max(0.06, sub.durBeats * spanBeatScaledSec);
      const startMs = Math.round(startSec * 1000);
      const durMs = Math.max(40, Math.round(durSec * 1000));
      const beatInBar = span.beatOffset + sub.offsetBeats;
      const isDownbeat = Math.abs(beatInBar) < 1e-6;

      const { lhMidis, rhMidis, step } = enforceHandsSeparationAndFingering(
        sub.lh,
        sub.rh,
        sub.durBeats,
      );
      const allMidis = [...lhMidis, ...rhMidis];

      let pedalAction: GrooveBeatSlot['pedalAction'] = 'none';
      if (sIdx === 0) {
        if (prevChordSym !== span.simplifiedSymbol || isDownbeat) {
          pedalAction = 'lift-press';
          pedalChangeTimesMs.push(startMs);
        } else {
          pedalAction = 'hold';
        }
      } else {
        pedalAction = 'hold';
      }

      slots.push({
        slotIndex: slots.length,
        blockId: block.blockId,
        section: block.section,
        barIndex: span.barIndex,
        beatInBar,
        startSec,
        durSec,
        startMs,
        durMs,
        chordSpanIndex: span.spanIndex,
        chordNode,
        lhMidis,
        rhMidis,
        allMidis,
        step,
        pedalAction,
        appliedGroove,
        isDownbeat,
      });
    }

    prevChordSym = span.simplifiedSymbol;
  }

  // 主旋律伴奏/引导事件（同步叠加 countInSec 与 tempoScale）
  const melodyEvents: {
    readonly midi: number;
    readonly atSec: number;
    readonly durSec: number;
    readonly vel: number;
  }[] = [];

  for (let i = 0; i < selectedBlocks.length; i += 1) {
    const blk = selectedBlocks[i]!;
    const vStart = blockVirtualOffsetRawSec[i]!;
    for (const mel of blueprint.melodyNotes) {
      if (mel.startSec < blk.startSec - 0.03 || mel.startSec >= blk.endSec - 0.03) {
        continue;
      }
      const relRaw = Math.max(0, mel.startSec - blk.startSec);
      const atSec = countInSec + (vStart + relRaw) / tempoScale;
      const durSec = Math.max(0.05, (mel.endSec - mel.startSec) / tempoScale);
      melodyEvents.push({ midi: mel.midi, atSec, durSec, vel: mel.vel });
    }
  }
  melodyEvents.sort((a, b) => a.atSec - b.atSec || a.midi - b.midi);
  drumHits.sort((a, b) => a.atSec - b.atSec);

  const allLh = slots.flatMap((s) => s.lhMidis);
  const allRh = slots.flatMap((s) => s.rhMidis);
  const anchors: HandAnchor[] = [];
  if (allLh.length > 0) {
    const lo = Math.min(...allLh);
    const hi = Math.max(...allLh);
    anchors.push(buildHandAnchor('L', lo, Math.max(7, hi - lo)));
  }
  if (allRh.length > 0) {
    const lo = Math.min(...allRh);
    const hi = Math.max(...allRh);
    anchors.push(buildHandAnchor('R', lo, Math.max(7, hi - lo)));
  }
  if (anchors.length === 0) {
    anchors.push(buildHandAnchor('R', blueprint.effectiveKeyRoot, 7));
  }

  const allMidis = [...allLh, ...allRh];
  const keyRange: readonly [number, number] =
    allMidis.length > 0
      ? [
          Math.max(MIN_PIANO_MIDI, Math.min(...allMidis) - 2),
          Math.min(MAX_PIANO_MIDI, Math.max(Math.max(...allMidis) + 2, Math.min(...allMidis) + 14)),
        ]
      : [
          Math.max(MIN_PIANO_MIDI, blueprint.effectiveKeyRoot - 6),
          Math.min(MAX_PIANO_MIDI, blueprint.effectiveKeyRoot + 14),
        ];

  const lastSlotEndSec =
    slots.length > 0
      ? Math.max(...slots.map((s) => s.startSec + s.durSec))
      : countInSec + cursorRawSec / tempoScale;
  const totalDurationSec = Math.max(countInSec + cursorRawSec / tempoScale, lastSlotEndSec);
  const totalDurationMs = Math.round(totalDurationSec * 1000);

  return {
    grooveId: options.grooveId,
    bpm: effectiveBpm,
    beatsPerBar,
    tempoScale,
    countInSec,
    totalDurationSec,
    totalDurationMs,
    slots,
    anchors,
    keyRange,
    drumHits,
    melodyEvents,
    pedalChangeTimesMs,
  };
}
