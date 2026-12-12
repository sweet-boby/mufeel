/**
 * 采样播放引擎（基础设施层）：把「一串带时间的音符事件」放出来。
 *
 * 这是全站唯一的发声通道——earpath 侧的题型（音程/和弦/音阶/终止式/旋律）直接给它一串事件，
 * yuegan 侧的排序题经 core 的 `AudioPlayer` 端口（适配器见 `core-audio-player.ts` 的
 * `PianoEngineAudioPlayer`）走到这里。因此全站音色一致，也只有一次采样加载。
 *
 * 音高坐标：本引擎收 MIDI 号（C4 = 60）。core 的半音坐标（C4 = 0）在适配器里换算。
 */

import { eventsDuration, type PlaybackEvent } from '../../questions/playback';
import { loadPianoSamples, type PianoSamples } from './piano-samples';

interface NormalizedNoteItem {
  readonly midi: number;
  readonly at: number;
  readonly dur: number;
  readonly vel: number;
  readonly nextSameMidiAt: number | null;
}

/** 前瞻调度窗口（秒）与补帧周期（毫秒）：保证长曲连播同一时刻只有十几个活跃音频节点。 */
const LOOKAHEAD_WINDOW_SEC = 1.8;
const SCHEDULER_TICK_MS = 140;
/** 多声部基准增益，配合母带压缩器杜绝双手和弦+延音叠加时的数字削波爆音。 */
const VOICE_HEADROOM = 0.62;

function flattenAndLinkNotes(events: readonly PlaybackEvent[]): NormalizedNoteItem[] {
  const raw: { midi: number; at: number; dur: number; vel: number }[] = [];
  for (const ev of events) {
    const midis = ev.midis ?? (ev.midi === undefined ? [] : [ev.midi]);
    const vel = Math.max(0.05, Math.min(1, ev.vel ?? 0.85));
    const at = Math.max(0, ev.at);
    const dur = Math.max(0.06, ev.dur);
    for (const midi of midis) {
      raw.push({ midi, at, dur, vel });
    }
  }
  raw.sort((a, b) => a.at - b.at || a.midi - b.midi);

  const nextByMidi = new Map<number, number>();
  const out = new Array<NormalizedNoteItem>(raw.length);
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const item = raw[i]!;
    const nextAt = nextByMidi.get(item.midi) ?? null;
    out[i] = {
      midi: item.midi,
      at: item.at,
      dur: item.dur,
      vel: item.vel,
      nextSameMidiAt: nextAt !== null && nextAt > item.at + 0.01 ? nextAt : null,
    };
    nextByMidi.set(item.midi, item.at);
  }
  return out;
}

export class PianoEngine {
  #samples: PianoSamples | null = null;
  #loading: Promise<PianoSamples> | null = null;
  #progressListeners = new Set<(ratio: number) => void>();
  #lastProgress = 0;
  #gestureActivated = false;
  #compressor: DynamicsCompressorNode | null = null;
  #master: GainNode | null = null;
  #volume = 0.9;
  #active = new Set<AudioBufferSourceNode>();
  #liveVoicesByMidi = new Map<number, { gain: GainNode; source: AudioBufferSourceNode }>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #lookaheadTimer: ReturnType<typeof setInterval> | null = null;
  #seqStartCtxSec: number | null = null;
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
    return (this.#samples.context.currentTime - this.#seqStartCtxSec) * 1000;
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

  get loadedCount(): number {
    return this.#samples?.loadedCount ?? 0;
  }

  get totalCount(): number {
    return this.#samples?.totalCount ?? 0;
  }

  #ensureOutputBus(context: AudioContext): AudioNode {
    if (this.#master === null) {
      this.#master = context.createGain();
      this.#master.gain.value = this.#volume;
      this.#master.connect(context.destination);
    }
    if (this.#compressor === null) {
      const comp = context.createDynamicsCompressor();
      comp.threshold.value = -6;
      comp.knee.value = 14;
      comp.ratio.value = 3.2;
      comp.attack.value = 0.003;
      comp.release.value = 0.22;
      comp.connect(this.#master);
      this.#compressor = comp;
    }
    return this.#compressor;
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
   * 采用「硬件时钟滑动前瞻调度（Lookahead Scheduler）」：
   *   1. 即使是 350+ 步的全曲连播，也不会在起播瞬间一次性创建近千个 Web Audio 节点阻塞主线程，
   *      而是始终保持未来 1.8s 窗口内的音频节点在硬件时钟上精确排队；
   *   2. 采用 2ms 极短起音保留钢琴锤头瞬态，并在时值结束后给足真实钢琴止音毡自然泛音余韵，
   *      彻底消除短音符被提前硬切造成的「一卡一卡」断气感。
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

    const startAt = samples.context.currentTime + 0.035;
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

    this.#timer = setTimeout(settle, Math.ceil((total + 0.28) * 1000));
    await finished;
  }

  /** 实时弹奏复音触发（鼠标点键、电脑键盘、MIDI 回响共用，绝不切断前一个正在共鸣的音符或伴奏）。 */
  triggerNotes(midis: readonly number[], durSec = 0.65, vel = 0.86): void {
    const samples = this.#samples;
    if (samples === null || midis.length === 0) return;
    this.unlock();
    const now = samples.context.currentTime + 0.005;
    for (const midi of midis) {
      const prev = this.#liveVoicesByMidi.get(midi);
      if (prev !== undefined) {
        try {
          prev.gain.gain.cancelScheduledValues(now);
          prev.gain.gain.setTargetAtTime(0.0001, now, 0.015);
          prev.source.stop(now + 0.06);
        } catch {
          // 已自然结束则忽略
        }
        this.#liveVoicesByMidi.delete(midi);
      }
      const voice = this.#scheduleNoteItem(
        samples,
        now,
        { midi, at: 0, dur: durSec, vel, nextSameMidiAt: null },
        false,
      );
      this.#liveVoicesByMidi.set(midi, voice);
    }
  }

  /** 叠加柔和伴奏事件（不中断当前正在发声的主旋律，供分手伴奏使用）。 */
  overlayEvents(events: readonly PlaybackEvent[]): void {
    const samples = this.#samples;
    if (samples === null || events.length === 0) return;
    this.unlock();
    const startAt = samples.context.currentTime + 0.015;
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
    const bus = this.#ensureOutputBus(samples.context);
    const { buffer, playbackRate } = samples.pick(item.midi - 60);
    const source = samples.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;

    const gain = samples.context.createGain();
    const noteStart = Math.max(samples.context.currentTime, startAt + item.at);
    const sustainEnd = noteStart + Math.max(0.06, item.dur);

    // 真实钢琴自然余韵（Damper Release）：低音弦共鸣更绵长，高音弦清脆连贯；同音重击时在下次击弦处平滑止音
    const naturalRelease = item.midi < 55 ? 0.44 : item.midi < 67 ? 0.32 : 0.25;
    const maxStopAt =
      item.nextSameMidiAt !== null
        ? Math.max(noteStart + 0.055, startAt + item.nextSameMidiAt + 0.022)
        : sustainEnd + naturalRelease;
    const releaseStart = Math.min(sustainEnd, Math.max(noteStart + 0.012, maxStopAt - 0.045));
    const stopAt = Math.max(releaseStart + 0.045, Math.min(sustainEnd + naturalRelease, maxStopAt));
    const timeConstant = Math.max(0.016, (stopAt - releaseStart) * 0.26);

    const peak = Math.max(0.002, item.vel * VOICE_HEADROOM);
    gain.gain.setValueAtTime(0.0001, noteStart);
    gain.gain.linearRampToValueAtTime(peak, noteStart + 0.0025);
    // 持音阶段微弱自然弦衰减，听感比死板方波包络更接近真实三角钢琴
    const sustainFloor = peak * Math.max(0.76, 1 - item.dur * 0.08);
    if (releaseStart > noteStart + 0.006) {
      gain.gain.exponentialRampToValueAtTime(Math.max(0.001, sustainFloor), releaseStart);
    }
    gain.gain.setTargetAtTime(0.0001, releaseStart, timeConstant);
    gain.gain.linearRampToValueAtTime(0, stopAt);

    source.connect(gain).connect(bus);
    source.start(noteStart);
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
    this.#liveVoicesByMidi.clear();
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#seqStartCtxSec = null;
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
