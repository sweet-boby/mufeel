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
