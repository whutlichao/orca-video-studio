# 长驻进程由插件 worker 宿主，`launchd` 降为可选的 Runner 适配层

本地 MCP 服务与后台队列都由插件 worker 托管：worker 在用户机器上以非沙箱 Node 进程运行，在 `127.0.0.1:4739` 起 MCP server、并在同一进程内跑队列调度。有 `statusBarItems` 的插件在其启用期间 worker 常驻，因此这个宿主天然可用。macOS 的 `launchd` 只作为**重型长任务**（Colab 轮询、整片渲染）的可选 **Runner** 实现：通过统一的 Runner 接口插入，而不是成为架构前提。

端口绑定失败必须显式报错并附上占用者信息，绝不静默换端口或抢占。

## Considered Options

- **全部外置守护进程**：长任务最稳，但 Windows 要另写计划任务、Linux 要另写 unit，跨平台维护成本落在「开源通用」这个目标上最不划算。
- **完全依赖 `launchd`**：等价于首版只支持 macOS，与「开源通用」直接冲突。
- **混合但反向（MCP 在 worker、队列在 `launchd`）**：队列最稳、MCP 最轻，但两套生命周期会制造两套取消与恢复语义。

## Consequences

「插件禁用 = 队列停」是这套选择的固有代价，因此 **Stage Run** 必须持久化、`running` 必须可重入（见 ADR-0004）。另一条已记录的代价：现有生产实践里 `setsid`/`nohup` 起的驱动会被 Orca run 回收，`launchd` 才跨 run 存活，所以重型任务仍建议落到 `launchd` 适配层，这条经验不是可选优化而是事实约束。

尚未实测的一条：worker 能否常驻 `listen()`。文档未禁止，但本轮为纯只读核查、未运行插件。因此实现必须把「监听成功」当作可失败的前置——监听失败时降级为「MCP 由外部 Runner 提供、worker 只做 UI 桥」，而不是把插件卡死。
