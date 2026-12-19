/**
 * BLE-MIDI 1.0 packet codec (pure domain logic, platform-agnostic).
 *
 * Implements the MIDI over Bluetooth Low Energy 1.0 wire format for
 * decoding incoming notifications and encoding MTU-safe outgoing packets.
 */

export const BLE_MIDI_SERVICE_UUID = '03b80e5a-ede8-4b33-a751-6ce34ec4c700';
export const BLE_MIDI_CHARACTERISTIC_UUID = '7772e5db-3868-4112-a1a9-f2669d106bf3';

export interface BleMidiMessage {
  readonly timestampMs: number;
  readonly bytes: readonly number[];
}

export interface BleMidiDecoderState {
  readonly inSysEx: boolean;
}

export interface BleMidiDecodeResult {
  readonly messages: readonly BleMidiMessage[];
  readonly nextState: BleMidiDecoderState;
}

export function createBleMidiDecoderState(): BleMidiDecoderState {
  return { inSysEx: false };
}

function getChannelVoiceDataLength(status: number): number {
  const highNibble = status & 0xf0;
  return highNibble === 0xc0 || highNibble === 0xd0 ? 1 : 2;
}

function getSystemCommonDataLength(status: number): number | null {
  switch (status) {
    case 0xf1:
    case 0xf3:
      return 1;
    case 0xf2:
      return 2;
    case 0xf6:
      return 0;
    default:
      return null;
  }
}

/**
 * Decodes a single BLE-MIDI 1.0 notification packet.
 *
 * Handles:
 * - Standard Channel Voice messages (0x80..0xEF)
 * - Running Status with or without preceding timestamp-low byte
 * - System Real-Time messages (0xF8..0xFF, e.g. Active Sensing 0xFE)
 *   standalone or interleaved mid-stream/mid-SysEx without clearing
 *   running status or SysEx state
 * - System Common messages (0xF1..0xF6), clearing running status
 * - Single-packet and multi-packet fragmented SysEx (0xF0..0xF7)
 * - 13-bit timestamp rollover inside a packet
 *
 * Never throws or loops infinitely on empty, truncated, or malformed packets.
 */
export function decodeBleMidiPacket(
  packet: Uint8Array,
  prevState?: BleMidiDecoderState,
): BleMidiDecodeResult {
  const fallbackState = prevState ?? createBleMidiDecoderState();
  if (packet.length === 0 || (packet[0]! & 0x80) === 0) {
    return { messages: [], nextState: fallbackState };
  }

  const messages: BleMidiMessage[] = [];
  let tsHigh = packet[0]! & 0x3f;
  let prevTsLow: number | null = null;
  let currentTimestampMs = tsHigh << 7;
  let runningStatus: number | null = null;
  let inSysEx = fallbackState.inSysEx;
  let expectTimestamp = true;
  let i = 1;

  const applyTimestampLow = (byte: number): number => {
    const tsLow = byte & 0x7f;
    if (prevTsLow !== null && tsLow < prevTsLow) {
      tsHigh = (tsHigh + 1) & 0x3f;
    }
    prevTsLow = tsLow;
    currentTimestampMs = (tsHigh << 7) | tsLow;
    return currentTimestampMs;
  };

  const readAndEmitMessage = (status: number, dataLength: number, msgTimestampMs: number): void => {
    const data: number[] = [];
    while (data.length < dataLength && i < packet.length) {
      const byte = packet[i]!;
      if (byte < 0x80) {
        data.push(byte);
        i += 1;
      } else if (byte >= 0xf8) {
        // Bare System Real-Time byte interleaved mid-message.
        messages.push({ timestampMs: currentTimestampMs, bytes: [byte] });
        i += 1;
      } else {
        // Unexpected status or timestamp byte truncates this message; let outer loop recover.
        break;
      }
    }
    if (data.length === dataLength) {
      messages.push({ timestampMs: msgTimestampMs, bytes: [status, ...data] });
    }
  };

  const dispatchStatus = (status: number, msgTimestampMs: number): void => {
    if (status >= 0xf8) {
      messages.push({ timestampMs: msgTimestampMs, bytes: [status] });
      return;
    }
    if (status === 0xf0) {
      runningStatus = null;
      inSysEx = true;
      return;
    }
    if (status === 0xf7) {
      runningStatus = null;
      return;
    }
    if (status >= 0xf1 && status <= 0xf6) {
      runningStatus = null;
      const dataLength = getSystemCommonDataLength(status);
      if (dataLength !== null) {
        readAndEmitMessage(status, dataLength, msgTimestampMs);
      }
      return;
    }
    // Channel Voice (0x80..0xEF)
    runningStatus = status;
    readAndEmitMessage(status, getChannelVoiceDataLength(status), msgTimestampMs);
  };

  while (i < packet.length) {
    const byte = packet[i]!;

    if (inSysEx) {
      if (byte < 0x80) {
        i += 1;
        continue;
      }
      if (byte >= 0xf8) {
        messages.push({ timestampMs: currentTimestampMs, bytes: [byte] });
        i += 1;
        continue;
      }
      if (byte === 0xf7) {
        inSysEx = false;
        expectTimestamp = true;
        i += 1;
        continue;
      }
      // Timestamp-low byte inside SysEx (0x80..0xF6)
      const next = packet[i + 1];
      if (next === undefined) {
        applyTimestampLow(byte);
        i += 1;
      } else if (next === 0xf7) {
        applyTimestampLow(byte);
        inSysEx = false;
        expectTimestamp = true;
        i += 2;
      } else if (next >= 0xf8) {
        const ts = applyTimestampLow(byte);
        messages.push({ timestampMs: ts, bytes: [next] });
        i += 2;
      } else if (next >= 0x80) {
        // Malformed SysEx interrupted by another timed status message; recover cleanly.
        inSysEx = false;
        expectTimestamp = true;
      } else {
        applyTimestampLow(byte);
        i += 1;
      }
      continue;
    }

    if (byte < 0x80) {
      // Running status without timestamp (same timestamp as previous message).
      if (runningStatus !== null) {
        readAndEmitMessage(
          runningStatus,
          getChannelVoiceDataLength(runningStatus),
          currentTimestampMs,
        );
      } else {
        i += 1;
      }
      expectTimestamp = false;
      continue;
    }

    // Check for bare System Real-Time byte (0xF8..0xFF) at a message boundary.
    // Right after the header (expectTimestamp === true), bit-7 bytes are always timestamp-low
    // because tsLow in 120..127 also encodes to 0xF8..0xFF.
    if (!expectTimestamp && byte >= 0xf8) {
      const next = packet[i + 1];
      const next2 = packet[i + 2];
      const isBareRealTime =
        next === undefined ||
        next < 0x80 ||
        (next < 0xf8 && next2 !== undefined && next2 >= 0x80);
      if (isBareRealTime) {
        messages.push({ timestampMs: currentTimestampMs, bytes: [byte] });
        i += 1;
        continue;
      }
    }

    // Timestamp-low byte followed by status or running-status data byte.
    const ts = applyTimestampLow(byte);
    expectTimestamp = false;
    i += 1;
    if (i >= packet.length) {
      break;
    }

    const next = packet[i]!;
    if (next >= 0x80) {
      i += 1;
      dispatchStatus(next, ts);
    } else if (runningStatus !== null) {
      readAndEmitMessage(
        runningStatus,
        getChannelVoiceDataLength(runningStatus),
        ts,
      );
    } else {
      i += 1;
    }
  }

  return { messages, nextState: { inSysEx } };
}

/**
 * Encodes 1..3-byte MIDI messages into one or more MTU-safe BLE-MIDI 1.0 packets.
 *
 * Each emitted packet has length <= Math.max(5, maxPacketBytes). Empty messages
 * or messages outside 1..3 bytes / with invalid status or data bytes are skipped.
 */
export function encodeBleMidiPacket(
  messages: readonly (readonly number[])[],
  timestampMs = 0,
  maxPacketBytes = 20,
): readonly Uint8Array[] {
  const safeTs = Number.isFinite(timestampMs) ? Math.floor(timestampMs) : 0;
  const ts = safeTs & 0x1fff;
  const header = 0x80 | ((ts >> 7) & 0x3f);
  const tsLow = 0x80 | (ts & 0x7f);
  const limit = Math.max(5, Number.isFinite(maxPacketBytes) ? Math.floor(maxPacketBytes) : 20);

  const packets: Uint8Array[] = [];
  let current: number[] = [header];

  for (const msg of messages) {
    if (msg.length < 1 || msg.length > 3) continue;
    const status = msg[0]!;
    if (!Number.isInteger(status) || status < 0x80 || status > 0xff) continue;
    let valid = true;
    for (let j = 1; j < msg.length; j += 1) {
      const data = msg[j]!;
      if (!Number.isInteger(data) || data < 0 || data > 0x7f) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;

    const chunkSize = 1 + msg.length;
    if (current.length > 1 && current.length + chunkSize > limit) {
      packets.push(new Uint8Array(current));
      current = [header];
    }

    current.push(tsLow, ...msg);
  }

  if (current.length > 1) {
    packets.push(new Uint8Array(current));
  }

  return packets;
}
