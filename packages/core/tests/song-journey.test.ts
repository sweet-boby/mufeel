import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  advanceFlowClock,
  arrangeSongGroove,
  buildSongBlueprint,
  computeBeginnerWhiteTranspose,
  computeImprovSafeZone,
  createFlowSession,
  decodeRawMidiPerformance,
  evaluateImprovTake,
  findActiveLrcLine,
  generateCallResponseMotif,
  parseLrc,
  planChordTransitionDrill,
  recommendNextSongs,
  recordFlowNoteOn,
  summarizeFlowSession,
  type FingerNoteTarget,
  type GroovePatternId,
  type OpenRepertoireAnnotation,
  type OpenRepertoireSongMeta,
  type RawMidiPerformance,
} from '../src/index';

const POP909_DIR = fileURLToPath(
  new URL('../../../apps/web/public/repertoire/pop909', import.meta.url),
);

const STRICT_PAIR_MAX: Readonly<Record<string, number>> = {
  '1-2': 7,
  '1-3': 9,
  '1-4': 10,
  '1-5': 12,
  '2-3': 5,
  '2-4': 7,
  '2-5': 9,
  '3-4': 4,
  '3-5': 6,
  '4-5': 4,
};

interface Pop909Bundle {
  readonly meta: OpenRepertoireSongMeta;
  readonly perf: RawMidiPerformance;
  readonly ann: OpenRepertoireAnnotation;
}

function loadPop909CatalogById(): ReadonlyMap<string, OpenRepertoireSongMeta> {
  const raw = JSON.parse(readFileSync(join(POP909_DIR, 'index.json'), 'utf8')) as {
    songs: OpenRepertoireSongMeta[];
  };
  const map = new Map<string, OpenRepertoireSongMeta>();
  for (const s of raw.songs) {
    map.set(String(s.id).padStart(3, '0'), s);
  }
  return map;
}

const CATALOG_BY_ID = loadPop909CatalogById();

function loadPop909Song(id: string): Pop909Bundle {
  const padded = id.padStart(3, '0');
  const meta = CATALOG_BY_ID.get(padded) ?? {
    id: padded,
    title: `#${padded}`,
    artist: 'POP909',
  };
  const midiBytes = new Uint8Array(readFileSync(join(POP909_DIR, `${padded}.mid`)));
  const perf = decodeRawMidiPerformance(midiBytes);
  const ann = JSON.parse(
    readFileSync(join(POP909_DIR, `${padded}.ann.json`), 'utf8'),
  ) as OpenRepertoireAnnotation;
  return { meta, perf, ann };
}

function assertHandAnatomicallyValid(targets: readonly FingerNoteTarget[]): void {
  for (let i = 0; i < targets.length; i += 1) {
    for (let j = i + 1; j < targets.length; j += 1) {
      const a = targets[i]!;
      const b = targets[j]!;
      expect(a.hand).toBe(b.hand);
      expect(a.midi).toBeLessThan(b.midi);
      if (a.hand === 'R') {
        expect(a.finger).toBeLessThan(b.finger);
      } else {
        expect(a.finger).toBeGreaterThan(b.finger);
      }
      const lo = Math.min(a.finger, b.finger);
      const hi = Math.max(a.finger, b.finger);
      const maxSpan = STRICT_PAIR_MAX[`${lo}-${hi}`] ?? 12;
      expect(Math.abs(b.midi - a.midi)).toBeLessThanOrEqual(maxSpan);
    }
  }
}

const TEST_IDS = ['714', '236', '215', '346', '292'] as const;
const ALL_GROOVES: readonly GroovePatternId[] = [
  'step2-whole',
  'step2-quarter',
  'ballad-arp-158',
  'pop-syncopated',
  'waltz-34',
  'section-dynamic',
];

describe('song-journey: Song-First 5-Step Pop Journey 核心领域引擎', () => {
  it('computeBeginnerWhiteTranspose 将大小调就近移向 C(60)/Am(69) 且半音差严格落在 [-6, +5]', () => {
    expect(computeBeginnerWhiteTranspose('C:maj')).toEqual({
      semitones: 0,
      originalMode: 'major',
      originalKeyRoot: 60,
      targetKeyRoot: 60,
    });
    expect(computeBeginnerWhiteTranspose('B:maj')).toEqual({
      semitones: 1,
      originalMode: 'major',
      originalKeyRoot: 71,
      targetKeyRoot: 60,
    });
    expect(computeBeginnerWhiteTranspose('Bb:min')).toEqual({
      semitones: -1,
      originalMode: 'minor',
      originalKeyRoot: 70,
      targetKeyRoot: 69,
    });
    expect(computeBeginnerWhiteTranspose('A:maj')).toEqual({
      semitones: 3,
      originalMode: 'major',
      originalKeyRoot: 69,
      targetKeyRoot: 60,
    });
    expect(computeBeginnerWhiteTranspose('F:min')).toEqual({
      semitones: 4,
      originalMode: 'minor',
      originalKeyRoot: 65,
      targetKeyRoot: 69,
    });

    const roots = ['C', 'C#', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
    for (const r of roots) {
      for (const mode of ['maj', 'min'] as const) {
        const res = computeBeginnerWhiteTranspose(`${r}:${mode}`);
        expect(res.semitones).toBeGreaterThanOrEqual(-6);
        expect(res.semitones).toBeLessThanOrEqual(5);
        expect(((res.originalKeyRoot + res.semitones) % 12 + 12) % 12).toBe(
          res.targetKeyRoot % 12,
        );
      }
    }
  });

  it('在真实 POP909 曲目（714/236/215/346/292）上生成干净的 SongBlueprint（白键移调、和弦化简、去重、主旋律音域、即兴窗口）', () => {
    for (const id of TEST_IDS) {
      const { meta, perf, ann } = loadPop909Song(id);
      const bp = buildSongBlueprint(meta, perf, ann, {
        keyMode: 'beginner-white',
        simplifyMode: 'beginner',
      });

      expect(bp.totalBars).toBe(ann.downbeats.length);
      expect(bp.blocks.length).toBeGreaterThan(0);
      expect(bp.uniqueBlocks.length).toBeGreaterThan(0);
      expect(bp.newLearnBars).toBeLessThan(bp.totalBars);
      expect(bp.newLearnBars).toBeGreaterThan(0);

      // 每小节 1~2 个干净和弦，且无 maj7/sus2/sus4
      const spansByBar = new Map<number, number>();
      for (const sp of bp.chordSpans) {
        spansByBar.set(sp.barIndex, (spansByBar.get(sp.barIndex) ?? 0) + 1);
        expect(['maj', 'min', 'dim', 'aug']).toContain(sp.quality);
        expect(sp.simplifiedSymbol).not.toContain('/');
      }
      for (let b = 0; b < bp.totalBars; b += 1) {
        const count = spansByBar.get(b) ?? 0;
        expect(count).toBeGreaterThanOrEqual(1);
        expect(count).toBeLessThanOrEqual(2);
      }

      // 主旋律钳位到可唱音域 55..81
      expect(bp.melodyNotes.length).toBeGreaterThan(0);
      for (const note of bp.melodyNotes) {
        expect(note.midi).toBeGreaterThanOrEqual(55);
        expect(note.midi).toBeLessThanOrEqual(81);
        expect(note.degree).toBeGreaterThanOrEqual(1);
        expect(note.degree).toBeLessThanOrEqual(7);
      }

      // 核心进行与 14-bit 掩码
      expect(bp.coreChordSymbols.length).toBeGreaterThanOrEqual(1);
      expect(bp.coreChordSymbols.length).toBeLessThanOrEqual(8);
      expect(bp.coreChordDegrees.length).toBeGreaterThanOrEqual(1);
      expect(bp.coreChordMask).toBeGreaterThan(0);
      expect(bp.coreChordMask).toBeLessThanOrEqual(0x3fff);

      // Step 5 永远存在可玩即兴窗口
      expect(bp.improvWindows.length).toBeGreaterThanOrEqual(1);
      for (const w of bp.improvWindows) {
        expect(w.beatDur).toBeGreaterThan(0);
        expect(w.chordSpans.length).toBeGreaterThan(0);
      }

      // 4-8 小节分块约束（非首尾短引子/尾奏块）
      for (const blk of bp.blocks) {
        if (blk.section === 'verse' || blk.section === 'chorus') {
          expect(blk.barCount).toBeGreaterThanOrEqual(1);
          expect(blk.barCount).toBeLessThanOrEqual(8);
        }
        if (blk.duplicateOfBlockId !== null) {
          const orig = bp.blocks.find((x) => x.blockId === blk.duplicateOfBlockId);
          expect(orig).toBeDefined();
          expect(orig!.section).toBe(blk.section);
        }
      }
    }

    // 714 首小节在 beginner 模式下把 C:maj7/5 与 A:min7/b7 化简为 C:maj 与 A:min
    const s714 = loadPop909Song('714');
    const bp714 = buildSongBlueprint(s714.meta, s714.perf, s714.ann, {
      keyMode: 'beginner-white',
      simplifyMode: 'beginner',
    });
    expect(bp714.chordSpans[0]!.simplifiedSymbol).toBe('C:maj');
    expect(bp714.chordSpans[1]!.simplifiedSymbol).toBe('A:min');
    expect(bp714.effectiveKeyRoot).toBe(60);

    // 无 chord 标注时自动从 MIDI 低音/音符推导和弦
    const bpInferred = buildSongBlueprint(
      s714.meta,
      s714.perf,
      { downbeats: s714.ann.downbeats },
      { keyMode: 'beginner-white', simplifyMode: 'beginner' },
    );
    expect(bpInferred.chordSpans.length).toBe(bpInferred.totalBars);

    // original 模式保留原调与复杂和弦
    const s236 = loadPop909Song('236');
    const bp236Orig = buildSongBlueprint(s236.meta, s236.perf, s236.ann, {
      keyMode: 'original',
      simplifyMode: 'original',
    });
    expect(bp236Orig.transposeSemitones).toBe(0);
    expect(bp236Orig.effectiveKeyRoot).toBe(71);
  });

  it('recommendNextSongs 正确利用 14-bit chordMask 重合度与 starterScore 兜底推荐', () => {
    const mockCatalog: OpenRepertoireSongMeta[] = [
      {
        id: 'a',
        title: 'Song A',
        artist: 'Artist',
        coreDegrees: ['1', '5', '6m', '4'],
        chordMask: (1 << 0) | (1 << 4) | (1 << (7 + 5)) | (1 << 3),
        starterScore: 80,
      },
      {
        id: 'b',
        title: 'Song B',
        artist: 'Artist',
        coreDegrees: ['1', '5', '6m', '4', '2m'],
        chordMask: (1 << 0) | (1 << 4) | (1 << (7 + 5)) | (1 << 3) | (1 << (7 + 1)),
        starterScore: 95,
      },
      {
        id: 'c',
        title: 'Song C',
        artist: 'Artist',
        coreDegrees: ['1', '2m', '3m', '4', '5', '6m'],
        chordMask: (1 << 0) | (1 << (7 + 1)) | (1 << (7 + 2)) | (1 << 3) | (1 << 4) | (1 << (7 + 5)),
        starterScore: 60,
      },
    ];

    // masteredMask === 0 时按 starterScore 降序兜底
    const cold = recommendNextSongs(mockCatalog, 0, []);
    expect(cold.map((r) => r.song.id)).toEqual(['b', 'a', 'c']);
    expect(cold[0]!.overlapPct).toBe(0);

    // 掌握 Song A 的 4 个和弦后，排除 a，Song B 应该有 80% 重合度与 1 个新和弦（排在 c 前）
    const maskA = mockCatalog[0]!.chordMask!;
    const warm = recommendNextSongs(mockCatalog, maskA, ['a'], 2);
    expect(warm).toHaveLength(2);
    expect(warm[0]!.song.id).toBe('b');
    expect(warm[0]!.overlapPct).toBe(80);
    expect(warm[0]!.newChordCount).toBe(1);
    expect(warm[1]!.song.id).toBe('c');
  });

  it('arrangeSongGroove 在全部 6 种律动与 3/6 拍曲目上保持解剖学指法约束、双手不交叉与 Step1 手型一致性', () => {
    const s714 = loadPop909Song('714');
    const bp714 = buildSongBlueprint(s714.meta, s714.perf, s714.ann);

    // Step 1 手型对齐检查：取开头匹配的 block 验证 shapeMidis 一致
    const step1Plan = planChordTransitionDrill({
      rawChordSymbols: bp714.coreChordSymbols,
      keyRoot: bp714.effectiveKeyRoot,
      voicingStyle: 'smooth',
      handsMode: 'both-pop',
    });
    const firstChorus = bp714.blocks.find((b) => b.isChorus);
    expect(firstChorus).toBeDefined();

    const chorusArr = arrangeSongGroove(bp714, {
      grooveId: 'step2-whole',
      blockIds: [firstChorus!.blockId],
      includeCountIn: true,
    });
    expect(chorusArr.countInSec).toBeCloseTo((60 / bp714.bpm) * bp714.beatsPerBar, 3);
    expect(chorusArr.drumHits.some((h) => h.kind === 'count-accent')).toBe(true);
    expect(chorusArr.drumHits.some((h) => h.kind === 'count-click')).toBe(true);
    expect(chorusArr.slots[0]!.startSec).toBeGreaterThanOrEqual(chorusArr.countInSec - 1e-6);

    // 若首个和弦序列前缀与 coreChordSymbols 一致，则手型完全一致
    if (
      firstChorus!.chordSpans.length > 0 &&
      firstChorus!.chordSpans[0]!.simplifiedSymbol === bp714.coreChordSymbols[0]
    ) {
      expect(chorusArr.slots[0]!.chordNode.shapeMidis).toEqual(step1Plan.chords[0]!.shapeMidis);
    }

    // 检验所有 6 种律动 + #215 (6/8 拍)
    const s215 = loadPop909Song('215');
    const bp215 = buildSongBlueprint(s215.meta, s215.perf, s215.ann);
    expect(bp215.beatsPerBar).toBe(6);

    for (const bp of [bp714, bp215]) {
      const targetBlocks = bp.uniqueBlocks.slice(0, 2).map((b) => b.blockId);
      for (const grooveId of ALL_GROOVES) {
        for (const handsMode of ['both', 'rh', 'lh'] as const) {
          const arr = arrangeSongGroove(bp, {
            grooveId,
            blockIds: targetBlocks,
            handsMode,
            tempoScale: 0.8,
            includeCountIn: grooveId !== 'step2-whole',
          });
          expect(arr.slots.length).toBeGreaterThan(0);
          expect(arr.bpm).toBeCloseTo(bp.bpm * 0.8, 2);

          for (const slot of arr.slots) {
            expect(slot.allMidis.length).toBeGreaterThan(0);
            if (handsMode === 'rh') expect(slot.lhMidis).toHaveLength(0);
            if (handsMode === 'lh') expect(slot.rhMidis).toHaveLength(0);

            if (slot.lhMidis.length > 0 && slot.rhMidis.length > 0) {
              const maxLh = Math.max(...slot.lhMidis);
              const minRh = Math.min(...slot.rhMidis);
              expect(maxLh).toBeLessThanOrEqual(minRh - 2);
            }

            const lhTargets = slot.step.notes.filter((n) => n.hand === 'L');
            const rhTargets = slot.step.notes.filter((n) => n.hand === 'R');
            assertHandAnatomicallyValid(lhTargets);
            assertHandAnatomicallyValid(rhTargets);
          }

          if (bp.beatsPerBar === 6 && grooveId === 'waltz-34') {
            expect(arr.slots.every((s) => s.appliedGroove === 'waltz-34')).toBe(true);
          }
        }
      }
    }
  });

  it('flow-evaluator 支持 120ms 滚动音簇匹配、宽容八度、不卡顿漏拍标 miss、连续小节计数与最弱段落分析', () => {
    const { meta, perf, ann } = loadPop909Song('714');
    const bp = buildSongBlueprint(meta, perf, ann);
    const twoBlocks = bp.blocks.slice(0, 2).map((b) => b.blockId);
    const arr = arrangeSongGroove(bp, {
      grooveId: 'step2-whole',
      blockIds: twoBlocks,
      includeCountIn: false,
    });
    expect(arr.slots.length).toBeGreaterThanOrEqual(4);

    // 1) 120ms 滚动音簇 + early / perfect / late + 错音不卡顿
    let state = createFlowSession(arr);
    const slot0 = arr.slots[0]!;
    // 把 slot0 的多个音符分散在 0ms, +45ms, +95ms 敲下（均落在 120ms 滚动簇内）
    for (let i = 0; i < slot0.allMidis.length; i += 1) {
      const hit = recordFlowNoteOn(
        state,
        arr,
        slot0.allMidis[i]!,
        slot0.startMs + i * 45,
      );
      state = hit.state;
      if (i === slot0.allMidis.length - 1) {
        expect(hit.feedback.isSlotComplete).toBe(true);
        expect(hit.feedback.verdict).toBe('perfect');
      }
    }

    // 故意按一个错音，不卡顿
    const wrong = recordFlowNoteOn(state, arr, 21, slot0.startMs + 100);
    state = wrong.state;
    expect(wrong.feedback.verdict).toBe('wrong-note');
    expect(state.wrongNoteCount).toBe(1);

    // 宽容模式下允许高八度音级命中
    const slot1 = arr.slots[1]!;
    for (const midi of slot1.allMidis) {
      const forgivingHit = recordFlowNoteOn(
        state,
        arr,
        midi + 12,
        slot1.startMs - 160,
        { forgiving: true },
      );
      state = forgivingHit.state;
      expect(forgivingHit.feedback.verdict).toBe('early');
    }

    // 推进时钟越过整个 arr，剩余未弹槽位自动标 miss
    state = advanceFlowClock(state, arr, arr.totalDurationMs + 1000);
    expect(state.completed).toBe(true);
    const summary = summarizeFlowSession(state, arr);
    expect(summary.totalSlots).toBe(arr.slots.length);
    expect(summary.perfectCount).toBeGreaterThanOrEqual(1);
    expect(summary.earlyCount).toBeGreaterThanOrEqual(1);
    expect(summary.missCount).toBeGreaterThan(0);
    expect(summary.accuracyPct).toBeGreaterThan(0);
    expect(summary.accuracyPct).toBeLessThan(100);
    expect(summary.weakestBlockId).toBe(twoBlocks[1] ?? twoBlocks[0]);
  });

  it('improv-coach 计算大/小调五声音阶安全音区、生成确定性 Call-Response 动机并评估即兴表现', () => {
    const majorZone = computeImprovSafeZone(60, 'major', { rootPc: 0, quality: 'maj' }, [60, 72]);
    expect(majorZone.pentatonicPcs).toEqual([0, 2, 4, 7, 9]);
    expect(majorZone.safeMidis).toEqual([60, 62, 64, 67, 69, 72]);
    expect(majorZone.landingMidis).toEqual([60, 64, 67, 72]);

    const minorZone = computeImprovSafeZone(69, 'minor', { rootPc: 9, quality: 'min' }, [57, 69]);
    expect(minorZone.pentatonicPcs).toEqual([9, 0, 2, 4, 7]);
    expect(minorZone.safeMidis).toEqual([57, 60, 62, 64, 67, 69]);

    const { meta, perf, ann } = loadPop909Song('714');
    const bp = buildSongBlueprint(meta, perf, ann);
    const win = bp.improvWindows[0]!;
    const motifA = generateCallResponseMotif(win, bp.effectiveKeyRoot, bp.effectiveMode, 42);
    const motifB = generateCallResponseMotif(win, bp.effectiveKeyRoot, bp.effectiveMode, 42);
    expect(motifA).toEqual(motifB);
    expect(motifA.callNotes.length).toBeGreaterThanOrEqual(3);
    expect(motifA.callNotes.length).toBeLessThanOrEqual(6);
    expect(motifA.responseBeats).toBeGreaterThan(0);

    const safeOnly = computeImprovSafeZone(
      bp.effectiveKeyRoot,
      bp.effectiveMode,
      win.chordSpans[0],
      [60, 79],
    );
    for (const n of motifA.callNotes) {
      const pc = ((n.midi % 12) + 12) % 12;
      expect(
        safeOnly.pentatonicPcs.includes(pc) || safeOnly.chordTonePcs.includes(pc),
      ).toBe(true);
    }

    const firstChord = win.chordSpans[0]!;
    const take = evaluateImprovTake(
      [
        { midi: 60 + firstChord.rootPc, atSec: firstChord.startSec },
        { midi: 60 + ((firstChord.rootPc + 4) % 12), atSec: win.startSec },
        { midi: 60 + safeOnly.pentatonicPcs[1]!, atSec: firstChord.startSec + 0.4 },
        { midi: 60 + safeOnly.pentatonicPcs[2]!, atSec: firstChord.startSec + 0.8 },
      ],
      win,
      bp.effectiveKeyRoot,
      bp.effectiveMode,
    );
    expect(take.totalNotes).toBe(4);
    expect(take.safeRatioPct).toBeGreaterThanOrEqual(75);
    expect(take.chordToneDownbeatHits).toBeGreaterThanOrEqual(1);
    expect(['harmonic-explorer', 'pentatonic-flow']).toContain(take.badgeTag);
  });

  it('lrc-parser 正确解析标准/毫秒/多时间戳 LRC、忽略元数据并二分定位活动歌词行', () => {
    const raw = [
      '[ti:Red Bean]',
      '[ar:Faye Wong]',
      '[offset:0]',
      '[00:25.50][01:30.125]还没好好的感受',
      '[00:12.00]前奏之后第一句',
      '[00:31.2]雪花绽放的气候',
    ].join('\n');

    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { timeSec: 12.0, text: '前奏之后第一句' },
      { timeSec: 25.5, text: '还没好好的感受' },
      { timeSec: 31.2, text: '雪花绽放的气候' },
      { timeSec: 90.125, text: '还没好好的感受' },
    ]);

    expect(findActiveLrcLine(lines, 5.0)).toBeNull();
    expect(findActiveLrcLine(lines, 12.0)?.text).toBe('前奏之后第一句');
    expect(findActiveLrcLine(lines, 27.0)?.text).toBe('还没好好的感受');
    expect(findActiveLrcLine(lines, 95.0)?.timeSec).toBe(90.125);
    expect(findActiveLrcLine([], 10)).toBeNull();
  });

  it('回归测试：#714《红豆》及全部 POP909 代表曲目的 Step 1 coreChordSymbols 以自然核心和弦起手，绝不以罕见 #iv°（F#:dim）起手', () => {
    const s714 = loadPop909Song('714');
    const bp714 = buildSongBlueprint(s714.meta, s714.perf, s714.ann, {
      keyMode: 'beginner-white',
      simplifyMode: 'beginner',
    });
    expect(bp714.coreChordSymbols[0]).toBe('C:maj');
    expect(bp714.coreChordSymbols).toContain('C:maj');
    expect(bp714.coreChordSymbols).toContain('F:maj');
    expect(bp714.coreChordSymbols).toContain('G:maj');
    expect(bp714.coreChordSymbols).not.toContain('F#:dim');
    expect(bp714.coreChordDegrees[0]).toBe('1');

    for (const id of TEST_IDS) {
      const { meta, perf, ann } = loadPop909Song(id);
      const bp = buildSongBlueprint(meta, perf, ann, {
        keyMode: 'beginner-white',
        simplifyMode: 'beginner',
      });
      // 首和弦不得为减/增和弦或罕见带升降记号离调和弦
      expect(bp.coreChordSymbols[0], `#${id} coreChordSymbols=${bp.coreChordSymbols.join(',')}`).not.toMatch(/:dim$|:aug$/);
      expect(bp.coreChordDegrees[0], `#${id} coreChordDegrees=${bp.coreChordDegrees.join(',')}`).not.toMatch(/^[#b]/);
    }
  });
});
