/**
 * Web MIDI 硬件适配层（基础设施层）：连接罗兰 FP-30 / FP-30X 等电钢琴与 MIDI 键盘。
 *
 * 能力：
 *   1. 检测浏览器支持度与热插拔状态，通过 `useSyncExternalStore` 模式向 React 暴露连接快照；
 *   2. 监听 Note On / Note Off 与踏板（CC 64 延音 / CC 67 柔音）上升沿（带 220ms 防抖）；
 *   3. 可选 MIDI Out 播题：把 PlaybackEvent[] 直接发给电钢琴内置音源发声。
 */

import { eventsDuration, type PlaybackEvent } from '../../questions/playback';

export type MidiConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'no-device'
  | 'denied'
  | 'unsupported';

export interface MidiSnapshot {
  readonly status: MidiConnectionStatus;
  readonly deviceNames: readonly string[];
  readonly hasOutput: boolean;
}

export type MidiInputEvent =
  | { readonly type: 'noteon'; readonly midi: number; readonly velocity: number }
  | { readonly type: 'noteoff'; readonly midi: number }
  | { readonly type: 'pedal-down'; readonly cc: number }
  | { readonly type: 'pedal-up'; readonly cc: number };

export class MidiEngine {
  #access: MIDIAccess | null = null;
  #connecting: Promise<void> | null = null;
  #snapshot: MidiSnapshot = {
    status:
      typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator ? 'idle' : 'unsupported',
    deviceNames: [],
    hasOutput: false,
  };
  #snapshotListeners = new Set<() => void>();
  #eventListeners = new Set<(event: MidiInputEvent) => void>();
  #pedalDown = new Map<number, boolean>();
  #lastPedalAt = new Map<number, number>();

  #outTimers: number[] = [];
  #activeOutNotes = new Set<number>();
  #outSettle: (() => void) | null = null;

  getSnapshot = (): MidiSnapshot => this.#snapshot;

  subscribeSnapshot = (listener: () => void): (() => void) => {
    this.#snapshotListeners.add(listener);
    return () => {
      this.#snapshotListeners.delete(listener);
    };
  };

  subscribeEvents(handler: (event: MidiInputEvent) => void): () => void {
    this.#eventListeners.add(handler);
    return () => {
      this.#eventListeners.delete(handler);
    };
  }

  #emitSnapshot(next: MidiSnapshot): void {
    this.#snapshot = next;
    for (const listener of this.#snapshotListeners) {
      listener();
    }
  }

  #emitEvent(event: MidiInputEvent): void {
    for (const listener of this.#eventListeners) {
      listener(event);
    }
  }

  #handleMessage = (msg: MIDIMessageEvent): void => {
    const data = msg.data;
    if (data === null || data.length < 2) {
      return;
    }
    const status = data[0] ?? 0;
    const type = status & 0xf0;
    const d1 = data[1] ?? 0;
    const d2 = data[2] ?? 0;

    if (type === 0x90 && d2 > 0) {
      this.#emitEvent({ type: 'noteon', midi: d1, velocity: d2 / 127 });
      return;
    }
    if (type === 0x80 || (type === 0x90 && d2 === 0)) {
      this.#emitEvent({ type: 'noteoff', midi: d1 });
      return;
    }
    if (type === 0xb0 && (d1 === 64 || d1 === 67)) {
      const wasPressed = this.#pedalDown.get(d1) === true;
      const now = performance.now();
      // 迟滞阈值：>= 60 触发按下，<= 38 才复位抬起，兼容连续半踏与机械弹片轻微抖动
      if (!wasPressed && d2 >= 60) {
        const prevAt = this.#lastPedalAt.get(d1) ?? 0;
        if (now - prevAt >= 65) {
          this.#pedalDown.set(d1, true);
          this.#lastPedalAt.set(d1, now);
          this.#emitEvent({ type: 'pedal-down', cc: d1 });
        }
      } else if (wasPressed && d2 <= 38) {
        this.#pedalDown.set(d1, false);
        this.#emitEvent({ type: 'pedal-up', cc: d1 });
      }
    }
  };

  #bindPorts(): void {
    const access = this.#access;
    if (access === null) {
      return;
    }
    const names: string[] = [];
    for (const input of access.inputs.values()) {
      input.onmidimessage = this.#handleMessage;
      const label = input.name?.trim();
      if (label !== undefined && label !== '' && input.state !== 'disconnected') {
        names.push(label);
      }
    }
    let hasOutput = false;
    for (const output of access.outputs.values()) {
      if (output.state !== 'disconnected') {
        hasOutput = true;
        const label = output.name?.trim();
        if (label !== undefined && label !== '' && !names.includes(label)) {
          names.push(label);
        }
      }
    }

    const uniqueNames = [...new Set(names)];
    // 优先把 Roland / FP- 排在最前
    uniqueNames.sort((a, b) => {
      const aScore = /roland|fp-/i.test(a) ? 0 : 1;
      const bScore = /roland|fp-/i.test(b) ? 0 : 1;
      return aScore - bScore;
    });

    this.#emitSnapshot({
      status: uniqueNames.length > 0 ? 'connected' : 'no-device',
      deviceNames: uniqueNames,
      hasOutput,
    });
  }

  /** 请求 Web MIDI 权限并绑定全部输入/输出端口（可安全重复调用）。 */
  async connect(): Promise<void> {
    if (typeof navigator === 'undefined') {
      this.#emitSnapshot({ status: 'unsupported', deviceNames: [], hasOutput: false });
      return;
    }
    if (typeof navigator.requestMIDIAccess !== 'function') {
      this.#emitSnapshot({ status: 'unsupported', deviceNames: [], hasOutput: false });
      return;
    }
    if (this.#access !== null) {
      this.#bindPorts();
      return;
    }
    if (this.#connecting !== null) {
      return this.#connecting;
    }

    this.#emitSnapshot({ ...this.#snapshot, status: 'connecting' });
    this.#connecting = navigator
      .requestMIDIAccess({ sysex: false })
      .then((access) => {
        this.#access = access;
        access.onstatechange = () => this.#bindPorts();
        this.#bindPorts();
      })
      .catch(() => {
        this.#emitSnapshot({ status: 'denied', deviceNames: [], hasOutput: false });
      })
      .finally(() => {
        this.#connecting = null;
      });

    return this.#connecting;
  }

  /** 仅在浏览器已授权时静默重连，避免页面加载时弹出未预期的权限弹窗。 */
  async reconnectIfGranted(): Promise<void> {
    if (this.#access !== null || typeof navigator === 'undefined') {
      return;
    }
    try {
      const permissions = navigator.permissions;
      if (permissions === undefined) {
        return;
      }
      const res = await permissions.query({ name: 'midi' as PermissionName });
      if (res.state === 'granted') {
        await this.connect();
      }
    } catch {
      // 部分浏览器不支持查询 midi 权限，忽略并等待用户手动点连接
    }
  }

  /** 通过连接的 MIDI 输出口（例如罗兰 FP-30 自身音源）播放事件序列。 */
  async playEvents(events: readonly PlaybackEvent[]): Promise<void> {
    const access = this.#access;
    if (access === null || access.outputs.size === 0) {
      throw new Error('没有可用的 MIDI 输出设备');
    }

    this.stopNow();
    if (events.length === 0) {
      return;
    }

    const outputs = [...access.outputs.values()].filter((o) => o.state !== 'disconnected');
    if (outputs.length === 0) {
      throw new Error('MIDI 输出设备已断开');
    }

    const total = eventsDuration(events);
    let finish: (() => void) | null = null;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#outSettle = () => {
      if (finish !== null) {
        const done = finish;
        finish = null;
        this.#outSettle = null;
        done();
      }
    };

    const sendAll = (bytes: [number, number, number]): void => {
      for (const out of outputs) {
        try {
          out.send(bytes);
        } catch {
          // 忽略热拔出瞬间的发送失败
        }
      }
    };

    for (const event of events) {
      const midis = event.midis ?? (event.midi === undefined ? [] : [event.midi]);
      const velByte = Math.max(1, Math.min(127, Math.round((event.vel ?? 0.85) * 100)));
      const onDelay = Math.max(0, Math.round(event.at * 1000));
      const offDelay = Math.max(onDelay + 40, Math.round((event.at + event.dur) * 1000));

      for (const midi of midis) {
        const clamped = Math.max(0, Math.min(127, midi));
        const onTimer = window.setTimeout(() => {
          this.#activeOutNotes.add(clamped);
          sendAll([0x90, clamped, velByte]);
        }, onDelay);
        const offTimer = window.setTimeout(() => {
          this.#activeOutNotes.delete(clamped);
          sendAll([0x80, clamped, 0]);
        }, offDelay);
        this.#outTimers.push(onTimer, offTimer);
      }
    }

    const endTimer = window.setTimeout(() => {
      this.#outTimers = [];
      this.#outSettle?.();
    }, Math.ceil((total + 0.15) * 1000));
    this.#outTimers.push(endTimer);

    await finished;
  }

  stopNow(): void {
    for (const timer of this.#outTimers) {
      window.clearTimeout(timer);
    }
    this.#outTimers = [];

    const access = this.#access;
    if (access !== null) {
      for (const out of access.outputs.values()) {
        try {
          for (const midi of this.#activeOutNotes) {
            out.send([0x80, midi, 0]);
          }
          out.send([0xb0, 123, 0]);
        } catch {
          // 忽略
        }
      }
    }
    this.#activeOutNotes.clear();
    this.#outSettle?.();
    this.#outSettle = null;
  }
}

export const midiEngine = new MidiEngine();
