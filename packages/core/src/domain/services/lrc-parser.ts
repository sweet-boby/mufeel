/**
 * LRC 同步歌词解析与时间轴定位服务（纯领域逻辑，零浏览器 API）。
 */

export interface LrcLine {
  readonly timeSec: number;
  readonly text: string;
}

const TIMESTAMP_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const METADATA_TAG_RE = /^\[[a-zA-Z]+:[^\]]*\]$/;

function parseFractionToSec(fracRaw: string | undefined): number {
  if (fracRaw === undefined || fracRaw.length === 0) return 0;
  if (fracRaw.length === 1) return Number(fracRaw) / 10;
  if (fracRaw.length === 2) return Number(fracRaw) / 100;
  return Number(fracRaw.slice(0, 3)) / 1000;
}

/**
 * 解析标准 LRC 文本：支持 `[mm:ss.xx]`、`[mm:ss.xxx]`、`[mm:ss]` 与同行多时间戳，
 * 自动忽略 `[ti:]` / `[ar:]` / `[al:]` 等元数据标签，并按 `timeSec` 升序排列。
 */
export function parseLrc(rawText: string): readonly LrcLine[] {
  if (rawText.trim().length === 0) return [];
  const lines = rawText.split(/\r?\n/);
  const parsed: LrcLine[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;

    TIMESTAMP_TAG_RE.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP_TAG_RE.exec(trimmed)) !== null) {
      const mins = Number(match[1] ?? '0');
      const secs = Number(match[2] ?? '0');
      const frac = parseFractionToSec(match[3]);
      if (Number.isFinite(mins) && Number.isFinite(secs) && Number.isFinite(frac) && secs < 60) {
        timestamps.push(Math.round((mins * 60 + secs + frac) * 1000) / 1000);
      }
    }

    if (timestamps.length === 0) {
      if (METADATA_TAG_RE.test(trimmed)) continue;
      continue;
    }

    const lyricText = trimmed.replace(TIMESTAMP_TAG_RE, '').trim();
    if (lyricText.length === 0) continue;

    for (const timeSec of timestamps) {
      parsed.push({ timeSec, text: lyricText });
    }
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);
  return parsed;
}

/**
 * 二分查找 `currentSec` 时刻正在演唱的 LRC 歌词行；若尚未到达首句则回 `null`。
 */
export function findActiveLrcLine(
  lines: readonly LrcLine[],
  currentSec: number,
): LrcLine | null {
  if (lines.length === 0 || !Number.isFinite(currentSec)) return null;
  if (currentSec < lines[0]!.timeSec) return null;

  let lo = 0;
  let hi = lines.length - 1;
  let chosen = lines[0]!;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = lines[mid]!;
    if (candidate.timeSec <= currentSec) {
      chosen = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return chosen;
}
