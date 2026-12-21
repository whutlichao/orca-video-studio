# 九个能力端口，Preset 只做绑定与阈值

内核只认九个 **Port**：`script`、`tts`、`avatar-gpu`、`render`、`audio-mix`、`qa`、`review-desk`、`delivery`、`hygiene`。每个 Port 的接口小到三件事：`probe()` 报可用性与不可用原因、`plan()` 把输入变成若干 **Job**、`run()` 执行一个 Job 并交出 **Stage Run**。**Provider** 是实现，**Preset** 只是「把哪个实现绑到哪个 Port + 用哪些 **Gate** 阈值」。

**Preset** 是一个独立目录包：`preset.json`（id、version、兼容的插件版本区间、Provider 绑定、Gate 阈值、模板引用）、`theme.json`、`templates/`、`gates/`。它从设置里声明的预设目录发现，因此第三方不必 fork 插件也能装自己的预设。

## Considered Options

- **把 Provider 直接写进 Preset**：预设更强，但两家预设想共用同一个「本地 ffmpeg 混音」就要各抄一份，且插件升级混音逻辑时抄件全部过期。
- **每个 Port 一个插件贡献点**：听起来最干净，但 Orca 的贡献点没有「可插拔 Port」这种原语，`contributes.skills` 还是保留位（本机 1.4.316 实测必须留空），只能落到运行时装载。

## Consequences

`render` 与 `review-desk` 的 Provider **不重写现有引擎**，只按已存在的命令行契约调用（`render.mjs` 的 `--page/--from/--to/--fps/--workers/--out`、`rv.cjs` 的 `init/list/claim/show/reply/rerender`）。外部引擎的命令行**就是**它的公开接口，插件不得 import 其内部实现，否则「收拢脚本」会变成「把引擎复制一份」。这条边界决定了 ADR-0010 的收拢范围。
