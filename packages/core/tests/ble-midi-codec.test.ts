import { describe, expect, it } from 'vitest';
import {
  BLE_MIDI_CHARACTERISTIC_UUID,
  BLE_MIDI_SERVICE_UUID,
  createBleMidiDecoderState,
  decodeBleMidiPacket,
  encodeBleMidiPacket,
} from '../src/index';

describe('BLE-MIDI 1.0 codec', () => {
  it('exports canonical BLE-MIDI GATT UUIDs', () => {
    expect(BLE_MIDI_SERVICE_UUID).toBe('03b80e5a-ede8-4b33-a751-6ce34ec4c700');
    expect(BLE_MIDI_CHARACTERISTIC_UUID).toBe('7772e5db-3868-4112-a1a9-f2669d106bf3');
  });

  it('decodes single Note On, Note Off, and CC64 pedal press/release', () => {
    const noteOn = decodeBleMidiPacket(new Uint8Array([0x80, 0x85, 0x90, 60, 100]));
    expect(noteOn.messages).toEqual([{ timestampMs: 5, bytes: [0x90, 60, 100] }]);
    expect(noteOn.nextState).toEqual({ inSysEx: false });

    const noteOff = decodeBleMidiPacket(new Uint8Array([0x81, 0x82, 0x80, 60, 0]));
    expect(noteOff.messages).toEqual([{ timestampMs: (1 << 7) | 2, bytes: [0x80, 60, 0] }]);

    const pedalDown = decodeBleMidiPacket(new Uint8Array([0x80, 0x90, 0xb0, 64, 127]));
    expect(pedalDown.messages).toEqual([{ timestampMs: 0x10, bytes: [0xb0, 64, 127] }]);

    const pedalUp = decodeBleMidiPacket(new Uint8Array([0x80, 0x94, 0xb0, 64, 0]));
    expect(pedalUp.messages).toEqual([{ timestampMs: 0x14, bytes: [0xb0, 64, 0] }]);
  });

  it('decodes 1-data-byte Program Change (0xC0), Channel Pressure (0xD0), and 2-data-byte Pitch Bend (0xE0)', () => {
    const packet = new Uint8Array([
      0x80,
      0x81, 0xc0, 4,
      0x82, 0xd0, 55,
      0x83, 0xe0, 0x00, 0x40,
    ]);
    const result = decodeBleMidiPacket(packet);
    expect(result.messages).toEqual([
      { timestampMs: 1, bytes: [0xc0, 4] },
      { timestampMs: 2, bytes: [0xd0, 55] },
      { timestampMs: 3, bytes: [0xe0, 0x00, 0x40] },
    ]);
  });

  it('decodes Roland 3-note and 5-note chords using Running Status WITH timestamps', () => {
    const triad = new Uint8Array([
      0x80,
      0x8a, 0x90, 60, 88,
      0x8b, 64, 90,
      0x8c, 67, 86,
    ]);
    expect(decodeBleMidiPacket(triad).messages).toEqual([
      { timestampMs: 10, bytes: [0x90, 60, 88] },
      { timestampMs: 11, bytes: [0x90, 64, 90] },
      { timestampMs: 12, bytes: [0x90, 67, 86] },
    ]);

    const ninth = new Uint8Array([
      0x82,
      0x90, 0x90, 48, 80,
      0x91, 55, 82,
      0x92, 62, 84,
      0x93, 64, 79,
      0x94, 67, 85,
    ]);
    const base = 2 << 7;
    expect(decodeBleMidiPacket(ninth).messages).toEqual([
      { timestampMs: base + 16, bytes: [0x90, 48, 80] },
      { timestampMs: base + 17, bytes: [0x90, 55, 82] },
      { timestampMs: base + 18, bytes: [0x90, 62, 84] },
      { timestampMs: base + 19, bytes: [0x90, 64, 79] },
      { timestampMs: base + 20, bytes: [0x90, 67, 85] },
    ]);
  });

  it('decodes Roland 3-note and 5-note chords using Running Status WITHOUT timestamps', () => {
    const triad = new Uint8Array([0x80, 0x8f, 0x90, 60, 90, 64, 91, 67, 92]);
    expect(decodeBleMidiPacket(triad).messages).toEqual([
      { timestampMs: 15, bytes: [0x90, 60, 90] },
      { timestampMs: 15, bytes: [0x90, 64, 91] },
      { timestampMs: 15, bytes: [0x90, 67, 92] },
    ]);

    const fiveNotes = new Uint8Array([
      0x80, 0xa0, 0x90,
      48, 70,
      55, 72,
      60, 74,
      64, 76,
      67, 78,
    ]);
    expect(decodeBleMidiPacket(fiveNotes).messages).toEqual([
      { timestampMs: 32, bytes: [0x90, 48, 70] },
      { timestampMs: 32, bytes: [0x90, 55, 72] },
      { timestampMs: 32, bytes: [0x90, 60, 74] },
      { timestampMs: 32, bytes: [0x90, 64, 76] },
      { timestampMs: 32, bytes: [0x90, 67, 78] },
    ]);
  });

  it('preserves running status across interleaved Active Sensing 0xFE (timestamped, bare, and mid-message)', () => {
    // Timestamped 0xFE between running-status notes
    const timestamped = new Uint8Array([
      0x80,
      0x81, 0x90, 60, 100,
      0x82, 0xfe,
      0x83, 64, 100,
    ]);
    expect(decodeBleMidiPacket(timestamped).messages).toEqual([
      { timestampMs: 1, bytes: [0x90, 60, 100] },
      { timestampMs: 2, bytes: [0xfe] },
      { timestampMs: 3, bytes: [0x90, 64, 100] },
    ]);

    // Bare 0xFE between running-status notes
    const bareBetween = new Uint8Array([
      0x80,
      0x81, 0x90, 60, 100,
      0xfe,
      64, 100,
    ]);
    expect(decodeBleMidiPacket(bareBetween).messages).toEqual([
      { timestampMs: 1, bytes: [0x90, 60, 100] },
      { timestampMs: 1, bytes: [0xfe] },
      { timestampMs: 1, bytes: [0x90, 64, 100] },
    ]);

    // Bare 0xFE inside a Note On's data bytes
    const midMessage = new Uint8Array([
      0x80,
      0x81, 0x90, 60, 0xfe, 100,
      64, 95,
    ]);
    expect(decodeBleMidiPacket(midMessage).messages).toEqual([
      { timestampMs: 1, bytes: [0xfe] },
      { timestampMs: 1, bytes: [0x90, 60, 100] },
      { timestampMs: 1, bytes: [0x90, 64, 95] },
    ]);

    // Standalone Active Sensing packet
    const standalone = new Uint8Array([0x80, 0x89, 0xfe]);
    expect(decodeBleMidiPacket(standalone).messages).toEqual([
      { timestampMs: 9, bytes: [0xfe] },
    ]);

    // Timestamp-low = 126 (0xFE) right after header must be parsed as timestamp, not 0xFE message
    const ts126 = new Uint8Array([0x80, 0xfe, 0x90, 60, 100]);
    expect(decodeBleMidiPacket(ts126).messages).toEqual([
      { timestampMs: 126, bytes: [0x90, 60, 100] },
    ]);

    // Bare 0xFE between two full timestamped messages
    const bareBetweenFull = new Uint8Array([
      0x80,
      0x81, 0x90, 60, 100,
      0xfe,
      0x82, 0x90, 64, 100,
    ]);
    expect(decodeBleMidiPacket(bareBetweenFull).messages).toEqual([
      { timestampMs: 1, bytes: [0x90, 60, 100] },
      { timestampMs: 1, bytes: [0xfe] },
      { timestampMs: 2, bytes: [0x90, 64, 100] },
    ]);
  });

  it('clears running status on System Common messages (0xF1..0xF6)', () => {
    const packet = new Uint8Array([
      0x80,
      0x81, 0x90, 60, 100,
      0x82, 0xf1, 0x2a,
      0x83, 0xf2, 0x01, 0x02,
      0x84, 0xf3, 0x05,
      0x85, 0xf6,
      0x86, 64, 100, // orphaned because running status was cleared
    ]);
    expect(decodeBleMidiPacket(packet).messages).toEqual([
      { timestampMs: 1, bytes: [0x90, 60, 100] },
      { timestampMs: 2, bytes: [0xf1, 0x2a] },
      { timestampMs: 3, bytes: [0xf2, 0x01, 0x02] },
      { timestampMs: 4, bytes: [0xf3, 0x05] },
      { timestampMs: 5, bytes: [0xf6] },
    ]);
  });

  it('handles 13-bit timestamp rollover inside a packet (including tsHigh 63 -> 0)', () => {
    const rolloverMid = new Uint8Array([
      0x81,
      0xf8, 0x90, 60, 100, // tsHigh=1, tsLow=120 -> 248
      0x85, 0x90, 64, 100, // tsLow=5 < 120 -> tsHigh=2, tsLow=5 -> 261
    ]);
    expect(decodeBleMidiPacket(rolloverMid).messages).toEqual([
      { timestampMs: (1 << 7) | 120, bytes: [0x90, 60, 100] },
      { timestampMs: (2 << 7) | 5, bytes: [0x90, 64, 100] },
    ]);

    const rolloverWrap = new Uint8Array([
      0xbf, // tsHigh = 63
      0xfe, 0x90, 60, 100, // tsHigh=63, tsLow=126 -> 8190
      0x82, 64, 100, // tsLow=2 < 126 -> tsHigh=0, tsLow=2 -> 2
    ]);
    expect(decodeBleMidiPacket(rolloverWrap).messages).toEqual([
      { timestampMs: 8190, bytes: [0x90, 60, 100] },
      { timestampMs: 2, bytes: [0x90, 64, 100] },
    ]);
  });

  it('handles multi-packet fragmented SysEx and resumes parsing Note On after 0xF7', () => {
    const s0 = createBleMidiDecoderState();
    const r1 = decodeBleMidiPacket(new Uint8Array([0x80, 0x81, 0xf0, 0x41, 0x10, 0x42]), s0);
    expect(r1.messages).toEqual([]);
    expect(r1.nextState).toEqual({ inSysEx: true });

    // Interleaved Active Sensing inside SysEx continuation packet
    const r2 = decodeBleMidiPacket(new Uint8Array([0x80, 0x12, 0x82, 0xfe, 0x34, 0xfe, 0x56]), r1.nextState);
    expect(r2.messages).toEqual([
      { timestampMs: 2, bytes: [0xfe] },
      { timestampMs: 2, bytes: [0xfe] },
    ]);
    expect(r2.nextState).toEqual({ inSysEx: true });

    // Closes SysEx with tsLow + 0xF7, immediately followed by Note On
    const r3 = decodeBleMidiPacket(
      new Uint8Array([0x80, 0x7f, 0x85, 0xf7, 0x86, 0x90, 60, 110]),
      r2.nextState,
    );
    expect(r3.messages).toEqual([{ timestampMs: 6, bytes: [0x90, 60, 110] }]);
    expect(r3.nextState).toEqual({ inSysEx: false });
  });

  it('round-trips encodeBleMidiPacket -> decodeBleMidiPacket including > 20-byte splitting', () => {
    const input: readonly (readonly number[])[] = [
      [0x90, 60, 100],
      [0x90, 64, 102],
      [0x90, 67, 98],
      [0x90, 72, 105],
      [0xb0, 64, 127],
      [0xc0, 2],
      [0xe0, 0x00, 0x40],
      [0x80, 60, 0],
    ];
    const ts = 1234;
    const packets = encodeBleMidiPacket(input, ts);
    expect(packets.length).toBeGreaterThan(1);
    for (const pkt of packets) {
      expect(pkt.length).toBeLessThanOrEqual(20);
      expect((pkt[0]! & 0x80) !== 0).toBe(true);
    }

    const decoded: { timestampMs: number; bytes: readonly number[] }[] = [];
    let state = createBleMidiDecoderState();
    for (const pkt of packets) {
      const res = decodeBleMidiPacket(pkt, state);
      decoded.push(...res.messages);
      state = res.nextState;
    }

    expect(state).toEqual({ inSysEx: false });
    expect(decoded).toEqual(input.map((bytes) => ({ timestampMs: ts, bytes })));

    // Also verify timestampMs = 126 (tsLow = 0xFE) round-trips cleanly
    const ts126Packets = encodeBleMidiPacket(
      [
        [0x90, 60, 100],
        [0x90, 64, 100],
      ],
      126,
    );
    const ts126Decoded = ts126Packets.flatMap((pkt) => decodeBleMidiPacket(pkt).messages);
    expect(ts126Decoded).toEqual([
      { timestampMs: 126, bytes: [0x90, 60, 100] },
      { timestampMs: 126, bytes: [0x90, 64, 100] },
    ]);
  });

  it('skips invalid messages safely when encoding', () => {
    const packets = encodeBleMidiPacket([
      [],
      [0x40, 60, 100], // missing status MSB
      [0x90, 0x80, 100], // invalid data byte >= 0x80
      [0x90, 60, 100, 1], // > 3 bytes
      [0x90, 60, 100],
    ], 10);
    expect(packets).toHaveLength(1);
    expect(decodeBleMidiPacket(packets[0]!).messages).toEqual([
      { timestampMs: 10, bytes: [0x90, 60, 100] },
    ]);
  });

  it('enforces minimum maxPacketBytes of 5 when encoding', () => {
    const packets = encodeBleMidiPacket([[0x90, 60, 100], [0x80, 60, 0]], 0, 2);
    expect(packets).toHaveLength(2);
    expect(packets[0]!.length).toBe(5);
    expect(packets[1]!.length).toBe(5);
  });

  it('never throws or hangs on empty, invalid-header, truncated, or malformed packets', () => {
    const cases: Uint8Array[] = [
      new Uint8Array([]),
      new Uint8Array([0x00, 0x80, 0x90, 60, 100]), // invalid header MSB=0
      new Uint8Array([0x80]), // header only
      new Uint8Array([0x80, 0x81]), // timestamp only
      new Uint8Array([0x80, 0x81, 0x90]), // Note On missing both data bytes
      new Uint8Array([0x80, 0x81, 0x90, 60]), // Note On missing velocity
      new Uint8Array([0x80, 0x81, 0xc0]), // Program Change missing data byte
      new Uint8Array([0x80, 0x81, 0xf2, 0x01]), // Song Position missing 2nd byte
      new Uint8Array([0x80, 0x81, 0xf7]), // stray End of SysEx
      new Uint8Array([0x80, 0x81, 0xf4, 0xf5]), // undefined System Common
      new Uint8Array([0x80, 0x81, 0x90, 60, 0x82, 0x90, 64, 100]), // truncated then recovered
      new Uint8Array([0x80, 0x81, 0xf0, 0x01, 0x02, 0x82, 0x90, 60, 100]), // unclosed SysEx interrupted by status
    ];

    for (const pkt of cases) {
      const res = decodeBleMidiPacket(pkt);
      expect(Array.isArray(res.messages)).toBe(true);
      expect(typeof res.nextState.inSysEx).toBe('boolean');
    }

    expect(decodeBleMidiPacket(new Uint8Array([0x80, 0x81, 0x90, 60, 0x82, 0x90, 64, 100])).messages).toEqual([
      { timestampMs: 2, bytes: [0x90, 64, 100] },
    ]);
    expect(decodeBleMidiPacket(new Uint8Array([0x80, 0x81, 0xf0, 0x01, 0x02, 0x82, 0x90, 60, 100]))).toEqual({
      messages: [{ timestampMs: 2, bytes: [0x90, 60, 100] }],
      nextState: { inSysEx: false },
    });
  });
});
