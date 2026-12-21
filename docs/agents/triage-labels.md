# 分诊标签

本仓库用 5 个规范角色，全部已创建为真实 GitHub 标签。标签面本身是事实来源：本文只记录角色与标签的对应、谁打、何时摘。

| 角色 | GitHub 标签 | 颜色 | 含义 | 谁打 / 何时变 |
| --- | --- | --- | --- | --- |
| 可执行 | `ready-for-agent` | `#0E8A16` | 票已纵切到可被自主 agent 在单个上下文内完成，验收条目可判定 | 建票即打；agent 领走后保持到 PR 合并关闭 |
| 待分诊 | `needs-triage` | `#FBCA04` | 来源未定、粒度未切、验收未写 | 人新建原始需求时打；切成纵切片后换成 `ready-for-agent` |
| 等人 | `needs-human` | `#D93F0B` | 需要人类决定或动手：凭证、付费服务、第三方账号、人工审批、署名主体 | 遇阻塞升级时打；决定落盘后摘除 |
| 被阻塞 | `blocked` | `#B60205` | `Blocked by` 里的票尚未在主干结算 | 依赖未满足时打；上游合并后摘除，`Blocked by` 列表保留 |
| 不修 | `wontfix` | `#FFFFFF` | 决定不做 | 本仓库只用于「上游探测证伪后整组取消」这类合法取消，需在票内写明依据票号与 ADR |

## 与规范角色的映射关系

- 5 个角色与 5 个标签一一对应，没有别名、没有第二套命名。
- 标签只表达**状态**，不表达领域概念；里程碑（M0–M4、D1–D4）写在票标题里，不用标签表达。
- 仓库里另有 GitHub 默认标签（`bug`、`documentation`、`duplicate`、`enhancement`、`good first issue`、`help wanted`、`invalid`、`question`、`accessibility`）。它们不属于上述 5 个角色，本流程既不使用也不据此判断票的状态。

## 当前读数

- `2026-12-21T11:38:30Z`：`ready-for-agent` = **20** 张（R10 拆票产物，见 [../tickets/dag-index.md](../tickets/dag-index.md)）；`needs-triage` / `needs-human` / `blocked` / `wontfix` = 0 张。
- 复核命令：

```sh
gh issue list --repo whutlichao/orca-video-studio --state open --label ready-for-agent --limit 50
gh label list --repo whutlichao/orca-video-studio --limit 50
```

## 状态流转

```text
needs-triage ──切票──> ready-for-agent ──PR 合并──> closed
                            │
                            ├──依赖未结算──> blocked ──上游合并──> ready-for-agent
                            └──人类决策────> needs-human ──决定落盘──> ready-for-agent
                            └──探测证伪────> wontfix（整组合法取消，不视为失败）
```
