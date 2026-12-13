import {
  buildHandAnchor,
  type BlindStep,
  type Finger,
  type FingerNoteTarget,
  type HandAnchor,
} from './fingering';

/** 每步一拍，同一步内两手同时起音；左右手均以拇指为 1、小指为 5。 */
export interface StudyStep {
  readonly left?: number;
  readonly right?: number;
}

export interface StudyHit {
  readonly midi: number;
  readonly ms: number;
  readonly velocity?: number;
  readonly durationMs?: number;
}

const scale = [1, 2, 3, 4, 5, 4, 3, 2, 1];
export const studyPatterns: readonly { id: string; steps: readonly StudyStep[] }[] = [
  { id: 'right', steps: scale.map((right) => ({ right })) },
  { id: 'left', steps: scale.map((n) => ({ left: 6 - n })) },
  { id: 'skips', steps: [1, 3, 5, 3, 4, 2, 3, 1].map((right) => ({ right })) },
  {
    id: 'alternate',
    steps: [1, 3, 2, 4, 3, 5, 2, 1].map((n, i) => i % 2 ? { right: n } : { left: 6 - n }),
  },
  { id: 'together', steps: scale.map((right) => ({ left: 6 - right, right })) },
  {
    id: 'accompaniment',
    steps: [
      { left: 5, right: 3 }, { right: 4 }, { right: 5 }, { right: 3 },
      { left: 1, right: 2 }, { right: 3 }, { right: 4 }, { right: 2 },
      { left: 5, right: 1 },
    ],
  },
];

const keys = [48, 50, 52, 53, 55, 60, 62, 64, 65, 67];

/** 0..9 从低到高依次为 C3..G3、C4..G4 的白键。 */
export function studyKeyMidi(index: number): number {
  const midi = keys[index];
  if (midi === undefined) throw new RangeError('study key index: 0..9');
  return midi;
}

function notes({ left, right }: StudyStep): FingerNoteTarget[] {
  const result: FingerNoteTarget[] = [];
  for (const [hand, finger] of [['L', left], ['R', right]] as const) {
    if (finger === undefined) continue;
    if (!Number.isInteger(finger) || finger < 1 || finger > 5) throw new RangeError('finger: 1..5');
    const midi = studyKeyMidi(hand === 'L' ? 5 - finger : 4 + finger);
    result.push({ hand, midi, finger: finger as Finger, gesture: 'home' });
  }
  return result;
}

export function studyMidis(step: StudyStep): number[] {
  return notes(step).map((note) => note.midi);
}

export function studyStage(steps: readonly StudyStep[]): {
  anchors: readonly HandAnchor[];
  steps: readonly BlindStep[];
  handsMode: 'rh' | 'lh' | 'both';
  keyRange: readonly [number, number];
} {
  const left = steps.some((step) => step.left !== undefined);
  const right = steps.some((step) => step.right !== undefined);
  const anchors = [];
  if (left) anchors.push(buildHandAnchor('L', studyKeyMidi(0)));
  if (right) anchors.push(buildHandAnchor('R', studyKeyMidi(5)));
  return {
    anchors,
    steps: steps.map((step) => ({ notes: notes(step), durBeats: 1 })),
    handsMode: left && right ? 'both' : left ? 'lh' : 'rh',
    keyRange: [left ? 43 : 55, right ? 72 : 60],
  };
}

/** 连续弹完模式只按音数推进，错音也占位；弹完后 index 等于步数。 */
export function studyCursor(steps: readonly StudyStep[], hits: readonly StudyHit[]): {
  index: number;
  matched: readonly number[];
} {
  let offset = 0;
  for (const [index, step] of steps.entries()) {
    const expected = studyMidis(step);
    if (offset + expected.length > hits.length) {
      const current = hits.slice(offset);
      return { index, matched: expected.filter((midi) => current.some((h) => h.midi === midi)) };
    }
    offset += expected.length;
  }
  return { index: steps.length, matched: [] };
}

type Status = 'ok' | 'wrong' | 'missing' | 'extra';

export interface StudyAnalysis {
  correct: number;
  extra: number;
  missing: number;
  wrong: number;
  total: number;
  issue: Exclude<Status, 'ok'> | 'timing' | 'balance' | 'sync' | 'none';
  /** 重点步与复练区间 [start, end)，下标从 0 开始。 */
  index: number;
  start: number;
  end: number;
  steadyPct: number | null;
  syncMs: number | null;
  statuses: Status[];
}

interface Path {
  cost: number;
  index: number;
  status: Status;
  hit?: StudyHit;
  prev?: Path;
}

/**
 * 全局编辑距离：每行对应一个目标音，每列对应实弹前缀，链表保留回溯路径。
 * 漏/多各 2，替换 3：单个错音不拆成漏+多，但宁可保留中间弹对的音而不连续判错。
 * 双手步从同一行分别走左右、右左两条路径后逐列合并，允许两音之间还有多弹。
 */
function align(targets: number[][], hits: readonly StudyHit[]): Path {
  let row: Path[] = [{ cost: 0, index: 0, status: 'ok' }];
  for (const hit of hits) {
    const prev = row[row.length - 1]!;
    row.push({ cost: prev.cost + 2, index: 0, status: 'extra', hit, prev });
  }
  for (const [index, midis] of targets.entries()) {
    function advance(before: Path[], midi: number, position: number): Path[] {
      const next: Path[] = [];
      for (const [j, prev] of before.entries()) {
        let best: Path = { cost: prev.cost + 2, index, status: 'missing', prev };
        if (j > 0) {
          const hit = hits[j - 1]!;
          const diagonal = before[j - 1]!;
          const ok = midi === hit.midi;
          const cost = diagonal.cost + (ok ? 0 : 3);
          if (cost <= best.cost) {
            best = { cost, index, status: ok ? 'ok' : 'wrong', hit, prev: diagonal };
          }
          const prior = next[j - 1]!;
          if (prior.cost + 2 < best.cost) {
            const at = position === midis.length - 1 ? Math.min(index + 1, targets.length - 1) : index;
            best = { cost: prior.cost + 2, index: at, status: 'extra', hit, prev: prior };
          }
        }
        next.push(best);
      }
      return next;
    }
    const forward = midis.reduce(advance, row);
    if (midis.length === 2) {
      const reverse = [...midis].reverse().reduce(advance, row);
      row = forward.map((path, j) => path.cost <= reverse[j]!.cost ? path : reverse[j]!);
    } else {
      row = forward;
    }
  }
  return row[hits.length]!;
}

/** 至少两个相邻步间隔才评估；按个人中位间隔 ±25% 计算稳定率，不指定速度。 */
function rhythm(onsets: (number | undefined)[]) {
  const gaps: { index: number; ms: number }[] = [];
  onsets.forEach((ms, index) => {
    const prev = onsets[index - 1];
    if (ms !== undefined && prev !== undefined) gaps.push({ index, ms: ms - prev });
  });
  if (gaps.length < 2) return { steadyPct: null, timing: -1 };
  const sorted = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = (sorted[mid]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2;
  let largest = median * 0.25;
  let timing = -1;
  let steady = 0;
  for (const { index, ms } of gaps) {
    const error = Math.abs(ms - median);
    if (ms > 0 && error <= median * 0.25) steady++;
    else if (timing < 0 || error > largest) {
      timing = index;
      largest = error;
    }
  }
  return { steadyPct: Math.round(100 * steady / gaps.length), timing };
}

/** 音符问题优先；再看最大双手起音差、相对节奏、稀疏伴奏与旋律的力度比。 */
export function analyzeStudy(steps: readonly StudyStep[], hits: readonly StudyHit[]): StudyAnalysis {
  const targets = steps.map(studyMidis);
  const statuses: Status[] = steps.map(() => 'ok');
  const matched = steps.map((): StudyHit[] => []);
  const counts = { ok: 0, missing: 0, wrong: 0, extra: 0 };
  let path = align(targets, [...hits].sort((a, b) => a.ms - b.ms));
  while (path.prev) {
    const { status, index, hit } = path;
    counts[status]++;
    if (status === 'ok' && hit) matched[index]!.push(hit);
    else if (status === 'wrong' || status === 'missing' || statuses[index] === 'ok') {
      statuses[index] = status;
    }
    path = path.prev;
  }

  let syncMs: number | null = null;
  let sync = -1;
  let balance = -1;
  const accompaniment = steps.some((s) => s.left === undefined && s.right !== undefined);
  const onsets = matched.map((group, index) => {
    if (group.length !== targets[index]!.length) return undefined;
    const [left, right] = group.sort((a, b) => a.midi - b.midi);
    if (!left || !right) return left?.ms;
    const gap = Math.abs(left.ms - right.ms);
    if (syncMs === null || gap > syncMs) {
      syncMs = gap;
      if (gap > 80) sync = index;
    }
    if (accompaniment && balance < 0 && left.velocity !== undefined && right.velocity !== undefined
      && left.velocity > right.velocity * 1.2) balance = index;
    return (left.ms + right.ms) / 2;
  });
  const { steadyPct, timing } = rhythm(onsets);
  const error = statuses.findIndex((s) => s !== 'ok');
  const status = statuses[error];
  const issue = status && status !== 'ok' ? status : counts.extra ? 'extra'
    : sync >= 0 ? 'sync' : timing >= 0 ? 'timing' : balance >= 0 ? 'balance' : 'none';
  const index = [error, sync, timing, balance].find((i) => i >= 0) ?? 0;
  return {
    correct: counts.ok, missing: counts.missing, wrong: counts.wrong, extra: counts.extra,
    total: counts.ok + counts.missing + counts.wrong,
    issue, index, statuses, steadyPct, syncMs: syncMs === null ? null : Math.round(syncMs),
    start: Math.max(0, index - 1),
    end: issue === 'none' ? steps.length : Math.min(steps.length, index + 2),
  };
}
