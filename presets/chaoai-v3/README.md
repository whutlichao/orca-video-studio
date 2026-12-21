# ChaoAI V3 Preset — 独立发布说明

「超AI」V3 是 Orca Video Studio 的**第一个 Preset**，不是内核的一部分。本目录按
Spec §4.4 的包结构承载它，并**可以单独发布**：一个 Preset 有它自己的版本号、自己的兼容区间、
自己的发布节奏，不必跟着插件版本走。

> **当前状态**：本目录本次只交付这份发布说明。`preset.json`、`theme.json`、`templates/`、
> `gates/` 的数据文件随 Preset 落地票一起进仓，此处不预置空壳或占位内容 —— 一个空的
> `preset.json` 会让 `video.preset.validate` 报 `invalid-preset`，比没有更糟。

## 它只含数据

| 是 | 不是 |
| --- | --- |
| `preset.json`：身份、版本、兼容区间、Provider **绑定**、Gate 阈值、模板引用、附加别名、可关规则 | 任何二进制（图片、字体、音频、视频、`.node`、压缩包） |
| `theme.json`：画布色、字体栈、圆角、字幕样式等视觉令牌 | 任何可执行脚本（`.js`、`.mjs`、`.cjs`、`.sh`、`.py` 一律不许） |
| `templates/`：脚本模板、Shot 表模板、交付检查表（纯文本 / Markdown） | Provider 的实现代码 |
| `gates/`：Gate 定义（`id`、阈值、单位、严重度、证据来源） | 视觉组件包（`kit-chaoai-v3.js` 这类 48 KB 的组件包）与 `brand/` 本体 |

这条边界不是洁癖：Preset 一旦能带脚本，两家 Preset 就会各抄一份同样的实现，「换 Preset」
退化成「换一份代码」，插件也就没法再承诺「换 Preset 不改 Stage 名」。所以

- `preset.json.providers` **只做绑定**：`{ <portName>: { id, config } }`，`id` 必须是插件内置或
  已注册的 Provider，**不允许内联实现**。
- 视觉组件包不进 Preset 包（体量与文件数预算不允许）。需要时由
  `providers.render.config.kitPath` 指向它，路径由设置或参数注入，默认按当前 workspace 推导。
- 外部引擎只经**公开命令行契约**调用，插件不 `import` 引擎内部实现。

## 预期包结构

```text
presets/chaoai-v3/
  README.md        # 本文件：它是什么、怎么发、边界在哪
  preset.json      # 身份 + 版本 + 兼容区间 + Provider 绑定 + Gate 阈值 + 模板引用
  theme.json       # 视觉令牌
  templates/       # script-v3、Shot 表、交付检查表、开场与收尾文案规范（纯文本 / Markdown）
  gates/           # A1–A6 等 Gate 定义（数据）
```

`preset.json` 的字段与「未知键一律拒绝」纪律见 Spec §4.4.1；`gates/` 每个文件的门禁形状见
Spec §4.4.4。两者都以插件加载期的实际校验为准，本说明不复制字段表。

## 兼容区间

一个 Preset 要和两个版本打交道，因此 `preset.json` 必填两条区间，加载期做**三向验证**，
每条失败都有可读原因（Spec §4.4.2）：

| 检查 | 字段 | 不满足时 |
| --- | --- | --- |
| 描述符版本 | `compatible.descriptor`（如 `[1]`） | 拒绝把该 Preset 加载到这个 Episode |
| 插件版本 | `compatible.plugin`（如 `">=0.1 <1.0"`） | 列出双向区间，要求升级其一 |
| Episode 记录的 Preset 版本 | `version`（semver） | **不拒绝**：把该 Episode 的上游 Stage 标 `stale`，并在界面提示可升级 |

由此得到一个发布纪律：**改 Gate 阈值或模板语义就要升 `version`**，否则已采纳的 Episode 会
在没有任何提示的情况下继续用旧语义产出，而 `stale` 标记永远不会亮。反之，只改说明文字
不必升版本。

## 信任边界（明确声明，不是遗漏）

Preset 表面上是数据，但 `providers` 决定调用哪些命令行、`gates/` 决定验收阈值，因此
**安装一个 Preset 等价于信任它的作者**。插件不做签名验证、不做沙箱、不做权限隔离 —— 一旦
引入签名体系就需要密钥托管与分发方账号，首版用「显式告知 + 可见影响面」代替。

所以安装与启用时，界面必须列出：它将绑定的 Port 与 Provider、它会改的阈值（旧值 → 新值）、
它会加的附加别名、它的可关规则默认开关。用户显式确认一次；Preset 内容哈希变化时再次确认。
把 Preset 装进一个正在出片的 Episode 之前，请先看这份清单。

## Gate 阈值从哪来

A1–A6 的阈值集合（录屏占比 55%、IP 在线 100%、静止 ≤1.5s、高亮 ≤80ms、音效 ≤10ms、
-14.5 LUFS）与 `FULL_STAGE` / `BADGE_BR` / `BADGE_TR` 双态机位、F 型避让的判定参数，
来自既有生产脚本的实测结论。**阈值搬进 `gates/`，判定内核搬进插件**：

- 通用判定（能不能过）在插件里，同一组金标输入要和旧脚本对拍一致；
- 只属于「超AI」V3 的表示与文案留在本 Preset；
- 编号顺序以 `gates/` 的实际文件为准，Spec 只锁阈值集合与「每条 Gate 带
  `id` / `threshold` / `unit` / `severity` / `evidence`」这条形状。

## 许可证

与插件一致：SPDX 表达式 `MIT`，条款见仓库根 `LICENSE`。**版权署名主体待 Owner 确认**，
在它确定之前，本 Preset 也不填任何个人或组织名。
