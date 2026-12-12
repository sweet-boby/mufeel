/**
 * 本地实时人声音准估算（纯数学自相关 / YIN 简化版，不引用任何浏览器 API）。
 *
 * 供模唱模块的可选「实时音准仪」使用：接收一帧 PCM 时域样本与采样率，
 * 输出人声主频（Hz）、连续 MIDI 音高与相对目标音的音分偏差（cents）。
 */

export interface SungPitchEvaluation {
  readonly detectedMidi: number;
  readonly nearestTargetMidi: number;
  /** 相对目标音（忽略八度差，方便男女声自然舒适音区模唱）的音分偏差（-600..+600）。 */
  readonly centsOff: number;
  readonly inTune: boolean;
}

/**
 * 估算单帧时域信号基频（Hz），覆盖人声常用范围 75 Hz – 1100 Hz。
 * 音量过低（静音/底噪）或无清晰周期性时返回 null。
 */
export function detectPitchHz(
  samples: ArrayLike<number>,
  sampleRate: number,
  minRms = 0.012,
): number | null {
  const n = samples.length;
  if (n < 256 || sampleRate <= 0) return null;

  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const v = samples[i] ?? 0;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  if (rms < minRms) return null;

  const minLag = Math.max(2, Math.floor(sampleRate / 1100));
  const maxLag = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / 75));
  if (maxLag <= minLag) return null;

  // YIN 风格归一化差分函数（CMNDF），抗八度误判能力远优于朴素自相关
  const diff = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let acc = 0;
    const len = n - lag;
    for (let i = 0; i < len; i += 1) {
      const d = (samples[i] ?? 0) - (samples[i + lag] ?? 0);
      acc += d * d;
    }
    diff[lag] = acc;
  }

  const cmndf = new Float64Array(maxLag + 1);
  let runningSum = 0;
  let bestLag = -1;
  let bestVal = Infinity;
  const threshold = 0.18;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    runningSum += diff[lag] ?? 0;
    const val = runningSum > 0 ? ((diff[lag] ?? 0) * (lag - minLag + 1)) / runningSum : 1;
    cmndf[lag] = val;
    if (val < bestVal) {
      bestVal = val;
      bestLag = lag;
    }
  }

  // 优先取第一个跌破阈值后的局部极小值（避免选到二倍周期）
  let chosenLag = -1;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    if ((cmndf[lag] ?? 1) < threshold) {
      let localLag = lag;
      while (localLag + 1 <= maxLag && (cmndf[localLag + 1] ?? 1) < (cmndf[localLag] ?? 1)) {
        localLag += 1;
      }
      chosenLag = localLag;
      break;
    }
  }
  if (chosenLag < 0) {
    if (bestVal > 0.28 || bestLag < 0) return null;
    chosenLag = bestLag;
  }

  // 抛物线插值精细化峰值
  let refinedLag = chosenLag;
  if (chosenLag > minLag && chosenLag < maxLag) {
    const y0 = cmndf[chosenLag - 1] ?? 0;
    const y1 = cmndf[chosenLag] ?? 0;
    const y2 = cmndf[chosenLag + 1] ?? 0;
    const denom = 2 * (2 * y1 - y2 - y0);
    if (Math.abs(denom) > 1e-9) {
      refinedLag = chosenLag + (y2 - y0) / denom;
    }
  }

  const hz = sampleRate / refinedLag;
  return Number.isFinite(hz) && hz >= 70 && hz <= 1150 ? hz : null;
}

export function hzToMidiFloat(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

/**
 * 计算演唱音高相对目标音集合的偏差（自动忽略八度差，让不同声部都可用舒适音域模唱）。
 */
export function evaluateSungPitch(
  detectedMidi: number,
  targetMidis: readonly number[],
  toleranceCents = 38,
): SungPitchEvaluation | null {
  if (targetMidis.length === 0 || !Number.isFinite(detectedMidi)) return null;

  let nearestTargetMidi = targetMidis[0] as number;
  let bestCents = Infinity;

  for (const target of targetMidis) {
    let diffSemis = (detectedMidi - target) % 12;
    if (diffSemis > 6) diffSemis -= 12;
    if (diffSemis < -6) diffSemis += 12;
    const cents = Math.round(diffSemis * 100);
    if (Math.abs(cents) < Math.abs(bestCents)) {
      bestCents = cents;
      nearestTargetMidi = target;
    }
  }

  return {
    detectedMidi,
    nearestTargetMidi,
    centsOff: bestCents,
    inTune: Math.abs(bestCents) <= toleranceCents,
  };
}
