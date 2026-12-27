/**
 * Web MIDI & Web Bluetooth BLE-MIDI 硬件适配层（基础设施层）：
 * 连接罗兰 FP-30 / FP-30X 等电钢琴与 MIDI 键盘。
 *
 * 能力：
 *   1. 检测 Web MIDI 与 Web Bluetooth 支持度与热插拔状态，通过 `useSyncExternalStore` 模式向 React 暴露连接快照；
 *   2. 两条传输共用同一套 Note On / Note Off 与踏板（CC 64 延音 / CC 67 柔音）迟滞防抖解析；
 *   3. 可选 MIDI Out 播题：同时支持 Web MIDI 硬件时间戳输出与 BLE-MIDI MTU 安全串行写入。
 */

import {
  BLE_MIDI_CHARACTERISTIC_UUID,
  BLE_MIDI_SERVICE_UUID,
  createBleMidiDecoderState,
  decodeBleMidiPacket,
  encodeBleMidiPacket,
  type BleMidiDecoderState,
} from '@yuegan/core';
import { eventsDuration, type PlaybackEvent } from '../../questions/playback';

export type MidiConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'no-device'
  | 'denied'
  | 'unsupported';

export type MidiTransport = 'web-midi' | 'ble-midi';

export type MidiLastError =
  | 'ble-cancelled'
  | 'ble-gatt-failed'
  | 'ble-unsupported'
  | 'midi-denied'
  | null;

export interface MidiSnapshot {
  readonly status: MidiConnectionStatus;
  readonly deviceNames: readonly string[];
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  readonly hasOutput: boolean;
  readonly webMidiSupported: boolean;
  readonly bleSupported: boolean;
  readonly activeTransports: readonly MidiTransport[];
  readonly bleDeviceName: string | null;
  readonly lastError: MidiLastError;
  readonly openInputCount: number;
  readonly lockedInputNames: readonly string[];
  readonly lastNoteMidi: number | null;
  readonly lastNoteSeq: number;
  readonly error?: string;
}

export type MidiInputEvent =
  | { readonly type: 'noteon'; readonly midi: number; readonly velocity: number }
  | { readonly type: 'noteoff'; readonly midi: number }
  | { readonly type: 'pedal-down'; readonly cc: number }
  | { readonly type: 'pedal-up'; readonly cc: number };

const BLE_COALESCE_WINDOW_MS = 4;

function isWebMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
}

function isBleMidiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.bluetooth?.requestDevice === 'function'
  );
}

function sortPreferredDeviceNames(names: readonly string[]): readonly string[] {
  const uniqueNames = [...new Set(names)];
  // 优先把 Roland / FP- 排在最前
  uniqueNames.sort((a, b) => {
    const aScore = /roland|fp-/i.test(a) ? 0 : 1;
    const bScore = /roland|fp-/i.test(b) ? 0 : 1;
    return aScore - bScore;
  });
  return uniqueNames;
}

function extractErrorName(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'name' in err) {
    return String((err as { name: unknown }).name);
  }
  return '';
}

interface ScheduledNoteItem {
  readonly midi: number;
  readonly onMs: number;
  readonly offMs: number;
  readonly velByte: number;
}

interface BleBatch {
  readonly atMs: number;
  readonly messages: (readonly number[])[];
  readonly trackActiveMidis: readonly number[];
}

function groupIntoBatches(
  events: readonly { readonly atMs: number; readonly bytes: readonly number[]; readonly trackMidi?: number }[],
  windowMs: number,
): readonly BleBatch[] {
  if (events.length === 0) {
    return [];
  }
  const sorted = [...events].sort((a, b) => a.atMs - b.atMs);
  const batches: BleBatch[] = [];
  for (const ev of sorted) {
    const prev = batches[batches.length - 1];
    if (prev !== undefined && ev.atMs - prev.atMs <= windowMs) {
      prev.messages.push(ev.bytes);
      if (ev.trackMidi !== undefined) {
        (prev.trackActiveMidis as number[]).push(ev.trackMidi);
      }
    } else {
      batches.push({
        atMs: ev.atMs,
        messages: [ev.bytes],
        trackActiveMidis: ev.trackMidi !== undefined ? [ev.trackMidi] : [],
      });
    }
  }
  return batches;
}

export class MidiEngine {
  #access: MIDIAccess | null = null;
  #connecting: Promise<void> | null = null;
  #webMidiStatus: 'idle' | 'no-device' | 'denied' = 'idle';

  #bleDevice: BluetoothDevice | null = null;
  #bleChar: BluetoothRemoteGATTCharacteristic | null = null;
  #bleDecoderState: BleMidiDecoderState = createBleMidiDecoderState();
  #bleConnecting: Promise<void> | null = null;
  #bleWriteChain: Promise<void> = Promise.resolve();

  #lastError: MidiLastError = null;
  #rawError: string | undefined = undefined;
  #failedOpenInputIds = new Set<string>();
  #lastNoteMidi: number | null = null;
  #lastNoteSeq = 0;
  #snapshot: MidiSnapshot;
  #snapshotListeners = new Set<() => void>();
  #eventListeners = new Set<(event: MidiInputEvent) => void>();
  #pedalDown = new Map<number, boolean>();
  #lastPedalAt = new Map<number, number>();

  #outTimers = new Set<ReturnType<typeof globalThis.setTimeout>>();
  #outLookaheadTimer: ReturnType<typeof globalThis.setInterval> | null = null;
  #outStartPerfMs: number | null = null;
  #outEpoch = 0;
  #activeOutNotes = new Set<number>();
  #outSettle: (() => void) | null = null;
  #visibilityBound = false;

  constructor() {
    this.#snapshot = this.#computeSnapshot();
    this.#bindVisibilityGuard();
  }

  #bindVisibilityGuard(): void {
    if (
      this.#visibilityBound ||
      typeof document === 'undefined' ||
      typeof document.addEventListener !== 'function'
    ) {
      return;
    }
    this.#visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.#stopPlayback(false);
      }
    });
  }

  getPlaybackElapsedMs(): number | null {
    if (this.#outStartPerfMs === null) {
      return null;
    }
    return performance.now() - this.#outStartPerfMs;
  }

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

  #computeSnapshot(
    statusOverride?: MidiConnectionStatus,
    errorOverride?: MidiLastError,
  ): MidiSnapshot {
    const webMidiSupported = isWebMidiSupported();
    const bleSupported = isBleMidiSupported();

    const webNames: string[] = [];
    const inputNames: string[] = [];
    const outputNames: string[] = [];
    const lockedInputNames: string[] = [];
    let webOpenInputs = 0;
    let webHasOutput = false;
    const access = this.#access;
    if (access !== null) {
      for (const input of access.inputs.values()) {
        const label = input.name?.trim();
        if (label !== undefined && label !== '' && input.state !== 'disconnected') {
          webNames.push(label);
          inputNames.push(label);
          const conn = input.connection;
          const failedOpen = this.#failedOpenInputIds.has(input.id);
          if (failedOpen || conn === 'closed') {
            if (!lockedInputNames.includes(label)) {
              lockedInputNames.push(label);
            }
          } else {
            webOpenInputs += 1;
          }
        }
      }
      for (const output of access.outputs.values()) {
        if (output.state !== 'disconnected') {
          webHasOutput = true;
          const label = output.name?.trim();
          if (label !== undefined && label !== '') {
            outputNames.push(label);
            if (!webNames.includes(label)) {
              webNames.push(label);
            }
          }
        }
      }
    }

    const bleConnected = this.#bleChar !== null && this.#bleDevice !== null;
    const rawBleName = bleConnected ? this.#bleDevice?.name?.trim() : undefined;
    const bleDeviceName = bleConnected
      ? rawBleName !== undefined && rawBleName !== ''
        ? rawBleName
        : 'BLE-MIDI'
      : null;

    if (bleDeviceName !== null) {
      const bleLabel = `${bleDeviceName} (BLE)`;
      inputNames.push(bleLabel);
      outputNames.push(bleLabel);
    }

    const activeTransports: MidiTransport[] = [];
    if (webNames.length > 0) {
      activeTransports.push('web-midi');
    }
    if (bleConnected) {
      activeTransports.push('ble-midi');
    }

    const combinedNames = sortPreferredDeviceNames(
      bleDeviceName !== null ? [...webNames, bleDeviceName] : webNames,
    );

    const lastError = errorOverride !== undefined ? errorOverride : this.#lastError;
    this.#lastError = lastError;

    let status: MidiConnectionStatus;
    if (statusOverride !== undefined) {
      status = statusOverride;
    } else if (activeTransports.length > 0) {
      status = 'connected';
    } else if (this.#connecting !== null || this.#bleConnecting !== null) {
      status = 'connecting';
    } else if (this.#webMidiStatus === 'denied') {
      status = 'denied';
    } else if (this.#webMidiStatus === 'no-device') {
      status = 'no-device';
    } else if (!webMidiSupported && !bleSupported) {
      status = 'unsupported';
    } else {
      status = 'idle';
    }

    return {
      status,
      deviceNames: combinedNames,
      inputNames,
      outputNames,
      hasOutput: webHasOutput || bleConnected,
      webMidiSupported,
      bleSupported,
      activeTransports,
      bleDeviceName,
      lastError,
      openInputCount: webOpenInputs + (bleConnected ? 1 : 0),
      lockedInputNames,
      lastNoteMidi: this.#lastNoteMidi,
      lastNoteSeq: this.#lastNoteSeq,
      ...(this.#rawError !== undefined ? { error: this.#rawError } : {}),
    };
  }

  #handleRawMidiBytes(bytes: ArrayLike<number>): void {
    if (bytes.length < 2) {
      return;
    }
    const status = bytes[0] ?? 0;
    const type = status & 0xf0;
    const d1 = bytes[1] ?? 0;
    const d2 = bytes[2] ?? 0;

    if (type === 0x90 && d2 > 0) {
      this.#lastNoteMidi = d1;
      this.#lastNoteSeq += 1;
      this.#emitSnapshot(this.#computeSnapshot());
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
  }

  #handleMessage = (msg: MIDIMessageEvent): void => {
    const data = msg.data;
    if (data === null) {
      return;
    }
    this.#handleRawMidiBytes(data);
  };

  #handleBleCharacteristicChanged = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic | null;
    const view = target?.value;
    if (view === null || view === undefined || view.byteLength === 0) {
      return;
    }
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const decoded = decodeBleMidiPacket(bytes, this.#bleDecoderState);
    this.#bleDecoderState = decoded.nextState;
    for (const msg of decoded.messages) {
      this.#handleRawMidiBytes(msg.bytes);
    }
  };

  #handleBleDisconnected = (): void => {
    this.#teardownBleResources(false);
    this.#emitSnapshot(this.#computeSnapshot());
  };

  #teardownBleResources(disconnectGatt: boolean): void {
    const device = this.#bleDevice;
    const char = this.#bleChar;

    this.#bleDevice = null;
    this.#bleChar = null;
    this.#bleDecoderState = createBleMidiDecoderState();
    this.#bleWriteChain = Promise.resolve();

    if (char !== null) {
      char.removeEventListener(
        'characteristicvaluechanged',
        this.#handleBleCharacteristicChanged,
      );
      if (disconnectGatt) {
        try {
          void Promise.resolve(char.stopNotifications()).catch(() => undefined);
        } catch {
          // 忽略已断开设备的 stopNotifications 异常
        }
      }
    }
    if (device !== null) {
      device.removeEventListener('gattserverdisconnected', this.#handleBleDisconnected);
      if (disconnectGatt) {
        try {
          device.gatt?.disconnect();
        } catch {
          // 忽略断开时的异常
        }
      }
    }
  }

  #enqueueBleMessages(messages: readonly (readonly number[])[], timestampMs?: number): void {
    const char = this.#bleChar;
    if (char === null || messages.length === 0) {
      return;
    }
    const ts = timestampMs ?? (Math.floor(performance.now()) & 0x1fff);
    const packets = encodeBleMidiPacket(messages, ts, 20);
    if (packets.length === 0) {
      return;
    }
    for (const pkt of packets) {
      // 复制成独立 ArrayBuffer 视图，满足严格 BufferSource 类型约束
      const copy = new Uint8Array(pkt);
      this.#bleWriteChain = this.#bleWriteChain.then(async () => {
        if (this.#bleChar !== char) {
          return;
        }
        try {
          if (typeof char.writeValueWithoutResponse === 'function') {
            await char.writeValueWithoutResponse(copy);
          } else {
            await char.writeValue(copy);
          }
        } catch {
          // 忽略断开或瞬时 GATT 写冲突，避免阻塞后续队列
        }
      });
    }
  }

  #bindPorts(): void {
    const access = this.#access;
    if (access === null) {
      return;
    }
    let hasDevice = false;
    for (const input of access.inputs.values()) {
      input.onmidimessage = this.#handleMessage;
      const label = input.name?.trim();
      if (label !== undefined && label !== '' && input.state !== 'disconnected') {
        hasDevice = true;
        if (typeof input.open === 'function' && input.connection !== 'open') {
          void input
            .open()
            .then(() => {
              this.#failedOpenInputIds.delete(input.id);
              if (this.#failedOpenInputIds.size === 0) {
                this.#rawError = undefined;
              }
              this.#emitSnapshot(this.#computeSnapshot());
            })
            .catch((error: unknown) => {
              this.#failedOpenInputIds.add(input.id);
              this.#rawError = error instanceof Error ? error.message : String(error);
              this.#emitSnapshot(this.#computeSnapshot());
            });
        } else if (input.connection === 'open') {
          this.#failedOpenInputIds.delete(input.id);
        }
      } else {
        this.#failedOpenInputIds.delete(input.id);
      }
    }
    for (const output of access.outputs.values()) {
      if (output.state !== 'disconnected') {
        const label = output.name?.trim();
        if (label !== undefined && label !== '') {
          hasDevice = true;
        }
      }
    }
    this.#webMidiStatus = hasDevice ? 'idle' : 'no-device';
    this.#emitSnapshot(this.#computeSnapshot());
  }

  /** 请求 Web MIDI 权限并绑定全部输入/输出端口（可安全重复调用）。 */
  async connect(): Promise<void> {
    if (!isWebMidiSupported() || typeof navigator === 'undefined') {
      const nextStatus = this.#bleChar !== null ? undefined : 'unsupported';
      this.#rawError = this.#bleChar !== null ? undefined : 'Web MIDI is unavailable in this browser.';
      this.#emitSnapshot(this.#computeSnapshot(nextStatus, null));
      return;
    }
    if (this.#access !== null) {
      this.#failedOpenInputIds.clear();
      this.#rawError = undefined;
      if (this.#access.inputs.size > 0) {
        this.#bindPorts();
        return;
      }
      this.#access.onstatechange = null;
      this.#access = null;
    }
    if (this.#connecting !== null) {
      return this.#connecting;
    }

    const connectingStatus = this.#bleChar !== null ? undefined : 'connecting';
    this.#rawError = undefined;
    this.#emitSnapshot(this.#computeSnapshot(connectingStatus, null));

    const run = async (): Promise<void> => {
      try {
        const access = await navigator.requestMIDIAccess({ sysex: false });
        this.#access = access;
        access.onstatechange = () => this.#bindPorts();
        this.#connecting = null;
        this.#lastError = null;
        this.#rawError = undefined;
        this.#bindPorts();
      } catch (error: unknown) {
        this.#webMidiStatus = 'denied';
        this.#rawError = error instanceof Error ? error.message : String(error);
        this.#connecting = null;
        this.#emitSnapshot(this.#computeSnapshot(undefined, 'midi-denied'));
      } finally {
        this.#connecting = null;
      }
    };

    this.#connecting = run();
    return this.#connecting;
  }

  /** 通过 Web Bluetooth 直连 BLE-MIDI 电钢琴（严格按 MIDI 服务 UUID 过滤，排除蓝牙音频）。 */
  async connectBluetooth(): Promise<void> {
    if (!isBleMidiSupported() || typeof navigator === 'undefined' || navigator.bluetooth === undefined) {
      this.#rawError = 'Web Bluetooth is unavailable in this browser.';
      this.#emitSnapshot(this.#computeSnapshot(undefined, 'ble-unsupported'));
      return;
    }
    if (this.#bleConnecting !== null) {
      return this.#bleConnecting;
    }

    const connectingStatus = this.#snapshot.activeTransports.length > 0 ? undefined : 'connecting';
    this.#rawError = undefined;
    this.#emitSnapshot(this.#computeSnapshot(connectingStatus, null));

    const run = async (): Promise<void> => {
      let device: BluetoothDevice | null = null;
      let char: BluetoothRemoteGATTCharacteristic | null = null;
      try {
        device = await navigator.bluetooth!.requestDevice({
          filters: [{ services: [BLE_MIDI_SERVICE_UUID] }],
          optionalServices: [BLE_MIDI_SERVICE_UUID],
        });
        const gatt = device.gatt;
        if (gatt === undefined) {
          throw new Error('BLE device has no GATT server');
        }
        const server = await gatt.connect();
        const service = await server.getPrimaryService(BLE_MIDI_SERVICE_UUID);
        char = await service.getCharacteristic(BLE_MIDI_CHARACTERISTIC_UUID);

        if (this.#bleDevice !== null && this.#bleDevice !== device) {
          this.#teardownBleResources(true);
        }

        this.#bleDecoderState = createBleMidiDecoderState();
        this.#bleDevice = device;
        this.#bleChar = char;

        device.addEventListener('gattserverdisconnected', this.#handleBleDisconnected);
        char.addEventListener('characteristicvaluechanged', this.#handleBleCharacteristicChanged);
        await char.startNotifications();

        this.#bleConnecting = null;
        this.#rawError = undefined;
        this.#emitSnapshot(this.#computeSnapshot(undefined, null));
      } catch (err) {
        if (device !== null && this.#bleDevice === device) {
          this.#teardownBleResources(true);
        } else if (char !== null) {
          char.removeEventListener(
            'characteristicvaluechanged',
            this.#handleBleCharacteristicChanged,
          );
        }
        const errName = extractErrorName(err);
        const errCode: MidiLastError =
          errName === 'NotFoundError' ? 'ble-cancelled' : 'ble-gatt-failed';
        this.#rawError =
          errName === 'NotFoundError'
            ? undefined
            : err instanceof Error
              ? err.message
              : String(err);
        this.#bleConnecting = null;
        this.#emitSnapshot(this.#computeSnapshot(undefined, errCode));
      } finally {
        this.#bleConnecting = null;
      }
    };

    this.#bleConnecting = run();
    return this.#bleConnecting;
  }

  /** 断开当前 BLE-MIDI 连接并清理监听器与 GATT 会话（不影响已连接的 Web MIDI）。 */
  disconnectBluetooth(): void {
    this.#rawError = undefined;
    this.#teardownBleResources(true);
    this.#emitSnapshot(this.#computeSnapshot(undefined, null));
  }

  /** 仅在浏览器已授权时静默重连 Web MIDI，避免页面加载时弹出未预期的权限弹窗。 */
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

  /** 通过连接的 MIDI 输出口（Web MIDI 与/或 BLE-MIDI）播放事件序列。 */
  async playEvents(events: readonly PlaybackEvent[]): Promise<void> {
    const access = this.#access;
    const outputs =
      access !== null
        ? [...access.outputs.values()].filter((o) => o.state !== 'disconnected')
        : [];
    const hasBleOutput = this.#bleChar !== null;
    if (outputs.length === 0 && !hasBleOutput) {
      throw new Error('没有可用的 MIDI 输出设备');
    }

    this.#stopPlayback(false);
    if (events.length === 0) {
      return;
    }

    const raw: { midi: number; atMs: number; durMs: number; velByte: number }[] = [];
    for (const event of events) {
      const midis = event.midis ?? (event.midi === undefined ? [] : [event.midi]);
      const velByte = Math.max(1, Math.min(127, Math.round((event.vel ?? 0.85) * 104)));
      const atMs = Math.max(0, event.at * 1000);
      const durMs = Math.max(55, event.dur * 1000);
      for (const midi of midis) {
        raw.push({ midi: Math.max(0, Math.min(127, midi)), atMs, durMs, velByte });
      }
    }
    raw.sort((a, b) => a.atMs - b.atMs || a.midi - b.midi);

    const nextSameMidiMs = new Map<number, number>();
    const items = new Array<ScheduledNoteItem>(raw.length);
    for (let i = raw.length - 1; i >= 0; i -= 1) {
      const r = raw[i]!;
      const nextOn = nextSameMidiMs.get(r.midi);
      const maxOff = nextOn !== undefined && nextOn > r.atMs + 25 ? nextOn - 10 : r.atMs + r.durMs;
      items[i] = {
        midi: r.midi,
        onMs: r.atMs,
        offMs: Math.max(r.atMs + 35, Math.min(r.atMs + r.durMs, maxOff)),
        velByte: r.velByte,
      };
      nextSameMidiMs.set(r.midi, r.atMs);
    }

    const total = eventsDuration(events);
    const maxOffMs = items.reduce((m, it) => Math.max(m, it.offMs), total * 1000);
    const epoch = this.#outEpoch;
    let finish: (() => void) | null = null;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#outSettle = () => {
      if (finish !== null) {
        const done = finish;
        finish = null;
        if (this.#outLookaheadTimer !== null) {
          globalThis.clearInterval(this.#outLookaheadTimer);
          this.#outLookaheadTimer = null;
        }
        this.#outStartPerfMs = null;
        this.#outSettle = null;
        done();
      }
    };

    // 仅在存在 Web MIDI 硬件时间戳输出口时保留 25ms 前瞻预留；纯 BLE-MIDI 模式立即起播以降低蓝牙延迟并对齐时钟
    const leadMs = outputs.length > 0 ? 25 : 0;
    const startPerfMs = performance.now() + leadMs;
    this.#outStartPerfMs = startPerfMs;

    // 1. Web MIDI 输出（高精度硬件时间戳 + 滑动前瞻窗口）
    if (outputs.length > 0) {
      const sendAllAt = (bytes: [number, number, number], targetPerfMs: number): void => {
        for (const out of outputs) {
          try {
            out.send(bytes, targetPerfMs);
          } catch {
            // 忽略热拔出瞬间的发送失败
          }
        }
      };

      let nextIdx = 0;
      const pump = (): void => {
        if (epoch !== this.#outEpoch) return;
        const horizonMs = performance.now() - startPerfMs + 950;
        while (nextIdx < items.length && items[nextIdx]!.onMs <= horizonMs) {
          const item = items[nextIdx]!;
          this.#activeOutNotes.add(item.midi);
          sendAllAt([0x90, item.midi, item.velByte], startPerfMs + item.onMs);
          sendAllAt([0x80, item.midi, 0], startPerfMs + item.offMs);
          nextIdx += 1;
        }
        if (nextIdx >= items.length && this.#outLookaheadTimer !== null) {
          globalThis.clearInterval(this.#outLookaheadTimer);
          this.#outLookaheadTimer = null;
        }
      };

      pump();
      if (nextIdx < items.length) {
        this.#outLookaheadTimer = globalThis.setInterval(pump, 140);
      }
    }

    // 2. BLE-MIDI 输出（同起音 <= 4ms 合包编码为 <= 20 字节帧，并经 #bleWriteChain 串行写入）
    if (hasBleOutput) {
      const bleEvents: { atMs: number; bytes: readonly number[]; trackMidi?: number }[] = [];
      for (const item of items) {
        bleEvents.push({
          atMs: item.onMs,
          bytes: [0x90, item.midi, item.velByte],
          trackMidi: item.midi,
        });
        bleEvents.push({
          atMs: item.offMs,
          bytes: [0x80, item.midi, 0],
        });
      }
      const batches = groupIntoBatches(bleEvents, BLE_COALESCE_WINDOW_MS);
      for (const batch of batches) {
        const dispatch = (): void => {
          if (epoch !== this.#outEpoch) return;
          for (const m of batch.trackActiveMidis) {
            this.#activeOutNotes.add(m);
          }
          const absTs = Math.floor(startPerfMs + batch.atMs) & 0x1fff;
          this.#enqueueBleMessages(batch.messages, absTs);
        };
        const delayMs = Math.max(0, Math.round(startPerfMs + batch.atMs - performance.now()));
        if (delayMs <= 0) {
          dispatch();
        } else {
          const timer = globalThis.setTimeout(() => {
            this.#outTimers.delete(timer);
            dispatch();
          }, delayMs);
          this.#outTimers.add(timer);
        }
      }
    }

    const endTimer = globalThis.setTimeout(() => {
      this.#outTimers.delete(endTimer);
      if (epoch !== this.#outEpoch) return;
      for (const timer of this.#outTimers) {
        globalThis.clearTimeout(timer);
      }
      this.#outTimers.clear();
      this.#activeOutNotes.clear();
      this.#outSettle?.();
    }, Math.ceil(maxOffMs + 180));
    this.#outTimers.add(endTimer);

    await finished;
  }

  stopNow(): void {
    this.#stopPlayback(true);
  }

  #stopPlayback(sendIdleAllNotesOff: boolean): void {
    this.#outEpoch += 1;
    const hadInFlight =
      this.#outLookaheadTimer !== null ||
      this.#outTimers.size > 0 ||
      this.#outStartPerfMs !== null ||
      this.#activeOutNotes.size > 0;

    if (this.#outLookaheadTimer !== null) {
      globalThis.clearInterval(this.#outLookaheadTimer);
      this.#outLookaheadTimer = null;
    }
    for (const timer of this.#outTimers) {
      globalThis.clearTimeout(timer);
    }
    this.#outTimers.clear();

    const activeNotes = [...this.#activeOutNotes];

    const access = this.#access;
    if (access !== null) {
      for (const out of access.outputs.values()) {
        try {
          if (
            'clear' in out &&
            typeof (out as MIDIOutput & { clear?: () => void }).clear === 'function'
          ) {
            (out as MIDIOutput & { clear: () => void }).clear();
          }
          for (const midi of activeNotes) {
            out.send([0x80, midi, 0]);
          }
          if (sendIdleAllNotesOff || hadInFlight) {
            out.send([0xb0, 123, 0]);
          }
        } catch {
          // 忽略
        }
      }
    }

    if (this.#bleChar !== null && (sendIdleAllNotesOff || hadInFlight)) {
      const stopMessages: (readonly number[])[] = activeNotes.map((midi) => [0x80, midi, 0]);
      stopMessages.push([0xb0, 123, 0]);
      this.#enqueueBleMessages(stopMessages);
    }

    this.#activeOutNotes.clear();
    this.#outStartPerfMs = null;
    this.#outSettle?.();
    this.#outSettle = null;
  }
}

export const midiEngine = new MidiEngine();
