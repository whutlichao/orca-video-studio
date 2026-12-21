# MCP 表面只镜像 Stage 状态机，用 `video.` 前缀与资源 URI 兜住保留位

MCP 工具命名统一 `video.<verb>.<noun>`，例如 `video.episode.list`、`video.stage.run`、`video.review.pull`，前缀用于与用户自带的其它 MCP server 共存。工具集合**镜像 Stage 状态机**（列期、读状态、跑某 Stage、拉意见、跑验收），不按 Provider 暴露——否则每换一个 Provider 就要改一遍工具表。`contributes.mcpServers` 按实测只能声明 `url` 或 `command`+`args`+`env`，上限 16 个，实际只需要一个。

只读信息走 MCP Resource 而非工具：`video://episode/<slug>/descriptor`、`.../status`、`.../notes`。流程说明因为在 Orca 1.4.316 里 `contributes.skills` 仍是保留位（必须留空数组，不可构建），所以以 Resource `video://guide/workflow` 与 MCP prompt 的形式提供，而不是伪装成 skill。

## Considered Options

- **按 Provider 建工具（如 `video.h3.run`）**：对模型最直白，但把供应商名字写进了对外契约，换供应商就是破坏性变更。
- **只做工具、不做 Resource**：工具返回值里塞整份描述符，模型每次都要读全量；Resource 允许按需取子资源。
- **等 `contributes.skills` 开放再提供流程指引**：等于把首版的核心可用性挂在一个保留位上。

## Consequences

工具表一旦发布就是契约，新增只能加、不能改语义，所以 `video.stage.run` 的参数必须从一开始就带 `dryRun` 与 `stage` 名字符串，而不是为每个 Stage 各开一个工具。破坏性工具默认 `dryRun: true`（见 ADR-0009），模型必须显式关闭才会真正动手。若未来的 Orca 开放 `contributes.skills`，`video://guide/workflow` 的内容原样迁成 skill，URI 保留为兼容别名。
