---
description: "按练习规格出题、判档位作答、编排一整局练耳练习，并给出界面可直接渲染的状态；不引用任何浏览器 API。"
kind: "package-library"
---

# @yuegan/core

## Summary

`@yuegan/core` 做三件事：按练习规格出题（每题 2–5 个音、互不相同、落在音域内、播放顺序打乱、正确答案由音高唯一确定）、把档位作答判成对错、用 `DrillRunner` 编排一整局（加载音频 → 出题 → 播放 → 作答 → 判分 → 下一题 → 结算 → 存档）。

出题、判分、规格与作答的规则是纯领域服务，平台可以只取这几样：Web 端现在就只装配了它们（排序题的出题与判分）加一个 `AudioPlayer` 实现——排序题的播放也走这个端口，只是不经 `DrillRunner` 编排。课程节奏——模块、关卡、每天练几题——由 Web 自己安排，core 里不出现「关卡」这类词。`DrillRunner` 与它 `getState()` 返回的 view state 是「一局固定题数」这件事的参考实现与编排：哪个档位被占用、能不能提交、还能重听几次、真实音高是什么，都由它算好。它继续由 core 自己的行为测试覆盖，也是别的平台（安卓端）复用时最省事的入口；走 `DrillRunner` 这条路要由平台实现 `AudioPlayer`、`DrillRecordRepository` 后注入（随机源默认是 `createMathRandomSource()`）——Web 端不这么装配，它的 `AudioPlayer` 用在会话层，`DrillRecordRepository` 则还没有实现。

包内是纯 TypeScript，没有 DOM、Web Audio、React 或任何浏览器 API，同一份代码能跑在 Node、浏览器与以后的安卓端；Web 端与 core 的分工见 [ADR 0003](../../docs/adr/0003-earpath-curriculum-in-web.md)。

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

## Use this package

### 跑一局练习

```ts
import {
  createDrillSpec, DEFAULT_PLAYBACK, DrillRunner,
  type AudioPlayer, type DrillRecord, type DrillViewState,
} from '@yuegan/core'

declare const audioPlayer: AudioPlayer
declare function saveRecord(record: DrillRecord): Promise<void>
declare function render(state: DrillViewState): void

const runner = new DrillRunner(createDrillSpec({ noteCount: 3, spanPattern: 'within-octave' }), {
  audioPlayer, audioTiming: DEFAULT_PLAYBACK, recordRepository: { save: saveRecord },
})
runner.subscribe((event) => render(event.state))   // 每次状态变化都会推来新的 view state

async function runOneDrill(): Promise<void> {
  await runner.start()      // 加载采样 → 一次性出好整局题目 → 自动播放第一题
  runner.selectRank(0, 1)   // 第 1 个音放在第 1 位
  await runner.submit()     // 判分 → 重播本题真实音频 → phase 变成 revealed
  await runner.next()       // 下一题；最后一题答完后 finished 并存档
}
void runOneDrill()
```

`DrillRunner` 只对外暴露命令（`start` / `play` / `proposeRank` / `selectRank` / `submit` / `next` / `reset` / `setSpec` / `setReplayLimit` / `destroy`）、`getState()` 与 `subscribe()`；它不认识 React。`error` 事件额外带一句 `message`（例如重听次数用完），`state` 始终是最新的 view state。

### 只要规则：出题与判分

```ts
import {
  createDrillSpec, createExerciseGenerator, createRankOrderJudge,
  correctRanks, submitDraft, type RandomSource,
} from '@yuegan/core'
declare const random: RandomSource
const spec = createDrillSpec({ noteCount: 4, spanPattern: 'within-octave' })
const exercise = createExerciseGenerator(random).generate(spec, 'ex-1')
const judgment = createRankOrderJudge().judge(exercise, submitDraft(exercise, [...correctRanks(exercise)]))
judgment.isCorrect   // true：把音高按升序排回去永远是正确答案
```

出题器与判分器只依赖 `RandomSource` 这类端口，注入确定性实现就能复现任何一局，不需要 mock `Math.random`。Web 端的排序题走的就是这一节：`apps/web/src/questions/rank.ts` 用 `createDrillSpecForTier` 拼规格、用出题器出题、用 `createRankOrderJudge` 判分；播放另走 `AudioPlayer` 端口（适配器 `apps/web/src/infrastructure/audio/core-audio-player.ts`，时序用 core 的 `DEFAULT_PLAYBACK`），界面只负责渲染。

### 只要内容：音程、和弦、音阶、音级、级数

六个移植来的模块（音程 / 和弦 / 音阶与调式 / 音级 / 和弦进行 / 旋律）的音乐事实也在这个包里，
因为它们平台无关、语言无关（ADR 0004）：

```ts
import {
  CHORDS, DEGREES, INTERVALS, NUMERALS, SCALES, CADENCES,
  chordSemitones, intervalSemitones, voiceNumeral, planMelody, allowedMelodyPitches,
  createMathRandomSource,
} from '@yuegan/core'

intervalSemitones('P5')        // 7
chordSemitones('maj7')         // [0, 4, 7, 11]
SCALES['dorian'].semitones     // [0, 2, 3, 5, 7, 9, 10, 12]
NUMERALS['V']                  // { root: 7, quality: 'maj' }——指向和弦 id，不另抄一份半音
voiceNumeral(60, 'V')          // 贝斯 + 靠中央 C 的柱式和弦，四个 MIDI 号
CADENCES.major                 // ['I', 'IV', 'V', 'I']：功能题先立调性

const plan = planMelody(
  { keyRoot: 60, degrees: ['do', 're', 'mi', 'fa', 'sol'], length: 4 },
  createMathRandomSource(),
)
plan.pitches                   // 四个音，全部落在 do–sol 之内；plan.allowed 是键盘范围
```

三条约定：

1. **表里只有 id 与半音结构**，外加语言无关的记号（`m2`、`maj7`、`Do`、`1`）。
   面向用户的名字与参考曲目由平台侧提供（Web 在 `apps/web/src/i18n/domain-labels.ts` 与两份字典里）——
   加一条内容要动两处，`apps/web/src/i18n/i18n.test.ts` 会比对两边的 id 集合。
2. **级数指向和弦 id**（`quality: 'maj'`），不在级数表里再写一遍半音排列：两处会漂。
3. **算法走 `RandomSource` 端口**：`planMelody` 与 `createExerciseGenerator` 一样，注入确定性随机源就能复现。

这两条算法的性质由 `tests/theory-content.test.ts` 守着（表的结构、200 条旋律的音级集合、跳进关真的跳出过五度、
变化音只在邻音上且结尾不漂、查表遇未知 id 一律抛错）。

### 原版多轨 MIDI 曲库解码与按小节切分（`open-repertoire`）

`packages/core/src/domain/services/open-repertoire.ts` 提供零依赖的通用开源钢琴曲库基础设施（直接驱动 GitHub POP909 等原版多轨 SMF `.mid` 演奏）：

- `decodeRawMidiPerformance(bytes)`：收集全轨 `0xff 0x51` 变速事件精确换算 `tick -> seconds`，解析 `0xff 0x58` 拍号推导强拍 `inferredDownbeatsSec`，按轨/通道还原 CC64 延音踏板共鸣（上限 +3.5s 或同音重触发截断），识别 `melody` / `bridge` / `piano` / `other` 轨道角色并过滤第 10 通道打击乐。
- `buildRepertoirePracticeSession(perf, meta, annotation?, options?)`：按 `1 | 2 | 4 | 8` 小节粒度动态切分分散练习卡，自动标注曲式段落（`intro` / `verse` / `chorus` / `interlude` / `outro` + `isChorusHighlight`、`noteCount`、`difficulty`）与逐拍原谱和弦 `stepChords`，支持 `melody`（主旋律）/ `chords`（双手多指和弦）/ `full`（原谱全音）三种织体与解剖学多指和弦手型求解（单手最多 5 指同按，右手低→高指号严格递增、左手严格递减），保留 88 键原八度绝对音高（`21..108`）；`sliceRawAudioForSteps` / `sliceRawAudioForPhrase` 与 `sliceDemoFramesForSteps` / `sliceDemoFramesForPhrase` 输出 100% 原版多轨音频事件与 10 指全音符动画时间轴，严格保持 1ms 内零漂移同步。
- `describeBlindStepCoaching(options)`（`packages/core/src/domain/services/step-coach.ts`）：为盲弹引导档与示范回放输出 12 调移调不变的功能和弦级数（`1..7` 级、`I..vii°`、转位与主/下属/属功能、`phraseProgression`）与左右手结构化触键动作提示（手指组合、五度/六度/八度/三和弦跨白键数、黑键手指与顺指/穿指/跨指/扩指/移把位动作）。
- `planChordTransitionDrill(options)` & `chordIndexForDrillStep(plan, stepIndex)`（`packages/core/src/domain/services/chord-transitions.ts`）：和弦指法口诀与就近转位声部连接训练引擎，内置 10 套渐进处方与任意曲目小节和弦导入，编码原位/第一转位（右手 `1-2-5`）/第二转位（左手 `5-2-1`）/四音七和弦指法规则、共同音锚点（`commonToneMidis`）及平滑连接距离节省对比。

-----

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### 分层与依赖方向

| 目录 | 内容 |
|---|---|
| [`src/domain/value-objects/`](src/domain/value-objects/) | 音高（相对 C4 的半音数）、音名、音程与跨度、档位与名次、稀疏采样映射 |
| [`src/domain/entities/`](src/domain/entities/) | `drill-spec`、`exercise`、`answer`、`judgment`、`drill-session`：纯数据 `interface` 加操作它们的纯函数 |
| [`src/domain/services/`](src/domain/services/) | `exercise-generator`、`judge`、`voicing`、`melody`、`fingering`、`blind-stream`、`open-repertoire`、`step-coach`、`chord-transitions`——出题、判分、声部、指法、盲弹流式规则、原版多轨 MIDI 无损解码/按小节切分、实时和弦级数教练与和弦转位平滑连接训练只住在这里 |
| [`src/domain/ports/`](src/domain/ports/) | `AudioPlayer`、`DrillRecordRepository`、`RandomSource`：只有接口，实现由平台注入 |
| [`src/application/`](src/application/) | `drill-runner`（一局编排）、`view-model`（组装 view state）、`emitter`（订阅） |

依赖方向单向：`application` → `domain`，`domain` 不依赖任何东西。领域对象是贫血模型——`interface` 不带方法，规则以纯函数形式住在 `domain/services` 与 `domain/entities`，这是 [ADR 0001](../../docs/adr/0001-domain-core-separated-from-platform.md) 的决定。

### 音高、档位与必须成立的不变量

音高是相对中央 C 的半音数（C4 = 0、C3 = −12、C5 = 12）；负数索引刻意保留，音高因此可排序、可相减得音程。档位是 1…n 的离散名次，n 恒等于本题音数，1 表示本题最低音——档位只在同一道题内有意义，所以作答存的是档位序列而不是音高序列。由此得到全部不变量：

1. 一道题有 n 个音，2 ≤ n ≤ 5（`MAX_NOTE_COUNT = 5`），互不相同且全部落在规格音域内；出题器对 `noteCount < 2` 抛错。
2. 档位数 == 本题音数，取值 1…n；答案必然是 1…n 的一个排列，由 `positionsOf` 唯一确定。
3. 一个档位最多被一个滑块占用：`assignRank` 处理冲突（互换，或让被抢者变为未作答），`assertNoDuplicateRanks` 复查，重复即抛错。
4. 题目跨度受难度档约束：`八度内` = 整题跨度（最高音 − 最低音）≤ `OCTAVE_SEMITONES` = 12 个半音；`中音区`与`全音域`不限制跨度，只受各自音域约束。
5. 播放顺序随机打乱，否则答案恒为 1…n，一眼可解。
6. 判分只判方向：每个音的名次都对才整题算对（全对/全错），没有容差参数——档位是离散名次，不存在「差一点」的中间状态。
7. 整局题库在 `start()` 时一次性生成并固化，一题之内重听听到的永远是同一组音。

### 一局的命令与数据流

- `start()`：加载采样并上报进度 → 一次性生成整局题目、固化进 `DrillSession` → 自动播放第一题（`listening` → `answering`）。
- `play()` / `proposeRank()` / `selectRank()`：`play()` 消耗一次重听额度；「滑块停在哪」（proposal）与已选档位分开记录，因为原生 range 控件没有空值，未作答必须能和「选了第一档」区分。
- `submit()` / `next()` / `reset()`：提交时校验作答是 1…n 的排列 → 判分 → 重播本题真实音频（`revealed`）；切题前先作废可能还在播的回放（`playToken`）并 `stop()`，最后一题答完结算并存档（`finished`），`reset()` 回到 `idle`。

`getState()` 与 `subscribe()` 给出同一个 `DrillViewState`：phase、spec、每个滑块的档位选项（是否已选、是否被占用）、能不能提交、判分明细、replaysUsed / replayLimit、isPlaying、本局统计与结算 summary，以及 `forge`——整局题库的真实音高与正确答案快照，答题中界面不显示音高，但出题结果必须可核查。

### Extension points

加难度档改 `DIFFICULTY_TIERS` 与 `DIFFICULTY_TIER_ORDER`（音域、跨度规则与 core 侧的显示名一起定义；平台显示什么名字由平台自己决定，Web 走 i18n 的 `tier.*`），`createDrillSpecForTier` 把档位与音数拼成规格，要一种新的跨度/音程约束才动 `PitchSpanPattern`；改出题分布改 `domain/services/exercise-generator.ts` 的 `enumerateWindows` 与 `sampleIndices`；换判分口径写一个 `Judge` 实现，走 `DrillRunner` 的话从 `DrillRunnerDependencies.judge` 注入；换音色或播放方式实现 `AudioPlayer`，换记录存储实现 `DrillRecordRepository`，两者都可以从 `DrillRunner` 的依赖注入——Web 端不装配 `DrillRunner`，但排序题的播放就是 `AudioPlayer` 端口在它之外的一个装配点（`apps/web/src/infrastructure/audio/core-audio-player.ts`）；换界面改平台自己的界面层——Web 端在 `apps/web/src/presentation/`（会话循环 `useSession.ts`、页面 `screens/`），core 侧可直接渲染的状态由 `application/view-model.ts` 组装。

新增一整种能力（绝对音高识别、参考音）没有现成端口可用：档位序列表达不了绝对音级，那要改 `Answer` 与判分口径。

每类形态的代码示例、判据与「功能 → 机制」表见[扩展形态参考](../../docs/extension-cookbook.md)。

### 采样映射与配置

Salamander 采样集是稀疏的：每 3 个半音只有一个采样（C / D# / F# / A），28 个文件覆盖 C1–A7（音高 −36…45）。`assignSample(pitch)` 取最近的采样，返回用哪个采样、变调几个半音、`playbackRate = 2^(detuneSemitones/12)`；整个采样范围内变调不超过 2 个半音，练习用的两个音域——C3–C5（`DEFAULT_RANGE`）与 C1–A7（`WIDE_RANGE`，即 `全音域` 档，等于采样覆盖的完整范围）——内不超过 1 个半音，覆盖钢琴 88 键中的 82 个音高，范围外的 A0–B0 与 A#7–C8 由 `assignSample` 夹回边界。[sample-map 的测试](tests/sample-map.test.ts)直接读 `apps/web/public/samples/piano/` 目录核对映射表与磁盘文件一致，两边无法各自漂移。[`domain/config.ts`](src/domain/config.ts) 集中其余可调参数：`DEFAULT_PLAYBACK` 为每音 1200 ms、音间留白 400 ms，一局 10 题（`DEFAULT_EXERCISE_COUNT`），每题重听上限 3 次（`DEFAULT_REPLAY_LIMIT`）。

</details>

-----

## Further Exploration

- [CONTEXT.md](../../CONTEXT.md) 与 [ADR 0001：领域核心与平台实现分离](../../docs/adr/0001-domain-core-separated-from-platform.md)——术语的唯一定义处，以及贫血模型、端口注入与「core 里出现一个浏览器 API 就算越界」的判据。
- [ADR 0002：用原生 Web Audio 而不是 Tone.js](../../docs/adr/0002-native-web-audio-over-tonejs.md)——采样映射为什么放在 core，播放器只做执行。
- Web 端的平台侧实现：[会话循环](../../apps/web/src/presentation/useSession.ts)、[采样引擎](../../apps/web/src/infrastructure/audio/piano-engine.ts) 与 [采样加载](../../apps/web/src/infrastructure/audio/piano-samples.ts)、[`AudioPlayer` 适配器](../../apps/web/src/infrastructure/audio/core-audio-player.ts)、[进度存档](../../apps/web/src/infrastructure/progress.ts)——注意 Web 现在不装配 `DrillRunner`：会话自己排课程节奏，排序题直接用 core 的出题与判分服务，但**播放走 core 的 `AudioPlayer` 端口**（适配器即 `core-audio-player.ts`，时序取自 core 的 `DEFAULT_PLAYBACK`），其余移植来的题型直接给采样引擎事件；`DrillRecordRepository` 在 Web 上还没有实现。原因与取舍见 [ADR 0003](../../docs/adr/0003-earpath-curriculum-in-web.md)。

-----

## Known Limitations and Deferred Work

- **只判相对位置**——包内只有 `createRankOrderJudge` 一种判分口径：不问「这是哪个音」，只问「谁比谁高」。
- **绝对音高识别与参考音刻意不提供**——判断听到的音具体是哪个音，需要音级刻度与练习前给出的锚点音，属于另一种能力；档位本身就不是绝对音高。
- **音程判断未实现**——`intervalBetween` 目前只用于反馈文案。判分器的扩展点已经留好：作答结构是档位序列，再加一种判分口径不需要改数据结构。
- **重听只能重放整题**——`play()` 重新播放本题全部音，没有「只重放某一个音」的能力，因此用户必须记住整串音。
- **记录只存本地**——没有服务端、没有账号；`DrillRecord` 由平台实现的 `DrillRecordRepository` 保存，换设备不会带走成绩。Web 端当前不装配这个端口，进度存在浏览器 localStorage 里（`apps/web/src/infrastructure/progress.ts`，键 `yuegan.progress.v1`），同样换设备不带走。
- **`DrillRunner.setSpec` 在一局进行中抛错**——`listening` / `answering` / `revealed` 三个阶段调用它会抛「一局练习进行中，不能更换规格」，换规格前必须先 `reset()`。
- **每道题最多 5 个音**——`MAX_NOTE_COUNT = 5`；音数再多，「一列一个音、一列里 n 个档位」的作答形式会迅速超出人能同时记住的范围。

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

- 改出题规则只改 `domain/services/exercise-generator.ts`，改判分口径只改 `domain/services/judge.ts`；不要在 `application/` 或界面里复制第二份规则。验证用 `pnpm test`（vitest run）与 `pnpm typecheck`（tsc -p tsconfig.json）。
- [`tests/`](tests/) 下 13 个文件、142 个测试（含 `tests/blind-play.test.ts`、`tests/open-repertoire.test.ts`、`tests/step-coach.test.ts`、`tests/chord-transitions.test.ts`、`tests/song-pack.test.ts` 与 `tests/musicianship-studio.test.ts` 对原版多轨 MIDI 无损解码/CC64 延音踏板/解剖学十指和弦手型/按小节动态切分与曲式分段、实时和弦级数与左右手触键教练、和弦转位指法与共同音平滑连接、人体工学指法引擎 v2、声明式 `SongPackSpec` 演奏编译器、中英纯文本简谱/ABC 记谱编译器、POP909 分轨识别、和声 X 光、全站 MIDI 乐理匹配、节奏生成/评估、配伴奏生成/匹配与 YIN-lite 人声音高估算的行为与性质验证）；关键的性质测试对每种音数与跨度组合各跑 200 轮、每轮 10 题，穷举校验音数、互不相同、跨度、音域与「答案必为排列」，平台实现用桩替换（`FakeAudioPlayer` 与确定性 LCG 是模板）。

</details>
