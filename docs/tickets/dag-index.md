# R10 票图索引（20 张纵切票）

> **skill 执行证据（顶部）**
>
> | 项 | 值 |
> | --- | --- |
> | skill 名称 | `to-tickets` |
> | 绝对路径 | `/Users/apple/.agents/skills/to-tickets/SKILL.md` |
> | 加载方式 | **直接读取（非原生调用）**——宿主未暴露 `/to-tickets` 斜杠命令，按任务约定回退读取全文并执行；未虚报为原生调用 |
> | 配套件 | 无；该 skill 正文自含 `<issue-template>`、纵切规则与「按依赖顺序发布」的要求 |
> | 执行模式 | 消费已定稿 Spec §7.2 的 20 行纵切输入，不重复向 Owner 提问粒度（Owner 已批准） |
> | 发布读数 | `gh issue create` 成功 **20/20**，失败 0；`gh issue list --state open --label ready-for-agent` = **20** |
> | 发布时刻 | `2026-12-21T11:37:12Z` – `2026-12-21T11:37:49Z`（UTC） |
> | 建票前置查重 | `gh issue list --state all --limit 50` 返回 `[]`（0 张既有 Issue），确认无重复票 |
> | 本轮边界 | 只建票与写这三份文档；未写业务源码，未改 `GLOSSARY.md` / `docs/adr/*` / `docs/grill/*` / `docs/spec/*` |

追踪器约定见 [../agents/issue-tracker.md](../agents/issue-tracker.md)，分诊标签见 [../agents/triage-labels.md](../agents/triage-labels.md)。

## 1. 20 张票的完整映射

| 票 | 里程碑 | Issue | `Blocked by`（真实 `#N`） | 首轮 frontier |
| --- | --- | --- | --- | --- |
| `M0-1` 插件骨架与清单 | M0 | [#1](https://github.com/whutlichao/orca-video-studio/issues/1) | None (can start immediately) | ✅ 唯一可立即开工 |
| `M0-2` Episode Descriptor 往返与迁移 | M0 | [#2](https://github.com/whutlichao/orca-video-studio/issues/2) | #1 | — |
| `M0-3` 控制台空态（5 Tab）+ 状态栏一项 | M0 | [#3](https://github.com/whutlichao/orca-video-studio/issues/3) | #1 | — |
| `D1` worker `listen()` 探测 | M1 准入 | [#4](https://github.com/whutlichao/orca-video-studio/issues/4) | #1 | — |
| `D2` `Image` 接受 `data:` 探测 | M1 准入 | [#5](https://github.com/whutlichao/orca-video-studio/issues/5) | #3 | — |
| `M1-1` 只读索引 | M1 | [#6](https://github.com/whutlichao/orca-video-studio/issues/6) | #2 | — |
| `M1-2` 采纳流程与备份幂等 | M1 | [#7](https://github.com/whutlichao/orca-video-studio/issues/7) | #6 | — |
| `M1-3` 七态状态机 + 指纹 + 断点续跑 | M1 | [#8](https://github.com/whutlichao/orca-video-studio/issues/8) | #2 | — |
| `M1-4` 串行队列 + 状态栏守卫 | M1 | [#9](https://github.com/whutlichao/orca-video-studio/issues/9) | #8、#3 | — |
| `M1-5` 八个 Port 落地 + `inline` Runner | M1 | [#10](https://github.com/whutlichao/orca-video-studio/issues/10) | #8 | — |
| `M1-6` A1–A6 Acceptance + 双轨唤起 Review Desk | M1 | [#11](https://github.com/whutlichao/orca-video-studio/issues/11) | #10、#5 | — |
| `D3` 面板内 `blob:` 视频探测 | M2 准入 | [#12](https://github.com/whutlichao/orca-video-studio/issues/12) | #11、#3 | — |
| `M2-1` 合并器（按 id） | M2 | [#13](https://github.com/whutlichao/orca-video-studio/issues/13) | #2 | — |
| `D4` 两视图并存 `merge` 探测 | M2 准入 | [#14](https://github.com/whutlichao/orca-video-studio/issues/14) | #13 | — |
| `M2-2` 原生审片台 | M2 | [#15](https://github.com/whutlichao/orca-video-studio/issues/15) | #12、#14、#13 | — |
| `M3-1` 4739 监听与端口冲突报错 | M3 | [#16](https://github.com/whutlichao/orca-video-studio/issues/16) | #4 | — |
| `M3-2` 工具表 + Resource + `video://guide/workflow` | M3 | [#17](https://github.com/whutlichao/orca-video-studio/issues/17) | #16 | — |
| `M3-3` 四条 hooks | M3 | [#18](https://github.com/whutlichao/orca-video-studio/issues/18) | #8 | — |
| `M4-1` 发布资产（README/封面/截图/图标） | M4 | [#19](https://github.com/whutlichao/orca-video-studio/issues/19) | #11、#15、#17、#18 | — |
| `M4-2` 包体预算核账 | M4 | [#20](https://github.com/whutlichao/orca-video-studio/issues/20) | #19 | — |

**首轮可执行 frontier：[#1](https://github.com/whutlichao/orca-video-studio/issues/1)（`M0-1`，无阻塞）。** 其余 19 张票各自至少有一条真实 `#N` 入边。

## 2. 无环校验

**方法**：把 20 个节点、27 条边读成邻接表跑 Kahn 拓扑排序；同时核验 (a) 每条边指向的票都真实存在、(b) 每条边都指向建票序号更小的票（先建阻塞票）、(c) 20 个节点全部被拓扑序吐出。任何一条不成立即判为环或非法引用。

**读数**（本地复跑于 `2026-12-21T11:38:30Z`）：

```text
nodes: 20 edges: 27
acyclic: True | topo order length: 20
topo order: M0-1(#1) -> D1(#4) -> M0-2(#2) -> M0-3(#3) -> D2(#5) -> M1-1(#6)
  -> M1-2(#7) -> M1-3(#8) -> M1-4(#9) -> M1-5(#10) -> M1-6(#11) -> D3(#12)
  -> M2-1(#13) -> D4(#14) -> M2-2(#15) -> M3-1(#16) -> M3-2(#17) -> M3-3(#18)
  -> M4-1(#19) -> M4-2(#20)
frontier round 1: M0-1(#1)
all nodes emitted: True
```

**结论**：依赖图严格无环（DAG），每条 `Blocked by` 都是真实存在的 `#N`。GitHub 原生 issue 依赖关系未使用；正文 `Blocked by` 列表是唯一权威表达（理由见追踪器约定）。

## 3. 建票顺序与命令

按拓扑序（阻塞票先建）逐张创建，20 张全部成功、无重复、无需回填占位符：

```sh
gh issue create --repo whutlichao/orca-video-studio \
  --title '<票号> <票名>' --body-file /tmp/<票号>.md --label ready-for-agent
```

创建序（Issue 号即创建序）：`#1 M0-1 → #2 M0-2 → #3 M0-3 → #4 D1 → #5 D2 → #6 M1-1 → #7 M1-2 → #8 M1-3 → #9 M1-4 → #10 M1-5 → #11 M1-6 → #12 D3 → #13 M2-1 → #14 D4 → #15 M2-2 → #16 M3-1 → #17 M3-2 → #18 M3-3 → #19 M4-1 → #20 M4-2`。

## 4. 每题点名的门禁与测试接缝

| 票 | 出口门禁 | 测试接缝 |
| --- | --- | --- |
| `M0-1` | `validate` + `check` + `test` + `shot` | T8、T10 |
| `M0-2` | `test`（T1 全绿） | T1 |
| `M0-3` | `shot`（双主题 × 360px + `--status-bar`） | T8、T10 |
| `D1` | 实测读数（命令 + 输出片段 + 时间） | — |
| `D2` | 实测读数（面板内 `Image`） | — |
| `M1-1` | `test`（扫描前后快照不变） | T9 |
| `M1-2` | `test`（幂等 / 备份 / 哈希不变） | T9 |
| `M1-3` | `test`（七态 + 指纹 + 续跑） | T2 |
| `M1-4` | `test` + `shot --status-bar`（`tone` 四态） | T3、T8、T10 |
| `M1-5` | `test`（每 Port 一条 `probe`/`plan`/`run`） | T3 |
| `M1-6` | `test` + `shot`（Queue / Acceptance 实数据） | T5、T6、T9、T10 |
| `D3` | 实测读数（播满 1 秒） | — |
| `M2-1` | `test`（`mockEditorHost`） | T7 |
| `D4` | 实测读数（`base` 取值与冲突表现） | — |
| `M2-2` | `shot --editor` 双主题 | T7、T10 |
| `M3-1` | `test` + 实测（`port_conflict` 含 pid/command） | T8 |
| `M3-2` | `test` + agent 实跑 list → status → Dry Run run | T3、T8 |
| `M3-3` | `plugin dev hook`（H1–H4 各 deny + pass 读数） | T6 |
| `M4-1` | `validate`（干净 clone）+ `shot`（发布用截图） | T10 |
| `M4-2` | 实测读数（`plugin inspect --json`） | — |

## 5. Owner 已拍板的注记（已写进对应票）

| 注记 | 落在哪张票 |
| --- | --- |
| `episode.video.json` 的 `schemaVersion: 1` 首版标为 **`1.x` 演进期（unstable）**，M1–M3 验证后再冻结对外稳定契约 | [#2](https://github.com/whutlichao/orca-video-studio/issues/2) |
| **MIT 版权署名主体**待 Owner 确认后再写入 LICENSE；本票不包含实际发布至 GitHub catalog | [#19](https://github.com/whutlichao/orca-video-studio/issues/19) |
| **D3 不通过则 M2 整组按 ADR-0007 合法取消，不视为失败**（审片永久留浏览器） | [#12](https://github.com/whutlichao/orca-video-studio/issues/12)、[#15](https://github.com/whutlichao/orca-video-studio/issues/15) |
| 严禁触碰 `chaoai-video-factory` 主工作树未提交改动、`ep-gemini-live-duplex-1` worktree、21 个既有 `projects/` 与任何 `deliveries/vN` | [#6](https://github.com/whutlichao/orca-video-studio/issues/6)、[#7](https://github.com/whutlichao/orca-video-studio/issues/7)、[#10](https://github.com/whutlichao/orca-video-studio/issues/10)、[#11](https://github.com/whutlichao/orca-video-studio/issues/11) |

## 6. 复核命令

```sh
# 计数必须为 20
gh issue list --repo whutlichao/orca-video-studio --state open --label ready-for-agent --limit 50 --json number,title

# 依赖边抽查（例：M4-1 应列出 #11、#15、#17、#18）
gh issue view 19 --repo whutlichao/orca-video-studio --json body -q .body

# 标签面
gh label list --repo whutlichao/orca-video-studio --limit 50
```
