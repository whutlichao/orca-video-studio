# 议题跟踪方式

本仓库的实施票统一记在 **GitHub Issues**：`whutlichao/orca-video-studio`（默认分支 `main`）。一张票 = 一条**纵切切片**：可演示、可探测、可回退，窄但走通每一层。依赖关系写在票正文里，而不是留在对话或本地草稿里。

## 为什么用 GitHub Issues

- 每张票自带稳定的 `#N` 引用，PR、提交信息与评审都能直接指回票。
- 标签构成检索面（见 [triage-labels.md](./triage-labels.md)）。
- `gh` 命令行可脚本化：人、agent 与 CI 读的是同一套事实。

## 一张票的形状

正文固定四节：

| 小节 | 内容 |
| --- | --- |
| `Parent` | 来源 Spec 章节与里程碑（本轮源头是 `docs/spec/orca-video-studio-spec.md` §7.2，没有父 Issue） |
| `What to build` | 从用户或外部可观察角度描述这一刀端到端交付什么 |
| `Acceptance criteria` | 可机器判定或可实测的勾选条目 |
| `Blocked by` | 必须先在主干结算的票，逐条写真实 `#N` |

写作纪律：

- 不写具体源码文件名或代码片段来描述交付物——它们最先失真。Schema、状态转移、类型形状这类**决定性形状**可由 Spec 引用，不在票里复制。
- 每张票必须点名本里程碑的门禁（`orca plugin validate` / `check` / `test` / `shot` / `plugin dev hook`）或「实测读数」，并点名测试接缝（Spec §5 的 T1–T10）。
- 术语用 `GLOSSARY.md` 的规范词；`_Avoid_` 词不得出现在标题与验收条目里。外部实名字面量照抄：`projects/<slug>/`、`orca-plugin.json`、`deliveries/vN/`、`rv.cjs`、`state.json`。

## 依赖怎么表达

- **正文是权威**：`## Blocked by` 逐条写真实 `#N` 与票名，例如 `- #1 (M0-1 插件骨架与清单)`；无阻塞者写 `None (can start immediately)`。
- GitHub 的原生依赖关系（issue dependencies / sub-issues）只能作为附加视图，**不得**替代正文列表：正文列表在网页、API 与 diff 里都可读，原生关系一旦改版也不会让依赖信息消失。
- 建票按拓扑序（阻塞票先建），这样每条 `#N` 在落笔时就已真实存在，不需要占位符二次回填。
- 只给「必须在主干结算才算解除」的关系连边；同里程碑里可纯并行的工作不连边，避免把图连成假串行。

## 常用命令

```sh
# 清点：当前可执行的票
gh issue list --repo whutlichao/orca-video-studio --state open --label ready-for-agent --limit 50

# 查重：建票前确认没有同名或同切片
gh issue list --repo whutlichao/orca-video-studio --state all --limit 50

# 建票（一票一文件，正文用 --body-file，避免 shell 吃掉反引号）
gh issue create --repo whutlichao/orca-video-studio --title '<票号> <票名>' --body-file /tmp/<slug>.md --label ready-for-agent

# 读票（含标签与正文）
gh issue view <N> --repo whutlichao/orca-video-studio --json number,title,labels,body

# 结算：PR 正文写 Closes #N，合并即关闭
gh pr create --repo whutlichao/orca-video-studio --base main --head <branch> --title '<title>' --body-file /tmp/<pr>.md
```

## `ready-for-agent` 的含义

票已纵切到「单个上下文窗口内可完成」，且验收条目可判定。打上该标签即表示：不需要再向人确认粒度与阻塞边，agent 可以直接领走。它不代表票已排期，也不代表依赖已解除——依赖状态只看 `Blocked by` 与上游票是否已关闭。

## 结算与取消

- **结算**：实施分支的 PR 合并后由 PR 自动关闭票；不要手工提前关闭。
- **合法取消**：只有一种——上游探测判「能力不成立」导致整组作废（例：`D3` 不通过 ⇒ M2 组按 ADR-0007 取消，不视为失败）。取消时用 `wontfix` 关闭并写明依据票号与 ADR。
- **等人**：凭证、付费、第三方审批、署名主体这类人类决策，票保持打开，标签转 `needs-human` 或 `blocked`，不代为拍板。
