/**
 * 模唱题：听示范 → 留白自唱 → 重听校对（视频 011–019 的改编）。
 *
 * 不录音、不检测音准，对错由用户自评，所以它不是客观正确率（CONTEXT.md「模唱」）。
 * 起始音由系统在十二个调里「抽签不放回」：十二个都轮过一遍才重新洗牌——
 * 对应视频 012 的「十二个不同起始音高」，也让用户不用自己挑调。
 */

import {
  intervalSemitones,
  planContourStream,
  scaleSemitones,
  shuffle,
  singingPattern,
} from '@yuegan/core';
import type { SingLevel } from '../course/curriculum';
import { INTERVAL_NAME_KEYS, SCALE_NAME_KEYS, midiName, midiNamesFrom } from '../i18n/domain-labels';
import { melodyEvents } from './events';
import type { GenerateContext, SingQuestion } from './types';

const random = { next: (): number => Math.random() };

/** 起始音：C3–B3 之上抬到 E3 起的十二个半音，舒适音域里唱得下两个八度内的材料。 */
const BASE_MIDI = 52;

let bag: number[] = [];
let drawn = 0;

/** 抽下一个起始音（0..11），并告诉调用方这是本轮第几个。 */
function drawKey(): { key: number; index: number } {
  if (bag.length === 0) {
    bag = shuffle(Array.from({ length: 12 }, (_, index) => index), random);
    drawn = 0;
  }
  drawn += 1;
  return { key: bag.pop() as number, index: drawn };
}

/** 测试里需要从头开始（也让页面重进后不依赖上一次的残留）。 */
export function resetSingKeys(): void {
  bag = [];
  drawn = 0;
}

export function generateSing(level: SingLevel, levelIdx: number, ctx: GenerateContext): SingQuestion {
  const { key, index } = drawKey();
  const root = BASE_MIDI + key;
  const id = level.ids.length === 0 ? null : (level.ids[Math.floor(random.next() * level.ids.length)] as string);

  let offsets: number[];
  if (level.material === 'scale') {
    offsets = [...scaleSemitones(id as string)];
  } else if (level.material === 'interval') {
    offsets = [0, intervalSemitones(id as string)];
  } else {
    // 记忆类：core 给相对走向，整体抬到起始音之上（最低音就是起始音），别唱到太低。
    const stream = planContourStream(random, level.noteCount);
    const lowest = Math.min(...stream);
    offsets = stream.map((offset) => offset - lowest);
  }

  const midis = singingPattern(root, offsets);
  const materialKey =
    id === null ? null : (level.material === 'scale' ? SCALE_NAME_KEYS : INTERVAL_NAME_KEYS)[id] ?? null;
  const tempo = level.material === 'scale' ? 0.5 : 0.9;
  const events = melodyEvents(midis, tempo);

  return {
    kind: 'sing',
    moduleId: 'pitch',
    levelIdx,
    prompt: ctx.t(level.promptKey ?? 'module.pitch.sing.prompt'),
    howTo: ctx.t(level.howToKey ?? 'module.pitch.sing.howTo'),
    rootName: midiName(root),
    noteNames: midiNamesFrom(root, midis),
    targetMidis: midis,
    materialLabel: materialKey === null ? null : ctx.t(materialKey),
    keyIndex: index,
    play: () => ctx.play(events),
    grade(gotIt: boolean) {
      return {
        correct: gotIt,
        itemResults: [{ key: `sg:${level.id}`, correct: gotIt }],
        confusion: null,
      };
    },
  };
}
