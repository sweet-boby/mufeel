import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildRepertoirePracticeSession,
  decodeRawMidiPerformance,
  describeBlindStepCoaching,
  isBlackMidi,
  type BlindStep,
  type Finger,
  type FingerGesture,
  type Hand,
  type OpenRepertoireAnnotation,
} from '../src/index';

const POP909_DIR = fileURLToPath(
  new URL('../../../apps/web/public/repertoire/pop909', import.meta.url),
);

function note(
  hand: Hand,
  midi: number,
  finger: Finger,
  gesture?: FingerGesture,
) {
  return {
    hand,
    midi,
    finger,
    gesture: gesture ?? (isBlackMidi(midi) ? 'black' : 'home'),
  };
}

describe('step-coach: 实时功能级数与左右手触键动作教练服务', () => {
  it('精准解析 #714《红豆》C 大调 C -> G -> Am -> G 级数进行与 #236《发如雪》B 大调复杂转位/七和弦', () => {
    // 1) #714 红豆 C 大调副歌进行：C -> G -> Am -> G => 1级 I -> 5级 V -> 6级 vi -> 5级 V
    const hongdouSteps: readonly BlindStep[] = [
      { notes: [note('L', 48, 5), note('L', 55, 1), note('R', 64, 3)] },
      { notes: [note('L', 43, 5), note('L', 50, 1), note('R', 62, 2)] },
      { notes: [note('L', 45, 5), note('L', 52, 1), note('R', 60, 1)] },
      { notes: [note('L', 43, 5), note('L', 50, 1), note('R', 59, 2)] },
    ];
    const hongdouChords = ['C:maj', 'G:maj', 'A:min', 'G:maj'];

    const c0 = describeBlindStepCoaching({
      steps: hongdouSteps,
      stepIndex: 0,
      effectiveKeyRoot: 60,
      stepChords: hongdouChords,
    });
    expect(c0.chord).toMatchObject({
      degree: 1,
      accidental: '',
      numeral: 'I',
      quality: 'maj',
      isInversion: false,
      functionTag: 'tonic',
    });
    expect(c0.phraseProgression.map((p) => `${p.degree}:${p.numeral}`)).toEqual([
      '1:I',
      '5:V',
      '6:vi',
      '5:V',
    ]);
    expect(c0.activeProgressionIndex).toBe(0);

    const c2 = describeBlindStepCoaching({
      steps: hongdouSteps,
      stepIndex: 2,
      effectiveKeyRoot: 60,
      stepChords: hongdouChords,
    });
    expect(c2.chord).toMatchObject({
      degree: 6,
      accidental: '',
      numeral: 'vi',
      quality: 'min',
      functionTag: 'submediant',
    });
    expect(c2.activeProgressionIndex).toBe(2);

    // 2) #236 发如雪 B 大调（keyRoot = 71）：F#:maj/3 -> Ab:min7 -> B:maj7/7 -> F#:sus4(b7)
    const faruxueSteps: readonly BlindStep[] = [
      { notes: [note('L', 46, 5), note('R', 73, 3)] },
      { notes: [note('L', 44, 5), note('R', 75, 4)] },
      { notes: [note('L', 46, 5), note('R', 71, 2)] },
      { notes: [note('L', 42, 5), note('R', 70, 2)] },
    ];
    const faruxueChords = ['F#/3', 'Abmin7', 'Bmaj7/7', 'F#:sus4(b7)'];

    const f0 = describeBlindStepCoaching({
      steps: faruxueSteps,
      stepIndex: 0,
      effectiveKeyRoot: 71, // B4
      stepChords: faruxueChords,
    });
    expect(f0.chord).toMatchObject({
      degree: 5,
      accidental: '',
      numeral: 'V',
      quality: 'maj',
      isInversion: true,
      functionTag: 'dominant',
    });

    const f1 = describeBlindStepCoaching({
      steps: faruxueSteps,
      stepIndex: 1,
      effectiveKeyRoot: 71,
      stepChords: faruxueChords,
    });
    expect(f1.chord).toMatchObject({
      degree: 6,
      accidental: '',
      numeral: 'vi',
      quality: 'min7',
      isInversion: false,
      functionTag: 'submediant',
    });

    const f2 = describeBlindStepCoaching({
      steps: faruxueSteps,
      stepIndex: 2,
      effectiveKeyRoot: 71,
      stepChords: faruxueChords,
    });
    expect(f2.chord).toMatchObject({
      degree: 1,
      accidental: '',
      numeral: 'I',
      quality: 'maj7',
      isInversion: true,
      functionTag: 'tonic',
    });

    const f3 = describeBlindStepCoaching({
      steps: faruxueSteps,
      stepIndex: 3,
      effectiveKeyRoot: 71,
      stepChords: faruxueChords,
    });
    expect(f3.chord).toMatchObject({
      degree: 5,
      numeral: 'V',
      quality: 'sus4',
      functionTag: 'dominant',
    });

    // 3) 借用和弦 bVII 与导七/减和弦 vii°、属七 V7
    const borrowed = describeBlindStepCoaching({
      steps: [{ notes: [note('R', 70, 3)] }],
      stepIndex: 0,
      effectiveKeyRoot: 60,
      annotatedChord: 'Bb:maj',
    });
    expect(borrowed.chord).toMatchObject({
      degree: 7,
      accidental: 'b',
      numeral: '♭VII',
      quality: 'maj',
    });

    const dom7 = describeBlindStepCoaching({
      steps: [{ notes: [note('R', 67, 3)] }],
      stepIndex: 0,
      effectiveKeyRoot: 60,
      annotatedChord: 'G:7',
    });
    expect(dom7.chord.numeral).toBe('V7');
    expect(dom7.chord.quality).toBe('dom7');

    const leadingDim = describeBlindStepCoaching({
      steps: [{ notes: [note('R', 71, 4)] }],
      stepIndex: 0,
      effectiveKeyRoot: 60,
      annotatedChord: 'B:dim',
    });
    expect(leadingDim.chord.numeral).toBe('vii°');
    expect(leadingDim.chord.quality).toBe('dim');
  });

  it('在全部 12 个半音移调（-5..+6）下功能级数、罗马数字与转位标记保持 100% 不变量', () => {
    const rawKeyRoot = 71; // B major
    const rawStepChords = ['B:maj', 'F#:maj/3', 'Ab:min7', 'E:maj'];

    for (let semi = -5; semi <= 6; semi += 1) {
      const shiftedSteps: readonly BlindStep[] = [
        { notes: [note('L', 47 + semi, 5), note('R', 71 + semi, 3)] },
        { notes: [note('L', 46 + semi, 5), note('R', 70 + semi, 2)] },
        { notes: [note('L', 44 + semi, 5), note('R', 75 + semi, 4)] },
        { notes: [note('L', 40 + semi, 5), note('R', 68 + semi, 2)] },
      ];
      const byTranspose = rawStepChords.map((_, idx) =>
        describeBlindStepCoaching({
          steps: shiftedSteps,
          stepIndex: idx,
          effectiveKeyRoot: rawKeyRoot + semi,
          transposeSemitones: semi,
          stepChords: rawStepChords,
        }).chord,
      );
      const byRawKey = rawStepChords.map((_, idx) =>
        describeBlindStepCoaching({
          steps: shiftedSteps,
          stepIndex: idx,
          effectiveKeyRoot: rawKeyRoot + semi,
          rawKeyRoot,
          stepChords: rawStepChords,
        }).chord,
      );

      expect(byTranspose).toEqual(byRawKey);
      expect(byTranspose.map((c) => `${c.degree}:${c.numeral}:${c.isInversion}`)).toEqual([
        '1:I:false',
        '5:V:true',
        '6:vi:false',
        '4:IV:false',
      ]);
    }
  });

  it('准确识别左右手双音/和弦手型跨度（五度跨 5 键、六度跨 6 键、八度跨 8 键、三和弦、黑白键混按）', () => {
    const steps: readonly BlindStep[] = [
      // Step 0: 左手 C3+G3 (5+1 五度跨 5 键)，右手 A4+F5 (1+5 六度跨 6 键)
      {
        notes: [
          note('L', 48, 5),
          note('L', 55, 1),
          note('R', 69, 1),
          note('R', 77, 5),
        ],
      },
      // Step 1: 左手 F2+F3 (5+1 八度跨 8 键)，右手 D4+F#4+A4 (1+3+5 三和弦，3指按黑键 F#4)
      {
        notes: [
          note('L', 41, 5),
          note('L', 53, 1),
          note('R', 62, 1),
          note('R', 66, 3),
          note('R', 69, 5),
        ],
      },
      // Step 2: 左手保持余音不重按，右手四音七和弦 G4+B4+D5+F5
      {
        notes: [
          note('R', 67, 1),
          note('R', 71, 2),
          note('R', 74, 4),
          note('R', 77, 5),
        ],
      },
    ];

    const s0 = describeBlindStepCoaching({ steps, stepIndex: 0, effectiveKeyRoot: 60 });
    expect(s0.leftHand).toMatchObject({
      active: true,
      fingers: [5, 1],
      whiteFingers: [5, 1],
      blackFingers: [],
      shape: 'fifth',
      whiteKeySpan: 5,
      motion: 'opening',
    });
    expect(s0.rightHand).toMatchObject({
      active: true,
      fingers: [1, 5],
      shape: 'sixth',
      whiteKeySpan: 6,
      motion: 'opening',
    });

    const s1 = describeBlindStepCoaching({ steps, stepIndex: 1, effectiveKeyRoot: 62 });
    expect(s1.leftHand).toMatchObject({
      active: true,
      fingers: [5, 1],
      shape: 'octave',
      whiteKeySpan: 8,
      motion: 'chord-same-shape',
      direction: 'down',
    });
    expect(s1.rightHand).toMatchObject({
      active: true,
      fingers: [1, 3, 5],
      blackFingers: [3],
      whiteFingers: [1, 5],
      shape: 'triad',
      whiteKeySpan: 5,
      motion: 'chord-press',
    });

    const s2 = describeBlindStepCoaching({ steps, stepIndex: 2, effectiveKeyRoot: 60 });
    expect(s2.leftHand).toMatchObject({
      active: false,
      fingers: [],
      shape: 'none',
      whiteKeySpan: 0,
      motion: 'hold-or-rest',
    });
    expect(s2.rightHand.shape).toBe('four-plus-chord');
  });

  it('精确识别单音把位内级进、跳进、大拇指穿指、跨指、扩指、同音轮指与整手移把位', () => {
    const steps: readonly BlindStep[] = [
      { notes: [note('R', 60, 1)] }, // 0: C4 (1) -> opening
      { notes: [note('R', 62, 2)] }, // 1: D4 (2) -> step-in-hand (+1 白键)
      { notes: [note('R', 64, 3)] }, // 2: E4 (3) -> step-in-hand (+1 白键)
      { notes: [note('R', 65, 1, 'cross')] }, // 3: F4 (1) -> thumb-under (1指从3指下穿指)
      { notes: [note('R', 64, 3, 'cross')] }, // 4: E4 (3) -> finger-over (3指跨过1指下行)
      { notes: [note('R', 67, 5)] }, // 5: G4 (5) -> skip-in-hand (+2 白键)
      { notes: [note('R', 67, 5)] }, // 6: G4 (5) -> repeat-same-finger
      { notes: [note('R', 67, 1)] }, // 7: G4 (1) -> repeat-swap-finger (同键轮指换1指)
      { notes: [note('R', 76, 5, 'stretch')] }, // 8: E5 (5) -> stretch (9半音六度扩指)
      { notes: [note('R', 84, 5)] }, // 9: C6 (5) -> hand-shift (同指跳高八度移把位)
    ];

    const motions = steps.map(
      (_, idx) =>
        describeBlindStepCoaching({ steps, stepIndex: idx, effectiveKeyRoot: 60 }).rightHand,
    );

    expect(motions[0]!.motion).toBe('opening');
    expect(motions[1]).toMatchObject({ motion: 'step-in-hand', direction: 'up', whiteKeyDelta: 1 });
    expect(motions[2]).toMatchObject({ motion: 'step-in-hand', direction: 'up', whiteKeyDelta: 1 });
    expect(motions[3]).toMatchObject({ motion: 'thumb-under', direction: 'up', whiteKeyDelta: 1 });
    expect(motions[4]).toMatchObject({ motion: 'finger-over', direction: 'down', whiteKeyDelta: -1 });
    expect(motions[5]).toMatchObject({ motion: 'skip-in-hand', direction: 'up', whiteKeyDelta: 2 });
    expect(motions[6]).toMatchObject({ motion: 'repeat-same-finger', direction: 'same', whiteKeyDelta: 0 });
    expect(motions[7]).toMatchObject({ motion: 'repeat-swap-finger', direction: 'same', whiteKeyDelta: 0 });
    expect(motions[8]).toMatchObject({ motion: 'stretch', direction: 'up', whiteKeyDelta: 5 });
    expect(motions[9]).toMatchObject({ motion: 'hand-shift', direction: 'up', whiteKeyDelta: 5 });
  });

  it('无外部和弦标注时自动从左手低音 + 右手和声/伴奏音高集合推断自然级数（I / IV / V / vi）', () => {
    const unannotatedSteps: readonly BlindStep[] = [
      // Bar 1: C3+G3 + E4 -> I
      { notes: [note('L', 48, 5), note('L', 55, 1), note('R', 64, 3)], durBeats: 4 },
      // Bar 2: F2+C3 + A4 -> IV
      { notes: [note('L', 41, 5), note('L', 48, 1), note('R', 69, 4)], durBeats: 4 },
      // Bar 3: A2+E3 + C5 -> vi
      { notes: [note('L', 45, 5), note('L', 52, 1), note('R', 72, 5)], durBeats: 4 },
      // Bar 4: G2+D3 + B4 -> V
      { notes: [note('L', 43, 5), note('L', 50, 1), note('R', 71, 4)], durBeats: 4 },
    ];

    const degrees = unannotatedSteps.map(
      (_, idx) =>
        describeBlindStepCoaching({
          steps: unannotatedSteps,
          stepIndex: idx,
          effectiveKeyRoot: 60,
          phraseStartStep: idx,
          phraseEndStep: idx + 1,
        }).chord,
    );

    expect(degrees.map((d) => d.numeral)).toEqual(['I', 'IV', 'vi', 'V']);
  });

  it('与真实 POP909 #714《红豆》8 小节双手和弦会话端到端打通 stepChords 与教练级数输出', () => {
    const midPath = join(POP909_DIR, '714.mid');
    const annPath = join(POP909_DIR, '714.ann.json');
    expect(existsSync(midPath)).toBe(true);
    expect(existsSync(annPath)).toBe(true);

    const perf = decodeRawMidiPerformance(new Uint8Array(readFileSync(midPath)));
    const ann = JSON.parse(readFileSync(annPath, 'utf8')) as OpenRepertoireAnnotation;

    const rep = buildRepertoirePracticeSession(
      perf,
      { id: '714', title: '红豆', artist: '王菲', key: 'C:maj', bpm: 112 },
      ann,
      { barsPerPhrase: 8, handFocus: 'both', textureMode: 'chords' },
    );

    expect(rep.stepChords).toHaveLength(rep.plan.steps.length);
    expect(rep.stepChords.some((c) => c !== null)).toBe(true);

    const chorusSlice =
      rep.slices.find((s) => s.startBar === 65) ??
      rep.slices.find((s) => s.isChorusHighlight) ??
      rep.slices[0]!;

    const coaching = describeBlindStepCoaching({
      steps: rep.plan.steps,
      stepIndex: chorusSlice.startStep,
      effectiveKeyRoot: rep.keyRoot,
      stepChords: rep.stepChords,
      phraseStartStep: chorusSlice.startStep,
      phraseEndStep: chorusSlice.endStep,
    });

    expect(coaching.chord.degree).toBeGreaterThanOrEqual(1);
    expect(coaching.chord.degree).toBeLessThanOrEqual(7);
    expect(coaching.phraseProgression.length).toBeGreaterThanOrEqual(2);
    expect(coaching.leftHand.active || coaching.rightHand.active).toBe(true);
  }, 30_000);

  it('纯右手乐句向下移调跌破 MIDI 60 时，按手别（hand === L）判低音，绝不误判转位或级数漂移', () => {
    // 无外部和弦标注的纯右手 C 大调分解和弦（E4, G4, C5）
    const baseMidis = [64, 67, 72] as const;
    const makeRhOnlySteps = (semi: number): readonly BlindStep[] => [
      { notes: [note('R', baseMidis[0] + semi, 1), note('R', baseMidis[1] + semi, 3), note('R', baseMidis[2] + semi, 5)], durBeats: 4 },
    ];

    const orig = describeBlindStepCoaching({
      steps: makeRhOnlySteps(0),
      stepIndex: 0,
      effectiveKeyRoot: 60,
      phraseStartStep: 0,
      phraseEndStep: 1,
    }).chord;

    // 向下移调 -6 半音（E4=64 -> A#3=58 < 60），仍是纯右手而非左手低音
    const shiftedDown = describeBlindStepCoaching({
      steps: makeRhOnlySteps(-6),
      stepIndex: 0,
      effectiveKeyRoot: 54,
      phraseStartStep: 0,
      phraseEndStep: 1,
    }).chord;

    expect(orig).toMatchObject({ degree: 1, numeral: 'I', isInversion: false });
    expect(shiftedDown).toEqual(orig);
  });
});
