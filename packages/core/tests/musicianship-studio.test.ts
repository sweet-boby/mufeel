import { describe, expect, it } from 'vitest';
import {
  analyzePhraseHarmony,
  detectPitchHz,
  dominantMissedInterval,
  evaluateRhythmTaps,
  evaluateSungPitch,
  generateHarmonizeExercise,
  generateRhythmPattern,
  gradeHarmonizeBars,
  hzToMidiFloat,
  matchMidiNotesToNumeral,
  matchMidiToChord,
  matchMidiToDegree,
  matchMidiToInterval,
  matchMidiToScale,
  midiToSolfegeDegree,
  patternTargetTimesMs,
  planSongPhrase,
  type RandomSource,
  type RhythmLevelTier,
  type HarmonizeTier,
} from '../src';

function lcg(seed: number): RandomSource {
  let state = seed >>> 0;
  return {
    next() {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    },
  };
}

describe('harmony-xray: 首调分析、和声骨架推断与弱项音程诊断', () => {
  it('midiToSolfegeDegree 按 keyRoot 准确映射 12 半音与跨八度', () => {
    expect(midiToSolfegeDegree(60, 60)).toEqual({ semitone: 0, number: '1', solfege: 'Do' });
    expect(midiToSolfegeDegree(64, 60)).toEqual({ semitone: 4, number: '3', solfege: 'Mi' });
    expect(midiToSolfegeDegree(79, 60)).toEqual({ semitone: 7, number: '5', solfege: 'Sol' });
    expect(midiToSolfegeDegree(69, 69).solfege).toBe('Do');
    expect(midiToSolfegeDegree(73, 69).solfege).toBe('Mi');
  });

  it('analyzePhraseHarmony 能从真实曲谱步骤中推断和声级数与每步唱名', () => {
    const plan = planSongPhrase('ode-both-c', 0);
    const xray = analyzePhraseHarmony(plan.steps, plan.keyRoot);
    expect(xray.stepDegrees).toHaveLength(plan.steps.length);
    expect(xray.chords.length).toBeGreaterThan(0);
    expect(xray.chords[0]?.startStep).toBe(0);
    expect(xray.chords[xray.chords.length - 1]?.endStep).toBe(plan.steps.length);
    for (const c of xray.chords) {
      expect(['I', 'ii', 'iii', 'IV', 'V', 'vi']).toContain(c.numeral);
    }
  });

  it('dominantMissedInterval 找出最常漏按的旋律跳进音程', () => {
    const plan = planSongPhrase('ode-rh-c', 0);
    const results = plan.steps.map((_, i) => ({
      stepIndex: i,
      targetMidis: plan.steps[i]!.notes.map((n) => n.midi),
      playedMidis: plan.steps[i]!.notes.map((n) => n.midi),
      wrongMidis: i === 1 || i === 2 ? [60] : [],
      clean: i !== 1 && i !== 2,
      timingTag: null,
    }));
    const interval = dominantMissedInterval(plan.steps, results);
    // Ode to Joy opens E-E-F-G: step 1->2 is E->F (m2 = 1 semitone)
    expect(interval).toBe('m2');
  });
});

describe('midi-theory-match: 全站乐理 MIDI 弹奏作答匹配', () => {
  it('音程匹配支持上行、下行与和声方向判断', () => {
    expect(matchMidiToInterval([60, 67], 'a', ['P4', 'P5', 'M3'])).toBe('P5');
    expect(matchMidiToInterval([67, 60], 'a', ['P4', 'P5'])).toBeNull();
    expect(matchMidiToInterval([67, 60], 'd', ['P4', 'P5'])).toBe('P5');
    expect(matchMidiToInterval([67, 60], 'h', ['P4', 'P5'])).toBe('P5');
  });

  it('和弦匹配忽略转位与八度，且仅在唯一匹配时返回', () => {
    // C major first inversion E4-G4-C5
    expect(matchMidiToChord([64, 67, 72], ['maj', 'min', 'dim', 'aug'])).toBe('maj');
    // A minor second inversion E3-A3-C4
    expect(matchMidiToChord([52, 57, 60], ['maj', 'min', 'dim'])).toBe('min');
    // Only 2 notes -> not yet matched
    expect(matchMidiToChord([60, 64], ['maj', 'min'])).toBeNull();
  });

  it('音阶与音级匹配准确', () => {
    // D major scale starting on D4 (62)
    expect(matchMidiToScale([62, 64, 66, 67, 69, 71, 73, 74], ['major', 'minor', 'dorian'])).toBe('major');
    // G (67) in C major (60) -> sol (even an octave higher: 79)
    expect(matchMidiToDegree(79, 60, ['do', 're', 'mi', 'fa', 'sol'])).toBe('sol');
  });
});

describe('rhythm: 200 轮节奏生成不变量与毫秒级击键评估', () => {
  const tiers: readonly RhythmLevelTier[] = [
    'quarters',
    'eighths',
    'waltz',
    'syncopated',
    'sixteenths',
    'compound',
  ];

  it('全部 6 档 × 40 轮：事件单调递增、总拍长合规', () => {
    const rand = lcg(42);
    for (const tier of tiers) {
      for (let i = 0; i < 40; i += 1) {
        const pat = generateRhythmPattern(tier, rand);
        expect(pat.events.length).toBeGreaterThanOrEqual(4);
        const totalBeats = pat.bars * pat.beatsPerBar;
        for (let k = 0; k < pat.events.length; k += 1) {
          const ev = pat.events[k]!;
          expect(ev.beatPos).toBeGreaterThanOrEqual(0);
          expect(ev.beatPos).toBeLessThan(totalBeats);
          if (k > 0) {
            expect(ev.beatPos).toBeGreaterThan(pat.events[k - 1]!.beatPos);
          }
        }
      }
    }
  });

  it('精准敲击得 100% 且通过；严重错拍/漏拍判定不通过', () => {
    const pat = generateRhythmPattern('quarters', lcg(7));
    const targets = patternTargetTimesMs(pat);
    const perfect = evaluateRhythmTaps(pat, targets.map((t) => t + 12));
    expect(perfect.accuracyPct).toBe(100);
    expect(perfect.isCorrect).toBe(true);
    expect(perfect.onBeatCount).toBe(targets.length);

    const missed = evaluateRhythmTaps(pat, [0]);
    expect(missed.isCorrect).toBe(false);
    expect(missed.accuracyPct).toBeLessThan(50);
  });
});

describe('harmonize: 200 轮配伴奏生成与电钢琴单音/和弦匹配', () => {
  const tiers: readonly HarmonizeTier[] = [
    'two-chord',
    'three-chord',
    'pop-four',
    'full-diatonic',
    'minor-basic',
  ];

  it('全部 5 档 × 40 轮：每小节目标级数均在候选池内', () => {
    const rand = lcg(99);
    for (const tier of tiers) {
      for (let i = 0; i < 40; i += 1) {
        const ex = generateHarmonizeExercise(tier, rand);
        expect(ex.bars.length).toBe(4);
        for (const bar of ex.bars) {
          expect(ex.pool).toContain(bar.targetNumeral);
          expect(bar.melodyMidis.length).toBe(bar.melodyDurBeats.length);
        }
      }
    }
  });

  it('支持单音低音根音或完整三和弦转位匹配到级数，并正确判分', () => {
    const ex = generateHarmonizeExercise('pop-four', lcg(12));
    // Single root F3 (53) in C major (60) -> IV
    expect(matchMidiNotesToNumeral([53], 60, ['I', 'IV', 'V', 'vi'])).toBe('IV');
    // Inverted G major triad B3-D4-G4 in C major -> V
    expect(matchMidiNotesToNumeral([59, 62, 67], 60, ['I', 'IV', 'V', 'vi'])).toBe('V');

    const perfect = gradeHarmonizeBars(
      ex,
      ex.bars.map((b) => b.targetNumeral),
    );
    expect(perfect.isCorrect).toBe(true);
    expect(perfect.matchedBars).toBe(ex.bars.length);
  });
});

describe('pitch-detect: 纯数学 YIN-lite 人声音高估算', () => {
  function sineFrame(hz: number, sampleRate = 44100, len = 2048): Float32Array {
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      buf[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / sampleRate);
    }
    return buf;
  }

  it('准确识别 A4(440Hz)、C4(261.63Hz)、G3(196Hz) 且静音返回 null', () => {
    expect(detectPitchHz(new Float32Array(2048), 44100)).toBeNull();

    const a4 = detectPitchHz(sineFrame(440), 44100);
    expect(a4).not.toBeNull();
    expect(Math.abs((a4 as number) - 440)).toBeLessThan(2);
    expect(Math.abs(hzToMidiFloat(a4 as number) - 69)).toBeLessThan(0.1);

    const c4 = detectPitchHz(sineFrame(261.63), 44100);
    expect(c4).not.toBeNull();
    expect(Math.abs((c4 as number) - 261.63)).toBeLessThan(2);

    const g3 = detectPitchHz(sineFrame(196), 44100);
    expect(g3).not.toBeNull();
    expect(Math.abs((g3 as number) - 196)).toBeLessThan(2);
  });

  it('evaluateSungPitch 忽略八度差并准确给出音分偏差', () => {
    // Singing A3 (57.05) against target A4 (69) -> +5 cents, inTune
    const ev = evaluateSungPitch(57.05, [69]);
    expect(ev).not.toBeNull();
    expect(ev?.inTune).toBe(true);
    expect(Math.abs(ev?.centsOff ?? 999)).toBeLessThanOrEqual(10);

    // Singing 70 cents sharp -> out of tune
    const off = evaluateSungPitch(69.7, [69]);
    expect(off?.inTune).toBe(false);
    expect(off?.centsOff).toBe(70);
  });
});
