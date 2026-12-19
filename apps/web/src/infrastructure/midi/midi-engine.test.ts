import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BLE_MIDI_CHARACTERISTIC_UUID,
  BLE_MIDI_SERVICE_UUID,
  decodeBleMidiPacket,
} from '@yuegan/core';
import { MidiEngine, type MidiInputEvent } from './midi-engine';

class MockBluetoothCharacteristic extends EventTarget implements BluetoothRemoteGATTCharacteristic {
  value: DataView | null = null;
  readonly startNotifications = vi.fn(async () => this);
  readonly stopNotifications = vi.fn(async () => this);
  readonly writeValue = vi.fn(async (_buf: BufferSource) => undefined);
  readonly writeValueWithoutResponse = vi.fn(async (_buf: BufferSource) => undefined);

  emitNotification(bytes: readonly number[]): void {
    const arr = new Uint8Array(bytes);
    this.value = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

class MockBluetoothDevice extends EventTarget implements BluetoothDevice {
  readonly id = 'fp-30x-id';
  readonly name: string;
  readonly gatt: BluetoothRemoteGATTServer;
  readonly disconnectMock = vi.fn();

  constructor(name: string, char: MockBluetoothCharacteristic) {
    super();
    this.name = name;
    this.gatt = {
      connected: true,
      connect: vi.fn(async () => this.gatt),
      disconnect: this.disconnectMock,
      getPrimaryService: vi.fn(async (uuid) => {
        if (uuid !== BLE_MIDI_SERVICE_UUID) {
          throw new Error(`Unexpected service UUID: ${String(uuid)}`);
        }
        return {
          getCharacteristic: vi.fn(async (charUuid) => {
            if (charUuid !== BLE_MIDI_CHARACTERISTIC_UUID) {
              throw new Error(`Unexpected characteristic UUID: ${String(charUuid)}`);
            }
            return char;
          }),
        };
      }),
    };
  }

  emitDisconnected(): void {
    this.dispatchEvent(new Event('gattserverdisconnected'));
  }
}

const originalBluetoothDescriptor = Object.getOwnPropertyDescriptor(
  globalThis.navigator,
  'bluetooth',
);
const originalMidiDescriptor = Object.getOwnPropertyDescriptor(
  globalThis.navigator,
  'requestMIDIAccess',
);

function setNavigatorBluetooth(value: Bluetooth | undefined): void {
  Object.defineProperty(globalThis.navigator, 'bluetooth', {
    value,
    configurable: true,
    writable: true,
  });
}

function setNavigatorMidi(value: Navigator['requestMIDIAccess'] | undefined): void {
  Object.defineProperty(globalThis.navigator, 'requestMIDIAccess', {
    value,
    configurable: true,
    writable: true,
  });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('MidiEngine Web Bluetooth BLE-MIDI transport', () => {
  afterEach(() => {
    vi.useRealTimers();
    if (originalBluetoothDescriptor !== undefined) {
      Object.defineProperty(globalThis.navigator, 'bluetooth', originalBluetoothDescriptor);
    } else {
      delete (globalThis.navigator as { bluetooth?: Bluetooth }).bluetooth;
    }
    if (originalMidiDescriptor !== undefined) {
      Object.defineProperty(globalThis.navigator, 'requestMIDIAccess', originalMidiDescriptor);
    } else {
      delete (globalThis.navigator as { requestMIDIAccess?: Navigator['requestMIDIAccess'] })
        .requestMIDIAccess;
    }
  });

  it('filters strictly by BLE_MIDI_SERVICE_UUID and updates connected snapshot', async () => {
    const char = new MockBluetoothCharacteristic();
    const device = new MockBluetoothDevice('FP-30X', char);
    const requestDevice = vi.fn(async () => device);
    setNavigatorBluetooth({ requestDevice });

    const engine = new MidiEngine();
    expect(engine.getSnapshot().bleSupported).toBe(true);

    await engine.connectBluetooth();

    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(requestDevice).toHaveBeenCalledWith({
      filters: [{ services: [BLE_MIDI_SERVICE_UUID] }],
      optionalServices: [BLE_MIDI_SERVICE_UUID],
    });
    expect(char.startNotifications).toHaveBeenCalledTimes(1);

    const snap = engine.getSnapshot();
    expect(snap.status).toBe('connected');
    expect(snap.activeTransports).toContain('ble-midi');
    expect(snap.bleDeviceName).toBe('FP-30X');
    expect(snap.deviceNames[0]).toBe('FP-30X');
    expect(snap.hasOutput).toBe(true);
    expect(snap.lastError).toBeNull();
  });

  it('decodes Roland FP-30X running status chord, active sensing 0xFE, and CC64 pedal hysteresis', async () => {
    const char = new MockBluetoothCharacteristic();
    const device = new MockBluetoothDevice('FP-30X', char);
    setNavigatorBluetooth({ requestDevice: vi.fn(async () => device) });

    const engine = new MidiEngine();
    const events: MidiInputEvent[] = [];
    engine.subscribeEvents((ev) => events.push(ev));
    await engine.connectBluetooth();

    // Header 0x80 | tsLow 0x80 | NoteOn C4 E4 G4 via running status + interleaved 0xFE active sensing
    char.emitNotification([
      0x80, 0x81, 0x90, 60, 100, 64, 90, 0xfe, 67, 80,
    ]);
    // CC64 sustain pedal down (>= 60), jitter (45, stays down), release (<= 38)
    char.emitNotification([0x80, 0x85, 0xb0, 64, 127]);
    char.emitNotification([0x80, 0x86, 0xb0, 64, 45]);
    char.emitNotification([0x80, 0x87, 0xb0, 64, 10]);

    expect(events).toEqual([
      { type: 'noteon', midi: 60, velocity: 100 / 127 },
      { type: 'noteon', midi: 64, velocity: 90 / 127 },
      { type: 'noteon', midi: 67, velocity: 80 / 127 },
      { type: 'pedal-down', cc: 64 },
      { type: 'pedal-up', cc: 64 },
    ]);
  });

  it('records ble-cancelled on NotFoundError without clobbering active Web MIDI, and ble-gatt-failed on GATT errors', async () => {
    const fakeInput = {
      name: 'FP-30X USB',
      state: 'connected',
      onmidimessage: null,
    } as unknown as MIDIInput;
    const fakeAccess = {
      inputs: new Map([['in-1', fakeInput]]),
      outputs: new Map(),
      onstatechange: null,
    } as unknown as MIDIAccess;
    setNavigatorMidi(vi.fn(async () => fakeAccess));

    const cancelErr = Object.assign(new Error('User cancelled'), { name: 'NotFoundError' });
    const requestDevice = vi.fn().mockRejectedValueOnce(cancelErr);
    setNavigatorBluetooth({ requestDevice });

    const engine = new MidiEngine();
    await engine.connect();
    expect(engine.getSnapshot().status).toBe('connected');
    expect(engine.getSnapshot().activeTransports).toEqual(['web-midi']);

    await engine.connectBluetooth();
    expect(engine.getSnapshot().lastError).toBe('ble-cancelled');
    expect(engine.getSnapshot().status).toBe('connected');
    expect(engine.getSnapshot().activeTransports).toEqual(['web-midi']);

    // Generic GATT failure on a standalone engine
    const gattChar = new MockBluetoothCharacteristic();
    gattChar.startNotifications.mockRejectedValueOnce(new Error('GATT disconnected'));
    const gattDevice = new MockBluetoothDevice('FP-30X', gattChar);
    const engine2 = new MidiEngine();
    setNavigatorBluetooth({ requestDevice: vi.fn(async () => gattDevice) });

    await engine2.connectBluetooth();
    expect(engine2.getSnapshot().lastError).toBe('ble-gatt-failed');
    expect(engine2.getSnapshot().status).toBe('idle');
    expect(engine2.getSnapshot().activeTransports).toEqual([]);
  });

  it('reports ble-unsupported when navigator.bluetooth is unavailable', async () => {
    setNavigatorBluetooth(undefined);
    const engine = new MidiEngine();
    await engine.connectBluetooth();
    expect(engine.getSnapshot().bleSupported).toBe(false);
    expect(engine.getSnapshot().lastError).toBe('ble-unsupported');
  });

  it('cleans up cleanly on disconnectBluetooth() and gattserverdisconnected', async () => {
    const char = new MockBluetoothCharacteristic();
    const device = new MockBluetoothDevice('FP-30X', char);
    setNavigatorBluetooth({ requestDevice: vi.fn(async () => device) });

    const engine = new MidiEngine();
    await engine.connectBluetooth();
    expect(engine.getSnapshot().status).toBe('connected');

    engine.disconnectBluetooth();
    expect(char.stopNotifications).toHaveBeenCalledTimes(1);
    expect(device.disconnectMock).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().activeTransports).toEqual([]);
    expect(engine.getSnapshot().bleDeviceName).toBeNull();
    expect(engine.getSnapshot().hasOutput).toBe(false);

    // Reconnect then simulate unexpected GATT drop
    await engine.connectBluetooth();
    expect(engine.getSnapshot().status).toBe('connected');
    device.emitDisconnected();
    expect(engine.getSnapshot().activeTransports).toEqual([]);
    expect(engine.getSnapshot().bleDeviceName).toBeNull();
    expect(engine.getSnapshot().status).toBe('idle');
  });

  it('coalesces simultaneous chord notes into MTU-safe BLE packets and sends CC123 on stopNow()', async () => {
    vi.useFakeTimers();
    const char = new MockBluetoothCharacteristic();
    const device = new MockBluetoothDevice('FP-30X', char);
    setNavigatorBluetooth({ requestDevice: vi.fn(async () => device) });

    const engine = new MidiEngine();
    await engine.connectBluetooth();

    const playPromise = engine.playEvents([
      { midis: [60, 64, 67], at: 0, dur: 0.4, vel: 0.8 },
    ]);
    await flushMicrotasks();

    // Expect first packet to hold all 3 Note On messages coalesced into a single <=20 byte frame
    expect(char.writeValueWithoutResponse).toHaveBeenCalledTimes(1);
    const firstArg = char.writeValueWithoutResponse.mock.calls[0]![0] as Uint8Array;
    expect(firstArg.length).toBeLessThanOrEqual(20);
    expect((firstArg[0]! & 0x80) !== 0).toBe(true);
    const decodedChord = decodeBleMidiPacket(firstArg);
    expect(decodedChord.messages.map((m) => [m.bytes[0], m.bytes[1]])).toEqual([
      [0x90, 60],
      [0x90, 64],
      [0x90, 67],
    ]);

    // Trigger stopNow() while notes are active: must emit Note Offs + CC123 All Notes Off
    engine.stopNow();
    await playPromise;
    await flushMicrotasks();

    expect(char.writeValueWithoutResponse.mock.calls.length).toBeGreaterThanOrEqual(2);
    const allDecoded = char.writeValueWithoutResponse.mock.calls.flatMap((call) => {
      const pkt = call[0] as Uint8Array;
      expect(pkt.length).toBeLessThanOrEqual(20);
      expect((pkt[0]! & 0x80) !== 0).toBe(true);
      return decodeBleMidiPacket(pkt).messages.map((m) => m.bytes);
    });
    expect(allDecoded).toContainEqual([0xb0, 123, 0]);
    expect(allDecoded).toContainEqual([0x80, 60, 0]);
    expect(allDecoded).toContainEqual([0x80, 64, 0]);
    expect(allDecoded).toContainEqual([0x80, 67, 0]);
  });

  it('tracks input.open() failure as lockedInputNames with openInputCount === 0', async () => {
    const originalReq = navigator.requestMIDIAccess;
    const mockInput = {
      id: 'winmm-in-1',
      name: 'Roland Digital Piano',
      state: 'connected',
      connection: 'closed',
      onmidimessage: null as ((msg: unknown) => void) | null,
      open: vi.fn(async () => {
        throw new Error('Could not open MIDI input port (in use)');
      }),
    };
    const mockAccess = {
      inputs: new Map([[mockInput.id, mockInput]]),
      outputs: new Map(),
      onstatechange: null,
    };
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      writable: true,
      value: vi.fn(async () => mockAccess),
    });

    try {
      const engine = new MidiEngine();
      await engine.connect();
      await flushMicrotasks();

      expect(mockInput.open).toHaveBeenCalledTimes(1);
      const snap = engine.getSnapshot();
      expect(snap.status).toBe('connected');
      expect(snap.openInputCount).toBe(0);
      expect(snap.lockedInputNames).toEqual(['Roland Digital Piano']);
      expect(snap.error).toContain('in use');
    } finally {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        writable: true,
        value: originalReq,
      });
    }
  });

  it('updates lastNoteMidi and lastNoteSeq on incoming noteon', async () => {
    const char = new MockBluetoothCharacteristic();
    const device = new MockBluetoothDevice('FP-30X', char);
    setNavigatorBluetooth({ requestDevice: vi.fn(async () => device) });

    const engine = new MidiEngine();
    await engine.connectBluetooth();
    expect(engine.getSnapshot().lastNoteMidi).toBeNull();
    expect(engine.getSnapshot().lastNoteSeq).toBe(0);

    char.emitNotification([0x80, 0x81, 0x90, 60, 100]);
    expect(engine.getSnapshot().lastNoteMidi).toBe(60);
    expect(engine.getSnapshot().lastNoteSeq).toBe(1);

    char.emitNotification([0x80, 0x82, 0x90, 64, 96]);
    expect(engine.getSnapshot().lastNoteMidi).toBe(64);
    expect(engine.getSnapshot().lastNoteSeq).toBe(2);
  });
});
