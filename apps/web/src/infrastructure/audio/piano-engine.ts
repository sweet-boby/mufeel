/**
 * 采样播放引擎（基础设施层）：把「一串带时间的音符事件」放出来。
 *
 * 这是全站唯一的发声通道——earpath 侧的题型（音程/和弦/音阶/终止式/旋律）直接给它一串事件，
 * yuegan 侧的排序题经 core 的 `AudioPlayer` 端口（适配器见 `core-audio-player.ts` 的
 * `PianoEngineAudioPlayer`）走到这里。因此全站音色一致，也只有一次采样加载。
 *
 * 音高坐标：本引擎收 MIDI 号（C4 = 60）。core 的半音坐标（C4 = 0）在适配器里换算。
 */

import { eventsDuration, type PlaybackBus, type PlaybackEvent } from '../../questions/playback';
import { loadPianoSamples, type PianoSamples } from './piano-samples';

export type DrumHitKind = 'kick' | 'snare' | 'hihat' | 'count-accent' | 'count-click';

export interface DrumHitScheduleItem {
  readonly atSec: number;
  readonly kind: DrumHitKind;
  readonly vel: number;
}

interface NormalizedNoteItem {
  readonly midi: number;
  readonly at: number;
  readonly dur: number;
  readonly vel: number;
  readonly bus: PlaybackBus;
  readonly nextSameMidiAt: number | null;
  readonly hasCloseStepNeighbor: boolean;
}

/**
 * 6 秒大窗口硬件前瞻缓冲（每 420ms 补一次未来帧）：
 * 即使主线程因复杂 UI / GC 繁忙数秒，Web Audio C++ 音频渲染线程队列依然充足，节拍精度恒定为采样级 0 抖动。
 */
const LOOKAHEAD_WINDOW_SEC = 6.0;
const SCHEDULER_TICK_MS = 420;
/** 单声部均衡后基准增益（配合校准后的 normGain 与 -2dB 安全限幅器，彻底消除抽吸感与破音）。 */
const VOICE_HEADROOM = 0.56;

function flattenAndLinkNotes(events: readonly PlaybackEvent[]): NormalizedNoteItem[] {
  const raw: { midi: number; at: number; dur: number; vel: number; bus: PlaybackBus }[] = [];
  for (const ev of events) {
    const midis = ev.midis ?? (ev.midi === undefined ? [] : [ev.midi]);
    const vel = Math.max(0.05, Math.min(1, ev.vel ?? 0.85));
    const at = Math.max(0, ev.at);
    const dur = Math.max(0.08, ev.dur);
    const bus: PlaybackBus = ev.bus ?? 'user';
    for (const midi of midis) {
      raw.push({ midi, at, dur, vel, bus });
    }
  }
  raw.sort((a, b) => a.at - b.at || a.midi - b.midi);

  const nextByMidi = new Map<number, number>();
  const out = new Array<NormalizedNoteItem>(raw.length);
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const item = raw[i]!;
    const nextAt = nextByMidi.get(item.midi) ?? null;
    // 检查紧随其后的旋律音是否为 1~2 半音级进（级进时收紧止音尾防浑浊，五声/和弦跳进时放开半踏板共鸣）
    let hasCloseStepNeighbor = false;
    for (let j = i + 1; j < raw.length; j += 1) {
      const nxt = raw[j]!;
      if (nxt.at <= item.at + 0.02) continue;
      if (nxt.at > item.at + item.dur + 0.25) break;
      const diff = Math.abs(nxt.midi - item.midi);
      if (diff === 1 || diff === 2) {
        hasCloseStepNeighbor = true;
        break;
      }
    }
    out[i] = {
      midi: item.midi,
      at: item.at,
      dur: item.dur,
      vel: item.vel,
      bus: item.bus,
      nextSameMidiAt: nextAt !== null && nextAt > item.at + 0.015 ? nextAt : null,
      hasCloseStepNeighbor,
    };
    nextByMidi.set(item.midi, item.at);
  }
  return out;
}

function clampBusGain(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

/** 生成 1.15 秒温暖木质琴房立体声脉冲响应（零外部网络请求，消除干采样尾音生硬截断感）。 */
function createWarmRoomImpulse(context: AudioContext): AudioBuffer {
  const sr = context.sampleRate;
  const duration = 1.15;
  const length = Math.round(sr * duration);
  const impulse = context.createBuffer(2, length, sr);

  // 确定性伪随机源，避免每次创建音色有微小差异
  let seed = 0x9e3779b9;
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch += 1) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    // 早期木质墙面反射点（毫秒）
    const earlyTaps = ch === 0 ? [0.017, 0.031, 0.049] : [0.021, 0.036, 0.054];
    for (const tapSec of earlyTaps) {
      const idx = Math.min(length - 1, Math.round(tapSec * sr));
      data[idx] = 0.24 * Math.exp(-tapSec * 6);
    }
    for (let i = Math.round(0.012 * sr); i < length; i += 1) {
      const t = i / sr;
      const env = Math.pow(1 - t / duration, 2.6) * Math.exp(-t * 3.1);
      const white = nextRand();
      // 一阶温暖低通滤波（削去高频金属毛刺，只保留木质共鸣箱泛音）
      lp = lp * 0.72 + white * 0.28;
      data[i]! += lp * env * 0.36;
    }
  }
  return impulse;
}

export class PianoEngine {
  #samples: PianoSamples | null = null;
  #loading: Promise<PianoSamples> | null = null;
  #progressListeners = new Set<(ratio: number) => void>();
  #lastProgress = 0;
  #gestureActivated = false;
  #voiceMixBus: GainNode | null = null;
  #melodyBus: GainNode | null = null;
  #accompBus: GainNode | null = null;
  #drumBus: GainNode | null = null;
  #master: GainNode | null = null;
  #volume = 0.9;
  #melodyGuideVolume = 0.75;
  #accompGuideVolume = 0.35;
  #drumVolume = 0.65;
  #active = new Set<AudioBufferSourceNode>();
  #activeDrums = new Set<AudioScheduledSourceNode>();
  #noiseBuffer: AudioBuffer | null = null;
  #liveVoicesByMidi = new Map<number, { gain: GainNode; source: AudioBufferSourceNode }>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #lookaheadTimer: ReturnType<typeof setInterval> | null = null;
  #loopTimer: ReturnType<typeof setTimeout> | null = null;
  #seqStartCtxSec: number | null = null;
  #backingLoopPeriodSec: number | null = null;
  #settle: (() => void) | null = null;
  #metroTimer: ReturnType<typeof setInterval> | null = null;
  #metroBeat = 0;

  constructor(private readonly options: { baseUrl?: string } = {}) {}

  isReady(): boolean {
    return this.#samples !== null;
  }

  hasGesture(): boolean {
    return this.#gestureActivated || this.#samples !== null || this.#loading !== null;
  }

  get progress(): number {
    return this.#samples !== null ? 1 : this.#lastProgress;
  }

  /** 返回当前正在播题序列相对起播点的精确硬件音频时钟毫秒数（供手型动画零漂移同步）。 */
  getPlaybackElapsedMs(): number | null {
    if (this.#samples === null || this.#seqStartCtxSec === null) {
      return null;
    }
    const rawSec = this.#samples.context.currentTime - this.#seqStartCtxSec;
    if (
      this.#backingLoopPeriodSec !== null &&
      this.#backingLoopPeriodSec > 0 &&
      rawSec >= this.#backingLoopPeriodSec
    ) {
      return (rawSec % this.#backingLoopPeriodSec) * 1000;
    }
    return rawSec * 1000;
  }

  /** 首次用户交互时静默预热音频上下文与钢琴采样，避免切关反复弹出「点一下开始」。 */
  warmup(): void {
    this.#gestureActivated = true;
    this.unlock();
    if (this.#samples === null && this.#loading === null) {
      void this.load().catch((error: unknown) => {
        console.warn('yuegan: 采样预热失败', error);
      });
    }
  }

  /** 总音量（设置页的音量滑杆）。 */
  setVolume(value: number): void {
    this.#volume = value;
    if (this.#master !== null) {
      this.#master.gain.value = value;
    }
  }

  /** 主旋律引导音量（实时平滑调节，无点击爆音、无需重播）。 */
  setMelodyGuideVolume(value: number): void {
    const clamped = clampBusGain(value, this.#melodyGuideVolume);
    this.#melodyGuideVolume = clamped;
    if (this.#melodyBus !== null && this.#samples !== null) {
      this.#melodyBus.gain.setTargetAtTime(clamped, this.#samples.context.currentTime, 0.03);
    }
  }

  /** 伴奏和弦音量（实时平滑调节）。 */
  setAccompGuideVolume(value: number): void {
    const clamped = clampBusGain(value, this.#accompGuideVolume);
    this.#accompGuideVolume = clamped;
    if (this.#accompBus !== null && this.#samples !== null) {
      this.#accompBus.gain.setTargetAtTime(clamped, this.#samples.context.currentTime, 0.03);
    }
  }

  /** 鼓组律动音量（实时平滑调节）。 */
  setDrumVolume(value: number): void {
    const clamped = clampBusGain(value, this.#drumVolume);
    this.#drumVolume = clamped;
    if (this.#drumBus !== null && this.#samples !== null) {
      this.#drumBus.gain.setTargetAtTime(clamped, this.#samples.context.currentTime, 0.03);
    }
  }

  getMelodyGuideVolume(): number {
    return this.#melodyGuideVolume;
  }

  getAccompGuideVolume(): number {
    return this.#accompGuideVolume;
  }

  getDrumVolume(): number {
    return this.#drumVolume;
  }

  get loadedCount(): number {
    return this.#samples?.loadedCount ?? 0;
  }

  get totalCount(): number {
    return this.#samples?.totalCount ?? 0;
  }

  #ensureOutputBus(context: AudioContext): AudioNode {
    if (this.#voiceMixBus !== null) {
      return this.#voiceMixBus;
    }
    const master = context.createGain();
    master.gain.value = this.#volume;
    master.connect(context.destination);
    this.#master = master;

    // 高阈值真峰值安全限幅器（-2dB 仅拦截极端多音叠加削波，常规弹奏绝不产生音量抽吸感）
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2.0;
    limiter.knee.value = 6;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.09;
    limiter.connect(master);

    const voiceBus = context.createGain();
    voiceBus.gain.value = 1.0;

    // 88% 直达干声 + 14% 温暖琴房自然混响
    const dryGain = context.createGain();
    dryGain.gain.value = 0.9;
    voiceBus.connect(dryGain).connect(limiter);

    try {
      const conv = context.createConvolver();
      conv.buffer = createWarmRoomImpulse(context);
      const wetGain = context.createGain();
      wetGain.gain.value = 0.14;
      voiceBus.connect(conv).connect(wetGain).connect(limiter);
    } catch {
      // 极端环境下不支持 Convolver 则仅走干声
    }

    this.#voiceMixBus = voiceBus;

    const melodyBus = context.createGain();
    melodyBus.gain.value = this.#melodyGuideVolume;
    melodyBus.connect(voiceBus);
    this.#melodyBus = melodyBus;

    const accompBus = context.createGain();
    accompBus.gain.value = this.#accompGuideVolume;
    accompBus.connect(voiceBus);
    this.#accompBus = accompBus;

    // 鼓组直连限幅器/主输出，绕过琴房混响以保持干脆清晰的底鼓与军鼓瞬态
    const drumBus = context.createGain();
    drumBus.gain.value = this.#drumVolume;
    drumBus.connect(limiter);
    this.#drumBus = drumBus;

    return voiceBus;
  }

  #resolveNoteBus(context: AudioContext, bus: PlaybackBus): AudioNode {
    const defaultBus = this.#ensureOutputBus(context);
    if (bus === 'melody') {
      return this.#melodyBus ?? defaultBus;
    }
    if (bus === 'accompaniment') {
      return this.#accompBus ?? defaultBus;
    }
    return defaultBus;
  }

  #getNoiseBuffer(context: AudioContext): AudioBuffer {
    if (this.#noiseBuffer !== null && this.#noiseBuffer.sampleRate === context.sampleRate) {
      return this.#noiseBuffer;
    }
    const sr = context.sampleRate;
    const len = Math.max(1, Math.round(sr * 0.25));
    const buf = context.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    let seed = 0x51a7c3d1;
    for (let i = 0; i < len; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    this.#noiseBuffer = buf;
    return buf;
  }

  #trackDrumNode(node: AudioScheduledSourceNode): void {
    this.#activeDrums.add(node);
    node.onended = () => {
      this.#activeDrums.delete(node);
    };
  }

  #scheduleDrumHit(
    context: AudioContext,
    startAt: number,
    hit: DrumHitScheduleItem,
  ): void {
    this.#ensureOutputBus(context);
    const drumBus = this.#drumBus ?? this.#master ?? context.destination;
    const t = Math.max(context.currentTime, startAt + Math.max(0, hit.atSec));
    const vel = Math.max(0.05, Math.min(1, hit.vel));

    if (hit.kind === 'kick') {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(130, t);
      osc.frequency.exponentialRampToValueAtTime(48, t + 0.09);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.82 * vel, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

      osc.connect(gain).connect(drumBus);
      osc.start(t);
      osc.stop(t + 0.25);
      this.#trackDrumNode(osc);
      return;
    }

    if (hit.kind === 'snare') {
      const noise = context.createBufferSource();
      noise.buffer = this.#getNoiseBuffer(context);
      const bp = context.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1850, t);
      bp.Q.setValueAtTime(1.1, t);
      const nGain = context.createGain();
      nGain.gain.setValueAtTime(0.0001, t);
      nGain.gain.linearRampToValueAtTime(0.38 * vel, t + 0.003);
      nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      noise.connect(bp).connect(nGain).connect(drumBus);
      noise.start(t);
      noise.stop(t + 0.17);
      this.#trackDrumNode(noise);

      const body = context.createOscillator();
      const bGain = context.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(185, t);
      body.frequency.exponentialRampToValueAtTime(112, t + 0.06);
      bGain.gain.setValueAtTime(0.0001, t);
      bGain.gain.linearRampToValueAtTime(0.28 * vel, t + 0.003);
      bGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      body.connect(bGain).connect(drumBus);
      body.start(t);
      body.stop(t + 0.11);
      this.#trackDrumNode(body);
      return;
    }

    if (hit.kind === 'hihat') {
      const noise = context.createBufferSource();
      noise.buffer = this.#getNoiseBuffer(context);
      const hp = context.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(6800, t);
      hp.Q.setValueAtTime(0.8, t);
      const hGain = context.createGain();
      hGain.gain.setValueAtTime(0.0001, t);
      hGain.gain.linearRampToValueAtTime(0.24 * vel, t + 0.002);
      hGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);
      noise.connect(hp).connect(hGain).connect(drumBus);
      noise.start(t);
      noise.stop(t + 0.075);
      this.#trackDrumNode(noise);
      return;
    }

    const accent = hit.kind === 'count-accent';
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 940 : 680, t);
    osc.frequency.exponentialRampToValueAtTime(accent ? 480 : 350, t + 0.035);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime((accent ? 0.34 : 0.2) * vel, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);
    osc.connect(gain).connect(drumBus);
    osc.start(t);
    osc.stop(t + 0.075);
    this.#trackDrumNode(osc);
  }

  /** 加载采样。必须由用户手势触发（iOS 的 AudioContext 策略）。 */
  async load(onProgress?: (ratio: number) => void): Promise<void> {
    this.#gestureActivated = true;
    if (this.#samples !== null) {
      this.#lastProgress = 1;
      onProgress?.(1);
      this.unlock();
      return;
    }
    if (onProgress !== undefined) {
      this.#progressListeners.add(onProgress);
      if (this.#lastProgress > 0) {
        onProgress(this.#lastProgress);
      }
    }
    if (this.#loading === null) {
      this.#loading = loadPianoSamples({
        ...(this.options.baseUrl === undefined ? {} : { baseUrl: this.options.baseUrl }),
        onProgress: (ratio) => {
          this.#lastProgress = ratio;
          for (const listener of this.#progressListeners) {
            listener(ratio);
          }
        },
      });
    }
    try {
      this.#samples = await this.#loading;
    } catch (error) {
      this.#loading = null;
      throw error;
    } finally {
      if (onProgress !== undefined) {
        this.#progressListeners.delete(onProgress);
      }
    }
    this.#lastProgress = 1;
    this.#ensureOutputBus(this.#samples.context);
  }

  /**
   * 播放一串事件，返回的 Promise 在整串播完后 resolve。
   *
   * 核心流畅度保障：
   *   1. 6 秒大窗口硬件时钟前瞻调度，任何 React 渲染或浏览器 GC 都不会干扰 C++ 音频线程的精确节拍；
   *   2. `source.start(noteStart, trimOffsetSec)` 直接从锤头击弦零交叉点起播，0 毫秒 MP3 头部静音拖延；
   *   3. 持音期间完全保留 Salamander 原声琴弦录音的自然衰减，松键处采用纯指数半踏板余韵 + 琴房混响。
   */
  async playEvents(events: readonly PlaybackEvent[]): Promise<void> {
    const samples = this.#samples;
    if (samples === null) {
      throw new Error('钢琴音色还没加载完');
    }

    this.stopNow();
    if (samples.context.state === 'suspended') {
      await samples.context.resume();
    }

    const total = eventsDuration(events);
    const items = flattenAndLinkNotes(events);

    let finish: (() => void) | null = null;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#settle = () => {
      if (finish !== null) {
        const done = finish;
        finish = null;
        if (this.#lookaheadTimer !== null) {
          clearInterval(this.#lookaheadTimer);
          this.#lookaheadTimer = null;
        }
        this.#timer = null;
        this.#seqStartCtxSec = null;
        this.#settle = null;
        done();
      }
    };
    const settle = this.#settle;

    if (items.length === 0) {
      settle();
      return;
    }

    const startAt = samples.context.currentTime + 0.04;
    this.#seqStartCtxSec = startAt;
    let nextIdx = 0;

    const pumpLookahead = (): void => {
      const horizonSec = samples.context.currentTime - startAt + LOOKAHEAD_WINDOW_SEC;
      while (nextIdx < items.length && items[nextIdx]!.at <= horizonSec) {
        this.#scheduleNoteItem(
          samples,
          startAt,
          items[nextIdx]!,
          nextIdx === items.length - 1,
        );
        nextIdx += 1;
      }
      if (nextIdx >= items.length && this.#lookaheadTimer !== null) {
        clearInterval(this.#lookaheadTimer);
        this.#lookaheadTimer = null;
      }
    };

    pumpLookahead();
    if (nextIdx < items.length) {
      this.#lookaheadTimer = setInterval(pumpLookahead, SCHEDULER_TICK_MS);
    }

    this.#timer = setTimeout(settle, Math.ceil((total + 0.35) * 1000));
    await finished;
  }

  /** 实时弹奏复音触发（鼠标点键、电脑键盘、MIDI 回响共用，绝不切断前一个正在共鸣的音符或伴奏）。 */
  triggerNotes(midis: readonly number[], durSec = 0.72, vel = 0.86): void {
    const samples = this.#samples;
    if (samples === null || midis.length === 0) return;
    this.unlock();
    const now = samples.context.currentTime + 0.004;
    for (const midi of midis) {
      const prev = this.#liveVoicesByMidi.get(midi);
      if (prev !== undefined) {
        try {
          const curVal = Math.max(0.0002, prev.gain.gain.value);
          prev.gain.gain.cancelScheduledValues(now);
          prev.gain.gain.setValueAtTime(curVal, now);
          prev.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
          prev.source.stop(now + 0.05);
        } catch {
          // 已自然结束则忽略
        }
        this.#liveVoicesByMidi.delete(midi);
      }
      const voice = this.#scheduleNoteItem(
        samples,
        now,
        {
          midi,
          at: 0,
          dur: durSec,
          vel,
          bus: 'user',
          nextSameMidiAt: null,
          hasCloseStepNeighbor: false,
        },
        false,
      );
      this.#liveVoicesByMidi.set(midi, voice);
    }
  }

  /**
   * 统一硬件时钟多轨伴奏播放器（主旋律 + 伴奏 + 鼓组共用同一 6 秒前瞻硬件时间轴）。
   * 支持无缝循环（`loop: true`），并在每次回环时精确同步 `#seqStartCtxSec` 与 `onLoopCycle`。
   */
  async playSongBacking(options: {
    melodyEvents?: readonly PlaybackEvent[];
    accompEvents?: readonly PlaybackEvent[];
    drumHits?: readonly DrumHitScheduleItem[];
    totalDurationSec: number;
    loop?: boolean;
    onLoopCycle?: (cycleIndex: number) => void;
  }): Promise<void> {
    const samples = this.#samples;
    if (samples === null) {
      throw new Error('钢琴音色还没加载完');
    }

    this.stopNow();
    if (samples.context.state === 'suspended') {
      await samples.context.resume();
    }
    this.#ensureOutputBus(samples.context);

    const melodyTagged: PlaybackEvent[] = (options.melodyEvents ?? []).map((ev) => ({
      ...ev,
      bus: ev.bus ?? 'melody',
    }));
    const accompTagged: PlaybackEvent[] = (options.accompEvents ?? []).map((ev) => ({
      ...ev,
      bus: ev.bus ?? 'accompaniment',
    }));
    const noteItems = [
      ...flattenAndLinkNotes(melodyTagged),
      ...flattenAndLinkNotes(accompTagged),
    ].sort((a, b) => a.at - b.at || a.midi - b.midi);

    const drumItems: DrumHitScheduleItem[] = [...(options.drumHits ?? [])]
      .filter((h) => Number.isFinite(h.atSec) && h.atSec >= 0)
      .sort((a, b) => a.atSec - b.atSec);

    const loop = options.loop === true;
    const totalDurSec = Math.max(0, options.totalDurationSec);

    let finish: (() => void) | null = null;
    let cancelled = false;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#settle = () => {
      cancelled = true;
      if (finish !== null) {
        const done = finish;
        finish = null;
        if (this.#lookaheadTimer !== null) {
          clearInterval(this.#lookaheadTimer);
          this.#lookaheadTimer = null;
        }
        if (this.#loopTimer !== null) {
          clearTimeout(this.#loopTimer);
          this.#loopTimer = null;
        }
        this.#timer = null;
        this.#seqStartCtxSec = null;
        this.#backingLoopPeriodSec = null;
        this.#settle = null;
        done();
      }
    };
    const settle = this.#settle;

    if (totalDurSec <= 0 && noteItems.length === 0 && drumItems.length === 0) {
      settle();
      return;
    }

    const startAt = samples.context.currentTime + 0.04;
    const safeCycleSec = Math.max(0.05, totalDurSec);
    this.#seqStartCtxSec = startAt;
    this.#backingLoopPeriodSec = loop ? safeCycleSec : null;

    let schedCycle = 0;
    let noteCursor = 0;
    let drumCursor = 0;

    const pumpLookahead = (): void => {
      if (cancelled) return;
      const horizonFromStart = samples.context.currentTime - startAt + LOOKAHEAD_WINDOW_SEC;
      while (true) {
        const cycleOffset = schedCycle * safeCycleSec;
        const cycleStartAt = startAt + cycleOffset;

        while (
          noteCursor < noteItems.length &&
          cycleOffset + noteItems[noteCursor]!.at <= horizonFromStart
        ) {
          this.#scheduleNoteItem(samples, cycleStartAt, noteItems[noteCursor]!, false);
          noteCursor += 1;
        }
        while (
          drumCursor < drumItems.length &&
          cycleOffset + drumItems[drumCursor]!.atSec <= horizonFromStart
        ) {
          this.#scheduleDrumHit(samples.context, cycleStartAt, drumItems[drumCursor]!);
          drumCursor += 1;
        }

        const cycleDone = noteCursor >= noteItems.length && drumCursor >= drumItems.length;
        if (!cycleDone) {
          break;
        }
        if (!loop) {
          if (this.#lookaheadTimer !== null) {
            clearInterval(this.#lookaheadTimer);
            this.#lookaheadTimer = null;
          }
          break;
        }
        const nextCycleOffset = (schedCycle + 1) * safeCycleSec;
        if (nextCycleOffset > horizonFromStart) {
          break;
        }
        schedCycle += 1;
        noteCursor = 0;
        drumCursor = 0;
      }
    };

    pumpLookahead();
    if (loop || noteCursor < noteItems.length || drumCursor < drumItems.length) {
      this.#lookaheadTimer = setInterval(pumpLookahead, SCHEDULER_TICK_MS);
    }

    if (loop) {
      const scheduleCycleWrap = (nextCycle: number): void => {
        if (cancelled) return;
        const targetCtxSec = startAt + nextCycle * safeCycleSec;
        const delayMs = Math.max(10, Math.ceil((targetCtxSec - samples.context.currentTime) * 1000));
        this.#loopTimer = setTimeout(() => {
          if (cancelled) return;
          this.#seqStartCtxSec = targetCtxSec;
          options.onLoopCycle?.(nextCycle);
          scheduleCycleWrap(nextCycle + 1);
        }, delayMs);
      };
      scheduleCycleWrap(1);
    } else {
      const maxNoteEnd = noteItems.reduce((m, n) => Math.max(m, n.at + n.dur), 0);
      const maxDrumEnd = drumItems.reduce((m, d) => Math.max(m, d.atSec + 0.25), 0);
      const waitSec = Math.max(totalDurSec, maxNoteEnd, maxDrumEnd);
      this.#timer = setTimeout(settle, Math.max(50, Math.ceil((waitSec + 0.25) * 1000)));
    }

    await finished;
  }

  /** 叠加带相对时间轴 `at` 的即兴回放事件，不打断正在播放的主旋律/伴奏/鼓组循环。 */
  playTimedOverlay(events: readonly PlaybackEvent[]): void {
    const samples = this.#samples;
    if (samples === null || events.length === 0) return;
    this.unlock();
    if (samples.context.state === 'suspended') {
      void samples.context.resume();
    }
    const startAt = samples.context.currentTime + 0.02;
    const items = flattenAndLinkNotes(events);
    for (const item of items) {
      this.#scheduleNoteItem(samples, startAt, item, false);
    }
  }

  /** 叠加柔和伴奏事件（不中断当前正在发声的主旋律，供分手伴奏使用）。 */
  overlayEvents(events: readonly PlaybackEvent[]): void {
    const samples = this.#samples;
    if (samples === null || events.length === 0) return;
    this.unlock();
    const startAt = samples.context.currentTime + 0.012;
    const items = flattenAndLinkNotes(events);
    for (const item of items) {
      this.#scheduleNoteItem(samples, startAt, item, false);
    }
  }

  #scheduleNoteItem(
    samples: PianoSamples,
    startAt: number,
    item: NormalizedNoteItem,
    isFinalItem: boolean,
  ): { source: AudioBufferSourceNode; gain: GainNode } {
    const bus = this.#resolveNoteBus(samples.context, item.bus);
    const { buffer, playbackRate, trimOffsetSec, normGain } = samples.pick(item.midi - 60);
    const source = samples.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;

    const gain = samples.context.createGain();
    const targetStart = startAt + item.at;
    const noteStart = targetStart >= samples.context.currentTime ? targetStart : samples.context.currentTime;
    const sustainEnd = noteStart + Math.max(0.09, item.dur);

    // 智能和声半踏板余韵：五声/和弦跳进保留丰满泛音（0.62~0.85s），半音/全音级进收紧至 0.32s 防糊，同音重击平滑衔接
    const basePedalTail =
      item.midi < 55
        ? 0.82
        : item.hasCloseStepNeighbor
          ? 0.32
          : item.midi < 68
            ? 0.62
            : 0.48;
    const maxStopAt =
      item.nextSameMidiAt !== null
        ? Math.max(noteStart + 0.08, startAt + item.nextSameMidiAt + 0.035)
        : sustainEnd + basePedalTail;
    const releaseStart = Math.min(sustainEnd, Math.max(noteStart + 0.015, maxStopAt - 0.055));
    const stopAt = Math.max(releaseStart + 0.055, Math.min(sustainEnd + basePedalTail, maxStopAt));

    const peak = Math.max(0.002, Math.min(0.95, item.vel * normGain * VOICE_HEADROOM));
    gain.gain.setValueAtTime(0.0001, noteStart);
    gain.gain.linearRampToValueAtTime(peak, noteStart + 0.003);
    // 持音阶段绝不人为篡改增益，100% 呈现 Salamander 真实钢琴录音自带的琴弦木质泛音衰减
    gain.gain.setValueAtTime(peak, releaseStart);
    // 纯 W3C 标准单段指数止音释放，无任何时间轴指令冲突或爆音跳变
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

    source.connect(gain).connect(bus);
    source.start(noteStart, trimOffsetSec);
    source.stop(stopAt + 0.01);
    source.onended = () => {
      this.#active.delete(source);
      if (isFinalItem && this.#lookaheadTimer === null && this.#active.size === 0) {
        this.#settle?.();
      }
    };
    this.#active.add(source);
    return { source, gain };
  }

  /** 同步停掉所有正在发声的采样（换题、离开页面时用）。 */
  stopNow(): void {
    if (this.#lookaheadTimer !== null) {
      clearInterval(this.#lookaheadTimer);
      this.#lookaheadTimer = null;
    }
    if (this.#loopTimer !== null) {
      clearTimeout(this.#loopTimer);
      this.#loopTimer = null;
    }
    const now = this.#samples?.context.currentTime;
    for (const source of this.#active) {
      try {
        source.onended = null;
        if (now !== undefined) {
          source.stop(now + 0.015);
        } else {
          source.stop();
        }
      } catch {
        // 已经停了就忽略
      }
    }
    this.#active.clear();
    for (const node of this.#activeDrums) {
      try {
        node.onended = null;
        if (now !== undefined) {
          node.stop(now + 0.015);
        } else {
          node.stop();
        }
      } catch {
        // 已经停了就忽略
      }
    }
    this.#activeDrums.clear();
    this.#liveVoicesByMidi.clear();
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#seqStartCtxSec = null;
    this.#backingLoopPeriodSec = null;
    this.#settle?.();
    this.#settle = null;
  }

  /** 用户手势里调用一次，解锁浏览器的音频策略。 */
  unlock(): void {
    const ctx = this.#samples?.context;
    if (ctx !== undefined && ctx.state === 'suspended') {
      void ctx.resume();
    }
  }

  /** 发出单声柔和木鱼拍点（用于节拍器与节奏模块预备拍/敲击反馈）。 */
  playWoodblockClick(accent = false): void {
    const ctx = this.#samples?.context;
    if (ctx === undefined) return;
    const now = ctx.currentTime + 0.01;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 880 : 660, now);
    osc.frequency.exponentialRampToValueAtTime(accent ? 440 : 330, now + 0.035);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(
      accent ? 0.24 * this.#volume : 0.14 * this.#volume,
      now + 0.005,
    );
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain).connect(this.#master ?? ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  /** 启动柔和木鱼拍点节拍器（四分音符一拍），练盲弹时帮忙稳住律动。 */
  startMetronome(quarterBeatSec: number): void {
    this.stopMetronome();
    this.unlock();
    const ms = Math.max(250, Math.min(2000, Math.round(quarterBeatSec * 1000)));
    const click = (): void => {
      const accent = this.#metroBeat % 4 === 0;
      this.#metroBeat += 1;
      this.playWoodblockClick(accent);
    };
    this.#metroBeat = 0;
    click();
    this.#metroTimer = setInterval(click, ms);
  }

  stopMetronome(): void {
    if (this.#metroTimer !== null) {
      clearInterval(this.#metroTimer);
      this.#metroTimer = null;
    }
  }

  isMetronomeRunning(): boolean {
    return this.#metroTimer !== null;
  }
}

/** 全站共享一个引擎：一次加载，一套音色。 */
export const pianoEngine = new PianoEngine();
