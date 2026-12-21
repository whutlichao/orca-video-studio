# Stage 状态机有七态，`stale` 与 `blocked` 必须分开

一个 **Stage** 的合法状态是 `pending`、`running`、`succeeded`、`failed`、`blocked`、`stale`、`skipped`。其中只有 `running` 是非终态；`blocked` 表示等人（例如等 Owner 审片），`failed` 表示存在需要修的错。`stale` 表示该 Stage 曾经成功、但其输入指纹此后变了，因此结论不再可信。

输入指纹取「本 Stage 声明的输入文件内容哈希 + Provider 版本 + Preset 版本 + 相关设置的规范化快照」四者的组合哈希，存进 **Stage Run**。上游任何一个 Stage 由 `succeeded` 变为 `running`，下游一律降为 `stale` 而不是直接清空，这样用户仍能看到「上次成功的结果」与「它已经过期」两件事。

## Considered Options

- **只用 `pending/running/done/error` 四态**：最省事，但「等人」会被迫记成 `error`，导致重试逻辑去修一个并不存在的错，也让「卡在人」在 UI 上与「坏了」无法区分。
- **把过期直接回退成 `pending`**：实现更简单，但会丢掉「这里曾经出过一版可用结果」这条信息，恰恰是长流程最需要的信息。

## Consequences

断点续跑从最后一个非 `stale` 的 `succeeded` 下游开始，重算指纹而不重跑已 `succeeded` 且指纹未变的 Stage。插件被禁用、worker 重启后必须能从存储里的 **Stage Run** 恢复，因为「插件禁用 = 队列停」是长驻进程选型带来的既有代价（见 ADR-0006）。
