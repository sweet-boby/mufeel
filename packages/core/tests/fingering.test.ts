import { describe, expect, it } from 'vitest';
import {
  assignSingleHandFingering,
  compareFingeringSteps,
  evaluateFingeringMetrics,
  getScaledPairSpan,
  isChordComboAnatomicallyValid,
  keyPhysicalPosCm,
  physicalKeyDistanceCm,
  planFullSong,
  planSongPhrase,
  retagBlindStepsWithFingers,
  type BlindStep,
  type HandSize,
} from '../src/index';

describe('fingering: 2D 钢琴键盘物理几何与手型跨度缩放', () => {
  it('按真实白键宽 2.35 cm 与黑键内缩 yCm = -4.2 cm 计算坐标与欧氏距离', () => {
    const c4 = keyPhysicalPosCm(60);
    const d4 = keyPhysicalPosCm(62);
    const c5 = keyPhysicalPosCm(72);
    const cSharp4 = keyPhysicalPosCm(61);
    const dSharp4 = keyPhysicalPosCm(63);
    const fSharp4 = keyPhysicalPosCm(66);
    const gSharp4 = keyPhysicalPosCm(68);
    const aSharp4 = keyPhysicalPosCm(70);

    expect(c4.yCm).toBe(0);
    expect(d4.yCm).toBe(0);
    expect(cSharp4.yCm).toBe(-4.2);
    expect(fSharp4.yCm).toBe(-4.2);

    // 白键间距严格为 2.35 cm，八度 7 个白键 = 16.45 cm
    expect(d4.xCm - c4.xCm).toBeCloseTo(2.35, 3);
    expect(c5.xCm - c4.xCm).toBeCloseTo(16.45, 3);
    expect(physicalKeyDistanceCm(60, 72)).toBeCloseTo(16.45, 3);

    // 黑键横向坐标严格单调且位于两侧白键之间
    expect(cSharp4.xCm).toBeGreaterThan(c4.xCm);
    expect(cSharp4.xCm).toBeLessThan(d4.xCm);
    expect(dSharp4.xCm).toBeGreaterThan(d4.xCm);
    expect(fSharp4.xCm).toBeLessThan(gSharp4.xCm);
    expect(gSharp4.xCm).toBeLessThan(aSharp4.xCm);

    // 白键到黑键 2D 距离大于纯横向距离，因为包含 4.2 cm 纵深内缩
    const cToCSharp = physicalKeyDistanceCm(60, 61);
    expect(cToCSharp).toBeGreaterThan(cSharp4.xCm - c4.xCm);
    expect(cToCSharp).toBeCloseTo(Math.hypot(cSharp4.xCm - c4.xCm, 4.2), 2);
  });

  it('S/M/L 手型尺寸单调缩放指间跨度，并保证小手 1-5 maxPrac >= 12（八度可弹）', () => {
    const sizes: readonly HandSize[] = ['small', 'medium', 'large'];
    for (const [f1, f2] of [
      [1, 2],
      [1, 3],
      [1, 5],
      [2, 5],
      [3, 5],
      [3, 4],
      [4, 5],
    ] as const) {
      const [s, m, l] = sizes.map((sz) => getScaledPairSpan(f1, f2, sz));
      expect(s!.maxComf).toBeLessThanOrEqual(m!.maxComf);
      expect(m!.maxComf).toBeLessThanOrEqual(l!.maxComf);
      expect(s!.maxPrac).toBeLessThanOrEqual(m!.maxPrac);
      expect(m!.maxPrac).toBeLessThanOrEqual(l!.maxPrac);
    }

    // 小手保底八度 1-5 maxPrac >= 12，大手可轻松覆盖九度/十度
    expect(getScaledPairSpan(1, 5, 'small').maxPrac).toBeGreaterThanOrEqual(12);
    expect(getScaledPairSpan(1, 5, 'medium').maxPrac).toBe(12);
    expect(getScaledPairSpan(1, 5, 'large').maxPrac).toBeGreaterThanOrEqual(14);
  });
});

describe('fingering: ergonomic-v3 与 classic-v2 对比及曲目透传', () => {
  it('默认保持 classic-v2 行为；ergonomic-v3 在音阶/黑键/小手扩指上给出合法且人体工学友好的指法', () => {
    const cMajorAsc = [60, 62, 64, 65, 67, 69, 71, 72];
    const classicAsc = assignSingleHandFingering('R', cMajorAsc, 60, false);
    const ergoAsc = assignSingleHandFingering('R', cMajorAsc, 60, false, {
      engine: 'ergonomic-v3',
    });
    expect(classicAsc.map((n) => n.finger)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
    expect(ergoAsc.map((n) => n.finger)).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);

    const cMajorDesc = [72, 71, 69, 67, 65, 64, 62, 60];
    const ergoDesc = assignSingleHandFingering('R', cMajorDesc, 60, false, {
      engine: 'ergonomic-v3',
    });
    expect(ergoDesc.map((n) => n.finger)).toEqual([5, 4, 3, 2, 1, 3, 2, 1]);

    // 含黑键的 D 大调音阶：ergonomic-v3 避免大拇指落黑键 F#(66) / C#(73)
    const dMajor = [62, 64, 66, 67, 69, 71, 73, 74];
    const ergoD = assignSingleHandFingering('R', dMajor, 62, false, {
      engine: 'ergonomic-v3',
    });
    for (const note of ergoD) {
      if (note.midi === 66 || note.midi === 73) {
        expect(note.finger).not.toBe(1);
      }
    }

    // planSongPhrase / planFullSong 正确透传 fingeringEngine 与 handSize
    const phraseClassic = planSongPhrase('qhc-verse-rh', 0, {
      fingeringEngine: 'classic-v2',
      handSize: 'medium',
    });
    const phraseErgo = planSongPhrase('qhc-verse-rh', 0, {
      fingeringEngine: 'ergonomic-v3',
      handSize: 'small',
    });
    expect(phraseErgo.steps.length).toBe(phraseClassic.steps.length);
    const fullErgo = planFullSong('qhc-verse-rh', {
      fingeringEngine: 'ergonomic-v3',
      handSize: 'large',
    });
    expect(fullErgo.steps.length).toBeGreaterThan(0);
    expect(evaluateFingeringMetrics(fullErgo.steps, 'large').anatomicalViolations).toBe(0);
  });

  it('ergonomic-v3 避免在白→黑连续级进上使用僵硬 4→1 穿指落黑键', () => {
    const seq = [60, 62, 64, 65, 66, 67, 69]; // C-D-E-F-F#-G-A
    const solved = assignSingleHandFingering('R', seq, 60, false, {
      engine: 'ergonomic-v3',
      handSize: 'medium',
    });
    for (let i = 1; i < solved.length; i += 1) {
      const prev = solved[i - 1]!;
      const curr = solved[i]!;
      if (curr.midi === 66) {
        expect(curr.finger).not.toBe(1);
        expect(!(prev.finger === 4 && curr.finger === 1)).toBe(true);
      }
    }
  });
});

describe('fingering: retagBlindStepsWithFingers 自动修复与手势重算', () => {
  it('检测并自动修复和弦指号倒序、重复指号与超解剖跨度，递增 repairedCount 并重算手势', () => {
    const baseSteps: readonly BlindStep[] = [
      {
        notes: [
          { midi: 60, hand: 'R', finger: 1, gesture: 'home' },
          { midi: 64, hand: 'R', finger: 3, gesture: 'home' },
          { midi: 67, hand: 'R', finger: 5, gesture: 'home' },
        ],
        durBeats: 2,
      },
      {
        // 左手和弦故意传入违例指法（低→高未递减 + 3-5 超限跨度）
        notes: [
          { midi: 48, hand: 'L', finger: 5, gesture: 'home' },
          { midi: 55, hand: 'L', finger: 1, gesture: 'home' },
        ],
      },
      {
        // 右手黑键单音 + 跨步
        notes: [{ midi: 66, hand: 'R', finger: 2, gesture: 'black' }],
      },
      {
        // 合法 C-D-E 之后穿 1 指到 F4，验证手势重算为 'cross'
        notes: [{ midi: 65, hand: 'R', finger: 1, gesture: 'home' }],
      },
    ];

    const result = retagBlindStepsWithFingers(
      baseSteps,
      [
        // step 0 右手故意反转指号：5-3-1（违反 R 严格递增）
        { stepIndex: 0, hand: 'R', midi: 60, finger: 5 },
        { stepIndex: 0, hand: 'R', midi: 64, finger: 3 },
        { stepIndex: 0, hand: 'R', midi: 67, finger: 1 },
        // step 1 左手故意用 5-3 跨 7 半音（3-5 maxSpan=6 违例！）
        { stepIndex: 1, hand: 'L', midi: 48, finger: 5 },
        { stepIndex: 1, hand: 'L', midi: 55, finger: 3 },
        // step 2 右手黑键 F#4 用 3 指
        { stepIndex: 2, hand: 'R', midi: 66, finger: 3 },
        // step 3 右手回落到 F4 用 1 指（对 step 2 的 3 指而言构成反向穿指）
        { stepIndex: 3, hand: 'R', midi: 65, finger: 1 },
      ],
      'medium',
    );

    expect(result.repairedCount).toBe(2);

    // step 0 修复后严格递增
    const s0 = result.steps[0]!.notes;
    expect(s0.map((n) => n.finger)).toEqual([1, 3, 5]);
    expect(result.steps[0]!.durBeats).toBe(2);

    // step 1 修复后左手严格递减且合法
    const s1 = result.steps[1]!.notes;
    expect(s1[0]!.finger).toBeGreaterThan(s1[1]!.finger);
    expect(s1[0]!.finger).toBe(5);
    expect(s1[1]!.finger).toBe(1);

    // step 2 黑键手势正确重算
    expect(result.steps[2]!.notes[0]!.finger).toBe(3);
    expect(result.steps[2]!.notes[0]!.gesture).toBe('black');

    // step 3 F#4(3) -> F4(1) 下行却减小指号属于同向；验证反向穿指场景
    const crossTest = retagBlindStepsWithFingers(
      [
        { notes: [{ midi: 64, hand: 'R', finger: 3, gesture: 'home' }] },
        { notes: [{ midi: 65, hand: 'R', finger: 1, gesture: 'home' }] },
      ],
      [],
      'medium',
    );
    expect(crossTest.repairedCount).toBe(0);
    expect(crossTest.steps[1]!.notes[0]!.gesture).toBe('cross');
  });

  it('在 small 手型下对合法八度不误报违例，但对超大 1-5 跨度（>12）自动修复', () => {
    const octave: readonly BlindStep[] = [
      {
        notes: [
          { midi: 60, hand: 'R', finger: 1, gesture: 'home' },
          { midi: 72, hand: 'R', finger: 5, gesture: 'stretch' },
        ],
      },
    ];
    const ok = retagBlindStepsWithFingers(octave, [], 'small');
    expect(ok.repairedCount).toBe(0);

    const metrics = evaluateFingeringMetrics(ok.steps, 'small');
    expect(metrics.anatomicalViolations).toBe(0);
    expect(metrics.maxSpanCm).toBeCloseTo(16.45, 2);

    // 1-2 跨 7 半音在 small 手型下超限（small 1-2 maxSpan = 6），应自动修复为合法指法
    const stretchSmall: readonly BlindStep[] = [
      {
        notes: [
          { midi: 60, hand: 'R', finger: 1, gesture: 'home' },
          { midi: 67, hand: 'R', finger: 2, gesture: 'stretch' },
        ],
      },
    ];
    const repaired = retagBlindStepsWithFingers(stretchSmall, [], 'small');
    expect(repaired.repairedCount).toBe(1);
    expect(evaluateFingeringMetrics(repaired.steps, 'small').anatomicalViolations).toBe(0);
  });

  it('重复指号（如 Lumikey AI 预测 [1, 1, 3]）与极端 15 半音跨度绝不抛错并自动修复', () => {
    expect(isChordComboAnatomicallyValid([63, 66, 71], [1, 1, 3], 'medium', 'R')).toBe(false);

    // 复现 POP909 #516 step 9：AI 对三音和弦预测重复指号 [1, 1, 3]
    const dupInput: readonly BlindStep[] = [
      {
        notes: [
          { midi: 63, hand: 'R', finger: 1, gesture: 'black' },
          { midi: 66, hand: 'R', finger: 3, gesture: 'black' },
          { midi: 71, hand: 'R', finger: 5, gesture: 'home' },
        ],
      },
    ];
    const dupFixed = retagBlindStepsWithFingers(
      dupInput,
      [
        { stepIndex: 0, hand: 'R', midi: 63, finger: 1 },
        { stepIndex: 0, hand: 'R', midi: 66, finger: 1 },
        { stepIndex: 0, hand: 'R', midi: 71, finger: 3 },
      ],
      'medium',
    );
    expect(dupFixed.repairedCount).toBe(1);
    const fixedFingers = dupFixed.steps[0]!.notes.map((n) => n.finger);
    expect(new Set(fixedFingers).size).toBe(3);
    expect(fixedFingers[0]!).toBeLessThan(fixedFingers[1]!);
    expect(fixedFingers[1]!).toBeLessThan(fixedFingers[2]!);
    expect(evaluateFingeringMetrics(dupFixed.steps, 'medium').anatomicalViolations).toBe(0);

    // 极端 15 半音双音和弦（small 手型下超限）：不得抛出异常
    const extremeInput: readonly BlindStep[] = [
      {
        notes: [
          { midi: 60, hand: 'R', finger: 1, gesture: 'home' },
          { midi: 75, hand: 'R', finger: 5, gesture: 'stretch' },
        ],
      },
    ];
    const extremeFixed = retagBlindStepsWithFingers(extremeInput, [], 'small');
    expect(extremeFixed.repairedCount).toBeGreaterThanOrEqual(1);
    expect(evaluateFingeringMetrics(extremeFixed.steps, 'small').anatomicalViolations).toBe(0);
  });
});

describe('fingering: evaluateFingeringMetrics 与 compareFingeringSteps', () => {
  it('流畅五指位得分高于含穿指、黑键短指与违例的序列，且 diff 精确统计差异率', () => {
    const smooth: readonly BlindStep[] = [60, 62, 64, 65, 67].map((midi, i) => ({
      notes: [{ midi, hand: 'R', finger: (i + 1) as 1 | 2 | 3 | 4 | 5, gesture: 'home' }],
    }));
    const smoothMetrics = evaluateFingeringMetrics(smooth, 'medium');
    expect(smoothMetrics.totalNotes).toBe(5);
    expect(smoothMetrics.crossings).toBe(0);
    expect(smoothMetrics.stretches).toBe(0);
    expect(smoothMetrics.blackShortFingers).toBe(0);
    expect(smoothMetrics.weakFingerAlternations).toBe(0);
    expect(smoothMetrics.anatomicalViolations).toBe(0);
    expect(smoothMetrics.ergonomicScore).toBe(100);

    const awkward: readonly BlindStep[] = [
      { notes: [{ midi: 61, hand: 'R', finger: 1, gesture: 'black' }] },
      { notes: [{ midi: 63, hand: 'R', finger: 5, gesture: 'black' }] },
      { notes: [{ midi: 64, hand: 'R', finger: 4, gesture: 'cross' }] }, // 非拇指交叉违例
      { notes: [{ midi: 66, hand: 'R', finger: 5, gesture: 'black' }] },
      { notes: [{ midi: 64, hand: 'R', finger: 4, gesture: 'home' }] }, // 5-4-5-4 弱指交替
    ];
    const awkwardMetrics = evaluateFingeringMetrics(awkward, 'medium');
    expect(awkwardMetrics.blackShortFingers).toBe(3);
    expect(awkwardMetrics.crossings).toBe(1);
    expect(awkwardMetrics.anatomicalViolations).toBeGreaterThanOrEqual(1);
    expect(awkwardMetrics.weakFingerAlternations).toBeGreaterThanOrEqual(1);
    expect(awkwardMetrics.ergonomicScore).toBeLessThan(smoothMetrics.ergonomicScore);

    // Diff 检查
    const alt: readonly BlindStep[] = smooth.map((s, idx) =>
      idx === 1 || idx === 3
        ? { notes: [{ ...s.notes[0]!, finger: idx === 1 ? 3 : 2 }] }
        : s,
    );
    const diff = compareFingeringSteps(smooth, alt);
    expect(diff.totalComparedNotes).toBe(5);
    expect(diff.changedNotes).toBe(2);
    expect(diff.agreementPct).toBeCloseTo(60, 1);
    expect(diff.diffStepIndices).toEqual([1, 3]);

    // 空序列边界
    expect(evaluateFingeringMetrics([]).ergonomicScore).toBe(100);
    expect(compareFingeringSteps([], []).agreementPct).toBe(100);
  });
});
