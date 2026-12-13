import { describe, expect, it } from 'vitest';
import {
  advanceBlindStream,
  chordIndexForDrillStep,
  createBlindStreamState,
  planChordTransitionDrill,
  summarizeBlindStream,
  type ChordPracticeHandsMode,
  type ChordTransitionPresetId,
  type ChordVoicingStyle,
} from '../src/index';

const ALL_PRESETS: readonly ChordTransitionPresetId[] = [
  'triads-root',
  'inversions-cycle',
  'tonic-subdominant',
  'tonic-dominant',
  'neighbor-switches',
  'pop-1564',
  'canon-loop',
  'mandopop-4536251',
  'black-key-tonalities',
  'sevenths-and-sus',
];

const ALL_HANDS_MODES: readonly ChordPracticeHandsMode[] = [
  'rh-triad',
  'lh-triad',
  'both-pop',
  'arpeggio',
];

const ALL_VOICING_STYLES: readonly ChordVoicingStyle[] = ['smooth', 'root-only'];

describe('chord-transitions: 和弦指法口诀、共同音锚点与就近转位声部连接引擎', () => {
  it('严格落实三大转位指法教学法则：右手第一转位换 1-2-5，左手第二转位换 5-2-1', () => {
    // 1) triads-root 默认采用原位教学，覆盖自然音六大三和弦 I..vi
    const rootTriads = planChordTransitionDrill({
      presetId: 'triads-root',
      handsMode: 'rh-triad',
    });
    expect(rootTriads.voicingStyle).toBe('root-only');
    expect(rootTriads.chords.map((c) => c.numeral)).toEqual(['I', 'ii', 'iii', 'IV', 'V', 'vi']);
    for (const node of rootTriads.chords) {
      expect(node.inversion).toBe('root');
      expect(node.fingeringRules[0]).toMatchObject({
        hand: 'R',
        inversion: 'root',
        pattern: '1-3-5',
        reasonTag: 'standard-triad',
      });
    }

    // 2) inversions-cycle 右手：原位 1-3-5 -> 第一转位 1-2-5 -> 第二转位 1-3-5
    const rhInv = planChordTransitionDrill({
      presetId: 'inversions-cycle',
      handsMode: 'rh-triad',
      keyRoot: 60,
    });
    expect(rhInv.chords).toHaveLength(9);
    expect(rhInv.chords.slice(0, 3).map((c) => c.inversion)).toEqual(['root', 'first', 'second']);
    expect(rhInv.chords[0]!.fingeringRules[0]).toMatchObject({
      pattern: '1-3-5',
      reasonTag: 'standard-triad',
    });
    expect(rhInv.chords[1]!.fingeringRules[0]).toMatchObject({
      pattern: '1-2-5',
      reasonTag: 'rh-first-inv-use-2',
    });
    expect(rhInv.chords[2]!.fingeringRules[0]).toMatchObject({
      pattern: '1-3-5',
      reasonTag: 'standard-triad',
    });

    // 3) inversions-cycle 左手：原位 5-3-1 -> 第一转位 5-3-1 -> 第二转位 5-2-1
    const lhInv = planChordTransitionDrill({
      presetId: 'inversions-cycle',
      handsMode: 'lh-triad',
      keyRoot: 60,
    });
    expect(lhInv.chords.slice(0, 3).map((c) => c.inversion)).toEqual(['root', 'first', 'second']);
    expect(lhInv.chords[0]!.fingeringRules[0]).toMatchObject({
      pattern: '5-3-1',
      reasonTag: 'standard-triad',
    });
    expect(lhInv.chords[1]!.fingeringRules[0]).toMatchObject({
      pattern: '5-3-1',
      reasonTag: 'standard-triad',
    });
    expect(lhInv.chords[2]!.fingeringRules[0]).toMatchObject({
      pattern: '5-2-1',
      reasonTag: 'lh-second-inv-use-2',
    });
  });

  it('就近转位连接（smooth）精准识别共同音锚点并比纯原位（root-only）显著缩短手指跳跃距离', () => {
    // 1) 1级 <-> 4级：C (C4-E4-G4) -> F/C (C4-F4-A4)，1指锚定 C4(60) 不动！
    const ts = planChordTransitionDrill({
      presetId: 'tonic-subdominant',
      handsMode: 'rh-triad',
      voicingStyle: 'smooth',
      keyRoot: 60,
    });
    expect(ts.chords[0]!.shapeMidis).toEqual([60, 64, 67]);
    expect(ts.chords[1]!.inversion).toBe('second');
    expect(ts.chords[1]!.bassPc).toBe(0); // F/C
    expect(ts.chords[1]!.shapeMidis).toEqual([60, 65, 69]);
    expect(ts.chords[1]!.commonToneMidis).toEqual([60]);
    expect(ts.chords[1]!.rhAssignments[0]).toMatchObject({
      midi: 60,
      finger: 1,
      isCommonTone: true,
      semitoneDeltaFromPrev: 0,
      whiteKeyDeltaFromPrev: 0,
    });
    expect(ts.totalVoiceDistance).toBeLessThan(ts.rootOnlyVoiceDistance);

    // 2) 1级 <-> 5级：C (C4-E4-G4) -> G/B (B3-D4-G4)，5指锚定 G4(67) 不动！
    const td = planChordTransitionDrill({
      presetId: 'tonic-dominant',
      handsMode: 'rh-triad',
      voicingStyle: 'smooth',
      keyRoot: 60,
    });
    expect(td.chords[1]!.inversion).toBe('first');
    expect(td.chords[1]!.bassPc).toBe(11); // G/B
    expect(td.chords[1]!.shapeMidis).toEqual([59, 62, 67]);
    expect(td.chords[1]!.commonToneMidis).toEqual([67]);
    expect(td.chords[1]!.rhAssignments[2]).toMatchObject({
      midi: 67,
      finger: 5,
      isCommonTone: true,
    });

    // 3) 流行万能 1-5-6m-4、卡农循环、华语 4-5-3m-6m-2m-5-1 均大幅减少跳跃
    for (const presetId of ['pop-1564', 'canon-loop', 'mandopop-4536251'] as const) {
      const plan = planChordTransitionDrill({
        presetId,
        handsMode: 'both-pop',
        voicingStyle: 'smooth',
        keyRoot: 60,
      });
      expect(plan.totalVoiceDistance).toBeLessThan(plan.rootOnlyVoiceDistance * 0.6);
    }
  });

  it('支持黑键调性默认 G 大调、七和弦/挂留四指手型、POP909 原曲和弦桥接与分解琶音流式判分', () => {
    // 1) black-key-tonalities 未传 keyRoot 时默认 G 大调 (67)，V 级含黑键 F#
    const blackPlan = planChordTransitionDrill({ presetId: 'black-key-tonalities' });
    expect(blackPlan.keyRoot).toBe(67);
    expect(blackPlan.chords[1]!.rhAssignments.some((a) => a.isBlack)).toBe(true);

    // 2) sevenths-and-sus 级数与四指七和弦指法规则
    const sev = planChordTransitionDrill({
      presetId: 'sevenths-and-sus',
      handsMode: 'both-pop',
      keyRoot: 60,
    });
    expect(sev.chords.map((c) => c.numeral)).toEqual([
      'Imaj7',
      'Vsus4',
      'V',
      'vi7',
      'IVmaj7',
      'ii7',
      'V7',
      'I',
    ]);
    expect(
      sev.chords[0]!.fingeringRules.some((r) => r.reasonTag === 'seventh-four-finger'),
    ).toBe(true);
    expect(sev.chords[0]!.rhAssignments).toHaveLength(4);

    // 3) POP909 曲目小节和弦一键导入 + arpeggio 分解琶音模式与 BlindStream 完整闭环
    const songBridge = planChordTransitionDrill({
      rawChordSymbols: ['B:maj', 'F#:maj/3', 'Ab:min7', 'E:maj'],
      keyRoot: 71, // #236 发如雪 B 大调
      handsMode: 'arpeggio',
      loops: 2,
    });
    expect(songBridge.chords).toHaveLength(8);
    expect(songBridge.chords.slice(0, 4).map((c) => c.degree)).toEqual([1, 5, 6, 4]);
    expect(songBridge.steps.length).toBeGreaterThan(songBridge.chords.length * 3);

    for (const node of songBridge.chords) {
      expect(node.endStep).toBeGreaterThan(node.startStep);
      for (let s = node.startStep; s < node.endStep; s += 1) {
        expect(chordIndexForDrillStep(songBridge, s)).toBe(node.chordIndex);
      }
    }

    let stream = createBlindStreamState(songBridge.steps, 'gate');
    let tMs = 1000;
    for (const step of songBridge.steps) {
      expect(step.notes).toHaveLength(1);
      stream = advanceBlindStream(stream, step.notes[0]!.midi, tMs, 88);
      tMs += 260;
    }
    expect(stream.completed).toBe(true);
    expect(summarizeBlindStream(stream, tMs - 1000).isCorrect).toBe(true);
  });

  it('穷举全部 10 套处方 × 4 种双手/单手/琶音模式 × 2 种声部连接 × 12 个调（共 960 组）校验解剖指距与双手隔离不变量', () => {
    const PAIR_LIMITS: Readonly<Record<string, number>> = {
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

    for (const presetId of ALL_PRESETS) {
      for (const handsMode of ALL_HANDS_MODES) {
        for (const voicingStyle of ALL_VOICING_STYLES) {
          for (let keyRoot = 55; keyRoot <= 66; keyRoot += 1) {
            const plan = planChordTransitionDrill({
              presetId,
              handsMode,
              voicingStyle,
              keyRoot,
            });
            if (plan.chords.length === 0 || plan.steps.length === 0) {
              throw new Error(`Empty plan for ${presetId}/${handsMode}/${voicingStyle}/${keyRoot}`);
            }

            for (const node of plan.chords) {
              const tag = `${presetId}/${handsMode}/${voicingStyle}/key=${keyRoot}/c=${node.chordIndex}`;
              const lh = node.lhAssignments;
              const rh = node.rhAssignments;

              if (lh.length > 0 && rh.length > 0) {
                const maxLh = lh[lh.length - 1]!.midi;
                const minRh = rh[0]!.midi;
                if (maxLh > minRh - 2) {
                  throw new Error(`${tag}: two-hand collision maxLh=${maxLh} minRh=${minRh}`);
                }
              }

              for (const [hand, list] of [
                ['L', lh],
                ['R', rh],
              ] as const) {
                for (let i = 0; i < list.length; i += 1) {
                  const m = list[i]!.midi;
                  if (m < 21 || m > 108) {
                    throw new Error(`${tag}: midi out of 88-key range ${m}`);
                  }
                  if (i > 0) {
                    if (m <= list[i - 1]!.midi) {
                      throw new Error(`${tag}: non-increasing midi on ${hand}`);
                    }
                    if (hand === 'R' && list[i]!.finger <= list[i - 1]!.finger) {
                      throw new Error(`${tag}: RH fingers not increasing`);
                    }
                    if (hand === 'L' && list[i]!.finger >= list[i - 1]!.finger) {
                      throw new Error(`${tag}: LH fingers not decreasing`);
                    }
                  }
                  for (let j = i + 1; j < list.length; j += 1) {
                    const loF = Math.min(list[i]!.finger, list[j]!.finger);
                    const hiF = Math.max(list[i]!.finger, list[j]!.finger);
                    const maxSpan = PAIR_LIMITS[`${loF}-${hiF}`]!;
                    const dist = Math.abs(list[j]!.midi - list[i]!.midi);
                    if (dist > maxSpan) {
                      throw new Error(
                        `${tag}: ${hand} pair ${loF}-${hiF} dist=${dist} > maxSpan=${maxSpan}`,
                      );
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  });
});
