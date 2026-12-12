# 声明式曲谱包规范（SongPackSpec v1）

`SongPackSpec v1` 是 `yuegan` 用于统一描述钢琴曲谱、节拍律动、强弱表现力与动态手型动画的纯 JSON 配置格式。
其校验器、预设库与统一演奏编译器住在 [song-pack.ts](../packages/core/src/domain/services/song-pack.ts)（纯 TypeScript，零浏览器 API，可跨 Web 与未来原生端复用）。

## 1. 为什么用配置文件驱动？

- **单一真相源**：`compileSongPack()` 一次性把配置编译为 `CompiledPerformance`，其中 `audioEvents`（示范与伴奏音频）与 `animationFrames`（动态双手动画）严格共享毫秒时间轴，彻底避免音画不同步。
- **零代码加歌**：无需改写 TypeScript，在盲听盲弹模块页点击导入 `.song.json`（或先导入 `.mid` 再点 `⬇ JSON` 导出微调）即可直接生成完整盲弹练习关卡。
- **可配置曲风表现力**：内置 `pop-ballad`、`baroque`、`classical`、`folk-rubato` 四套演奏预设，控制连奏比例（`legatoRatio`）、摇摆（`swing`）、句尾呼吸渐慢（`phraseEndRubato`）与强弱力度曲线。

## 2. 最小可用样板

```json
{
  "schemaVersion": 1,
  "id": "my-piece",
  "title": { "zh": "我的曲谱", "en": "My Piece" },
  "key": { "root": "C4", "mode": "major" },
  "meter": { "timeSig": "4/4", "bpm": 88, "beatUnit": "eighth" },
  "hands": "both",
  "performance": { "preset": "pop-ballad" },
  "phrases": [
    {
      "id": "p1",
      "cue": { "zh": "第 1 句", "en": "Phrase 1" },
      "steps": [
        { "lh": "C3", "rh": "G4", "dur": 0.5 },
        { "rh": "E4", "dur": 1.5, "articulation": "tenuto" },
        { "lh": ["F2", "C3"], "rh": "D4", "dur": 2, "restBefore": 0.5 }
      ]
    }
  ]
}
```

## 3. 核心字段速查

| 字段 | 说明 |
| --- | --- |
| `schemaVersion` | 固定为 `1` |
| `key.root` | 调性主音，支持 `"C4"` / `"F#4"` / `"Bb3"` 或 MIDI 整数（`21..108`） |
| `meter.bpm` | 每分钟四分拍数（`30..240`）；`beatUnit` 默认 `"eighth"`（`dur: 1` = 八分音符，`0.5` = 十六分音符） |
| `performance.preset` | `"pop-ballad"` / `"baroque"` / `"classical"` / `"folk-rubato"`，可叠加覆盖 `legatoRatio`、`swing`、`phraseEndRubato`、`velocity` |
| `steps[].rh` / `lh` | 单音或和弦数组（如 `["C4", "E4", "G4"]`），支持音名字符串、MIDI 号或 `{ "offset": 7 }` |
| `steps[].dur` | 拍长（必须 `> 0`）；可选 `restBefore` 插入句内休止拍 |
| `steps[].articulation` | `"legato"`（连奏）/ `"staccato"`（跳音）/ `"tenuto"`（保持重音） |
| `steps[].rhFinger` / `lhFinger` | 可选人工锁定指法（`1..5`），未指定时由 v2 人体工学引擎自动求解 |

## 4. 纯文本简谱、ABC Notation 与 POP909 直通接入

除了直接导入 `.song.json` 与 `.mid`，[jianpu.ts](../packages/core/src/domain/services/jianpu.ts) 的 `parseTextNotationToSongPack()` 还支持从开源文本谱库一键编译为 `SongPackSpec v1`：

- **中文数字简谱**：同时支持常见网络简谱（`1=C 4/4`、`5 3_ 5_ 1' -`、括号连音 `(55)`、延音线 `-`、附点 `.`、`RH:` / `LH:` 双手时间轴对齐）与 GitHub `ssb22/jianpu-ly` / `Francium-223/jianpu-db` 前缀时值语法（`q5 s6 1'`）。
- **英文 `ABC Notation`**：支持标准 `X:` / `T:` / `M:` / `L:` / `Q:` / `K:` 谱头、全部大小调与中古调式升降号、小节内临时升降号记忆（`^` / `_` / `=`）、切分 `>` / `<` 以及 `"Am"` 等双引号和弦记号自动提取左手低音伴奏。
- **GitHub `POP909` 分轨自动识别**：[midi-file.ts](../packages/core/src/domain/services/midi-file.ts) 的 `inspectMidiBytes()` 原生识别 `MELODY`（右手主旋律）、`PIANO`（左手钢琴伴奏）与 `BRIDGE`（副旋律），拖入 `.mid` 即自动配好双手声部。
