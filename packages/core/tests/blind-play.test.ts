import { describe, expect, it } from 'vitest';
import {
  advanceBlindStream,
  assignSingleHandFingering,
  BLIND_PIECES,
  buildCadenceAnchorMidis,
  buildHandAnchor,
  createBlindStreamState,
  describeAnchorTopography,
  effectiveBlindErrorMode,
  inspectMidiBytes,
  isBlackMidi,
  jumpBlindStreamToStep,
  parseMidiBytesToPiece,
  planBlindPhrase,
  planFullSong,
  planParsedPieceFull,
  planSongPhrase,
  recommendedRootsForMode,
  releaseBlindStreamNote,
  SONG_PHRASES,
  summarizeBlindStream,
  undoBlindStream,
  type BlindPhraseMode,
  type RandomSource,
} from '../src/index';

function lcg(seed: number): RandomSource {
  let state = seed >>> 0;
  return {
    next() {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    },
  };
}

const MODES: readonly BlindPhraseMode[] = [
  'rh-five',
  'lh-five',
  'rh-black',
  'rh-span',
  'lh-span',
  'both-alt',
  'both-dyad',
  'both-full',
];

describe('盲听盲弹乐句与指法规划（200 轮 × 8 模式性质测试）', () => {
  it('全部 8 种模式在 200 个随机种子下都满足音域、指法、黑键与双手不变量', () => {
    let sawStretchOrCross = 0;
    let sawBlackInRhBlack = 0;
    let sawDyad = 0;

    for (const mode of MODES) {
      const roots = recommendedRootsForMode(mode);
      expect(roots.length, mode).toBeGreaterThan(0);

      const degrees =
        mode === 'rh-span' || mode === 'lh-span' || mode === 'both-full'
          ? ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti']
          : ['do', 're', 'mi', 'fa', 'sol'];
      const length = mode === 'both-full' ? 6 : mode === 'rh-span' || mode === 'lh-span' ? 5 : 4;

      for (let seed = 1; seed <= 200; seed += 1) {
        const keyRoot = roots[(seed - 1) % roots.length] as number;
        const plan = planBlindPhrase(
          {
            keyRoot,
            mode,
            length,
            degrees,
            ...(mode === 'both-full' ? { chromatic: 0.15 } : {}),
          },
          lcg(seed * 97 + mode.length),
        );

        expect(plan.steps).toHaveLength(length);
        expect(plan.keyRange[0]).toBeLessThan(plan.keyRange[1]);

        for (const step of plan.steps) {
          expect(step.notes.length).toBeGreaterThanOrEqual(1);
          expect(step.notes.length).toBeLessThanOrEqual(2);

          for (const note of step.notes) {
            expect(note.midi).toBeGreaterThanOrEqual(36);
            expect(note.midi).toBeLessThanOrEqual(84);
            expect(note.midi).toBeGreaterThan(plan.keyRange[0]);
            expect(note.midi).toBeLessThan(plan.keyRange[1]);
            expect([1, 2, 3, 4, 5]).toContain(note.finger);
          }

          if (step.notes.length === 2) {
            sawDyad += 1;
            const [left, right] = step.notes;
            expect(left?.hand).toBe('L');
            expect(right?.hand).toBe('R');
            expect((left?.midi ?? 0) < (right?.midi ?? 0)).toBe(true);
          }
        }

        if (mode === 'rh-five' || mode === 'lh-five') {
          for (const step of plan.steps) {
            for (const note of step.notes) {
              expect(isBlackMidi(note.midi), `${mode} seed=${seed}`).toBe(false);
              expect(note.gesture).toBe('home');
            }
          }
        }

        if (mode === 'rh-black') {
          const hasBlack = plan.steps.some((s) =>
            s.notes.some((n) => isBlackMidi(n.midi) && n.gesture === 'black'),
          );
          expect(hasBlack, `rh-black seed=${seed}`).toBe(true);
          if (hasBlack) sawBlackInRhBlack += 1;
        }

        if (mode === 'rh-span' || mode === 'lh-span') {
          const notes = plan.steps.map((s) => s.notes[0]!);
          for (let i = 0; i < notes.length; i += 1) {
            const curr = notes[i]!;
            if (curr.gesture === 'stretch' || curr.gesture === 'cross') {
              sawStretchOrCross += 1;
            }
            if (i > 0) {
              const prev = notes[i - 1]!;
              const ds = curr.midi - prev.midi;
              const df = curr.hand === 'R' ? curr.finger - prev.finger : prev.finger - curr.finger;
              // 绝不允许非拇指之间反向交叉
              if ((ds > 0 && df < 0) || (ds < 0 && df > 0)) {
                expect(prev.finger === 1 || curr.finger === 1, `${mode} seed=${seed}`).toBe(true);
              }
            }
          }
        }

        if (mode === 'both-alt' || mode === 'both-dyad' || mode === 'both-full') {
          expect(plan.anchors).toHaveLength(2);
          expect(plan.anchors[0]?.hand).toBe('L');
          expect(plan.anchors[1]?.hand).toBe('R');
        } else {
          expect(plan.anchors).toHaveLength(1);
        }
      }
    }

    expect(sawBlackInRhBlack).toBe(200);
    expect(sawStretchOrCross).toBeGreaterThan(0);
    expect(sawDyad).toBeGreaterThan(0);
  });

  it('手位几何锚点准确划分两黑键组与三黑键组', () => {
    const c4 = buildHandAnchor('R', 60);
    expect(c4.blackGroup).toBe(2);
    expect(c4.groupOffset).toBe(0);

    const g3 = buildHandAnchor('L', 55);
    expect(g3.blackGroup).toBe(3);
    expect(g3.groupOffset).toBe(1);

    const fSharp = buildHandAnchor('R', 66);
    expect(fSharp.blackGroup).toBe(3);
    expect(fSharp.groupOffset).toBe(0);
  });

  it('八度上行音阶自动给出 1-2-3 穿 1 指的人体工学指法，五音内保持 1-2-3-4-5', () => {
    const five = assignSingleHandFingering('R', [60, 62, 64, 65, 67], 60, false);
    expect(five.map((t) => t.finger)).toEqual([1, 2, 3, 4, 5]);

    const octave = assignSingleHandFingering('R', [60, 62, 64, 65, 67, 69, 71, 72], 60, false);
    expect(octave.map((t) => t.finger)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
    expect(octave[3]?.gesture).toBe('cross');
  });
});

describe('盲听盲弹流式状态机（gate / flow / 双手齐奏）', () => {
  const dyadSteps = [
    {
      notes: [
        { midi: 48, hand: 'L' as const, finger: 5 as const, gesture: 'home' as const },
        { midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const },
      ],
    },
    {
      notes: [{ midi: 64, hand: 'R' as const, finger: 3 as const, gesture: 'home' as const }],
    },
  ];

  it('L1/L1+/L2 强制卡位纠错，只有 L3 才放开连续弹完选项', () => {
    expect(effectiveBlindErrorMode('guided', 'flow')).toBe('gate');
    expect(effectiveBlindErrorMode('anchor', 'flow')).toBe('gate');
    expect(effectiveBlindErrorMode('fingering', 'flow')).toBe('gate');
    expect(effectiveBlindErrorMode('blind', 'flow')).toBe('flow');
    expect(effectiveBlindErrorMode('blind', 'gate')).toBe('gate');
  });

  it('gate 模式：按错不推进游标，双音步左右手顺序无关且重按幂等', () => {
    let state = createBlindStreamState(dyadSteps, 'gate');

    // 第 1 步先按右手 C4（部分命中）
    state = advanceBlindStream(state, 60);
    expect(state.lastOutcome).toBe('partial');
    expect(state.cursor).toBe(0);
    expect(state.currentMatchedMidis).toEqual([60]);

    // 重复按 C4 幂等，不计错
    state = advanceBlindStream(state, 60);
    expect(state.lastOutcome).toBe('already-matched');
    expect(state.totalMistakes).toBe(0);

    // 按错一个音 D3(50)：游标不动，计错 1 次，且已命中的 C4 保留
    state = advanceBlindStream(state, 50);
    expect(state.lastOutcome).toBe('miss');
    expect(state.totalMistakes).toBe(1);
    expect(state.cursor).toBe(0);
    expect(state.currentMatchedMidis).toEqual([60]);

    // 补上左手 C3(48)：完成第 1 步，游标推进到 1
    state = advanceBlindStream(state, 48);
    expect(state.lastOutcome).toBe('hit');
    expect(state.cursor).toBe(1);
    expect(state.completed).toBe(false);

    // 完成第 2 步 E4(64)
    state = advanceBlindStream(state, 64);
    expect(state.completed).toBe(true);

    const summary = summarizeBlindStream(state, 1500);
    expect(summary.isCorrect).toBe(false);
    expect(summary.totalMistakes).toBe(1);
    expect(summary.cleanSteps).toBe(1);
    expect(summary.firstTryAccuracyPct).toBe(50);
    expect(summary.notesPerMinute).toBe(120);
  });

  it('flow 模式（L3 连续弹完）：按错照样推进并支持撤销，最终统一判分', () => {
    let state = createBlindStreamState(dyadSteps, 'flow');

    // 第 1 步先按了错误的 E3(52) 和正确的 C4(60)
    state = advanceBlindStream(state, 52);
    expect(state.lastOutcome).toBe('partial');
    state = advanceBlindStream(state, 60);
    expect(state.lastOutcome).toBe('recorded');
    expect(state.cursor).toBe(1);

    // 撤销第 1 步，重弹正确的 C4(60) + C3(48)
    state = undoBlindStream(state);
    expect(state.cursor).toBe(0);
    state = advanceBlindStream(state, 60);
    state = advanceBlindStream(state, 48);
    expect(state.cursor).toBe(1);

    // 第 2 步弹错成 F4(65)
    state = advanceBlindStream(state, 65);
    expect(state.completed).toBe(true);

    const summary = summarizeBlindStream(state, 1000);
    expect(summary.isCorrect).toBe(false);
    expect(summary.cleanSteps).toBe(1);
    expect(summary.totalMistakes).toBe(1);
    expect(summary.stepResults[0]?.clean).toBe(true);
    expect(summary.stepResults[1]?.clean).toBe(false);
  });

  it('jumpBlindStreamToStep 支持向前跳句及回退重弹当前句且保留前面乐句统计', () => {
    const steps = [
      { notes: [{ midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const }] },
      { notes: [{ midi: 62, hand: 'R' as const, finger: 2 as const, gesture: 'home' as const }] },
      { notes: [{ midi: 64, hand: 'R' as const, finger: 3 as const, gesture: 'home' as const }] },
    ];
    let state = createBlindStreamState(steps, 'gate');
    state = advanceBlindStream(state, 60); // step 0 clean
    state = advanceBlindStream(state, 65); // step 1 mistake
    expect(state.totalMistakes).toBe(1);

    // 跳回 step 1 重弹：清空 step 1 失误，保留 step 0 已弹记录
    state = jumpBlindStreamToStep(state, 1);
    expect(state.cursor).toBe(1);
    expect(state.totalMistakes).toBe(0);
    expect(state.playedByStep[0]).toEqual([60]);
    expect(state.mistakesByStep[1]).toEqual([]);

    // 向前跳到 step 2
    state = jumpBlindStreamToStep(state, 2);
    expect(state.cursor).toBe(2);
    expect(state.playedByStep[0]).toEqual([60]);
    state = advanceBlindStream(state, 64);
    expect(state.completed).toBe(true);
  });
});

describe('真实曲谱库（《青花瓷》全部 10 套编配：分句与全曲连弹）', () => {
  it('每套编配的每一句都落在 C2–C6 范围内、指法合法且 C 调零黑键 / A 调含黑键', () => {
    for (const [pieceId, piece] of Object.entries(BLIND_PIECES)) {
      let pieceHasBlack = false;
      for (let i = 0; i < piece.phraseIds.length; i += 1) {
        const plan = planSongPhrase(pieceId, i);
        expect(plan.steps.length, `${pieceId}#${i}`).toBeGreaterThan(0);
        expect(plan.totalPhrases).toBe(piece.phraseIds.length);
        expect(SONG_PHRASES[plan.phraseId]).toBeDefined();

        for (const step of plan.steps) {
          expect(step.durBeats ?? 0).toBeGreaterThan(0);
          for (const note of step.notes) {
            expect(note.midi).toBeGreaterThanOrEqual(36);
            expect(note.midi).toBeLessThanOrEqual(84);
            expect([1, 2, 3, 4, 5]).toContain(note.finger);
            if (isBlackMidi(note.midi)) {
              pieceHasBlack = true;
            }
          }
          if (step.notes.length === 2) {
            expect(step.notes[0]?.hand).toBe('L');
            expect(step.notes[1]?.hand).toBe('R');
            expect((step.notes[0]?.midi ?? 0) < (step.notes[1]?.midi ?? 0)).toBe(true);
          }
        }
      }

      if (piece.keyRoot % 12 === 0) {
        expect(pieceHasBlack, `${pieceId} 为 C 调应全白键`).toBe(false);
      } else if (piece.keyRoot % 12 === 9) {
        expect(pieceHasBlack, `${pieceId} 为 A 调应包含黑键`).toBe(true);
      }
    }
  });

  it('planFullSong 无缝串联整首《青花瓷》所有乐句，分句切分连续覆盖总步数', () => {
    const fullIds = ['qhc-full-rh-c', 'qhc-full-both-c', 'qhc-full-both-a'] as const;
    for (const pieceId of fullIds) {
      const piece = BLIND_PIECES[pieceId]!;
      const full = planFullSong(pieceId);
      expect(full.totalPhrases).toBe(58);
      expect(full.segments).toHaveLength(58);
      expect(full.steps.length).toBeGreaterThan(300);

      let cursor = 0;
      full.segments.forEach((seg, idx) => {
        expect(seg.phraseIndex).toBe(idx);
        expect(seg.phraseId).toBe(piece.phraseIds[idx]);
        expect(seg.startStep).toBe(cursor);
        expect(seg.endStep).toBeGreaterThan(seg.startStep);
        cursor = seg.endStep;
      });
      expect(cursor).toBe(full.steps.length);

      let hasBlack = false;
      for (const step of full.steps) {
        for (const note of step.notes) {
          expect(note.midi).toBeGreaterThanOrEqual(36);
          expect(note.midi).toBeLessThanOrEqual(84);
          expect([1, 2, 3, 4, 5]).toContain(note.finger);
          if (isBlackMidi(note.midi)) hasBlack = true;
        }
        if (step.notes.length === 2) {
          expect(step.notes[0]?.hand).toBe('L');
          expect(step.notes[1]?.hand).toBe('R');
          expect((step.notes[0]?.midi ?? 0) < (step.notes[1]?.midi ?? 0)).toBe(true);
        }
      }
      expect(hasBlack).toBe(piece.keyRoot % 12 !== 0);
    }

    expect(Object.keys(BLIND_PIECES)).toHaveLength(30);
  });

  it('跨句全局指法保持同音同指、人工指法优先、12 调移调全合法且支持 A-B 区间切片', () => {
    // 1. 人工指法优先：qhc-chorus-arp-c 第 1 句首音左手明确指定 5 指
    const arpPlan = planSongPhrase('qhc-chorus-arp-c', 0);
    expect(arpPlan.steps[0]?.notes[0]?.finger).toBe(5);

    // 2. 跨句同音保持同指
    const cont = assignSingleHandFingering('R', [60, 62, 64, 64, 62, 60], 60, false, {
      phraseBreakIndices: new Set([3]),
    });
    expect(cont[2]?.finger).toBe(cont[3]?.finger);

    // 3. 12 调移调 (-5..+6) 对全部 11 套曲谱都维持 C2..C6 范围与 lh < rh 声部秩序
    for (const pieceId of Object.keys(BLIND_PIECES)) {
      for (let semi = -5; semi <= 6; semi += 1) {
        const plan = planFullSong(pieceId, { transposeSemitones: semi });
        for (const step of plan.steps) {
          for (const note of step.notes) {
            expect(note.midi, `${pieceId} semi=${semi}`).toBeGreaterThanOrEqual(36);
            expect(note.midi, `${pieceId} semi=${semi}`).toBeLessThanOrEqual(84);
            expect([1, 2, 3, 4, 5]).toContain(note.finger);
          }
          if (step.notes.length === 2) {
            expect((step.notes[0]?.midi ?? 0) < (step.notes[1]?.midi ?? 0)).toBe(true);
          }
        }
      }
    }

    // 4. A-B 区间切片（第 2..4 句）
    const slice = planFullSong('qhc-full-both-c', { startPhrase: 1, endPhrase: 3 });
    expect(slice.segments).toHaveLength(3);
    expect(slice.segments.map((s) => s.phraseIndex)).toEqual([1, 2, 3]);
  });

  it('自适应节奏稳度与长音早松（clipped）检测能区分稳定节拍与抢拍/拖拍/早松', () => {
    const steps = [
      { notes: [{ midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const }], durBeats: 1 },
      { notes: [{ midi: 62, hand: 'R' as const, finger: 2 as const, gesture: 'home' as const }], durBeats: 1 },
      { notes: [{ midi: 64, hand: 'R' as const, finger: 3 as const, gesture: 'home' as const }], durBeats: 2 },
      { notes: [{ midi: 67, hand: 'R' as const, finger: 5 as const, gesture: 'home' as const }], durBeats: 1 },
    ];

    // 稳定节拍：每 1 八分拍 = 400ms，二分拍按住 700ms
    let steady = createBlindStreamState(steps, 'gate');
    steady = advanceBlindStream(steady, 60, 1000);
    steady = releaseBlindStreamNote(steady, 60, 1300);
    steady = advanceBlindStream(steady, 62, 1400);
    steady = releaseBlindStreamNote(steady, 62, 1700);
    steady = advanceBlindStream(steady, 64, 1800);
    steady = releaseBlindStreamNote(steady, 64, 2500);
    steady = advanceBlindStream(steady, 67, 2600);
    steady = releaseBlindStreamNote(steady, 67, 2950);
    const steadySum = summarizeBlindStream(steady, 1950);
    expect(steadySum.rhythmScorePct).toBe(100);
    expect(steadySum.stepResults.map((r) => r.timingTag)).toEqual([
      'steady',
      'steady',
      'steady',
      null,
    ]);

    // 失衡节拍 + 长音早松（durBeats=2 只按了 50ms 且未踩延音）
    let messy = createBlindStreamState(steps, 'gate');
    messy = advanceBlindStream(messy, 60, 1000);
    messy = advanceBlindStream(messy, 62, 1400); // 400ms/beat
    messy = advanceBlindStream(messy, 64, 1520); // 仅 120ms -> rushed
    messy = releaseBlindStreamNote(messy, 64, 1570, false); // 第 3 步 durBeats=2 但很快进第 4 步若间隔够长则判 clipped
    messy = advanceBlindStream(messy, 67, 2320); // 800ms -> 间隔恰好，但第 3 步只按 50ms -> clipped
    const messySum = summarizeBlindStream(messy, 1320);
    expect(messySum.rhythmScorePct ?? 100).toBeLessThan(90);
    expect(messySum.stepResults[1]?.timingTag).toBe('rushed');
    expect(messySum.stepResults[2]?.timingTag).toBe('clipped');
  });

  it('parseMidiBytesToPiece 能解析标准 SMF 二进制流并规划可盲弹指法', () => {
    // 构造一个 1 轨 4 个音（左手 C3 + 右手 C4-E4-G4-C5）的最小有效 SMF Format 0 字节流
    const midiBytes = new Uint8Array([
      // MThd, len=6, fmt=0, tracks=1, tpq=480(0x01e0)
      0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, 0x01, 0xe0,
      // MTrk, len=39
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x27,
      // t=0 NoteOn C3(48) + C4(60)
      0x00, 0x90, 0x30, 0x60,
      0x00, 0x90, 0x3c, 0x60,
      // t=240 (0x81 0x70) NoteOff C3 + C4, NoteOn E4(64)
      0x81, 0x70, 0x80, 0x30, 0x00,
      0x00, 0x80, 0x3c, 0x00,
      0x00, 0x90, 0x40, 0x60,
      // t=240 NoteOff E4, NoteOn G4(67)
      0x81, 0x70, 0x80, 0x40, 0x00,
      0x00, 0x90, 0x43, 0x60,
      // t=480 (0x83 0x60) NoteOff G4 + EndOfTrack
      0x83, 0x60, 0x80, 0x43, 0x00,
      0x00, 0xff, 0x2f, 0x00,
    ]);
    const piece = parseMidiBytesToPiece(midiBytes, 'test-smf');
    expect(piece.hands).toBe('both');
    expect(piece.phrases.length).toBeGreaterThanOrEqual(1);
    const full = planParsedPieceFull(piece);
    expect(full.steps).toHaveLength(3);
    expect(full.steps[0]?.notes).toHaveLength(2);
    expect(full.steps[0]?.notes[0]?.hand).toBe('L');
    expect(full.steps[0]?.notes[1]?.hand).toBe('R');

    expect(() => parseMidiBytesToPiece(new Uint8Array([1, 2, 3]))).toThrow(/MIDI/);
  });

  it('全部 30 套曲谱在分手伴奏（rh/lh）与黑键地形路标下都满足不变量', () => {
    for (const [pieceId, piece] of Object.entries(BLIND_PIECES)) {
      if (piece.hands === 'both') {
        for (const focus of ['rh', 'lh'] as const) {
          const plan = planFullSong(pieceId, { handFocus: focus });
          expect(plan.steps.length, `${pieceId} focus=${focus}`).toBeGreaterThan(0);
          expect(plan.segments.length, `${pieceId} segs`).toBeGreaterThan(0);
          const hasAccompany =
            (plan.leadInAccompany?.length ?? 0) > 0 ||
            plan.steps.some((s) => (s.accompany?.length ?? 0) > 0);
          expect(hasAccompany, `${pieceId} focus=${focus} should produce accompaniment`).toBe(true);
          for (const step of plan.steps) {
            for (const note of step.notes) {
              expect(note.hand).toBe(focus === 'rh' ? 'R' : 'L');
              expect([1, 2, 3, 4, 5]).toContain(note.finger);
            }
          }
        }
      }
      const p0 = planSongPhrase(pieceId, 0);
      for (const anchor of p0.anchors) {
        const topo = describeAnchorTopography(anchor);
        expect([2, 3]).toContain(topo.blackGroup);
        expect(topo.groupOffset).toBeGreaterThanOrEqual(0);
        expect(topo.groupOffset).toBeLessThan(topo.blackGroup === 2 ? 3 : 4);
      }
    }
  });

  it('lastMissHint 给出方向性盲摸位移，且 velocity 记录能区分旋律突出与伴奏偏重', () => {
    const steps = [
      {
        notes: [
          { midi: 48, hand: 'L' as const, finger: 5 as const, gesture: 'home' as const },
          { midi: 66, hand: 'R' as const, finger: 3 as const, gesture: 'black' as const },
        ],
      },
      {
        notes: [
          { midi: 48, hand: 'L' as const, finger: 5 as const, gesture: 'home' as const },
          { midi: 64, hand: 'R' as const, finger: 2 as const, gesture: 'home' as const },
        ],
      },
      {
        notes: [
          { midi: 48, hand: 'L' as const, finger: 5 as const, gesture: 'home' as const },
          { midi: 62, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const },
        ],
      },
    ];

    // 误触 F4(65)（应该探黑键 F#4(66)），给出 targetIsBlack=true, playedIsBlack=false
    let s = createBlindStreamState(steps, 'gate');
    s = advanceBlindStream(s, 65, 1000, 90);
    expect(s.lastOutcome).toBe('miss');
    expect(s.lastMissHint?.targetIsBlack).toBe(true);
    expect(s.lastMissHint?.playedIsBlack).toBe(false);
    expect(s.lastMissHint?.semitoneDelta).toBe(-1);

    // 右手强奏(96) + 左手轻伴奏(55) -> melody-clear
    s = advanceBlindStream(s, 48, 1100, 55);
    s = advanceBlindStream(s, 66, 1110, 96);
    expect(s.lastMissHint).toBeNull();
    s = advanceBlindStream(s, 48, 1500, 52);
    s = advanceBlindStream(s, 64, 1510, 94);
    s = advanceBlindStream(s, 48, 1900, 54);
    s = advanceBlindStream(s, 62, 1910, 98);
    const clearSum = summarizeBlindStream(s, 900);
    expect(clearSum.voicingBalance).toBe('melody-clear');
    expect((clearSum.meanVelocity ?? 0) > 65).toBe(true);

    // 左手重(108) + 右手轻(62) -> bass-heavy
    let heavy = createBlindStreamState(steps, 'gate');
    for (const [idx, step] of steps.entries()) {
      const t = 1000 + idx * 400;
      heavy = advanceBlindStream(heavy, step.notes[0]!.midi, t, 108);
      heavy = advanceBlindStream(heavy, step.notes[1]!.midi, t + 10, 62);
    }
    const heavySum = summarizeBlindStream(heavy, 900);
    expect(heavySum.voicingBalance).toBe('bass-heavy');
  });

  it('inspectMidiBytes 能嗅探多轨 MIDI 并按选中音轨+柱式和弦解析', () => {
    // 构造 Format 1 2 轨 MIDI：轨 0 右手双音 (C5+E5=72,76)，轨 1 左手 (C3=48)
    const trk0 = [
      0x00, 0xff, 0x03, 0x02, 0x52, 0x48, // Meta TrackName "RH"
      0x00, 0x90, 72, 90,
      0x00, 0x90, 76, 90,
      0x83, 0x60, 0x80, 72, 0x00,
      0x00, 0x80, 76, 0x00,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const trk1 = [
      0x00, 0xff, 0x03, 0x02, 0x4c, 0x48, // Meta TrackName "LH"
      0x00, 0x91, 48, 70,
      0x83, 0x60, 0x81, 48, 0x00,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const midi2 = new Uint8Array([
      0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x02, 0x01, 0xe0,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, trk0.length, ...trk0,
      0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, trk1.length, ...trk1,
    ]);
    const info = inspectMidiBytes(midi2);
    expect(info.tracks).toHaveLength(2);
    expect(info.tracks[0]?.name).toBe('RH');
    expect(info.tracks[0]?.suggestedRole).toBe('rh');
    expect(info.tracks[1]?.name).toBe('LH');
    expect(info.tracks[1]?.suggestedRole).toBe('lh');

    const richPiece = parseMidiBytesToPiece(midi2, {
      id: 'rich-2tr',
      rhTracks: [0],
      lhTracks: [1],
      richChords: true,
    });
    const plan = planParsedPieceFull(richPiece);
    expect(plan.steps[0]?.notes.length).toBe(3);
  });

  it('未知曲目 id 会显式抛错', () => {
    expect(() => planSongPhrase('unknown-piece', 0)).toThrow(/unknown-piece/);
    expect(() => planFullSong('unknown-piece')).toThrow(/unknown-piece/);
  });
});

describe('人体工学指法引擎 v2（10 对解剖跨度、短指避黑、二阶防折返与轮指）', () => {
  it('右手 C 大调完整八度音阶自动给出经典穿指指法（1-2-3-1-2-3-4-5 或等效无 3-4 硬拉）', () => {
    const scale = [60, 62, 64, 65, 67, 69, 71, 72];
    const res = assignSingleHandFingering('R', scale, 60, false);
    const fingers = res.map((r) => r.finger);
    expect(fingers).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
  });

  it('连续黑键（F#4-G#4-A#4）优先交给长指 2-3-4，不强迫短指 1 或 5 落黑键', () => {
    const blacks = [66, 68, 70];
    const res = assignSingleHandFingering('R', blacks, 64, false);
    const fingers = res.map((r) => r.finger);
    expect(fingers).toEqual([2, 3, 4]);
    expect(fingers).not.toContain(1);
    expect(fingers).not.toContain(5);
  });

  it('严禁 3-4 指强行硬拉纯四度（5 半音）以上跨度', () => {
    // 60(C)-64(E)-67(G)-72(C5)：绝不该用 3->4 硬拉 G->C5
    const leap = [60, 64, 67, 72];
    const res = assignSingleHandFingering('R', leap, 60, false);
    for (let i = 1; i < res.length; i += 1) {
      const prev = res[i - 1]!;
      const curr = res[i]!;
      const pair = [Math.min(prev.finger, curr.finger), Math.max(prev.finger, curr.finger)].join('-');
      if (pair === '3-4') {
        expect(Math.abs(curr.midi - prev.midi)).toBeLessThanOrEqual(4);
      }
    }
  });

  it('两音来回反复（E4-F4-E4-F4-E4）保持稳把位，不飘指、不滥用 4-5 弱指交替', () => {
    const osc = [64, 65, 64, 65, 64];
    const res = assignSingleHandFingering('R', osc, 60, false);
    // 2 步前相同音保持同一手指
    expect(res[0]!.finger).toBe(res[2]!.finger);
    expect(res[2]!.finger).toBe(res[4]!.finger);
    expect(res[1]!.finger).toBe(res[3]!.finger);
    // 绝不落在 4-5 弱指交替上
    const used = new Set(res.map((r) => r.finger));
    expect(used.has(4) && used.has(5)).toBe(false);
  });

  it('快节奏同音反复（<= 0.75 拍）鼓励轮指换指，慢音同音反复保持同指', () => {
    const repeated = [67, 67, 67, 67];
    const fast = assignSingleHandFingering('R', repeated, 60, false, {
      durBeats: [0.5, 0.5, 0.5, 0.5],
    });
    const slow = assignSingleHandFingering('R', repeated, 60, false, {
      durBeats: [2, 2, 2, 2],
    });
    expect(new Set(fast.map((r) => r.finger)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(slow.map((r) => r.finger)).size).toBe(1);
  });

  it('全部 30 套内置曲谱在 v2 引擎下零刚穿指即折返，且所有指法合法', () => {
    for (const pieceId of Object.keys(BLIND_PIECES)) {
      const full = planFullSong(pieceId);
      const segStarts = new Set(full.segments.map((s) => s.startStep));
      let prevR: { midi: number; finger: number; gesture: string } | null = null;
      let prev2RMidi: number | null = null;
      for (let sIdx = 0; sIdx < full.steps.length; sIdx += 1) {
        if (segStarts.has(sIdx)) {
          prevR = null;
          prev2RMidi = null;
        }
        const step = full.steps[sIdx]!;
        const rh = step.notes.find((n) => n.hand === 'R');
        if (rh !== undefined) {
          expect([1, 2, 3, 4, 5]).toContain(rh.finger);
          if (prevR !== null && prev2RMidi !== null && prevR.gesture === 'cross') {
            const d1 = Math.sign(prevR.midi - prev2RMidi);
            const d2 = Math.sign(rh.midi - prevR.midi);
            expect(
              d1 !== 0 && d2 === -d1,
              `${pieceId}#${sIdx}: ${prev2RMidi}->${prevR.midi}(${prevR.finger},cross)->${rh.midi}(${rh.finger})`,
            ).toBe(false);
          }
          prev2RMidi = prevR?.midi ?? null;
          prevR = { midi: rh.midi, finger: rh.finger, gesture: rh.gesture };
        }
      }
    }
  });

  it('全部 30 套内置曲谱的乐句总拍数均严格对齐整数拍网格，杜绝全曲连播小节间异常停顿', () => {
    for (const [pieceId, piece] of Object.entries(BLIND_PIECES)) {
      const isTripleEighth = piece.songId === 'fur_elise';
      for (let idx = 0; idx < piece.phraseIds.length; idx += 1) {
        const phraseId = piece.phraseIds[idx]!;
        const phrase = SONG_PHRASES[phraseId]!;
        const sum = phrase.steps.reduce((acc, s) => acc + s.durBeats, 0);
        // 4/4 或 3/4 曲目每句必须对齐整四分拍（2 的倍数）；3/8 拍（致爱丽丝）除第 1 句带 2 个弱起十六分外皆对齐 3 的倍数
        if (isTripleEighth) {
          const expectedRem = idx === 0 ? 2 : 0;
          expect(sum % 3, `${pieceId}/${phraseId} sum=${sum}`).toBe(expectedRem);
        } else {
          expect(sum % 2, `${pieceId}/${phraseId} sum=${sum}`).toBe(0);
        }
      }
    }
  });
});

describe('盲弹流式状态机时值与按键生命周期硬化', () => {
  it('activePresses 在同音重触发、撤销（含半步和弦撤销）、跳句与无时间戳松键时绝不泄漏残留', () => {
    const steps = [
      {
        notes: [
          { midi: 48, hand: 'L' as const, finger: 5 as const, gesture: 'home' as const },
          { midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const },
        ],
        durBeats: 1,
      },
      {
        notes: [{ midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const }],
        durBeats: 2,
      },
    ];

    // 1) 同音重触发（midi 60 未松键直接按第 2 步）：先结算旧按压时长并保持 activePresses 唯一
    let s = createBlindStreamState(steps, 'gate');
    s = advanceBlindStream(s, 48, 1000, 80);
    s = advanceBlindStream(s, 60, 1010, 90);
    s = advanceBlindStream(s, 60, 1410, 95); // re-trigger without release
    expect(s.activePresses.filter((p) => p.midi === 60)).toHaveLength(1);
    expect(s.activePresses.find((p) => p.midi === 60)?.stepIndex).toBe(1);
    expect(s.heldMsByStep[0]).toBe(400);

    // 2) 无时间戳 release 仍清理 activePresses
    s = releaseBlindStreamNote(s, 48);
    expect(s.activePresses.find((p) => p.midi === 48)).toBeUndefined();

    // 3) flow 模式半步撤销清理 activePresses、velocitiesByStep 与 onsetMsByStep
    let flow = createBlindStreamState(steps, 'flow');
    flow = advanceBlindStream(flow, 48, 1000, 75);
    expect(flow.activePresses).toHaveLength(1);
    flow = undoBlindStream(flow);
    expect(flow.currentPickedMidis).toEqual([]);
    expect(flow.activePresses).toEqual([]);
    expect(flow.velocitiesByStep[0]).toEqual([]);
    expect(flow.onsetMsByStep[0]).toBeNull();

    // 4) flow 模式整步撤销清理上一步 activePresses 与 velocitiesByStep
    flow = advanceBlindStream(flow, 48, 1100, 72);
    flow = advanceBlindStream(flow, 60, 1120, 94);
    expect(flow.cursor).toBe(1);
    flow = undoBlindStream(flow);
    expect(flow.cursor).toBe(0);
    expect(flow.activePresses).toEqual([]);
    expect(flow.velocitiesByStep[0]).toEqual([]);
    expect(flow.playedByStep[0]).toEqual([]);

    // 5) jumpBlindStreamToStep(0) 完整清空 activePresses 与 velocitiesByStep
    flow = advanceBlindStream(flow, 48, 1200, 70);
    flow = advanceBlindStream(flow, 60, 1220, 98);
    flow = jumpBlindStreamToStep(flow, 0);
    expect(flow.activePresses).toEqual([]);
    expect(flow.velocitiesByStep[0]).toEqual([]);
    expect(flow.onsetMsByStep[0]).toBeNull();
  });

  it('evaluateTimingTags 支持 0.6x/1.15x 速度与 expectedHoldMsByStep，不误判跳音/休止步为 clipped', () => {
    const steps = [
      { notes: [{ midi: 60, hand: 'R' as const, finger: 1 as const, gesture: 'home' as const }], durBeats: 1 },
      { notes: [{ midi: 62, hand: 'R' as const, finger: 2 as const, gesture: 'home' as const }], durBeats: 2.5 }, // 物理按键仅 250ms 后休止
      { notes: [{ midi: 64, hand: 'R' as const, finger: 3 as const, gesture: 'home' as const }], durBeats: 1 },
    ];

    // 1.15x 偏快八分拍 = 160ms，仍稳评 steady
    let fast = createBlindStreamState(steps, 'gate');
    fast = advanceBlindStream(fast, 60, 0);
    fast = releaseBlindStreamNote(fast, 60, 140);
    fast = advanceBlindStream(fast, 62, 160);
    fast = releaseBlindStreamNote(fast, 62, 340); // 只按 180ms（真实跳音）
    fast = advanceBlindStream(fast, 64, 560);
    const fastSum = summarizeBlindStream(fast, 560, {
      expectedEighthBeatMs: 160,
      expectedHoldMsByStep: [140, 200, 140],
    });
    expect(fastSum.rhythmScorePct).toBe(100);
    expect(fastSum.stepResults.map((r) => r.timingTag)).toEqual(['steady', 'steady', null]);

    // 0.6x 慢速抒情八分拍 = 950ms，2.5 拍间隔 = 2375ms，按住 2100ms 稳评 steady
    let slow = createBlindStreamState(steps, 'gate');
    slow = advanceBlindStream(slow, 60, 0);
    slow = releaseBlindStreamNote(slow, 60, 880);
    slow = advanceBlindStream(slow, 62, 950);
    slow = releaseBlindStreamNote(slow, 62, 3050);
    slow = advanceBlindStream(slow, 64, 3325);
    const slowSum = summarizeBlindStream(slow, 3325, {
      expectedEighthBeatMs: 950,
    });
    expect(slowSum.rhythmScorePct).toBe(100);
    expect(slowSum.stepResults.map((r) => r.timingTag)).toEqual(['steady', 'steady', null]);
  });

  it('中段起弹（jumpBlindStreamToStep）只评已弹区间：从第 6 步全对弹完 100% 满分，有错时不被跳过步虚高拉分', () => {
    const steps = Array.from({ length: 10 }, (_, i) => ({
      notes: [{ midi: 60 + (i % 5), hand: 'R' as const, finger: ((i % 5) + 1) as 1 | 2 | 3 | 4 | 5, gesture: 'home' as const }],
      durBeats: 1,
    }));

    // 1) 开弹前连续两次跳步（0 -> 3 -> 6），startedAtStep 同步更新为 6
    let s = createBlindStreamState(steps, 'gate');
    expect(s.startedAtStep).toBe(0);
    expect(s.consecutiveMissesOnStep).toBe(0);
    s = jumpBlindStreamToStep(s, 3);
    expect(s.startedAtStep).toBe(3);
    s = jumpBlindStreamToStep(s, 6);
    expect(s.startedAtStep).toBe(6);

    // 从第 6 步一路 100% 干净弹到结尾
    for (let i = 6; i < steps.length; i += 1) {
      s = advanceBlindStream(s, steps[i]!.notes[0]!.midi, 1000 + (i - 6) * 400);
    }
    expect(s.completed).toBe(true);

    const perfect = summarizeBlindStream(s, 1600);
    expect(perfect.isCorrect).toBe(true);
    expect(perfect.firstTryAccuracyPct).toBe(100);
    expect(perfect.totalMistakes).toBe(0);
    expect(perfect.totalSteps).toBe(4);
    expect(perfect.cleanSteps).toBe(4);
    expect(perfect.totalNotes).toBe(4);
    for (let i = 0; i < 6; i += 1) {
      expect(perfect.stepResults[i]!.skipped).toBe(true);
      expect(perfect.stepResults[i]!.clean).toBe(true);
    }
    for (let i = 6; i < 10; i += 1) {
      expect(perfect.stepResults[i]!.skipped).toBeUndefined();
      expect(perfect.stepResults[i]!.clean).toBe(true);
    }

    // 2) 中段起弹若在 4 步中错了 1 步，准确率应为 75%（3/4），绝不被前 6 个跳过步稀释成 90%
    let imperfect = jumpBlindStreamToStep(createBlindStreamState(steps, 'gate'), 6);
    imperfect = advanceBlindStream(imperfect, steps[6]!.notes[0]!.midi);
    imperfect = advanceBlindStream(imperfect, 99); // miss on step 7
    expect(imperfect.consecutiveMissesOnStep).toBe(1);
    imperfect = advanceBlindStream(imperfect, 98); // second consecutive miss on step 7
    expect(imperfect.consecutiveMissesOnStep).toBe(2);
    imperfect = advanceBlindStream(imperfect, steps[7]!.notes[0]!.midi); // hit -> resets consecutiveMissesOnStep
    expect(imperfect.consecutiveMissesOnStep).toBe(0);
    imperfect = advanceBlindStream(imperfect, steps[8]!.notes[0]!.midi);
    imperfect = advanceBlindStream(imperfect, steps[9]!.notes[0]!.midi);

    const impSum = summarizeBlindStream(imperfect);
    expect(impSum.isCorrect).toBe(false);
    expect(impSum.totalSteps).toBe(4);
    expect(impSum.cleanSteps).toBe(3);
    expect(impSum.totalMistakes).toBe(2);
    expect(impSum.firstTryAccuracyPct).toBe(75);

    // 3) flow 模式中段起弹全对同样 100% 满分，且向回跳低于 startedAtStep 会拉低 startedAtStep
    let flow = jumpBlindStreamToStep(createBlindStreamState(steps, 'flow'), 6);
    expect(flow.startedAtStep).toBe(6);
    for (let i = 6; i < steps.length; i += 1) {
      flow = advanceBlindStream(flow, steps[i]!.notes[0]!.midi);
    }
    const flowSum = summarizeBlindStream(flow);
    expect(flowSum.isCorrect).toBe(true);
    expect(flowSum.firstTryAccuracyPct).toBe(100);
    expect(flowSum.totalMistakes).toBe(0);

    const jumpedBack = jumpBlindStreamToStep(imperfect, 4);
    expect(jumpedBack.startedAtStep).toBe(4);
    expect(jumpedBack.consecutiveMissesOnStep).toBe(0);
  });

  it('buildCadenceAnchorMidis 在全部 12 调大小调与极端八度输入下均返回 48..72 中音区 [I, V, I] / [i, V, i]', () => {
    for (const root of [36, 48, 52, 53, 60, 64, 65, 66, 67, 69, 71, 84]) {
      for (const isMinor of [false, true]) {
        const chords = buildCadenceAnchorMidis(root, isMinor);
        expect(chords).toHaveLength(3);
        const [c1, c2, c3] = chords;
        expect(c1).toEqual(c3);
        expect(c1).toHaveLength(3);
        expect(c2).toHaveLength(3);

        const normRoot = c1![0]!;
        expect(((normRoot - root) % 12 + 12) % 12).toBe(0);
        expect(c1).toEqual([normRoot, normRoot + (isMinor ? 3 : 4), normRoot + 7]);
        expect(c2).toEqual([normRoot - 5, normRoot - 1, normRoot + 2]);

        for (const ch of chords) {
          for (const midi of ch) {
            expect(midi).toBeGreaterThanOrEqual(48);
            expect(midi).toBeLessThanOrEqual(72);
          }
        }
      }
    }
  });
});
