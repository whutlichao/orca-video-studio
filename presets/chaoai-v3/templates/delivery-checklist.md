# 交付验收检查表（ChaoAI V3）

> **使用说明**：本检查表与 `gates/a1-a6.json` 一一对应。所有自动门禁（A1–A6）须以对应证据文件的实测输出为准，全部达标后方可进入人工复核（H1–H3）并放行交付。

## A1：真实录屏与素材规格核验

- **证据文件**：
  - `assets/manifest.json`
  - `assets/rec.mp4`
- **核对阈值**：
  - `dynamicRatio`（动态录屏出镜占比）：≥ `0.55`（55%）
  - `assetErrors`（缺失或超规格素材数）：≤ `0`
- **签收人**：`<素材/录屏负责人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

## A2：3D IP 全程在线、1:1正圆、全屏左卡指向与F型零碰撞核验

- **证据文件**：
  - `deliveries/render-v3-telemetry.json`
  - `deliveries/final-v3.mp4`
- **核对阈值**：
  - `onlineRate`（IP 在线率）：≥ `1`（100%）
  - `bannedStates`（禁用 IP 状态帧数）：≤ `0`
  - `fPatternErrors`（F 型区违规数）：≤ `0`
  - `collisions`（边界框碰撞数）：≤ `0`
  - `ipSpatialStd`（IP 窗口空间标准差）：≥ `8`
  - `ipMotion`（IP 窗口帧间运动量）：≥ `0.12`
- **签收人**：`<渲染/QA 负责人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

## A3：10fps 全片零废帧与运镜活跃度扫描

- **证据文件**：
  - `deliveries/final-v3.mp4`
- **核对阈值**：
  - `blackFrames`（黑帧数）：≤ `0`
  - `whiteFrames`（空白白帧数）：≤ `0`
  - `maxStaticSeconds`（最长静止时长）：≤ `1.5` 秒
- **签收人**：`<渲染/QA 负责人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

## A4：荧光笔与口播词级时间戳同步核验

- **证据文件**：
  - `deliveries/render-v3-telemetry.json`
  - `assets/ip/word_timestamps.json`
- **核对阈值**：
  - `maxSyncErrorMs`（荧光笔最大同步误差）：≤ `80` ms
- **签收人**：`<口播/渲染负责人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

## A5：拟音毫秒级卡点与零 BGM 母带声学核验

- **证据文件**：
  - `deliveries/mix-sync-report.json`
  - `deliveries/render-sfx-events.json`
  - `deliveries/final-v3.mp4`
- **核对阈值**：
  - `mappedRatio`（音效事件时间轴映射率）：≥ `1`（100%）
  - `peakErrorMs`（音效峰值最大对齐误差）：≤ `10` ms
  - `loudnessLufs`（综合响度区间，中心 -14.5 LUFS，带宽 ±0.55）：`-15.05` LUFS ≤ 实测值 ≤ `-13.95` LUFS
  - `truePeakDbtp`（真峰值）：≤ `-1.45` dBTP
  - `syntheticBgm`（合成 BGM 音轨数）：≤ `0`
  - `mixEburPass`（混音 WAV 响度报告通过标记）：精确等于 `1`
- **签收人**：`<音频混音负责人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

## A6：品牌一致性、禁用旧道具 Lint 与 Colab 零空挂核验

- **证据文件**：
  - `assets/brand-theme.v3.json`
  - `assets/manifest.json`
- **核对阈值**：
  - `bannedHits`（禁用旧道具命中数）：≤ `0`
  - `titleLength`（标题长度）：≤ `30` 字
  - `themeReferenced`（项目引用 Preset 主题标记）：精确等于 `1`
- **签收人**：`<制片/品牌审核人 & 自动门禁>`
- **结果**：`[ ] PASS / [ ] FAIL`

---

## 人工复核签收（H1–H3）

| 复核项 | 关注点 | 签收人 | 结论 |
| --- | --- | --- | --- |
| H1 | 文案：观点深度与真机说服力 | `<内容/文案审核人>` | `[ ] PASS / [ ] REVISE` |
| H2 | 脚本：四要素分镜意图与补录配合 | `<导演/脚本审核人>` | `[ ] PASS / [ ] REVISE` |
| H3 | 成片：品牌辨识度与视听爽感 | `<终审/Owner>` | `[ ] PASS / [ ] REVISE` |
