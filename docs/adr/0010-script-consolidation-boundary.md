# 脚本收拢只搬通用骨架，引擎命令行才是对外接口

迁入插件仓库的是**与预设无关的骨架**：从 `verify_v3_delivery.py` 拆出的通用判定（文件存在性、ffprobe 规格、R128 响度与真峰、帧差扫描），从 `scaffold_v3_project.py` 拆出的通用脚手架，`mix.py` 的响度核算，以及 `make_v3_transition_sheet.py` 的排版内核。留在 `chaoai-video-factory` 的是引擎本体与预设资产：`render.mjs`、`lib/*`、`review-desk/*`、`chaipian/`、`handbook/`、`brand/`。ChaoAI 专属阈值（55% 录屏占比、100% IP 在线、≤1.5s 静止、≤80ms 高亮、≤10ms 音效、-14.5 LUFS）随 Preset 走，不进通用判定。

插件对外部引擎只走**已存在的命令行契约**，不 import 其内部实现：`render.mjs --page --from --to --fps --workers --out`、`rv.cjs init|list|claim|show|reply|rerender`。这条边界让引擎可以独立演进，也让「收拢」不至于变成「复制一份引擎」。

## Considered Options

- **整体迁入插件仓库**：一次搬迁最省心，但会把 21 个在产项目依赖的引擎源码移出它们正在使用的路径，等于在别人出片途中改地基。
- **完全不迁，插件只做远端调用**：最安全，但通用骨架永远留在只有作者会用的仓库里，「开源通用」落空。

## Consequences

收拢必须在独立分支与独立 worktree 里完成，且在产 worktree（特别是 `ep-gemini-live-duplex-1`）一律只读，本轮不做任何搬迁。所有硬编码路径（`~/.orca/bots/video-creator/...`）改成由参数或环境显式注入，默认按当前 workspace 推导，绝不猜用户目录。搬迁前后要有一次「同一输入产出同一结论」的对拍，否则拆出来的通用判定与旧脚本的结论会悄悄分叉。
