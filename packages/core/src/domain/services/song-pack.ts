/**
 * 声明式曲谱配置（SongPackSpec v1）与统一演奏编译器（Performance Compiler）。
 *
 * 将「曲谱数据 + 演奏风格表现力」与代码彻底解耦：
 * - 无论是内置曲库、用户手写的 `.song.json`，还是外部 `.mid` 转换来的曲目，
 *   全部归口为同一份纯 JSON 配置 `SongPackSpec`；
 * - `compileSongPack()` 一次性完成校验、移调、分手伴奏、v2 人体工学指法规划，
 *   并产出单一权威时间轴 `CompiledPerformance`（音频事件与手型动画关键帧严格共享毫秒坐标）。
 */

import type { SongPhraseContent, SongStepSpec } from '../content/songs';
import {
  planParsedPieceFull,
  type BlindHandFocus,
  type Finger,
  type FingerNoteTarget,
  type FullSongPlan,
} from './fingering';
import {
  parseMidiBytesToPiece,
  type MidiParseOptions,
  type ParsedMidiPiece,
} from './midi-file';

/** 支持三种直观音高写法：音名字符串（"G4" / "F#4" / "Bb3"）、MIDI 整数（21..108）或相对半音偏移对象。 */
export type SongPitchInput = string | number | { readonly offset: number };

export type SongArticulation = 'legato' | 'staccato' | 'tenuto';

export type PerformancePresetId = 'pop-ballad' | 'baroque' | 'classical' | 'folk-rubato';

export interface SongVelocityCurve {
  readonly accent: number;
  readonly normal: number;
  readonly passing: number;
  readonly phraseEnd: number;
  readonly accompany: number;
}

export interface SongPerformanceConfig {
  readonly preset?: PerformancePresetId;
  /** 常规音符发声占比（0.35..1.05，例如巴洛克非连奏 0.78，流行抒情 0.92）。 */
  readonly legatoRatio?: number;
  /** 摇摆偏移（0..0.35，0 为平直拍，0.18 为轻摇摆）。 */
  readonly swing?: number;
  /** 乐句最后一个音的呼吸渐慢倍率（1.0..1.35）。 */
  readonly phraseEndRubato?: number;
  readonly velocity?: Partial<SongVelocityCurve>;
}

export interface SongPackStepSpec {
  readonly rh?: SongPitchInput | readonly SongPitchInput[];
  readonly lh?: SongPitchInput | readonly SongPitchInput[];
  /** 拍长（按 `meter.beatUnit` 计量，默认 1 单位 = 八分音符）。 */
  readonly dur: number;
  /** 该步之前的句内休止拍长（可选，>= 0）。 */
  readonly restBefore?: number;
  /** 单音力度覆盖（0.1..1.0，不填则按曲风曲线自动分配）。 */
  readonly vel?: number;
  /** 奏法：legato（连奏）/ staccato（跳音）/ tenuto（保持重音）。 */
  readonly articulation?: SongArticulation;
  /** 专家锁定指法（1..5）。 */
  readonly rhFinger?: Finger;
  readonly lhFinger?: Finger;
}

export interface SongPackPhraseSpec {
  readonly id: string;
  readonly cue: string | { readonly zh: string; readonly en: string };
  readonly steps: readonly SongPackStepSpec[];
}

export interface SongPackSpec {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string | { readonly zh: string; readonly en: string };
  readonly composer?: string;
  readonly key: {
    readonly root: SongPitchInput;
    readonly mode?: 'major' | 'minor';
  };
  readonly meter: {
    readonly timeSig?: '4/4' | '3/4' | '6/8';
    readonly bpm: number;
    /** `dur` 的基本单位：`eighth`（默认，1=八分音符）或 `quarter`（1=四分音符）。 */
    readonly beatUnit?: 'eighth' | 'quarter';
  };
  readonly hands: 'rh' | 'lh' | 'both';
  readonly performance?: SongPerformanceConfig;
  readonly phrases: readonly SongPackPhraseSpec[];
}

export interface ResolvedPerformanceProfile {
  readonly preset: PerformancePresetId;
  readonly legatoRatio: number;
  readonly swing: number;
  readonly phraseEndRubato: number;
  readonly velocity: SongVelocityCurve;
}

export const PERFORMANCE_PRESETS: Record<PerformancePresetId, ResolvedPerformanceProfile> = {
  'pop-ballad': {
    preset: 'pop-ballad',
    legatoRatio: 0.92,
    swing: 0,
    phraseEndRubato: 1.08,
    velocity: { accent: 0.94, normal: 0.84, passing: 0.72, phraseEnd: 0.78, accompany: 0.52 },
  },
  baroque: {
    preset: 'baroque',
    legatoRatio: 0.78,
    swing: 0,
    phraseEndRubato: 1.04,
    velocity: { accent: 0.88, normal: 0.82, passing: 0.75, phraseEnd: 0.8, accompany: 0.64 },
  },
  classical: {
    preset: 'classical',
    legatoRatio: 0.86,
    swing: 0,
    phraseEndRubato: 1.06,
    velocity: { accent: 0.93, normal: 0.83, passing: 0.72, phraseEnd: 0.76, accompany: 0.56 },
  },
  'folk-rubato': {
    preset: 'folk-rubato',
    legatoRatio: 0.95,
    swing: 0,
    phraseEndRubato: 1.16,
    velocity: { accent: 0.92, normal: 0.82, passing: 0.7, phraseEnd: 0.74, accompany: 0.5 },
  },
};

const LETTER_TO_SEMI: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function midiToScientificName(midi: number): string {
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `${SHARP_NAMES[pc]}${oct}`;
}

/** 将音名字符串（如 `"F#4"` / `"Bb3"`）、MIDI 号或 `{ offset }` 解析为合法钢琴 MIDI（21..108）。 */
export function parseSongPitch(input: SongPitchInput, keyRootMidi = 60): number {
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input < 21 || input > 108) {
      throw new Error(`MIDI 音高超出范围（需 21..108）：${input}`);
    }
    return input;
  }
  if (typeof input === 'object' && input !== null && 'offset' in input) {
    const val = Math.round(keyRootMidi + input.offset);
    if (val < 21 || val > 108) {
      throw new Error(`相对偏移音高超出范围：${input.offset} -> ${val}`);
    }
    return val;
  }
  if (typeof input === 'string') {
    const m = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(input.trim());
    if (m === null) {
      throw new Error(`无法解析音名："${input}"（示例："G4"、"F#4"、"Bb3"）`);
    }
    const base = LETTER_TO_SEMI[m[1]!.toUpperCase()]!;
    const acc = m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0;
    const oct = Number(m[3]);
    const midi = (oct + 1) * 12 + base + acc;
    if (midi < 21 || midi > 108) {
      throw new Error(`音名 "${input}" 超出钢琴 88 键范围（A0..C8）`);
    }
    return midi;
  }
  throw new Error('无效的音高格式');
}

export type SongPackValidationResult =
  | { readonly ok: true; readonly spec: SongPackSpec }
  | { readonly ok: false; readonly errors: readonly string[] };

function isFinger(v: unknown): v is Finger {
  return v === 1 || v === 2 || v === 3 || v === 4 || v === 5;
}

function validatePitchList(
  raw: unknown,
  keyRoot: number,
  path: string,
  errors: string[],
): void {
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) {
    errors.push(`${path}: 音符列表不能为空`);
    return;
  }
  for (let i = 0; i < list.length; i += 1) {
    try {
      parseSongPitch(list[i] as SongPitchInput, keyRoot);
    } catch (err) {
      errors.push(`${path}[${i}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export function validateSongPack(raw: unknown): SongPackValidationResult {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, errors: ['配置根对象必须是 JSON 对象'] };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    errors.push('schemaVersion 必须为 1');
  }
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
    errors.push('id 必须为非空字符串');
  }
  const validTitle =
    (typeof obj.title === 'string' && obj.title.trim().length > 0) ||
    (typeof obj.title === 'object' &&
      obj.title !== null &&
      typeof (obj.title as Record<string, unknown>).zh === 'string' &&
      typeof (obj.title as Record<string, unknown>).en === 'string');
  if (!validTitle) {
    errors.push('title 必须为字符串或 { zh, en } 对象');
  }

  let keyRoot = 60;
  if (typeof obj.key !== 'object' || obj.key === null) {
    errors.push('缺少 key 配置');
  } else {
    try {
      keyRoot = parseSongPitch((obj.key as Record<string, unknown>).root as SongPitchInput, 60);
    } catch (err) {
      errors.push(`key.root: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (typeof obj.meter !== 'object' || obj.meter === null) {
    errors.push('缺少 meter 配置');
  } else {
    const bpm = (obj.meter as Record<string, unknown>).bpm;
    if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < 30 || bpm > 240) {
      errors.push('meter.bpm 必须在 30..240 之间');
    }
  }

  if (obj.hands !== 'rh' && obj.hands !== 'lh' && obj.hands !== 'both') {
    errors.push('hands 必须为 "rh" | "lh" | "both"');
  }

  if (!Array.isArray(obj.phrases) || obj.phrases.length === 0) {
    errors.push('phrases 必须为非空数组');
  } else {
    for (let p = 0; p < obj.phrases.length; p += 1) {
      const phrase = obj.phrases[p] as Record<string, unknown> | undefined;
      if (typeof phrase !== 'object' || phrase === null) {
        errors.push(`phrases[${p}] 必须是对象`);
        continue;
      }
      if (typeof phrase.id !== 'string' || phrase.id.trim().length === 0) {
        errors.push(`phrases[${p}].id 必须为非空字符串`);
      }
      if (!Array.isArray(phrase.steps) || phrase.steps.length === 0) {
        errors.push(`phrases[${p}].steps 必须为非空数组`);
        continue;
      }
      for (let s = 0; s < phrase.steps.length; s += 1) {
        const step = phrase.steps[s] as Record<string, unknown> | undefined;
        if (typeof step !== 'object' || step === null) {
          errors.push(`phrases[${p}].steps[${s}] 必须是对象`);
          continue;
        }
        if (step.rh === undefined && step.lh === undefined) {
          errors.push(`phrases[${p}].steps[${s}] 至少要包含 rh 或 lh 音符`);
        }
        if (step.rh !== undefined) {
          validatePitchList(step.rh, keyRoot, `phrases[${p}].steps[${s}].rh`, errors);
        }
        if (step.lh !== undefined) {
          validatePitchList(step.lh, keyRoot, `phrases[${p}].steps[${s}].lh`, errors);
        }
        if (typeof step.dur !== 'number' || !Number.isFinite(step.dur) || step.dur <= 0) {
          errors.push(`phrases[${p}].steps[${s}].dur 必须大于 0`);
        }
        if (
          step.restBefore !== undefined &&
          (typeof step.restBefore !== 'number' || !Number.isFinite(step.restBefore) || step.restBefore < 0)
        ) {
          errors.push(`phrases[${p}].steps[${s}].restBefore 必须 >= 0`);
        }
        if (step.rhFinger !== undefined && !isFinger(step.rhFinger)) {
          errors.push(`phrases[${p}].steps[${s}].rhFinger 必须为 1..5`);
        }
        if (step.lhFinger !== undefined && !isFinger(step.lhFinger)) {
          errors.push(`phrases[${p}].steps[${s}].lhFinger 必须为 1..5`);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, spec: raw as SongPackSpec };
}

export function resolvePerformanceProfile(
  config?: SongPerformanceConfig,
): ResolvedPerformanceProfile {
  const preset = config?.preset ?? 'pop-ballad';
  const base = PERFORMANCE_PRESETS[preset];
  return {
    preset,
    legatoRatio: Math.max(0.35, Math.min(1.05, config?.legatoRatio ?? base.legatoRatio)),
    swing: Math.max(0, Math.min(0.35, config?.swing ?? base.swing)),
    phraseEndRubato: Math.max(1.0, Math.min(1.35, config?.phraseEndRubato ?? base.phraseEndRubato)),
    velocity: {
      accent: config?.velocity?.accent ?? base.velocity.accent,
      normal: config?.velocity?.normal ?? base.velocity.normal,
      passing: config?.velocity?.passing ?? base.velocity.passing,
      phraseEnd: config?.velocity?.phraseEnd ?? base.velocity.phraseEnd,
      accompany: config?.velocity?.accompany ?? base.velocity.accompany,
    },
  };
}

export function resolveLocalizedText(
  text: string | { readonly zh: string; readonly en: string },
  lang: 'zh' | 'en' = 'zh',
): string {
  return typeof text === 'string' ? text : text[lang];
}

/** 将 `SongPackSpec` 转为核心通用的 `ParsedMidiPiece`（供指法求解与现有存储兼容）。 */
export function songPackToParsedPiece(spec: SongPackSpec): ParsedMidiPiece {
  const keyRoot = parseSongPitch(spec.key.root, 60);
  const beatUnitScale = spec.meter.beatUnit === 'quarter' ? 2 : 1;

  const phrases: SongPhraseContent[] = spec.phrases.map((p) => ({
    id: p.id,
    steps: p.steps.map((s) => {
      const out: {
        lh?: number;
        rh?: number;
        lhExtra?: number[];
        rhExtra?: number[];
        lhFinger?: Finger;
        rhFinger?: Finger;
        durBeats: number;
      } = { durBeats: s.dur * beatUnitScale };

      if (s.rh !== undefined) {
        const list = (Array.isArray(s.rh) ? s.rh : [s.rh])
          .map((x) => parseSongPitch(x, keyRoot) - keyRoot)
          .sort((a, b) => b - a); // 最高音做旋律主音
        out.rh = list[0]!;
        if (list.length > 1) out.rhExtra = list.slice(1);
      }
      if (s.lh !== undefined) {
        const list = (Array.isArray(s.lh) ? s.lh : [s.lh])
          .map((x) => parseSongPitch(x, keyRoot) - keyRoot)
          .sort((a, b) => a - b); // 最低音做低音主根
        out.lh = list[0]!;
        if (list.length > 1) out.lhExtra = list.slice(1);
      }
      if (s.rhFinger !== undefined) out.rhFinger = s.rhFinger;
      if (s.lhFinger !== undefined) out.lhFinger = s.lhFinger;
      return out as SongStepSpec;
    }),
  }));

  return {
    id: spec.id,
    keyRoot,
    hands: spec.hands,
    phrases,
    estimatedBpm: spec.meter.bpm,
  };
}

export interface CompiledAudioEvent {
  readonly midis: readonly number[];
  readonly atSec: number;
  readonly durSec: number;
  readonly vel: number;
  readonly isAccompany: boolean;
  readonly stepIndex: number;
}

export interface CompiledAnimationFrame {
  readonly stepIndex: number;
  readonly startMs: number;
  readonly durMs: number;
  readonly notes: readonly FingerNoteTarget[];
  readonly nextNotes: readonly FingerNoteTarget[];
}

export interface CompiledPerformance {
  readonly specId: string;
  readonly profile: ResolvedPerformanceProfile;
  readonly beatSec: number;
  readonly plan: FullSongPlan;
  readonly audioEvents: readonly CompiledAudioEvent[];
  readonly animationFrames: readonly CompiledAnimationFrame[];
  readonly totalDurationSec: number;
}

export interface CompileSongPackOptions {
  readonly transposeSemitones?: number;
  readonly handFocus?: BlindHandFocus;
  readonly tempoScale?: number;
  readonly phraseIndices?: readonly number[];
  readonly lang?: 'zh' | 'en';
}

/**
 * 统一演奏编译器：把 `SongPackSpec` 编译成音频引擎与动态手型动画共用的权威时间轴 `CompiledPerformance`。
 */
export function compileSongPack(
  spec: SongPackSpec,
  options?: CompileSongPackOptions,
): CompiledPerformance {
  const profile = resolvePerformanceProfile(spec.performance);
  const tempoScale = Math.max(0.4, Math.min(1.6, options?.tempoScale ?? 1));
  const parsed = songPackToParsedPiece(spec);
  const handFocus = options?.handFocus ?? 'both';
  const plan = planParsedPieceFull(parsed, {
    transposeSemitones: options?.transposeSemitones ?? 0,
    handFocus,
    ...(options?.phraseIndices === undefined ? {} : { phraseIndices: options.phraseIndices }),
  });

  const beatSec = 60 / spec.meter.bpm / 2 / tempoScale;
  const beatUnitScale = spec.meter.beatUnit === 'quarter' ? 2 : 1;

  // 把原配置里的 step 表现力属性按编译后的 plan.steps 顺序精确对齐（兼容 handFocus: 'rh' | 'lh' 过滤）
  const validPhraseIndices =
    options?.phraseIndices !== undefined && options.phraseIndices.length > 0
      ? options.phraseIndices.filter(
          (i) => Number.isInteger(i) && i >= 0 && i < spec.phrases.length,
        )
      : [];
  const selectedIndices =
    validPhraseIndices.length > 0
      ? validPhraseIndices
      : spec.phrases.map((_, idx) => idx);

  interface StepExpressiveMeta {
    restBeforeBeats: number;
    vel?: number;
    articulation?: SongArticulation;
    isPhraseStart: boolean;
    isPhraseEnd: boolean;
  }

  const unfilteredMeta: StepExpressiveMeta[] = [];
  const focusedMeta: StepExpressiveMeta[] = [];
  const filterBySingleHand = spec.hands === 'both' && handFocus !== 'both';
  let pendingRestBeforeBeats = 0;

  for (const pIdx of selectedIndices) {
    const phrase = spec.phrases[pIdx];
    if (phrase === undefined) continue;
    const focusedPhraseStart = focusedMeta.length;

    phrase.steps.forEach((st, sIdx) => {
      const ownRestBeats = (st.restBefore ?? 0) * beatUnitScale;
      unfilteredMeta.push({
        restBeforeBeats: ownRestBeats,
        ...(st.vel === undefined ? {} : { vel: st.vel }),
        ...(st.articulation === undefined ? {} : { articulation: st.articulation }),
        isPhraseStart: sIdx === 0,
        isPhraseEnd: sIdx === phrase.steps.length - 1,
      });

      if (filterBySingleHand) {
        const hasWantedHand = handFocus === 'rh' ? st.rh !== undefined : st.lh !== undefined;
        if (hasWantedHand) {
          focusedMeta.push({
            restBeforeBeats: pendingRestBeforeBeats + ownRestBeats,
            ...(st.vel === undefined ? {} : { vel: st.vel }),
            ...(st.articulation === undefined ? {} : { articulation: st.articulation }),
            isPhraseStart: focusedMeta.length === focusedPhraseStart,
            isPhraseEnd: false,
          });
          pendingRestBeforeBeats = 0;
        } else {
          pendingRestBeforeBeats += ownRestBeats;
        }
      }
    });

    if (filterBySingleHand && focusedMeta.length > focusedPhraseStart) {
      focusedMeta[focusedMeta.length - 1]!.isPhraseEnd = true;
    }
  }

  const flatMeta: StepExpressiveMeta[] =
    filterBySingleHand && focusedMeta.length === plan.steps.length ? focusedMeta : unfilteredMeta;

  const audioEvents: CompiledAudioEvent[] = [];
  const animationFrames: CompiledAnimationFrame[] = [];
  let cursorSec = 0;

  if (plan.leadInAccompany !== undefined && plan.leadInAccompany.length > 0) {
    let leadMax = 0;
    for (const acc of plan.leadInAccompany) {
      const atSec = acc.offsetBeats * beatSec;
      const rawLeadDurSec = acc.durBeats * beatSec;
      const durSec = Math.max(0.03, Math.min(rawLeadDurSec, rawLeadDurSec * profile.legatoRatio));
      audioEvents.push({
        midis: [acc.target.midi],
        atSec,
        durSec,
        vel: profile.velocity.accompany,
        isAccompany: true,
        stepIndex: -1,
      });
      leadMax = Math.max(leadMax, atSec + rawLeadDurSec);
    }
    cursorSec = leadMax;
  }

  // 预计算每一步的权威起音时刻与步长（含 restBefore、swing 与 rubato），确保动画帧与音频事件零重叠并保留真实休止
  const stepTimingsPlan: {
    readonly onsetSec: number;
    readonly stepSec: number;
  }[] = [];
  let beatAccumulator = 0;
  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i]!;
    const meta = flatMeta[i];
    if (meta !== undefined && meta.restBeforeBeats > 0) {
      cursorSec += meta.restBeforeBeats * beatSec;
      beatAccumulator += meta.restBeforeBeats;
    }

    const beats = step.durBeats ?? 1;
    // 摇摆（swing）：落在反拍八分音符（奇数拍位）上的音微延后，形成爵士/民谣摇摆感
    const isOffBeatEighth = Math.abs((beatAccumulator % 2) - 1) < 0.05;
    const swingShiftSec = isOffBeatEighth && profile.swing > 0 ? profile.swing * beatSec : 0;
    const rubatoMult = meta?.isPhraseEnd ? profile.phraseEndRubato : 1;
    const stepSec = beats * beatSec * rubatoMult;
    const onsetSec = cursorSec + swingShiftSec;
    stepTimingsPlan.push({ onsetSec, stepSec });
    cursorSec += stepSec;
    beatAccumulator += beats;
  }

  let totalDurationSec = cursorSec;
  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i]!;
    const meta = flatMeta[i];
    const beats = step.durBeats ?? 1;
    const { onsetSec, stepSec } = stepTimingsPlan[i]!;
    const nextOnsetSec =
      i + 1 < stepTimingsPlan.length ? stepTimingsPlan[i + 1]!.onsetSec : onsetSec + stepSec;
    // 真实可用时值上限：取自身名义步长与下一起音 IOI 的较小值（消除 swing 重叠，同时保留 restBefore 留白）
    const ioiSec = Math.max(0.03, nextOnsetSec - onsetSec);
    const frameDurSec = Math.max(0.03, Math.min(stepSec, ioiSec));
    if (onsetSec + frameDurSec > totalDurationSec) {
      totalDurationSec = onsetSec + frameDurSec;
    }

    const art = meta?.articulation;
    const artRatio =
      art === 'staccato'
        ? Math.min(0.48, profile.legatoRatio * 0.55)
        : art === 'tenuto'
          ? Math.min(1.0, profile.legatoRatio * 1.08)
          : profile.legatoRatio;

    const autoVel = meta?.isPhraseStart
      ? profile.velocity.accent
      : meta?.isPhraseEnd
        ? profile.velocity.phraseEnd
        : beats >= 1.5
          ? profile.velocity.accent
          : beats <= 0.6
            ? profile.velocity.passing
            : profile.velocity.normal;
    const vel = Math.max(0.15, Math.min(1, meta?.vel ?? autoVel));
    const rhDurSec = Math.max(0.03, Math.min(ioiSec, stepSec * artRatio));

    const rhMidis = step.notes.filter((n) => n.hand === 'R').map((n) => n.midi);
    const lhMidis = step.notes.filter((n) => n.hand === 'L').map((n) => n.midi);

    if (rhMidis.length > 0) {
      audioEvents.push({
        midis: rhMidis,
        atSec: onsetSec,
        durSec: rhDurSec,
        vel,
        isAccompany: false,
        stepIndex: i,
      });
    }

    if (lhMidis.length > 0) {
      // 左手低音声部独立延音：一直托底共鸣到下一个左手音出现（上限 6 个八分拍），告别短音步把低音掐断的卡顿感
      let lhHoldBeats = beats;
      let nextLhIdx: number | null = null;
      if (art !== 'staccato') {
        for (let j = i + 1; j < plan.steps.length && lhHoldBeats < 6; j += 1) {
          if (plan.steps[j]!.notes.some((n) => n.hand === 'L')) {
            nextLhIdx = j;
            break;
          }
          const nextRest = flatMeta[j]?.restBeforeBeats ?? 0;
          lhHoldBeats += nextRest + (plan.steps[j]!.durBeats ?? 1);
        }
      }
      const maxLhSpanSec =
        nextLhIdx !== null
          ? Math.max(0.03, stepTimingsPlan[nextLhIdx]!.onsetSec - onsetSec)
          : Math.min(6, lhHoldBeats) * beatSec;
      const lhDurSec =
        art === 'staccato'
          ? rhDurSec
          : Math.max(rhDurSec, Math.min(maxLhSpanSec, Math.min(6, lhHoldBeats) * beatSec * 0.98));
      const lhVel = rhMidis.length > 0 ? Math.max(0.22, vel * 0.78) : vel;
      audioEvents.push({
        midis: lhMidis,
        atSec: onsetSec,
        durSec: lhDurSec,
        vel: lhVel,
        isAccompany: false,
        stepIndex: i,
      });
    }

    if (step.accompany !== undefined && step.accompany.length > 0) {
      for (const acc of step.accompany) {
        const rawAccDurSec = acc.durBeats * beatSec;
        audioEvents.push({
          midis: [acc.target.midi],
          atSec: onsetSec + acc.offsetBeats * beatSec,
          durSec: Math.max(0.03, Math.min(rawAccDurSec, rawAccDurSec * profile.legatoRatio)),
          vel: profile.velocity.accompany,
          isAccompany: true,
          stepIndex: i,
        });
      }
    }

    const startMs = Math.round(onsetSec * 1000);
    const maxFrameMs =
      i + 1 < stepTimingsPlan.length
        ? Math.max(16, Math.round(stepTimingsPlan[i + 1]!.onsetSec * 1000) - startMs)
        : Math.max(16, Math.round(frameDurSec * 1000));
    const durMs = Math.min(maxFrameMs, Math.max(16, Math.round(frameDurSec * 1000)));

    animationFrames.push({
      stepIndex: i,
      startMs,
      durMs,
      notes: step.notes,
      nextNotes: plan.steps[i + 1]?.notes ?? [],
    });
  }

  return {
    specId: spec.id,
    profile,
    beatSec,
    plan,
    audioEvents,
    animationFrames,
    totalDurationSec,
  };
}

/** 将标准 `.mid` 二进制文件转换为可编辑、可导出的标准 `SongPackSpec v1` 配置。 */
export function midiToSongPack(
  bytes: Uint8Array,
  title: string,
  options?: MidiParseOptions,
): SongPackSpec {
  const piece = parseMidiBytesToPiece(bytes, options);
  const bpm = Math.max(40, Math.min(220, Math.round(piece.estimatedBpm)));
  return {
    schemaVersion: 1,
    id: piece.id,
    title: { zh: title, en: title },
    key: { root: midiToScientificName(piece.keyRoot), mode: 'major' },
    meter: { timeSig: '4/4', bpm, beatUnit: 'eighth' },
    hands: piece.hands,
    performance: { preset: 'pop-ballad' },
    phrases: piece.phrases.map((p, idx) => ({
      id: p.id,
      cue: {
        zh: `第 ${idx + 1} 句`,
        en: `Phrase ${idx + 1}`,
      },
      steps: p.steps.map((st) => {
        const out: {
          rh?: string | string[];
          lh?: string | string[];
          dur: number;
          rhFinger?: Finger;
          lhFinger?: Finger;
        } = { dur: Number(st.durBeats.toFixed(2)) };
        if (st.rh !== undefined) {
          const rhList = [st.rh, ...(st.rhExtra ?? [])].map((off) =>
            midiToScientificName(piece.keyRoot + off),
          );
          out.rh = rhList.length === 1 ? rhList[0]! : rhList;
        }
        if (st.lh !== undefined) {
          const lhList = [st.lh, ...(st.lhExtra ?? [])].map((off) =>
            midiToScientificName(piece.keyRoot + off),
          );
          out.lh = lhList.length === 1 ? lhList[0]! : lhList;
        }
        if (st.rhFinger !== undefined) out.rhFinger = st.rhFinger;
        if (st.lhFinger !== undefined) out.lhFinger = st.lhFinger;
        return out;
      }),
    })),
  };
}

/** 生成一份开箱即用的标准 `.song.json` 样板配置，方便用户下载修改后直接导入。 */
export function createSampleSongPack(): SongPackSpec {
  return {
    schemaVersion: 1,
    id: 'sample-twinkle-groove',
    title: { zh: '样板曲 · 小星星变奏（可自由编辑）', en: 'Template · Twinkle Groove (Editable)' },
    composer: 'Template',
    key: { root: 'C4', mode: 'major' },
    meter: { timeSig: '4/4', bpm: 92, beatUnit: 'eighth' },
    hands: 'both',
    performance: {
      preset: 'classical',
      legatoRatio: 0.88,
      phraseEndRubato: 1.08,
    },
    phrases: [
      {
        id: 'p1',
        cue: { zh: '第 1 句 · 一闪一闪亮晶晶', en: 'Phrase 1 · Twinkle twinkle little star' },
        steps: [
          { lh: 'C3', rh: 'C4', dur: 1 },
          { rh: 'C4', dur: 1 },
          { lh: 'G2', rh: 'G4', dur: 1 },
          { rh: 'G4', dur: 1 },
          { lh: 'F2', rh: 'A4', dur: 1.5, articulation: 'tenuto' },
          { rh: 'A4', dur: 0.5 },
          { lh: 'C3', rh: 'G4', dur: 3 },
        ],
      },
      {
        id: 'p2',
        cue: { zh: '第 2 句 · 满天都是小星星', en: 'Phrase 2 · How I wonder what you are' },
        steps: [
          { lh: 'F2', rh: 'F4', dur: 1 },
          { rh: 'F4', dur: 1 },
          { lh: 'C3', rh: 'E4', dur: 1 },
          { rh: 'E4', dur: 1 },
          { lh: 'G2', rh: 'D4', dur: 1.5 },
          { rh: 'D4', dur: 0.5 },
          { lh: 'C3', rh: 'C4', dur: 3.5 },
        ],
      },
    ],
  };
}
