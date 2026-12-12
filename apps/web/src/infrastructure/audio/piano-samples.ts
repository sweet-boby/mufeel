/**
 * 钢琴音色加载器（基础设施层）。
 *
 * 采样资源打包在 public/samples/piano/ 下，不走外网。
 * 每个音高该用哪个采样、要变调多少，由 core 的 assignSample 决定；
 * 这里只负责 fetch、decode 和把 AudioBuffer 存起来。
 */

import { assignSample, noteNameToPitch, SALAMANDER_SAMPLE_NOTE_NAMES, type Semitones } from '@yuegan/core';

/** 采样文件名用的拼写是 Ds3 / Fs3，音名里写成 D#3。 */
function fileBaseName(noteName: string): string {
  return noteName.replace('#', 's');
}

export function sampleUrl(noteName: string, baseUrl: string): string {
  return `${baseUrl}samples/piano/${fileBaseName(noteName)}.mp3`;
}

export interface CalibratedSamplePick {
  readonly buffer: AudioBuffer;
  readonly playbackRate: number;
  /** 跳过 MP3 头部编码静音帧的精确击弦起点（秒），消除 8~22ms 起音拖沓。 */
  readonly trimOffsetSec: number;
  /** 基于 250ms 击弦 RMS 能量均衡后的补偿增益，抹平相邻采样（如 Ds5 vs C5）高达 3~6 倍的原始音量落差。 */
  readonly normGain: number;
}

export interface PianoSamples {
  readonly context: AudioContext;
  /** 为某个音高挑出校准后的采样、变速比例、零延迟起点与响度均衡系数。 */
  pick(pitch: Semitones): CalibratedSamplePick;
  readonly loadedCount: number;
  readonly totalCount: number;
}

interface CalibratedEntry {
  readonly buffer: AudioBuffer;
  readonly trimOffsetSec: number;
  readonly normGain: number;
}

/**
 * 扫描解码后的单颗钢琴采样波形：
 *   1. 找到真实锤头击弦的零交叉起点 `trimOffsetSec`，彻底切掉 MP3 编码器的头部空白；
 *   2. 测量击弦后 250ms 窗口的均方根响度（RMS），按三角钢琴自然音区能量曲线做均衡，
 *      彻底解决原始采样集中 Ds5 等采样过轻造成的「吞音/断续感」以及低音过重淹没旋律的问题。
 */
function calibrateDecodedSample(buffer: AudioBuffer, samplePitchFromC4: number): CalibratedEntry {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const sr = buffer.sampleRate;
  const scanLen = Math.min(ch0.length, Math.round(sr * 1.2));

  let peak = 0;
  for (let i = 0; i < scanLen; i += 1) {
    const a = Math.max(Math.abs(ch0[i]!), Math.abs(ch1[i]!));
    if (a > peak) peak = a;
  }

  if (peak < 1e-4) {
    return { buffer, trimOffsetSec: 0, normGain: 1 };
  }

  const onsetThreshold = peak * 0.018;
  let onsetIdx = 0;
  const maxOnsetSearch = Math.min(scanLen, Math.round(sr * 0.08));
  for (let i = 0; i < maxOnsetSearch; i += 1) {
    if (Math.max(Math.abs(ch0[i]!), Math.abs(ch1[i]!)) >= onsetThreshold) {
      onsetIdx = i;
      break;
    }
  }
  // 往回退约 0.45ms（20 个采样点）保留完整起振前沿，避免切伤锤头初瞬态
  const safeStartIdx = Math.max(0, onsetIdx - Math.round(sr * 0.00045));
  const trimOffsetSec = safeStartIdx / sr;

  const rmsWinLen = Math.min(ch0.length - onsetIdx, Math.round(sr * 0.25));
  let sumSq = 0;
  for (let i = 0; i < rmsWinLen; i += 1) {
    const idx = onsetIdx + i;
    const mono = (ch0[idx]! + ch1[idx]!) * 0.5;
    sumSq += mono * mono;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, rmsWinLen));

  // 自然三角钢琴响度目标曲线：中低音浑厚温和（~0.095），中高音明亮清晰（~0.075），平滑过渡无断层
  const octFromC4 = samplePitchFromC4 / 12;
  const targetRms = Math.max(0.055, Math.min(0.105, 0.086 - octFromC4 * 0.0065));
  const rawGain = rms > 1e-4 ? targetRms / rms : 1;
  // 限制最大放大后峰值不超过 0.65，防止单音自身过载
  const maxSafeGain = 0.65 / peak;
  const normGain = Math.max(0.42, Math.min(2.65, maxSafeGain, rawGain));

  return { buffer, trimOffsetSec, normGain };
}

async function decode(context: AudioContext, url: string): Promise<AudioBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`采样加载失败（HTTP ${response.status}）：${url}`);
  }
  const bytes = await response.arrayBuffer();
  return context.decodeAudioData(bytes);
}

export async function loadPianoSamples(
  options: { baseUrl?: string; onProgress?: (ratio: number) => void } = {},
): Promise<PianoSamples> {
  const baseUrl = options.baseUrl ?? import.meta.env.BASE_URL;
  const context = new AudioContext({ latencyHint: 'interactive' });
  // 首次进入页面时 AudioContext 可能是 suspended，必须由用户手势触发才能 resume。
  if (context.state === 'suspended') {
    await context.resume();
  }

  const total = SALAMANDER_SAMPLE_NOTE_NAMES.length;
  const entries = new Map<string, CalibratedEntry>();
  let done = 0;

  await Promise.all(
    SALAMANDER_SAMPLE_NOTE_NAMES.map(async (noteName) => {
      const buffer = await decode(context, sampleUrl(noteName, baseUrl));
      const pitchFromC4 = noteNameToPitch(noteName);
      entries.set(noteName, calibrateDecodedSample(buffer, pitchFromC4));
      done += 1;
      options.onProgress?.(done / total);
    }),
  );

  return {
    context,
    loadedCount: done,
    totalCount: total,
    pick(pitch: Semitones) {
      const assignment = assignSample(pitch);
      const entry = entries.get(assignment.sampleNoteName);
      if (entry === undefined) {
        throw new Error(`缺少采样：${assignment.sampleNoteName}`);
      }
      return {
        buffer: entry.buffer,
        playbackRate: assignment.playbackRate,
        trimOffsetSec: entry.trimOffsetSec,
        normGain: entry.normGain,
      };
    },
  };
}
