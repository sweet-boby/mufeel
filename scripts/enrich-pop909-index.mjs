/**
 * Offline POP909 chord-fingerprint enrichment for the Song-First 5-Step Pop Journey.
 *
 * Reads `apps/web/public/repertoire/pop909/index.json` and all local `<id>.ann.json` files
 * using pure Node (`node:fs`, `node:path`) with zero network calls, and adds 4 backwards-compatible
 * fields to each song entry:
 *   - `coreDegrees`: top degrees sorted by descending duration covering >= 85% of harmonic duration (1..6)
 *   - `uniqueChordCount`: `coreDegrees.length`
 *   - `chordMask`: 14-bit bitmask over standard diatonic degrees (bits 0..6: 1..7; bits 7..13: 1m..7m)
 *   - `starterScore`: 1..5 beginner suitability score
 *
 * Usage: node scripts/enrich-pop909-index.mjs  (or `pnpm enrich:pop909`)
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const POP909_DIR = join(ROOT, 'apps/web/public/repertoire/pop909');
const INDEX_PATH = join(POP909_DIR, 'index.json');

const MIN_CHORD_DURATION_SEC = 0.55;
const CORE_COVERAGE_THRESHOLD = 0.85;
const MAX_CORE_DEGREES = 6;

const ROOT_PC_MAP = {
  C: 0,
  'B#': 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
  CB: 11,
};

const DIATONIC_TRIADS = new Set(['1', '2m', '3m', '4', '5', '6m', '7dim']);

function parseRootPitchClass(rawRoot) {
  if (!rawRoot) return null;
  const normalized = rawRoot.trim().replace(/♯/g, '#').replace(/♭/g, 'b').toUpperCase();
  const pc = ROOT_PC_MAP[normalized];
  return pc === undefined ? null : pc;
}

/**
 * Parse key string (e.g. `"C:maj"`, `"Eb:min"`, `"Gb:maj"`) into tonic pitch class,
 * mode (`'major' | 'minor'`), and relative major tonic `(tonic + 3) % 12` for minor keys.
 */
function parseKey(keyStr) {
  if (typeof keyStr !== 'string' || keyStr.trim().length === 0) {
    return { tonic: 0, mode: 'major', relMajorTonic: 0 };
  }
  const [rawRoot = 'C', rawMode = 'maj'] = keyStr.trim().split(':');
  const tonic = parseRootPitchClass(rawRoot) ?? 0;
  const mode = rawMode.trim().toLowerCase().startsWith('min') ? 'minor' : 'major';
  const relMajorTonic = mode === 'minor' ? (tonic + 3) % 12 : tonic;
  return { tonic, mode, relMajorTonic };
}

/**
 * Simplify POP909 chord quality into universal pop triad tag:
 * - `""` for major / maj7 / maj6 / sus2 / sus4 / add9 / 6 / 7 / aug
 * - `"m"` for minor / min7 / min6 / minmaj7
 * - `"dim"` for dim / dim7 / hdim7
 */
function simplifyQuality(rawQual) {
  const q = (rawQual ?? '').trim();
  if (q.length === 0) return '';
  const baseNoParen = (q.split('(')[0] ?? q).trim();
  if (
    q === 'hdim7' ||
    q === 'm7b5' ||
    q === 'min7b5' ||
    baseNoParen === 'dim' ||
    baseNoParen === 'dim7' ||
    baseNoParen === 'o' ||
    baseNoParen === '°'
  ) {
    return 'dim';
  }
  if (
    baseNoParen === 'min' ||
    baseNoParen === 'min7' ||
    baseNoParen === 'min6' ||
    baseNoParen === 'minmaj7' ||
    baseNoParen === 'min9' ||
    baseNoParen === 'm' ||
    baseNoParen === 'm7' ||
    baseNoParen === 'm6' ||
    (baseNoParen.startsWith('min') && !baseNoParen.startsWith('maj')) ||
    (baseNoParen.startsWith('m') && !baseNoParen.startsWith('maj'))
  ) {
    return 'm';
  }
  return '';
}

function semitoneToDegreePrefix(relSemi, quality) {
  const semi = ((relSemi % 12) + 12) % 12;
  switch (semi) {
    case 0:
      return '1';
    case 1:
      return quality === 'dim' || quality === 'm' ? '#1' : 'b2';
    case 2:
      return '2';
    case 3:
      return 'b3';
    case 4:
      return '3';
    case 5:
      return '4';
    case 6:
      return '#4';
    case 7:
      return '5';
    case 8:
      return quality === 'dim' ? '#5' : 'b6';
    case 9:
      return '6';
    case 10:
      return 'b7';
    case 11:
      return '7';
    default:
      return '1';
  }
}

function parseChordDegreeLabel(symbol, relMajorTonic) {
  if (typeof symbol !== 'string') return null;
  const trimmed = symbol.trim();
  if (trimmed.length === 0 || trimmed === 'N' || trimmed === 'X') return null;

  // Strip slash bass (`/3`, `/5`, `/b7`, etc.)
  const main = (trimmed.split('/')[0] ?? '').trim();
  if (main.length === 0) return null;

  const match = /^([A-Ga-g])([#b♯♭]?)(?::(.*))?$/.exec(main);
  if (!match) return null;

  const rootStr = `${match[1]}${match[2] ?? ''}`;
  const rootPc = parseRootPitchClass(rootStr);
  if (rootPc === null) return null;

  const quality = simplifyQuality(match[3] ?? '');
  const relSemi = (rootPc - relMajorTonic + 12) % 12;
  return `${semitoneToDegreePrefix(relSemi, quality)}${quality}`;
}

/**
 * 14-bit diatonic chord bitmask:
 * - bits 0..6: major degrees `1..7`
 * - bits 7..13: minor/dim degrees `1m..7m` (including `7dim`, etc.)
 */
function computeChordMask(degrees) {
  let mask = 0;
  for (const degree of degrees) {
    const match = /^([1-7])(|m|dim)$/.exec(degree);
    if (!match) continue;
    const degNum = Number(match[1]);
    const qual = match[2];
    if (qual === '') {
      mask |= 1 << (degNum - 1);
    } else {
      mask |= 1 << (7 + degNum - 1);
    }
  }
  return mask;
}

function computeStarterScore({ bpm, beatsPerBar, barCount, uniqueChordCount, diatonicCoverage }) {
  if (
    beatsPerBar === 4 &&
    bpm >= 58 &&
    bpm <= 98 &&
    uniqueChordCount <= 4 &&
    diatonicCoverage >= 0.85 &&
    barCount <= 110
  ) {
    return 5;
  }
  if (
    (beatsPerBar === 4 || beatsPerBar === 6) &&
    bpm >= 54 &&
    bpm <= 112 &&
    uniqueChordCount <= 5 &&
    diatonicCoverage >= 0.7
  ) {
    return 4;
  }
  if (
    (beatsPerBar === 4 || beatsPerBar === 6 || beatsPerBar === 3) &&
    bpm >= 45 &&
    bpm <= 130 &&
    uniqueChordCount <= 6 &&
    diatonicCoverage >= 0.55
  ) {
    return 3;
  }
  if (bpm <= 155 && diatonicCoverage >= 0.35) {
    return 2;
  }
  return 1;
}

function enrichSong(song, ann) {
  const { relMajorTonic } = parseKey(song.key);
  const chords = Array.isArray(ann?.chords) ? ann.chords : [];

  const durationByDegree = new Map();
  let totalDuration = 0;
  let diatonicDuration = 0;

  for (const entry of chords) {
    if (!Array.isArray(entry) || entry.length < 3) continue;
    const startSec = Number(entry[0]);
    const endSec = Number(entry[1]);
    const symbol = entry[2];
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
    const dur = endSec - startSec;
    if (dur < MIN_CHORD_DURATION_SEC) continue;

    const label = parseChordDegreeLabel(symbol, relMajorTonic);
    if (!label) continue;

    durationByDegree.set(label, (durationByDegree.get(label) ?? 0) + dur);
    totalDuration += dur;
    if (DIATONIC_TRIADS.has(label)) {
      diatonicDuration += dur;
    }
  }

  const sorted = [...durationByDegree.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const coreDegrees = [];
  if (totalDuration > 0 && sorted.length > 0) {
    let cumulative = 0;
    for (const [label, dur] of sorted) {
      coreDegrees.push(label);
      cumulative += dur;
      if (cumulative >= totalDuration * CORE_COVERAGE_THRESHOLD - 1e-9 || coreDegrees.length >= MAX_CORE_DEGREES) {
        break;
      }
    }
  }
  if (coreDegrees.length === 0) {
    coreDegrees.push('1');
  }

  const uniqueChordCount = coreDegrees.length;
  const chordMask = computeChordMask(coreDegrees);
  const diatonicCoverage = totalDuration > 0 ? diatonicDuration / totalDuration : 1;
  const starterScore = computeStarterScore({
    bpm: Number(song.bpm) || 92,
    beatsPerBar: Number(song.beatsPerBar) || 4,
    barCount: Number(song.barCount) || 64,
    uniqueChordCount,
    diatonicCoverage,
  });

  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    key: song.key,
    bpm: song.bpm,
    beatsPerBar: song.beatsPerBar,
    barCount: song.barCount,
    durationSec: song.durationSec,
    coreDegrees,
    uniqueChordCount,
    chordMask,
    starterScore,
  };
}

function main() {
  if (!existsSync(INDEX_PATH)) {
    throw new Error(`Missing POP909 index: ${INDEX_PATH}`);
  }
  const index = JSON.parse(readFileSync(INDEX_PATH, 'utf8'));
  if (!Array.isArray(index.songs)) {
    throw new Error('Invalid index.json: songs array missing');
  }

  const enrichedSongs = index.songs.map((song) => {
    const annPath = join(POP909_DIR, `${song.id}.ann.json`);
    const ann = existsSync(annPath) ? JSON.parse(readFileSync(annPath, 'utf8')) : { chords: [] };
    return enrichSong(song, ann);
  });

  const out = {
    version: index.version ?? 1,
    source: index.source ?? 'music-x-lab/POP909-Dataset',
    count: enrichedSongs.length,
    songs: enrichedSongs,
  };

  const serialized = JSON.stringify(out);
  writeFileSync(INDEX_PATH, serialized, 'utf8');

  const sizeKb = (Buffer.byteLength(serialized, 'utf8') / 1024).toFixed(1);
  console.log(`[enrich-pop909] Enriched ${enrichedSongs.length} songs -> ${INDEX_PATH} (${sizeKb} KB)`);
}

main();
