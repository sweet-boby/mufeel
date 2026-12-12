/**
 * 开源钢琴曲库基础设施同步脚本：从 GitHub `music-x-lab/POP909-Dataset` 批量拉取全部 909 首原始多轨 MIDI
 * （MELODY / BRIDGE / PIANO 三轨原版演奏，零人工改写）及小节强拍/和弦标注，生成前端零配置曲库静态资源：
 *
 *   - apps/web/public/repertoire/pop909/<id>.mid         原始未修改 SMF MIDI 文件（001..909）
 *   - apps/web/public/repertoire/pop909/<id>.ann.json    单曲轻量标注微文件（downbeats 小节首拍 + chords 和弦进行，~1.5–3KB/首）
 *   - apps/web/public/repertoire/pop909/index.json       轻量检索目录（歌名、歌手、调性、BPM、小节数、时长）
 *
 * 支持断点续传与本地代理自动探测（HTTPS_PROXY / Clash Verge 127.0.0.1:7897 / 7890）。
 * 用法：pnpm sync:pop909
 */

import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'apps/web/public/repertoire/pop909');
const CACHE_DIR = '/tmp/pop909_sync_cache';
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/music-x-lab/POP909-Dataset@master/POP909';
const TESTINGCF_BASE = 'https://testingcf.jsdelivr.net/gh/music-x-lab/POP909-Dataset@master/POP909';
const RAW_BASE = 'https://raw.githubusercontent.com/music-x-lab/POP909-Dataset/master/POP909';
const MIRRORS = [RAW_BASE, TESTINGCF_BASE, CDN_BASE];

function probePort(port) {
  return new Promise((res) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      socket.destroy();
      res(false);
    }, 350);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      res(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      res(false);
    });
  });
}

async function resolveProxy() {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (envProxy) return envProxy;
  for (const port of [7897, 7890]) {
    if (await probePort(port)) {
      return `http://127.0.0.1:${port}`;
    }
  }
  return null;
}

function isValidMidiFile(path) {
  if (!existsSync(path)) return false;
  try {
    const buf = readFileSync(path);
    if (buf.length < 14) return false;
    if (buf[0] !== 0x4d || buf[1] !== 0x54 || buf[2] !== 0x68 || buf[3] !== 0x64) return false;
    const hdrLen = buf.readUInt32BE(4);
    const ntrks = buf.readUInt16BE(10);
    if (hdrLen < 6 || ntrks < 1) return false;
    let pos = 8 + hdrLen;
    for (let t = 0; t < ntrks; t += 1) {
      if (pos + 8 > buf.length) return false;
      if (
        buf[pos] !== 0x4d ||
        buf[pos + 1] !== 0x54 ||
        buf[pos + 2] !== 0x72 ||
        buf[pos + 3] !== 0x6b
      ) {
        return false;
      }
      const trkLen = buf.readUInt32BE(pos + 4);
      pos += 8 + trkLen;
      if (pos > buf.length) return false;
    }
    return pos === buf.length;
  } catch {
    return false;
  }
}

function isNonEmptyText(path) {
  if (!existsSync(path)) return false;
  try {
    const buf = readFileSync(path);
    if (buf.length < 3) return false;
    for (let i = 0; i < buf.length; i += 1) {
      const b = buf[i];
      if (b !== 9 && b !== 10 && b !== 13 && (b < 32 || b > 126)) return false;
    }
    const head = buf.toString('utf8', 0, Math.min(buf.length, 64)).trimStart();
    return head.length > 0 && /^\d/.test(head);
  } catch {
    return false;
  }
}

function decodeXmlEntities(str) {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseIndexXlsx(xlsxPath) {
  const xml = execFileSync('unzip', ['-p', xlsxPath, 'xl/worksheets/sheet1.xml'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const songs = [];
  const colLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const byCol = {};
    let idx = 0;
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const refMatch = cellMatch[1].match(/\br="([A-Z]+)\d+"/);
      const col = refMatch ? refMatch[1] : colLetters[idx] || String(idx);
      const text = decodeXmlEntities(cellMatch[2].replace(/<[^>]+>/g, '')).trim();
      byCol[col] = text;
      idx += 1;
    }
    const id = byCol.A || '';
    if (!/^\d{3}$/.test(id)) continue;
    songs.push({
      id,
      title: byCol.B || `POP909 #${id}`,
      artist: byCol.C || '未知歌手',
      numBeatsPerMeasure: Number(byCol.E || 4) || 4,
      numQuaversPerBeat: Number(byCol.F || 2) || 2,
    });
  }
  songs.sort((a, b) => a.id.localeCompare(b.id));
  return songs;
}

function runCurlParallel(jobs, proxy) {
  if (jobs.length === 0) return Promise.resolve();
  return new Promise((res) => {
    const configLines = [];
    for (const job of jobs) {
      configLines.push(`url = "${job.url}"`);
      configLines.push(`output = "${job.out}"`);
    }
    const args = [
      '-Z',
      '--parallel-max',
      '24',
      '--http2',
      '--compressed',
      '--connect-timeout',
      '6',
      '--max-time',
      '12',
      '-f',
      '-s',
      '-S',
      ...(proxy ? ['-x', proxy] : []),
      '--config',
      '-',
    ];
    const child = spawn('curl', args, { stdio: ['pipe', 'ignore', 'ignore'] });
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      res();
    };
    // 防止 macOS curl -Z 在 HTTP/2 代理隧道尾流偶发挂死
    const watchdog = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish();
    }, 18_000);
    child.stdin.on('error', () => {});
    child.stdin.write(configLines.join('\n'));
    child.stdin.end();
    child.on('close', finish);
    child.on('error', finish);
  });
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function parseBeatMidi(text) {
  const beats = [];
  let col1Ones = 0;
  let col2Ones = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const t = Number(parts[0]);
    const f1 = Number(parts[1]);
    const f2 = Number(parts[2]);
    if (!Number.isFinite(t)) continue;
    if (f1 > 0.5) col1Ones += 1;
    if (f2 > 0.5) col2Ones += 1;
    beats.push({ t, f1, f2 });
  }
  const useCol2 = col2Ones >= 4;
  const downbeats = [];
  const downbeatIndices = [];
  beats.forEach((b, idx) => {
    const isDown = useCol2 ? b.f2 > 0.5 : col1Ones >= 4 ? b.f1 > 0.5 : idx % 4 === 0;
    if (isDown) {
      downbeats.push(Math.round(b.t * 1000) / 1000);
      downbeatIndices.push(idx);
    }
  });

  const beatDeltas = [];
  for (let i = 1; i < beats.length; i += 1) {
    const dt = beats[i].t - beats[i - 1].t;
    if (dt > 0.18 && dt < 2.0) beatDeltas.push(dt);
  }
  const medDelta = median(beatDeltas);
  const bpm = medDelta > 0 ? Math.max(40, Math.min(208, Math.round(60 / medDelta))) : 92;

  const barSpans = [];
  for (let i = 1; i < downbeatIndices.length; i += 1) {
    const span = downbeatIndices[i] - downbeatIndices[i - 1];
    if (span >= 2 && span <= 12) barSpans.push(span);
  }
  const beatsPerBar = barSpans.length > 0 ? Math.round(median(barSpans)) : 4;
  const lastBeatSec = beats.length > 0 ? beats[beats.length - 1].t + (medDelta || 0.6) : 0;

  return { downbeats, bpm, beatsPerBar, durationSec: Math.round(lastBeatSec * 10) / 10 };
}

function parseChordMidi(text) {
  const chords = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const start = Number(parts[0]);
    const end = Number(parts[1]);
    const label = parts[2];
    if (!Number.isFinite(start) || !Number.isFinite(end) || !label || label === 'N') continue;
    const s = Math.round(start * 100) / 100;
    const e = Math.round(end * 100) / 100;
    const prev = chords[chords.length - 1];
    if (prev && prev[2] === label && Math.abs(s - prev[1]) < 0.08) {
      prev[1] = e;
    } else {
      chords.push([s, e, label]);
    }
  }
  return chords;
}

function parseKeyAudio(text) {
  let bestKey = '';
  let bestDur = -1;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const start = Number(parts[0]);
    const end = Number(parts[1]);
    const label = parts[2];
    if (!label || label === 'N') continue;
    const dur = Number.isFinite(end - start) ? end - start : 1;
    if (dur > bestDur) {
      bestDur = dur;
      bestKey = label;
    }
  }
  return bestKey;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(CACHE_DIR, { recursive: true });

  const proxy = await resolveProxy();
  console.log(`[sync-pop909] 使用网络通道: ${proxy ?? '直连 (无代理)'}`);

  const existingIndexById = new Map();
  const indexJsonPath = join(OUT_DIR, 'index.json');
  if (existsSync(indexJsonPath)) {
    try {
      const prevIdx = JSON.parse(readFileSync(indexJsonPath, 'utf8'));
      for (const item of prevIdx.songs || []) {
        if (item && item.id) existingIndexById.set(item.id, item);
      }
    } catch {
      // ignore malformed previous index.json
    }
  }

  const readValidAnnFile = (annPath) => {
    if (!existsSync(annPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(annPath, 'utf8'));
      if (
        parsed &&
        Array.isArray(parsed.downbeats) &&
        parsed.downbeats.length > 0 &&
        Array.isArray(parsed.chords)
      ) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  };

  const xlsxCache = join(CACHE_DIR, 'index.xlsx');
  if (!existsSync(xlsxCache)) {
    if (existsSync('/tmp/pop909_index.xlsx')) {
      copyFileSync('/tmp/pop909_index.xlsx', xlsxCache);
    } else if (existingIndexById.size === 909) {
      // 允许在 /tmp 清理后离线复用已有 index.json 目录元数据
    } else {
      console.log('[sync-pop909] 下载 index.xlsx...');
      await runCurlParallel([{ url: `${CDN_BASE}/index.xlsx`, out: xlsxCache }], proxy);
    }
  }

  const songs = existsSync(xlsxCache)
    ? parseIndexXlsx(xlsxCache)
    : [...existingIndexById.values()]
        .map((s) => ({
          id: s.id,
          title: s.title,
          artist: s.artist,
          numBeatsPerMeasure: s.beatsPerBar || 4,
          numQuaversPerBeat: 2,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
  console.log(`[sync-pop909] 解析目录完成，共 ${songs.length} 首曲目。开始同步原始 MIDI 与单曲小节标注...`);

  for (const s of songs) {
    mkdirSync(join(CACHE_DIR, s.id), { recursive: true });
  }

  const buildPendingJobs = (passIndex) => {
    const jobs = [];
    let songIdx = 0;
    for (const s of songs) {
      const baseUrl = MIRRORS[(songIdx + passIndex) % MIRRORS.length];
      songIdx += 1;
      const midOut = join(OUT_DIR, `${s.id}.mid`);
      const annOut = join(OUT_DIR, `${s.id}.ann.json`);
      const prevMeta = existingIndexById.get(s.id);
      const hasReadyAnn =
        readValidAnnFile(annOut) !== null &&
        prevMeta !== undefined &&
        Boolean(prevMeta.key) &&
        Number(prevMeta.bpm) > 0 &&
        Number(prevMeta.durationSec) > 0;

      const beatOut = join(CACHE_DIR, s.id, 'beat_midi.txt');
      const chordOut = join(CACHE_DIR, s.id, 'chord_midi.txt');
      const keyOut = join(CACHE_DIR, s.id, 'key_audio.txt');

      if (!isValidMidiFile(midOut)) {
        jobs.push({ url: `${baseUrl}/${s.id}/${s.id}.mid`, out: midOut });
      }
      if (!hasReadyAnn && !isNonEmptyText(beatOut)) {
        jobs.push({ url: `${baseUrl}/${s.id}/beat_midi.txt`, out: beatOut });
      }
      if (!hasReadyAnn && !isNonEmptyText(chordOut)) {
        jobs.push({ url: `${baseUrl}/${s.id}/chord_midi.txt`, out: chordOut });
      }
      if (!hasReadyAnn && !isNonEmptyText(keyOut)) {
        jobs.push({ url: `${baseUrl}/${s.id}/key_audio.txt`, out: keyOut });
      }
    }
    return jobs;
  };

  const CHUNK_SIZE = 64;
  const CONCURRENT_CURLS = 6;
  for (let pass = 0; pass < 8; pass += 1) {
    const pending = buildPendingJobs(pass);
    if (pending.length === 0) break;
    console.log(`[sync-pop909] 第 ${pass + 1} 轮待下载文件数: ${pending.length} (多镜像 HTTP/2 并发复用)`);
    const byOrigin = new Map();
    for (const job of pending) {
      const origin = new URL(job.url).origin;
      if (!byOrigin.has(origin)) byOrigin.set(origin, []);
      byOrigin.get(origin).push(job);
    }
    const chunks = [];
    for (const list of byOrigin.values()) {
      for (let i = 0; i < list.length; i += CHUNK_SIZE) {
        chunks.push(list.slice(i, i + CHUNK_SIZE));
      }
    }
    let completedFiles = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < chunks.length) {
        const idx = cursor;
        cursor += 1;
        const chunk = chunks[idx];
        await runCurlParallel(chunk, proxy);
        completedFiles += chunk.length;
        console.log(`[sync-pop909]   已调度完成 ${completedFiles}/${pending.length}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENT_CURLS, chunks.length) }, () => worker()));
  }

  const indexEntries = [];
  let validMidiCount = 0;
  let validAnnCount = 0;

  for (const s of songs) {
    const midOut = join(OUT_DIR, `${s.id}.mid`);
    if (!isValidMidiFile(midOut)) {
      console.warn(`[sync-pop909] 警告: ${s.id} (${s.title}) MIDI 文件缺失或损坏，已跳过`);
      continue;
    }
    validMidiCount += 1;
    const annOut = join(OUT_DIR, `${s.id}.ann.json`);
    const existingAnn = readValidAnnFile(annOut);
    const prevMeta = existingIndexById.get(s.id);

    const beatPath = join(CACHE_DIR, s.id, 'beat_midi.txt');
    const chordPath = join(CACHE_DIR, s.id, 'chord_midi.txt');
    const keyPath = join(CACHE_DIR, s.id, 'key_audio.txt');

    const beatInfo = isNonEmptyText(beatPath)
      ? parseBeatMidi(readFileSync(beatPath, 'utf8'))
      : existingAnn && prevMeta
        ? {
            downbeats: existingAnn.downbeats,
            bpm: prevMeta.bpm || 92,
            beatsPerBar: prevMeta.beatsPerBar || s.numBeatsPerMeasure || 4,
            durationSec: prevMeta.durationSec || 0,
          }
        : { downbeats: [], bpm: 92, beatsPerBar: s.numBeatsPerMeasure || 4, durationSec: 0 };
    const chords = isNonEmptyText(chordPath)
      ? parseChordMidi(readFileSync(chordPath, 'utf8'))
      : existingAnn
        ? existingAnn.chords
        : [];
    const key = isNonEmptyText(keyPath)
      ? parseKeyAudio(readFileSync(keyPath, 'utf8'))
      : prevMeta?.key || '';

    indexEntries.push({
      id: s.id,
      title: s.title,
      artist: s.artist,
      key,
      bpm: beatInfo.bpm,
      beatsPerBar: beatInfo.beatsPerBar,
      barCount: beatInfo.downbeats.length,
      durationSec: beatInfo.durationSec,
    });

    writeFileSync(
      annOut,
      JSON.stringify({
        downbeats: beatInfo.downbeats,
        chords,
      }),
    );
    validAnnCount += 1;
  }

  // 移除历史遗留的 3MB 单体 annotations.json，避免前端或构建产物冗余体积
  const legacyMonolithPath = join(OUT_DIR, 'annotations.json');
  if (existsSync(legacyMonolithPath)) {
    rmSync(legacyMonolithPath, { force: true });
  }

  writeFileSync(
    indexJsonPath,
    JSON.stringify({
      version: 1,
      source: 'music-x-lab/POP909-Dataset',
      count: indexEntries.length,
      songs: indexEntries,
    }),
  );

  console.log(
    `[sync-pop909] 同步完成！共就绪 ${validMidiCount}/${songs.length} 首原始 MIDI 与 ${validAnnCount} 份 <id>.ann.json 微标注文件，已更新 index.json。`,
  );
}

main().catch((err) => {
  console.error('[sync-pop909] 失败:', err);
  process.exit(1);
});
