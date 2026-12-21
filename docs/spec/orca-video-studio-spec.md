# Orca 视频工作流插件 · 实施规格（M0–M4）

> **票型**：`spec`　**门禁**：`G-spec`　**基线**：`main` @ `e28bab1`（R2 定稿）　**分支**：`r9-to-spec`
> **本轮性质**：纯规格文档。不含业务源码，不建 `orca-plugin.json`，不跑 `plugin create`，不触碰生产仓库与交付分区。
> **实测环境**：Orca `1.4.316`（macOS）。本 Spec 不重新回读 R2 的事实核查，直接消费其结论。
> **术语基线**：全文严格沿用 `GLOSSARY.md`（24 术语 / 5 组）的规范词；构建侧沿用 deep-module / 接缝（seam）词汇。

## 0. skill 执行证据（顶部）

| skill | 绝对路径 | 加载方式 | 说明 |
| --- | --- | --- | --- |
| `to-spec` | `/Users/apple/.agents/skills/to-spec/SKILL.md` | **直接读取（非原生调用）** | 宿主未暴露 `/to-spec` 斜杠命令，按任务约定回退读取其 `SKILL.md` 全文并执行；其 `agents/openai.yaml` 一并核对，无额外流程约束。 |
| 配套契约来源 | `orca skills get orca-plugin-authoring` 及 `references/{manifest,host-api,workflow,cli,testing}.md` | 只读查询 | 仅用于核对清单键名、`customEditors`/`statusBarItems`/`mcpServers`/hooks 的字段与 CLI 命令名；**未**重新做 R2 的事实核查。 |

**加载方式如实声明**：本轮为「直接读取」，不是原生调用。`to-spec` 正文要求「不重复访谈，只综合已有上下文」——R2 已完成全部 16 题的 Owner 复核，因此本轮未发任何 `orchestration ask`。

### 0.1 消费的 R2 输入清单

| 输入 | 位置 | 本 Spec 消费方式 |
| --- | --- | --- |
| `GLOSSARY.md` | 仓库根 | 24 个术语作为唯一词表；`_Avoid_` 词一律不用于该概念（详见 §7.3 术语纪律） |
| ADR-0001 开源优先 / Preset 架构 | `docs/adr/0001-*.md` | §4.4 Preset 包结构；§4.0 深模块边界；§7.3 `_Avoid_` 纪律 |
| ADR-0002 身份与能力下限 | `docs/adr/0002-*.md` | §4.5 插件清单声明；§4.4 预算 |
| ADR-0003 Episode Descriptor 唯一接缝 | `docs/adr/0003-*.md` | §4.1 字段表、`schemaVersion` 迁移、`.chaoai.json` 别名 |
| ADR-0004 七态与断点续跑 | `docs/adr/0004-*.md` | §4.2 状态机、`blocked` 必填字段、输入指纹、恢复规则 |
| ADR-0005 九 Port 与 Preset 打包 | `docs/adr/0005-*.md` | §4.3 Port 契约、§4.4 兼容区间 |
| ADR-0006 长驻进程归属 | `docs/adr/0006-*.md` | §4.3 三档 Runner、§4.6 4739 监听与回退 (c) |
| ADR-0007 媒体桥只搬字节 | `docs/adr/0007-*.md` | §4.5 媒体桥声明、§4.9 M1/M2 探测门 |
| ADR-0008 审片兼容与合并键 | `docs/adr/0008-*.md` | §4.8 `review/notes/N001/` 与 `merge(base, outside, mine)` |
| ADR-0009 红线分层 | `docs/adr/0009-*.md` | §4.7 分层表与三条实现约束 |
| ADR-0010 脚本收拢边界 | `docs/adr/0010-*.md` | §4.3 外部引擎只走命令行契约；§5 的 T5 对拍 |
| ADR-0011 只读索引与采纳 | `docs/adr/0011-*.md` | §4.8 索引与 adopt |
| ADR-0012 MCP 表面契约 | `docs/adr/0012-*.md` | §4.6 工具表、Resource、Dry Run |
| `docs/grill/r2-architecture-interview.md` §3 | 事实核查 | §4.5 / §4.6 的字段与上限取值来源 |
| 同上 §5.2 | 四项待实测 | §4.9 门禁条目与 §7.5 未决清单 |
| 同上 §6 | 七项衔接输入 | §4 的七个子节（映射见下表） |

### 0.2 R2 §6 七项衔接输入 → 本 Spec 章节

| R2 §6 | 内容 | 落点 |
| --- | --- | --- |
| 1 | 契约面：描述符字段表、七态与指纹、九 Port 三动词 | §4.1、§4.2、§4.3 |
| 2 | 包结构：`presets/<id>/` 字段与兼容区间、预算分配 | §4.4 |
| 3 | MCP 表面：工具表与 `video://` 资源、`dryRun` 语义 | §4.6 |
| 4 | 红线规则表：匹配式、`deny` 文案、`onError` 取值、软红线文案 | §4.7 |
| 5 | 里程碑门：M1 两条探测、M2 前置探测 | §4.9 |
| 6 | 迁移：`.chaoai.json` 别名读取与备份式迁移、「采纳」备份与幂等 | §4.1、§4.8 |
| 7 | 验收对拍：通用判定与旧脚本同输入结论一致 | §5 的 T5 |

（任务书另外要求落地的两项——21 个既有目录的索引/采纳、M0–M4 纵切——分别见 §4.8 与 §4.9。）

---

## 1. Problem Statement

**创作者（每周出一期，长流程跨好几天）**：一期视频的流程散落在终端历史、几个 Python 脚本和记忆里。跑到第三天忘了配音是否已经换过稿；改了脚本不知道下游哪些产物还算数；Orca 重启或 automation run 结束后，`setsid`/`nohup` 起的驱动约 5–6 分钟被回收（PPID 已为 1 也照杀），整片渲染白跑。查 GPU 时按名字 `pkill` 会把正在使用的 `run.sh` 连同子进程一起收掉，`finally` 立刻释放刚拿到的 L4；要判断是不是孤儿，还得手工比对 `colab sessions` 的 `[?]`、空的 `sessions.json` 与仍按 2.73/hr 计费的读数。**没有一处地方能回答「这一期现在到哪一步了」。**

**审片人（Owner 兼审）**：意见写在 `review/notes/N001/` 的原图与圈注图里，状态在 `state.json`，新意见在 `queue.jsonl`；这些历史意见正是「只重渲有意见的 Shot」的唯一依据，不能丢。但验收标准（录屏占比 55%、IP 在线 100%、静止 ≤1.5s、高亮 ≤80ms、音效 ≤10ms、-14.5 LUFS）目前埋在 `verify_v3_delivery.py` 的代码里，换一套视觉语言就要改脚本；「机器过了但没人看过」与「人看过了」在产物上无法区分。

**Agent 协作者**：它能读终端、能跑命令，却看不到「这一期处于哪个 Stage、哪个 Stage 在等人、Dry Run 会动哪些路径」。于是每一次协作都要人类先口述一遍状态，而 Agent 一旦猜错就直接写进生产目录。它也没有一个可读的流程说明——`contributes.skills` 在 1.4.316 是保留位（必须空数组、不可构建），流程知识无处挂。

**第三方 Preset 作者**：内核里的每一处判断都带着「超AI」的印记——暖曜工作室风配色、`FULL_STAGE`/`BADGE_BR` 双态机位、F 型避让、专属开场文案。想换一套表达只能 fork 整个插件；两家预设想共用同一个「本地 ffmpeg 混音」，就得各抄一份实现，插件升级后抄件全部不再成立。

**共同的结构性缺口**：没有单一接缝。外部引擎只被命令行字符串调用，主题硬编码在渲染组件包里，验收阈值是脚本文本，Workspace 里 21 个既有 `projects/<slug>/` 目录连一份机器可读的入口都没有。

## 2. Solution

做一个 Orca 插件 `video-studio`（显示名 “Orca Video Studio”，安装身份由来源派生为 `local.video-studio` 或 `<owner>.video-studio`），以 `execution: "trusted-worker"` 运行、申请最小五项权限、把 MCP server 起在 `127.0.0.1:4739`，并把上述缺口收成九个深模块：

1. **Episode Descriptor 是唯一公开接缝**：一期视频只有一个文件 `episode.video.json`，只写 `schemaVersion` 与对其它产物的相对路径引用，不内嵌内容。目录布局、别名、备份、schema 迁移全部藏在其后。
2. **七态 Stage 状态机**区分「等人」（`blocked`）与「有错」（`failed`），并用输入指纹把「曾经成功但已不可信」（`stale`）保留为独立状态——长流程最需要的信息是「这里出过一版可用的」。
3. **九个能力 Port**（`probe()`/`plan()`/`run()`）把「用什么手段」挡在三个动词之后；**三档 Runner**（`inline`/`launchd`/`manual`）把「怎么长跑」挡在 `start`/`poll`/`cancel`/`recover` 之后。
4. **Preset 是独立目录包**（`preset.json`/`theme.json`/`templates/`/`gates/`），ChaoAI V3 只是 `presets/chaoai-v3/`；Provider 是实现、Preset 只做绑定与阈值。
5. **控制台 5 Tab**（Episodes / Pipeline / Queue / Acceptance / Settings）＋左侧状态栏队列读数，让人在一个地方看到全貌。
6. **M1 双轨审片**：播放与圈注留在**真浏览器**里的 Review Desk（`shell.openExternal` 打开 4736），面板只做控制台、队列、Acceptance 与 `data:` 帧缩略图——因为插件帧被强制走本地代理且 CSP 不允许任何外部 origin，Media Bridge 只能搬字节。M2 才把审片原生化，且必须先用一次真实探针证明面板内 `blob:` 视频可播。
7. **M3 的 agent 表面**：`video.<verb>.<noun>` 工具镜像 Stage 状态机（不按 Provider），只读信息走 `video://` Resource，流程指引以 `video://guide/workflow` 兜住保留位；破坏性工具默认 `dryRun: true`。
8. **红线分两层**：通用硬红线编译进插件、`onError: "deny"`、不可关；Preset 规则以数据给出、用户可关、`onError: "pass"`；软红线只警告。
9. **对既有数据零破坏**：首次接入只读索引（带「这是猜的」标记），写入只有逐期显式「采纳」一条路径，触碰前先备份，`deliveries/vN/` 任何情况下不改写。

M0–M4 五个纵切里程碑把上述九块按「可演示、可探测、可回退」切开，每段都有明确的准入与出口门禁（§4.9）。

四类视角下它分别意味着什么：

| 视角 | 交付后得到什么 |
| --- | --- |
| 创作者 | 一个地方看全貌（5 Tab + 状态栏）；改一条意见只 Rerender 受影响 Shot；Orca 重启不丢进度；GPU 不会被双跑计费 |
| 审片人 | Acceptance 一处看全 Gate 与人工复核项；意见与圈注留在既有的 `review/notes/` 形态里；M2 探测通过后可在编辑器内圈注 |
| Agent 协作者 | `video.*` 工具 + `video://` Resource 能自己读状态、跑 Stage；默认 Dry Run；`blocked` 带 `unblockedBy` 可转成对人的请求 |
| 第三方 Preset 作者 | 挂目录即被发现，只做绑定与阈值；不必 fork 插件；安装时被明确告知信任边界与影响面 |

---

## 3. User Stories

1. 作为创作者，我想从控制台新建一期 Episode 只填标题与 Preset，得到 `episode.video.json` 与九行 `pending` 的 Stage 表，以便不用先想清楚目录结构就能开工。
2. 作为创作者，我想在新建时若目标目录已有同名 `slug` 就拒绝并说明原因，以免误伤同名的既有物料。
3. 作为创作者，我想让插件首次接入时**只读**扫描 `projects/<slug>/`（21 个目录）且不写回任何文件，以便先看清有什么再决定动谁。
4. 作为创作者，我想在索引里看到每条是「声明的」「别名的」还是「猜的」，以便知道哪些结论需要人工确认。
5. 作为创作者，我想纠正一条错误的启发式归类并让它被记住，以免每次重扫都要重来。
6. 作为创作者，我想对某一期显式「采纳」，让插件生成 Episode Descriptor 并对将被触及的文件留备份，以便零风险接入旧物料。
7. 作为创作者，我想让「采纳」可重复执行且第二次起结果不变（幂等），以免重复点击产出第二份描述符。
8. 作为创作者，我想让索引不收录 `.cache`、抽帧缓存与 `douyin-mg-template` 一类模板目录，以免索引随缓存膨胀而失真。
9. 作为创作者，我想把既有 `deliveries/vN/` 当作只读证据查看，以便任何操作都不会改写已交付快照。
10. 作为创作者，我想在 Episodes Tab 按 Preset、Stage State、是否已采纳筛选，以便在 21 期里迅速找到要动的那一期。
11. 作为创作者，我想在 Pipeline Tab 看到每个 Stage 的 Stage State、输入指纹与上次成功时间，以便判断该重跑谁。
12. 作为创作者，我想在 Pipeline Tab 一键只重跑一个 Stage，以便不为一条意见重做整期。
13. 作为创作者，我想在 Queue Tab 看到 `tts` 与 `avatar-gpu` 两条串行队列的排队、占用与阻塞原因，以便知道还要等多久。
14. 作为审片人，我想在 Acceptance Tab 看到机器 Gate 与人工复核项并列在同一处，以便一次看完还差什么。
15. 作为创作者，我想在 Settings Tab 管理 Preset 目录、`projects` 根与配置项默认值，以免手工编辑文件。
16. 作为创作者，我想让面板在 360px 窄边栏与明暗两个主题下都可读可用，以便侧边栏常开而不遮内容。
17. 作为创作者，我想让 `tts` 与 `avatar-gpu` 的 Stage Run 在机器级串行、一次只跑一个 Job，以免同时占两份 GPU 计费。
18. 作为创作者，我想在状态栏左侧常显队列读数（如 `TTS 1/3 · GPU 0/1`），以便不看面板也知道有活。
19. 作为创作者，我想在队列里存在 `blocked` 的 Stage 时让状态栏变色并在 tooltip 写出 `reason`，以免把「等人」误读成「在跑」。
20. 作为创作者，我想在插件被禁用再启用后队列从持久化的 Stage Run 继续，而不是从头来。
21. 作为创作者，我想在发现 `running` 但 Runner 句柄丢失时被要求先 `recover` 或 `cancel`，以免同一 Stage 双跑并重复计费。
22. 作为创作者，我想点击状态栏项直达 Queue Tab，以便一步到位。
23. 作为审片人，我想对一期跑 Acceptance 得到 A1–A6 六类 Gate 的逐条读数与证据位置，以便判断能否交付。
24. 作为审片人，我想在 Gate 未通过时看到阈值、实测值与差值，以便知道差多少而不是只知道不过。
25. 作为审片人，我想在机器 Gate 全过但人工复核项未签时让 Acceptance 结论不能标为通过，以免把「没看」记成「看过」。
26. 作为审片人，我想让 Gate 阈值来自 Preset 而不是插件代码，以便换 Preset 就换验收标准。
27. 作为团队维护者，我想让拆出的通用判定与旧 `verify_v3_delivery.py` 在同一输入上结论一致，以便放心替换旧脚本。
28. 作为审片人，我想让 Acceptance 结论落在 Episode 目录之外的插件存储里，以便不与 Delivery 混在一起、也不受清理影响。
29. 作为创作者，我想让整片渲染拆成按 Shot 区间的 Job，以便失败只重跑一个区间。
30. 作为创作者，我想让 `mix` Stage 在 `render` 未 `succeeded` 时不允许开跑，以免混出一条静音轨却记为通过。
31. 作为创作者，我想让渲染 Job 默认进 `inline` 档、超出预算自动落 `launchd` 档，以便不必自己判断该用哪档。
32. 作为创作者，我想让重型 Job 在 Orca 重启后仍由 `launchd` 继续并被重新认领，以免重启即报废整片渲染。
33. 作为运维者，我想在用不了 `launchd` 的平台上收到一条可粘贴的 `manual` 命令，以便全平台仍能出片。
34. 作为创作者，我想从面板一键在真浏览器打开 Review Desk 的 4736，以便播放与圈注不受面板沙箱限制。
35. 作为审片人，我想在面板里看到 `data:` 帧缩略图并点开真浏览器看原图，以便先粗扫再细看。
36. 作为审片人，我想在 Review Desk 里圈注并提交 Note，插件下次读取即看到，以便不换工具。
37. 作为审片人，我想让面板不尝试直连 4736 而由 worker 读字节回传，以便不撞沙箱与 CSP。
38. 作为审片人，我想在 M2 原生审片台里让两视图并存时的三方合并按 Shot 的 `id` 与 Note 的 `id`，以便外部写入不覆盖我的草稿。
39. 作为审片人，我想让同一条 Note 编号永不复用、删除不重排，以便历史意见与 Rerender 记录始终对得上。
40. 作为审片人，我想在 M2 前置探测不通过时让审片永久留在浏览器且这不算失败，以便不让一个未验证能力挡住发布。
41. 作为 Agent 协作者，我想用 `video.episode.list` 与 `video://episode/<slug>/status` 读出某期处于哪个 Stage，以便不必让人类复述。
42. 作为 Agent 协作者，我想在调用 `video.stage.run` 时默认 Dry Run，必须显式 `dryRun: false` 才动手，以便误触发不动生产。
43. 作为 Agent 协作者，我想让 `video.delivery.publish`、`video.review.rerender`、`video.hygiene.clean` 在 Dry Run 下返回将要改的路径与 Job 清单，以便先给人看再决定。
44. 作为 Agent 协作者，我想读 `video://guide/workflow` 得到 Stage 顺序、七态含义与 Dry Run 约定，以便不必凭空猜流程。
45. 作为 Agent 协作者，我想在需要人的 Stage 上拿到 `blocked` 与 `unblockedBy` 而不是 `failed`，以便把它转成对人的请求而不是当成错误重试。
46. 作为第三方 Preset 作者，我想把自己的 Preset 目录挂进设置就被发现，并看到兼容性与冲突报告，以便不必 fork 插件。
47. 作为第三方 Preset 作者，我想在安装时被明确告知「Preset 等同被你信任的作者代码」以及它会绑定哪些 Port、改哪些阈值，以便知道自己在同意什么。
48. 作为团队维护者，我想让内置硬红线拒绝写 `deliveries/vN`、拒绝跨 workspace 写入、拒绝 `rm -rf /`、拒绝强推已推送分支，且这些关不掉，以便把不可逆损失拦在产生之前。
49. 作为团队维护者，我想让软红线只警告（按名字 `pkill`、未核 `0.00/hr` 就宣告释放、`setsid`/`nohup` 起长驱动）并附建议命令，以便不阻塞正常操作。
50. 作为团队维护者，我想让 Preset 规则可逐条关闭且关闭状态被记录，以便在受控情况下放宽而不失审计。
51. 作为创作者，我想让 `hygiene` Stage 只删可再生缓存、先列清单与体积，且永不触碰 `deliveries/` 与 `review/notes/`，以便腾空间不伤数据。
52. 作为创作者，我想在 4739 被占用时收到带占用者 PID 与命令的显式报错而不是静默换端口，以便自己决定怎么处理。
53. 作为维护者，我想在 M0 结束时能装上一个空壳插件并通过 `orca plugin validate` / `check` / `shot`，以便尽早暴露清单与运行时问题。
54. 作为维护者，我想在 M1 结束时在一期真 Episode 上跑通 5 Tab、串行队列、A1–A6 Acceptance 与唤起 Review Desk，以便第一个可用版本可交付。
55. 作为维护者，我想让 M2 只在探测通过后才做，且探测结论被记录成门禁证据，以便不把未验证能力写进对外承诺。
56. 作为维护者，我想在 M4 结束时包体在 2,000 文件 / 50 MiB 以内且发布资产齐备，以便可以对外开源。

### 3.1 覆盖对照

| 要求覆盖的主题 | User Stories |
| --- | --- |
| 新建 Episode | 1、2 |
| 只读索引 | 3、4、5、8、9 |
| 采纳旧目录 | 6、7 |
| 控制台 5 Tab | 10、11、12、13、14、15、16 |
| TTS/GPU 串行队列与状态栏守卫 | 17、18、19、20、21、22 |
| A1–A6 渲染混音验收 | 23、24、25、26、27、28、29、30、31、32、33 |
| 双轨媒体桥 | 34、35、36、37 |
| M2 原生审片台三方合并 | 38、39、40 |
| MCP 工具与 Resource | 41、42、43、44、45 |
| Preset 目录包安装与冲突检测 | 46、47、50 |
| 分层红线 Hooks | 48、49 |
| 安全清理 | 51 |
| 端口冲突 | 52 |
| M0–M4 全里程碑 | 53、54、55、56 |

---

## 4. Implementation Decisions

### 4.0 接缝与模块深度（先定骨架）

对外**唯一**公开接缝是 Episode Descriptor（ADR-0003）。它之下是九个深模块，接口一个比一个窄，藏的东西一个比一个多：

| 深模块 | 窄接口 | 藏在其后的复杂度 |
| --- | --- | --- |
| Episode Descriptor 读写器 | `read(dir)` / `migrate(dir, {backup})` / `write(dir, d)` | 目录布局、别名解析、备份命名、`schemaVersion` 迁移、相对路径越界拒绝 |
| Stage 状态机 | `transition(state, event) → state` | 七态合法性、`stale` 沿下游传递、指纹重算、`blocked` 必填字段 |
| Port 契约（九个） | `probe()` / `plan()` / `run()` | Provider 选择、重试、超时、配额与货币、产物命名、Gate 采集 |
| Runner | `start` / `poll` / `cancel` / `recover` | `inline`/`launchd`/`manual` 三档、20s 分片退避、重启认领 |
| Preset 加载器 | `discover()` / `validate()` / `bind()` | 包结构、兼容区间、冲突检测、信任边界 |
| 判定内核 | `evaluate(inputs, gateIds) → GateResult[]` | ffprobe 规格、R128 响度与真峰、帧差扫描、与旧脚本对拍 |
| 红线判定器 | `decide(event) → {verdict, notice}` | 匹配式、2s 预算、先判定后通知、两层规则合并 |
| 索引器 | `index(root) → IndexEntry[]` | 发现顺序、`confidence`、排除规则、纠正持久化 |
| 合并器 | `merge(base, outside, mine) → {merged, conflicts}` | 按 id 合并、编号只增、冲突表示 |
| MCP 表面 | 20 个工具 + 5 个 Resource | 全部落在上表模块之后，自身不含业务判断 |

接缝数量纪律：**一个公开接缝 + 一个测试接缝**（插件入口：`mount` / `mountWorker` / `mockEditorHost` / `orca plugin dev hook` / `orca plugin shot`）。内层只允许两个纯函数模块单独测试——判定内核与合并器——因为它们是对拍对象与合并前提。

**Stage 名与 Port 名分开**（新增决定，理由见 §4.3）：Stage 名进描述符、是契约；Port 名是内核契约。两者 1:1，但命名不同，因为 Preset 可以换 Port 的 Provider，不能改 Stage 名。

### 4.1 Episode Descriptor 契约、`schemaVersion` 迁移与旧别名（ADR-0003 / R2 §6.1、§6.6）

文件名固定 `episode.video.json`。选它的直接理由是 Orca 的自定义编辑器优先级规则：`.json` 被 Orca 自己接管、永远只作为可选视图；更长后缀 `.video.json` 不在该名单内，**默认可视化打开**。若用纯 `.json`，审片视图永远需用户手切。

#### 4.1.1 字段表

| 字段 | 类型 | 必填 | 约束与语义 |
| --- | --- | --- | --- |
| `schemaVersion` | integer | 是 | 首版 `1`；迁移与验证的唯一版本源 |
| `slug` | string | 是 | kebab-case，全局唯一；与目录名解耦，允许目录名不同 |
| `title` | string | 是 | 显示名，可中文 |
| `preset` | `{ id, version }` | 是 | 绑定的 Preset 与它当时的版本 |
| `paths.script` | string | 是 | 脚本正稿的相对路径 |
| `paths.shots` | string | 是 | Shot 与时间区间定义的相对路径 |
| `paths.timeline` | string | 否 | 渲染入口页面的相对路径 |
| `paths.assets` | string | 否 | Asset Manifest 的相对路径 |
| `paths.review` | string | 否 | Review Desk 目录，默认 `review/` |
| `paths.deliveries` | string | 是 | `deliveries/` 根；`vN` 为其下不可变分区 |
| `stages` | `map<StageName, StageRecord>` | 是 | 只记 Stage State 与 `runId`/`fingerprint`，不记产物字节 |
| `settings` | `map<string, scalar>` | 否 | 该 Episode 覆盖上述默认值的快照 |
| `aliases` | string[] | 否 | 只读回填：该描述符曾用过的旧文件名 |
| `adoptedFrom` | `{ path, at }` | 否 | 「采纳」来源目录与时间，仅审计用 |

**相对路径纪律**：`paths.*` 禁止绝对路径、禁止 `..` 段；解析后必须仍在该 Episode 目录内，否则 `read()` 拒绝加载（`kind: "path-escape"`）。这条纪律同时是硬红线 H2（跨 workspace 写入）的第一道闸。

决定性形状（精简自设计推演，不贴实现）：

```jsonc
{
  "schemaVersion": 1,
  "slug": "ep-2026-03-launch",
  "title": "三月发布",
  "preset": { "id": "chaoai-v3", "version": "3.0.0" },
  "paths": {
    "script": "script.md",
    "shots": "shots.json",
    "timeline": "index.html",
    "assets": "assets.manifest.json",
    "review": "review/",
    "deliveries": "deliveries/"
  },
  "stages": {
    "render": { "state": "stale", "runId": "run-7f3a", "fingerprint": "sha256:1b9e…" }
  }
}
```

#### 4.1.2 `schemaVersion` 迁移规则

| 读到的版本 | 读取行为 | 写入行为 |
| --- | --- | --- |
| `1`（当前） | 直接加载 | 直接写 |
| `> 1` | 拒绝，`error.code: "descriptor-too-new"`，文案指明需要的插件版本 | 拒绝 |
| 缺失 | 视为 `0`，按别名读法试加载并标警告 | 拒绝，必须先 `migrate` |
| `.chaoai.json` 别名 | **只读**加载，界面标「已弃用的扩展名」 | 不写 |

**备份式迁移**（不允许原地静默改写）：
1. `migrate(dir)` 先把原文件复制为 `<原文件名>.bak-<ISO8601>`，**只复制不删除**。
2. 写入新文件名 `episode.video.json`，并在 `aliases` 里回填旧文件名。
3. 原文件保留原样（可被用户手工删除）；下次 `read()` 见到旧文件且新文件已存在时，只告警不重复迁移。
4. 迁移是显式动作（UI 按钮或 `video.episode.migrate`），不在任何自动路径里发生。

**别名纪律**：`*.chaoai.json` 只读不写。第三方 Preset 只能在 `preset.json.aliases` 里声明**附加**别名（仍只读），不得新增第二套主格式。

### 4.2 七态 Stage 状态机、`blocked` 必填字段、输入指纹与断点续跑（ADR-0004）

#### 4.2.1 七态

| Stage State | 终态 | 语义 | 允许的下一状态 | 谁写 |
| --- | --- | --- | --- | --- |
| `pending` | 是 | 还没跑过，或上游已就位但本 Stage 尚未开始 | `running`、`skipped`、`blocked` | 状态机 |
| `running` | **否**（唯一非终态） | 有活动 Job | `succeeded`、`failed`、`blocked` | Runner 回调 |
| `succeeded` | 是 | 有 `runId` + `fingerprint` + `outputs` | `stale`、`running`（强制重跑） | 状态机 |
| `failed` | 是 | 有错要修，必带 `error{kind, message, at}` | `running`、`pending`（人清错后） | 状态机 |
| `blocked` | 是 | 等**人**，不存在需要修的错 | `pending`、`running` | 状态机 |
| `stale` | 是 | 曾成功、输入指纹已变，保留 `lastGoodRunId` + `staleSince` + `upstreamChanged[]` | `running`、`pending` | 状态机 |
| `skipped` | 是 | 本期不适用，必带 `skipReason` | `pending` | 状态机 |

决定性类型形状：

```ts
type StageState =
  | { state: 'pending' }
  | { state: 'running'; startedAt: string; runnerId?: string }
  | { state: 'succeeded'; runId: string; fingerprint: string; outputs: OutputRef[] }
  | { state: 'failed'; error: { kind: string; message: string; at: string }; interrupted?: boolean }
  | { state: 'blocked'; reason: BlockReason; unblockedBy: string; since: string }
  | { state: 'stale'; lastGoodRunId: string; staleSince: string; upstreamChanged: string[] }
  | { state: 'skipped'; skipReason: string };

type OutputRef = { path: string; bytes: number; sha256: string };
```

`BlockReason` 只取机器可辨的少数值：`human-review`（等审片）、`owner-credential`（等凭证）、`quota`（等配额或计费窗口）、`external-approval`（等第三方审批）。**凭证与付费一律不代办**，只把 Stage 置 `blocked` 并升级给人。

`unblockedBy` 是机器可读的解除谓词字符串（如 `acceptance.approved`、`gate:lufs>=-14.5`、`quota.resets_at<now`），供 Agent 与 UI 判断「还差什么」，不允许自由文本。

#### 4.2.2 输入指纹

```text
fingerprint = sha256(canonical({
  inputs:   [ {path, sha256} … ]   // 按 Stage 声明的输入集合，路径升序
  provider: { port, id, version }
  preset:   { id, version }
  settings: normalizedSnapshot      // 仅该 Stage 白名单键，不含绝对路径
}))
```

规则：
- 输入取 §4.1 的 `paths.*` 引用，**内容哈希**而不是 mtime。
- 输入文件缺失 → `failed{kind:"missing-input"}`，不当作指纹变化。
- `preset.version` 变 → 全部 Stage 转 `Stale`（视觉与阈值可能整体改变）。
- `settings` 规范化：数字转十进制字符串、布尔转 `true/false`、`null` 保留、键排序；禁止写入时间戳类字段。
- `skipped` 对下游的指纹贡献是常量，不因上游 `skipped` 而把下游变 `Stale`。

#### 4.2.3 断点续跑

1. **传播**：任一上游 Stage 由 `succeeded` 转 `running`，其下游闭包内所有 `succeeded` 一律降为 **Stale**（保留 `lastGoodRunId`），不清空。
2. **恢复点**：从 `pending`/`failed`/`stale` 中取最早的一个，重算其指纹；若与既有 `succeeded` 记录的指纹相同则跳过（幂等）。
3. **`running` 重启**：有 `runnerId` 且 `Runner.recover()` 返回句柄 → 继续观察；认不回 → `failed{interrupted:true}`，提示「可能已在外部继续运行，先用 `manual` 档核对」，**不允许直接再入队**（防双跑计费）。
4. **`noop`**：同一 `(slug, stage, fingerprint)` 已有 `succeeded` 的 Stage Run 时，`plan()` 返回 0 Job 且 `state: "noop"`，除非显式 `force: true`。

### 4.3 九个能力 Port 与三档 Runner（ADR-0005、ADR-0006）

#### 4.3.1 三动词契约

```ts
interface Port<Input, Job, Result> {
  probe(): Promise<ProbeResult>;               // { ok: true } | { ok: false; reason: string; remedy?: string }
  plan(input: Input, ctx: PlanContext): Promise<Plan>;   // { jobs: Job[]; gates: GateSpec[] }
  run(job: Job, ctx: RunContext): Promise<Result>;       // Result → StageRunResult
}

type RunContext = {
  stageRunId: string;
  signal: AbortSignal;
  dryRun: boolean;
  runner: Runner;
  onProgress(p: { done: number; total: number; note?: string }): void;
};

type StageRunResult =
  | { state: 'succeeded'; fingerprint: string; outputs: OutputRef[]; metrics?: Record<string, number> }
  | { state: 'failed'; error: { kind: string; message: string } }
  | { state: 'blocked'; reason: BlockReason; unblockedBy: string };
```

接口宽度只有三个动词，深度在于其后：Provider 选择、重试与退避、超时、配额与货币、产物命名、Gate 采集。按**能力**而非供应商命名，因此换供应商不破坏契约——这是本轮最重要的 deep-module 决定。

#### 4.3.2 九个 Port、Stage 名映射与默认档位

| Port | Stage 名 | Job 粒度 | `probe()` 报什么 | 默认 Runner 档 | 里程碑 |
| --- | --- | --- | --- | --- | --- |
| `script` | `script` | 每 Episode 一个 | 模板可用性、必需段落是否声明 | `inline` | M1 |
| `tts` | `voice` | 每分句批次 | 语音服务可达性、额度、音色可用性 | `inline` / `manual` | M1 |
| `avatar-gpu` | `lip-sync` | 每 Shot 或每批 | `colab sessions` 可读、`Active assignments` 读数、`0.00/hr` 可核 | `launchd` + `manual` | M3 |
| `render` | `render` | 每 Shot 区间 | 外部引擎入口可执行且参数表匹配 | `inline` → `launchd` | M1 |
| `audio-mix` | `mix` | 每 Episode 一个 | ffmpeg 与响度工具存在、目标音轨可读 | `inline` | M1 |
| `qa` | `qa` | 每 Gate 组 | ffprobe / 响度 / 帧差工具存在 | `inline` | M1 |
| `review-desk` | `review` | 每 Note / 每 Rerender | `rv.cjs` 子命令可用、`127.0.0.1:4736` 可达（**worker 侧**，非插件帧） | `manual` | M1 |
| `delivery` | `delivery` | 每版本一个 | 目标分区可写且为空、上游产物齐全 | `inline` | M1 |
| `hygiene` | `hygiene` | 每类清理 | 占用测量可用、保护路径可识别 | `inline` | M1 |

Stage 名描述**流程位置**（进描述符，是契约，只增不改）；Port 名描述**能力类别**（内核契约）。Preset 可以给 `voice` 换一个 `tts` Provider，但不能改 Stage 名。

#### 4.3.3 三档 Runner 接口

```ts
interface Runner {
  start(job: Job, spec: LaunchSpec): Promise<RunnerHandle>;      // { runnerId, tier }
  poll(h: RunnerHandle): Promise<RunnerSnapshot>;                // { phase: 'pending'|'running'|'succeeded'|'failed'|'gone'; exitCode?; tail?: string[] }
  cancel(h: RunnerHandle): Promise<void>;
  recover(h: RunnerHandle): Promise<RunnerHandle | null>;        // 重启后重新认领；认不回返回 null
}
```

| 档位 | 判据 | 机制 | 已知代价 |
| --- | --- | --- | --- |
| `inline` | 预计 < 约 10 分钟、无外部凭证、可重入 | worker 子进程 | 「插件禁用 = 队列停」；必须靠持久化 Stage Run 恢复 |
| `launchd` | macOS 重型长跑作业（整片渲染、GPU 轮询） | `KeepAlive={SuccessfulExit:false}`；包装脚本先 `pgrep` 防重复 | 仅 macOS；需一次安装动作 |
| `manual` | 需交互、需凭证、平台无 `launchd` | 打印可粘贴命令 + 期望产物路径，用户执行后回填 | 人要在场；回填靠 `recover()` 或用户确认 |

`launchd` 档的两条事实约束（来自生产事故，不是可选优化）：`setsid`/`nohup` 起的驱动在 automation run 结束后约 5–6 分钟被回收（PPID 已为 1 也照杀）；长 `time.sleep()` 会被静默吞掉（`nanosleep` 不返回、日志停在同一行、CPU 几乎不涨）。

#### 4.3.4 20s 分片单调时钟退避与 `os._exit(4)`

```text
deadline = monotonic() + timeout
while monotonic() < deadline:
    slice = min(20, deadline - monotonic())
    sleep(slice)                    # 单片 ≤ 20s，绝不用一次长 sleep
    if monotonic() - sliceStart > 300:      # 单片实际耗时超 300s ⇒ 时钟/驱动已不可信
        os._exit(4)                          # 交给 KeepAlive={SuccessfulExit:false} 拉起
```

- 单次 sleep 上限 20s；累计截止用单调时钟，不用墙钟（墙钟会被 NTP 与休眠打乱）。
- `os._exit(4)` 只在 `launchd` 档使用：`KeepAlive` 的 `SuccessfulExit:false` 会把它拉起，且退出码 4 与「正常完成 0」区分开。
- `inline` 档不允许任何超过 30s 的等待：超过即 `failed{kind:"needs-long-runner"}` 并建议转 `launchd` 或 `manual`。

#### 4.3.5 配置项与 Gate（ADR-0005、ADR-0009）

既不是硬编码也不是审美，而是**配置项 + Gate**：

| 配置项 | 默认 | 落点 |
| --- | --- | --- |
| `h3_idle_timeout` | `1800` s | 设置默认值 |
| `h3_max_timeout` | `21600` s | 设置默认值 |
| `proxy_fallback` | `proxy-first` | 设置默认值（值域 `proxy-first` / `direct-first`） |
| 重试窗口上限 | 每时间窗最多探 1–2 次 | 设置默认值 |
| GPU 释放 Gate | `Active assignments: 0` **且** `0.00/hr` | Preset `gates/` |
| 孤儿判据 | `colab sessions` 显示 `[?]` **且** `sessions.json` 为空 | Preset `gates/` |
| 代理策略 | 代理失败一次即切直连；A100 保留直连兜底 | 设置默认值 |

这些默认值来自生产事故记录，因此写进 Preset 的 `gates/` 与设置默认值，不进代码常量。

### 4.4 Preset 包结构、兼容区间、信任边界与预算（ADR-0001、ADR-0005、F9 / R2 §6.2）

#### 4.4.1 包结构

```text
presets/<id>/
  preset.json      # 身份、版本、兼容区间、Provider 绑定、Gate 阈值、模板引用、附加别名、可关规则
  theme.json       # 视觉令牌：画布色、字体栈、圆角、字幕样式
  templates/       # 脚本模板、Shot 表模板、交付检查表（纯文本/Markdown）
  gates/           # Gate 定义（数据）：id、阈值、单位、严重度、证据来源
```

`preset.json` 字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | kebab-case，插件内唯一 |
| `name` | 是 | 显示名 |
| `version` | 是 | semver |
| `compatible.plugin` | 是 | 插件版本区间，如 `">=0.1 <1.0"` |
| `compatible.descriptor` | 是 | 支持的 `schemaVersion` 集合，如 `[1]` |
| `providers` | 是 | `{ <portName>: { id, config } }`，**只做绑定**，不含实现 |
| `gates` | 否 | 内联阈值或指向 `gates/*.json` |
| `templates` | 否 | `{ script, shots, checksheet }` 相对路径 |
| `theme` | 否 | 指向 `theme.json` |
| `aliases` | 否 | 附加只读文件后缀别名 |
| `redLines` | 否 | 可关的 Preset 规则（见 §4.7） |
| `settingsDefaults` | 否 | 该 Preset 建议的配置项默认值 |

未知键**一律拒绝**（与 Orca 清单同纪律）；`preset.json` 不得携带任何可执行脚本。

#### 4.4.2 兼容区间与冲突检测

三向验证，全部在加载期完成，且每条失败都有可读原因：

1. `descriptor.schemaVersion ∈ preset.compatible.descriptor` —— 不满足则**拒绝加载该 Preset 到该 Episode**。
2. `pluginVersion ∈ preset.compatible.plugin` —— 不满足则列出双向区间并要求升级其一。
3. `descriptor.preset.version ≠ preset.version` —— 不拒绝，而是把该 Episode 的上游 Stage 标 **Stale** 并在界面提示可升级。

冲突检测（`discover()` 时一次性报全，不静默取后者）：

| 冲突 | 表现 | 处理 |
| --- | --- | --- |
| 同一 `id` 出现在两个目录（不同版本） | `duplicate-id` | 列出两个路径，要求用户指定生效目录 |
| 两个同时启用的 Preset 绑定同一 Port 的不同 Provider | `port-binding-conflict` | 列出绑定，拒绝同时启用 |
| `preset.json` 有未知键或非法 `id` | `invalid-preset` | 拒绝加载该 Preset，其余照常 |
| 声明了插件不认识的 Port 名 | `unknown-port` | 拒绝加载（Port 名是内核契约） |

#### 4.4.3 无签名信任边界（明确声明，不是遗漏）

Preset 是**数据**，但 `preset.json.providers` 能决定调用哪些命令行、`gates/` 能改验收阈值，因此**安装一个 Preset 等价于信任它的作者**。插件不做签名验证、不做沙箱、不做权限隔离，理由：一旦引入签名体系就需要密钥托管与分发方账号（属 Out of Scope 且会引入第三方凭证），首版用「显式告知 + 可见影响面」代替。

因此安装与启用时界面必须列出：它将绑定的 Port 与 Provider、它会改的阈值（旧值 → 新值）、它会加的附加别名、它的可关规则默认开关。用户必须显式确认一次；Preset 内容哈希变化时再次确认。这条边界写进 `video://guide/workflow`，让 Agent 也知道。

#### 4.4.4 ChaoAI V3 作为首个 Preset 的内容划分

| 进 `presets/chaoai-v3/` | 留在 `chaoai-video-factory` |
| --- | --- |
| `theme.json`：暖曜工作室风令牌（画布色、字体栈、圆角、字幕样式） | `engine/lib/kit-chaoai-v3.js`（视觉组件包，48 KB）与 `brand/` 本体 |
| `preset.json`：`providers` 绑定（`render` → 外部引擎 CLI Provider；`audio-mix` → 本地 ffmpeg Provider）与三向兼容区间 | `engine/render.mjs` 与 `engine/lib/*`（内核，Preset 只引用其命令行） |
| `templates/`：脚本模板（`script-v3` 形态）、Shot 表模板、交付检查表、开场与收尾文案规范 | `handbook/`、`chaipian/`、`review-desk/*`（引擎与预设资产原址） |
| `gates/`：A1–A6 阈值（录屏占比 55%、IP 在线 100%、静止 ≤1.5s、高亮 ≤80ms、音效 ≤10ms、-14.5 LUFS）、`FULL_STAGE`/`BADGE_BR`/`BADGE_TR` 双态机位与 F 型避让的判定参数 | 阈值原先所在的 `verify_v3_delivery.py`（其通用判定迁入插件，见 §4.7 与 §5 的 T5） |

**关键边界**：Provider 是实现，写进 Preset 会让两家预设各抄一份「本地 ffmpeg 混音」；因此 `preset.json.providers` 只允许引用插件内置或已注册的 Provider `id`，**不允许内联实现**。视觉组件包不进 Preset 包（体积与文件数预算不允许），Preset 通过 `providers.render.config.kitPath` 指向它，路径由设置或参数注入，默认按当前 workspace 推导，绝不硬编码 `~/.orca/...`。

A1–A6 的**编号顺序**留待 R10 开票时以 `presets/chaoai-v3/gates/` 的实际文件为准；本 Spec 只锁定阈值集合与「每个 Gate 带 `id`/`threshold`/`unit`/`severity`/`evidence`」这条形状。

#### 4.4.5 包体预算分配（F9）

上限：单插件 ≤ 2,000 文件、≤ 50 MiB；单个转译产物 ≤ 1 MiB；编辑器与面板脚本合计 ≤ 16 MiB；截图 ≤ 6 张且合计 ≤ 8 MB；封面 ≤ 1024 KB；图标 ≤ 256 KB（PNG/WEBP、≥128×128、正方形）。

| 分区 | 文件数 | 体积 | 说明 |
| --- | --- | --- | --- |
| 插件骨架（清单、worker、面板与编辑器脚本、转译产物） | ≤ 600 | ≤ 12 MiB | 单文件 ≤ 1 MiB 迫使按路由/视图拆包，不做单文件巨包 |
| `presets/chaoai-v3/` | ≤ 300 | ≤ 4 MiB | 只有 JSON / Markdown 数据，无二进制、无可执行脚本 |
| 测试与 fixture | ≤ 400 | ≤ 6 MiB | `*.test.ts` + 场景数据 + 金标 |
| 文档与插图 | ≤ 200 | ≤ 6 MiB | `docs/` + `references/` |
| 发布资产（封面 1 + 截图 ≤ 6 + 图标 1） | ≤ 8 | ≤ 9 MiB | 封面 ≤ 1024 KB、截图合计 ≤ 8 MB、图标 ≤ 256 KB |
| **合计 / 余量** | **1,508 / 492** | **37 / 13 MiB** | 余量留给后续里程碑 |

硬性禁令（评审硬检查项）：任何成片、素材、`.cache`、抽帧缓存、`node_modules`、vendor 大包一律不进包；需要的第三方能力走系统已装工具或外部引擎 CLI，不打进包。

### 4.5 `orca-plugin.json` 关键声明（ADR-0002、ADR-0007、ADR-0008 / R2 §6.2）

| 声明 | 取值 | 理由与后果 |
| --- | --- | --- |
| `manifestVersion` | `2` | 新插件格式；要求 `engines.orca ≥ 1.4.245` |
| `id` | `"video-studio"` | 不能以 `orca-` 开头（官方保留）；仓库目录名仍叫 `orca-video-studio`，限制只针对 `id` |
| `publisher` | **不写** | 已废弃、由来源派生：目录安装得 `local.video-studio`，发布后得 `<owner>.video-studio`。因此**所有持久化键、缓存目录、设置键、CLI 别名、文档路径都不得含 `local` 或具体 owner**（评审硬检查项），否则本地装与发布装各读一套状态 |
| `name` | `"Orca Video Studio"` | — |
| `license` | `"MIT"` | SPDX 表达式；署名主体待 Owner 定（Out of Scope） |
| `execution` | `"trusted-worker"` | 单值、取最高所需；`main` 与 hooks 都要求它 |
| `engines.orca` | `">=1.4.300"` | 只因状态栏 `alignment: left` 自 1.4.300 起可用；`mcpServers`（1.4.276）、`hooks`（1.4.248）、`customEditors`（1.4.245）都被它覆盖 |
| `capabilities` | `workspace:read`、`storage:own`、`settings:own`、`notifications:show`、`terminal:send` | 最小五项。不申请 `secrets:own` ⇒ 首版不在插件内保管任何 Provider 密钥，只读环境变量或外部配置文件；不申请 `agent:launch` ⇒ 首版不起 agent，只往终端写字 |
| M3 可选追加边界 | 最多追加 `agent:read`（读 agent 状态做队列守卫）或 `secrets:own`（若 Owner 决定插件内保管凭证）；**不追加** `workspace:write` 与 `automation:*` | 每次追加触发一次重新审批，必须单独一张票并写清理由 |
| `contributes.statusBarItems` | 1 项，`alignment: "left"` | 带 `main` 且有状态栏项的插件在启用期间 worker 常驻——这是 ADR-0006 的宿主前提 |
| `contributes.customEditors` | `extensions: [".video.json"]`、`priority: "default"`、`frame: "any"`、`contentKind: "text"` | `.video.json` 不在 Orca 自管名单内 ⇒ 默认可视化打开（ADR-0003 选名的直接原因）。`frame: "any"` 让浏览器客户端退回 Source 而不整体不可用 |
| `contributes.mcpServers` | 1 项（见 §4.6.3） | 上限 16，实际只需一个 |
| `contributes.hooks` | 4 项（见 §4.7.1） | 上限 8，留 4 个余量 |
| `contributes.events` | 2 项：`workspace.created`、`workspace.removed` | 只为刷新只读索引；上限 5 |
| `contributes.skills` | `[]` | **保留位，必须空数组、不可构建**；流程指引走 `video://guide/workflow` |
| 其余保留位 | `agentHarnesses: []`、`taskSources: []`、`connections: []`、`sidebarCards: []` | 同上，必须留空 |
| `pluginApi` | `1` | 与 `trusted-worker` 一致 |

清单形状（精简，只保留决策性字段）：

```jsonc
{
  "manifestVersion": 2,
  "id": "video-studio",
  "name": "Orca Video Studio",
  "version": "0.1.0",
  "license": "MIT",
  "execution": "trusted-worker",
  "main": "dist/worker.mjs",
  "engines": { "orca": ">=1.4.300" },
  "capabilities": ["workspace:read", "storage:own", "settings:own",
                   "notifications:show", "terminal:send"],
  "contributes": {
    "panels": [{ "id": "console", "title": "Video Studio", "icon": "play",
                 "ui": "html", "entry": "dist/console.html", "whenHidden": "keep" }],
    "customEditors": [{ "id": "episode", "title": "Episode",
                        "extensions": [".video.json"], "entry": "dist/episode.html",
                        "contentKind": "text", "frame": "any", "priority": "default" }],
    "statusBarItems": [{ "id": "queue", "text": "Queue 0", "icon": "layers",
                         "alignment": "left", "tone": "neutral",
                         "command": "video-studio.queue.focus" }],
    "mcpServers": [{ "name": "video-studio", "command": "node",
                     "args": ["dist/mcp-entry.mjs"] }],
    "hooks": [ /* 4 项，见 §4.7.1 */ ],
    "events": [{ "on": "workspace.created" }, { "on": "workspace.removed" }],
    "commands": [ /* 控制台与状态栏入口 */ ],
    "settings": [ /* Preset 目录、projects 根、配置项默认值 */ ],
    "skills": [], "agentHarnesses": [], "taskSources": [],
    "connections": [], "sidebarCards": []
  }
}
```

**媒体桥声明（双轨）**：清单里不声明任何 URL、路径或静态资源目录。插件帧取画面的唯一合法方式是 worker 从磁盘读字节 → `plugin.request` 交回帧 → 帧用 `data:` / `blob:` URL 呈现。理由（1.4.316 实测）：每个插件帧跑在独立 session 分区且被强制走本地代理，`proxyBypassRules` 为 `<-loopback>`（连 `127.0.0.1` 也接管）；两套 CSP 都不允许任何外部 origin；`Image` 走 `orca-plugin-image://` 且只认 `sha/` 与 `installed/<key>/<hash>/<slot>` 这类插件自有槽位。因此 M1 双轨：播放与圈注留在真浏览器的 Review Desk（`shell.openExternal` 打开），面板只做控制台/队列/Acceptance/`data:` 缩略图。

`whenHidden: "keep"` 的选择理由与代价：面板重载会丢掉「正在输入的圈注」这类状态，所以值得 `keep`；但 `keep` 只是提示不是承诺（Orca 会为腾位置关闭隐藏页面，且被关闭的页面收不到通知），因此**面板必须随时可写就存**，不能依赖 `visibilitychange` 判断「被隐藏了可以松手」。

### 4.6 MCP 表面：工具、Resource、Dry Run、4739 监听（ADR-0012、ADR-0006 / R2 §6.3）

#### 4.6.1 工具表初稿（镜像 Stage 状态机，不按 Provider）

| 工具 | 关键参数 | 副作用 | `dryRun` 默认 | 里程碑 |
| --- | --- | --- | --- | --- |
| `video.episode.list` | `filter?{presetId,state,adopted}`, `limit?` | 无 | — | M3 |
| `video.episode.get` | `slug` | 无 | — | M3 |
| `video.episode.create` | `title`, `presetId`, `dir` | 写描述符与新目录 | `true` | M3 |
| `video.episode.adopt` | `slug`, `sourceDir`, `backup: true` | 写描述符 + 备份既有文件 | `true` | M3 |
| `video.episode.migrate` | `slug` | 写新描述符 + `.bak-<ISO8601>` | `true` | M3 |
| `video.stage.status` | `slug`, `stage?` | 无 | — | M3 |
| `video.stage.plan` | `slug`, `stage` | 无（纯计算） | — | M3 |
| `video.stage.run` | `slug`, `stage`, `jobIds?`, `force?` | 起 Job、写 Stage Run | `true` | M3 |
| `video.stage.cancel` | `slug`, `stage`, `runId?` | 取消活动 Job | 无此参数（执行即取消） | M3 |
| `video.queue.status` | — | 无 | — | M3 |
| `video.acceptance.check` | `slug`, `deliveryVersion?`, `gates?` | `dryRun:false` 时写 Acceptance 结论到插件存储 | `true` | M3 |
| `video.review.pull` | `slug`, `since?`, `status?` | 无（只读 `rv.cjs list\|show`） | — | M3 |
| `video.review.claim` | `slug`, `noteIds`, `owner?` | 改 `state.json` | `true` | M3 |
| `video.review.reply` | `slug`, `noteId`, `text` | 追加 `queue.jsonl` / 改 `state.json` | `true` | M3 |
| `video.review.rerender` | `slug`, `shots[]`, `noteIds?`, `neighbors?` | 重渲受影响 Shot，写 review 产物 | `true` | M3 |
| `video.delivery.publish` | `slug`, `as: "vN"`（必填） | 生成不可变 Delivery 分区 | `true` | M3 |
| `video.hygiene.plan` | `slug` | 无 | — | M3 |
| `video.hygiene.clean` | `slug`, `targets[]` | 删可再生缓存 | `true` | M3 |
| `video.preset.list` | — | 无 | — | M3 |
| `video.preset.validate` | `dir` | 无（不安装） | — | M3 |

三条命名与形状纪律：
- 命名统一 `video.<verb>.<noun>`，前缀用于与用户自带的其它 MCP server 共存。
- **不按 Provider 暴露**（不做 `video.h3.run`）：否则换供应商就是破坏性变更。
- 工具表一旦发布是契约：**只增不改语义**。所以 `video.stage.run` 从一开始就吃 `stage` 字符串，而不是为每个 Stage 各开一个工具。

`video.delivery.publish` 的 `as` 必须显式给出、**不允许自动递增版本号**：自动递增会在 Dry Run、重试与人手误触时悄悄产出 `vN+1`，而 Delivery 一经产出不再修改。

#### 4.6.2 Resource 清单

| URI | 内容 |
| --- | --- |
| `video://episode/<slug>/descriptor` | Episode Descriptor 原文（含 `schemaVersion`） |
| `video://episode/<slug>/status` | 九个 Stage 的 Stage State、指纹、`blocked.reason`/`unblockedBy`、Stale 原因 |
| `video://episode/<slug>/notes` | Note 列表（`id`、`shot`、状态、是否已 Claim），按 `id` 升序 |
| `video://episode/<slug>/acceptance` | 最近一次 Acceptance 结论：Gate 逐条读数 + 人工复核项 |
| `video://guide/workflow` | 流程指引：Stage 顺序、七态含义、`dryRun` 约定、红线清单、如何解除 `blocked`、Preset 信任边界 |

`video://guide/workflow` 是保留位的兜底：`contributes.skills` 在 1.4.316 必须留空且不可构建，所以流程知识不做成 skill 也不伪装成 skill；若未来该位开放，内容原样迁成 skill，URI 保留为兼容别名。

#### 4.6.3 `127.0.0.1:4739` 监听、失败回退 (c) 与端口冲突

**监听归属**：本地 MCP server 与后台队列都由插件 worker 托管（worker 为非沙箱 Node 进程），在 `127.0.0.1:4739` 起 MCP server 并在同一进程内跑队列调度。有 `statusBarItems` 的插件在启用期间 worker 常驻，宿主天然可用。

**清单声明与回退的张力**：`contributes.mcpServers` 是静态声明，运行时无法在 `url` 与 `command` 之间切换，而 ADR-0006 要求「监听失败即降级为 (c)，不得把插件卡死」。因此声明为 `command` + `args` 指向包内一个**薄入口** `dist/mcp-entry.mjs`：

1. 正常态：入口先探 `POST http://127.0.0.1:4739/mcp`，通了就只做 stdio ↔ HTTP 转发，工具与 Resource 全部由 worker 回答。
2. 降级态（回退 (c)）：4739 上没有监听者时，入口在自身进程内起最小 MCP 服务（共享同一份插件存储与 Episode 读取逻辑），并在 stderr 与 `plugin logs` 明说「运行在降级模式：MCP 由外部入口提供，worker 只做 UI 桥」。此时队列调度仍在 worker，MCP 只能读状态与入队，不能代替队列执行。
3. 若 M1 探测确认 worker 能常驻 `listen()` **且** Orca 对 `url` 声明的探活行为可接受，可改回单条 `url: "http://127.0.0.1:4739/mcp"`；两条路径的工具表与 Resource 完全一致，切换不破坏契约。

**端口冲突**：必须显式报错并附占用者信息，绝不静默换端口或抢占（R2 §2 的 P3）。

| 平台 | 取占用者的命令 |
| --- | --- |
| macOS / Linux | `lsof -nP -iTCP:4739 -sTCP:LISTEN` |
| Windows | `netstat -ano` 筛 `:4739`，再用 `tasklist /FI "PID eq <pid>"` |

报错形状：`error.code: "port_conflict"` + `{ port, pid, command, hint }`；同时写入 `plugin logs`、控制台 Settings Tab 顶部横幅、状态栏 `tone: "danger"` + tooltip。**绝不**对占用者调用 `kill`（那正是软红线 S1 警告的行为）。

### 4.7 安全红线 Hooks 分层（ADR-0009 / R2 §6.4）

#### 4.7.1 四条目与分层表

| # | 事件 | 层 | 规则（匹配式） | `onError` | 可关 |
| --- | --- | --- | --- | --- | --- |
| 1 | `terminal.send` | 硬红线 H1–H4 + 软红线 S1–S3 + Preset 规则 | 见下两表 | `deny` | 否（Preset 段可关） |
| 2 | `agent.tool.before` | 硬红线 H1、H2 的工具入参版 | `Write`/`Edit` 的 `file_path`、`Bash` 的 `command`、`MultiEdit` 的每条路径 | `deny` | 否 |
| 3 | `agent.tool.after` | 观察 | 记录越界尝试到控制台审计区，不改判 | —（只观察，不设） | 否 |
| 4 | `editor.save.before` | 硬红线 H1 的最后一道 UI 提示 | 保存目标解析后落在 `deliveries/vN/` 下 | `deny` | 否 |

**通用硬红线（编译进插件、不可关、`onError: "deny"`）**：

| 编号 | 目标 | 匹配式要点 | `deny` 文案要点 |
| --- | --- | --- | --- |
| H1 | Delivery 不可变 | 命令或工具入参中出现指向 `deliveries/vN/`（`v` + 数字）的写/删动作：`rm`、`mv`、`cp` 覆盖、`>`/`>>` 重定向、`tee`、`truncate`、`sed -i`、`git checkout --`、`git clean` | 「交付分区不可变：N 号快照一经产出不再修改。要出新版本请 `video.delivery.publish` 生成 `vN+1`。」 |
| H2 | 跨 workspace 写入 | 解析后的绝对路径落在当前 workspace 根之外，且动作是写/删（`workspace.readContext` 提供根） | 「拒绝跨 workspace 写入：目标在当前 workspace 之外（保护正在出片的其它 worktree）。」 |
| H3 | 根目录删除 | `rm -rf /`、`rm -rf /*`、`rm -rf ~`、`rm -rf $HOME`、`rm -rf --no-preserve-root` | 「拒绝删除根目录或用户主目录。」 |
| H4 | 历史改写 | 对**存在上游**的分支执行 `git push --force`/`-f`/`--force-with-lease`、`git reset --hard` | 「分支已有上游，拒绝强推或 `reset --hard`；要回退请开新分支。」 |

**软红线（只警告，`onError: "pass"`，不可关但绝不拦）**：

| 编号 | 匹配 | 警告文案与建议 |
| --- | --- | --- |
| S1 | `pkill`/`killall` 按名字杀进程 | 「按名字杀进程会连带收掉正在使用的 `run.sh` 子进程，`finally` 会立刻释放刚拿到的 L4。请用 `kill <pid>` 或 `colab release-gpus`。」 |
| S2 | 出现 `release`/`已释放`/`freed` 文案但同一命令序列里没有 `Active assignments: 0` 与 `0.00/hr` 读数 | 「宣告释放前先核 `Active assignments: 0` 与 `0.00/hr`；否则孤儿仍按 2.73/hr 计费。」 |
| S3 | `setsid`/`nohup` 起长驱动 | 「`setsid`/`nohup` 起的驱动会在 run 结束后 5–6 分钟被回收；请改用 `launchd` 档或 `manual` 档。」 |

**Preset 规则（以数据给出、用户可关、默认 `onError: "pass"`）**：来自 `preset.json.redLines[]`，每条含 `id`、`match`（同一套匹配式语法）、`message`、`enabled`（默认 `true`）。设置里逐条可关；关闭状态写入设置并标注「已放宽」，在控制台 Acceptance Tab 常显一条「有 N 条 Preset 规则已放宽」。禁止 Preset 规则覆盖或削弱任何硬红线（加载期即拒绝 `id` 与 H1–H4 冲突的规则）。

#### 4.7.2 三条实现约束（F8 实测决定，防止被「优化」掉）

1. **2 秒预算内先判定再通知**：hook 的总预算是 2 秒，超时或抛错一律视为放行。所以 handler 必须先算出判定并 `return`，再 `void notifications.show(...)`——`await` 一次桌面通知就可能让本该拦下的动作通过。插件自设预算 300ms。
2. **判定路径零 I/O、零网络**：外部读数（如 `git rev-parse @{u}`、`lsof`）必须预先缓存在 worker 内存，由 `workspace.created` 与周期性同步刷新；hook 里只查缓存。硬红线用**原始文本的词法与子串匹配**，不做 shell 解析，因此不存在「解析失败」分支。
3. **`editor.save.before` 只拦手动保存、不拦自动保存**：因此红线不能只挂在这一处，必须与 (1) `terminal.send`、(2) `agent.tool.before` 并存。`agent.tool.before` 的 `{deny}` 还依赖具体 agent（只有会等待的 agent 才真能拦住），所以它不是可单独依赖的防线。

**明确的边界声明**：这三道防线是**网，不是沙箱**。命令经变量间接构造、或在插件看不到的终端（SSH 远端、非 Orca 终端）里执行时拦不住。这句话必须写进 `video://guide/workflow` 与控制台 Settings Tab 的红线区，避免使用者误以为有强隔离。

#### 4.7.3 CLI 契约调用与「不 import 引擎内部实现」

`render` 与 `review-desk` 两个 Port 的 Provider **不重写现有引擎**，只按已存在的命令行契约调用：

| 外部引擎 | 命令行契约（公开接口） |
| --- | --- |
| 渲染入口 | `render.mjs --page <html> [--from <s>] [--to <s>] [--fps <n>] [--workers <n>] [--out <mp4>] [--audio <wav>] [--stills <s,s>] [--stilldir <dir>] [--lint] [--sfx-out <json>] [--telemetry-out <json>] [--export-only]` |
| Review Desk CLI | `rv.cjs init <config> [--force]` / `list [--all]` / `show <id>` / `claim <id>…` / `reply <id> <text>` / `rerender <H02> [--neighbors] [--notes <ids>] [--workers <n>]` / `cut <H02> --from-file <mp4> --offset <s>` / `audio` / `status` / `voice check\|list\|render`，全部支持 `--config <path>` |

纪律：插件**不得** `import` `engine/lib/engine.js` 一类内部实现，否则「收拢脚本」会退化成「把引擎复制一份」。因此红线判定也只读命令行文本，不读引擎内部状态；所有硬编码路径（`~/.orca/bots/video-creator/...`）改为参数或环境显式注入，默认按当前 workspace 推导，绝不猜用户目录。

### 4.8 既有目录只读索引、采纳流程与审片数据兼容（ADR-0011、ADR-0008 / R2 §6.6）

#### 4.8.1 只读索引

| 项 | 决定 |
| --- | --- |
| 扫描根 | 设置里的 `projectsRoot`，默认按当前 workspace 推导 |
| 写盘 | **零**。索引存插件自己的 `storage:own`，绝不写回 `projects/<slug>/` |
| 发现顺序 | ① `episode.video.json` → ② 别名 `*.chaoai.json` → ③ 启发式（存在 `deliveries/vN/` **且** 存在 `copy_v*/script_v*`）→ ④ 不匹配则 `unrecognized` |
| `confidence` | `declared` / `alias` / `guessed`；界面必须把 `guessed` 标成「这是猜的」，不得伪装成事实 |
| 用户纠正 | 持久化到插件存储，重扫时优先于启发式 |
| 排除 | `.cache/`、抽帧缓存、`node_modules`、`deliveries/*/tmp`、`douyin-mg-template`（标 `kind: "template"`，可见但不可采纳） |
| `kind` | `episode` / `template` / `shared`（`engine`、`brand` 两个符号链接指向仓库，归 `shared`） |

`index(root)` 返回 `IndexEntry[]`，每次扫描是**纯读**：可观察的验收判据是「扫描前后 `git status` 与 mtime 快照不变」。

#### 4.8.2 采纳（adopt）

| 规则 | 决定 |
| --- | --- |
| 触发 | 逐期显式触发，无批量导入、无首次启动自动迁移 |
| 幂等 | `adopt(slug)` 若描述符已存在且来源内容哈希未变 → 返回 `already-adopted` 且不写任何文件 |
| 备份 | 触碰任何既有文件前复制为 `<name>.bak-<ISO8601>`（只复制不删除） |
| 产物 | 只生成 Episode Descriptor（九个 Stage 全 `pending`）+ 空的 Stage Run 目录；不搬文件、不改目录布局 |
| `deliveries/vN/` | **任何情况下不改写**，包括采纳 |
| 可选「按既有产物认账」 | 单独动作（Dry Run 默认）：只把能通过 Gate 的既有产物标 `succeeded` 并写入指纹，其余保持 `pending`；结果必须列出「认账了什么、依据哪个 Gate」 |

**为什么只到 `pending`**：采纳的核心价值是「零风险接入」，而猜「这份 mp4 就是渲染产物」正是最容易错的一步。让用户显式「认账」比自动推断安全，也比要求重跑省事。

#### 4.8.3 审片数据形态（沿用，不另立第二套）

| 产物 | 形态 |
| --- | --- |
| `review/notes/<Nxxx>/` | 一条 Note 的目录：原图 + 圈注图 + 文字 |
| `review/state.json` | 镜头、版本与意见状态（状态字面量沿用既有值，本 Spec 不改其词表） |
| `review/queue.jsonl` | 新意见追加 |
| `review/config.json` | `rv.cjs --config` 默认读取的配置 |

`N001` 一旦分配**不再复用**；删除只标记不重排（目录与编号保留），否则「按 id 合并」的前提消失，历史 Rerender 记录也会失去指向。

#### 4.8.4 三方合并契约 `merge(base, outside, mine)`

触发时机（F5 实测）：自定义编辑器帧拿不到文件路径、无文件系统访问，只能靠 `orca.document.session()` 的 `merge(base, outside, mine)` 自行合并；**不实现 `merge` 时外部写入会直接覆盖草稿**。

| 数据 | 键 | 合并规则 |
| --- | --- | --- |
| Shot 表 | `shot.id` | 按 id 对齐；同 id 同字段双方都改 → 记入 `conflicts[]`，保留 `mine` 并在编辑器逐条呈现，**不静默选边** |
| Note 表 | `note.id` | 按 id 对齐；新增 id 取并集并升序；删除只标记（`deleted` 位），不重排编号 |
| 顶层标量（`version`、`updatedAt`） | — | `mine` 优先 |
| `schemaVersion` | — | 取较高者；若 `outside` 更高则保留 `mine` 的编辑内容但按新结构对齐 |
| 数组顺序 | 按 id 排序稳定化 | 绝不按数组下标合并（审片期间增删一条就会把内容错位到别人身上） |

要求：`conflicts[]` 非空时 `applyEdit` 不写入；编辑器必须显示冲突条数与逐条解决入口。这个函数的单测必须覆盖两种外部写入——编辑等待期落地的写入（`base` 为上次接受值），以及磁盘在未保存编辑下被改写（`base` 为编辑起点文本）。

### 4.9 M0–M4 纵切里程碑与门禁

#### 4.9.1 里程碑表

| 里程碑 | 纵切内容（一条可演示的窄路径） | 准入 | 出口门禁 |
| --- | --- | --- | --- |
| **M0 骨架** | 插件清单（§4.5 全量声明，hooks 与 customEditors 先最小）、worker 起得来、控制台 5 Tab 空态、状态栏一项、storage 往返、Episode Descriptor 读写与迁移、只读索引（可见但不可采纳） | R2 ADR 定稿（已达成）；`engines.orca ≥1.4.300` 可用 | `validate` 0 错；`check` 0 失败；`test` 全绿；`shot` 双主题 + 360px；descriptor 往返与迁移用例绿 |
| **M1 控制台 + 队列 + Acceptance + 唤起 Review Desk** | 5 Tab 全功能、`tts`/`avatar-gpu` 串行队列与状态栏守卫、七态状态机与断点续跑、`script`/`tts`/`render`/`audio-mix`/`qa`/`review-desk`/`delivery`/`hygiene` 八个 Port 的 `probe()`+`plan()`+`run()`、`inline` 档 Runner、双轨审片（`shell.openExternal` 打开 4736）、采纳流程、A1–A6 Acceptance | M0 全绿 **且** D1、D2 有结论（见 §4.9.2） | 在一期真 Episode 上产出完整 Acceptance；worker 重启后 `running` 能恢复或被明确标 `interrupted`；4 类判定在 `plugin dev hook` 上符合 §4.7 |
| **M2 原生审片台（条件性）** | `customEditors` 绑定 `*.video.json`、Note 圈注与 Claim、Rerender 触发、三方合并、Media Bridge 字节通路 | **D3、D4 通过**（§4.9.2）；M1 全绿 | 两视图并存下外部写入不覆盖草稿；`plugin shot --editor` 双主题；Rerender 只重渲受影响 Shot |
| **M3 MCP + Hooks** | 20 个 `video.<verb>.<noun>` 工具、5 个 Resource、`video://guide/workflow`、Dry Run 默认、4739 监听与端口冲突报错、4 条 hooks（含 2s 预算与先判定后通知）、`avatar-gpu` Port、可选权限追加评估 | M1 探测结论（(a) 或 (c)）；M2 结论（可为「跳过」） | MCP server 被 Orca 列在 From plugins，且 agent 能跑通 `video.episode.list` → `video.stage.status` → Dry Run 的 `video.stage.run`；4 条 hook 各有 deny 与 pass 的真实读数；`deliveries/vN` 写入在 hook 层被拒且有可读文案 |
| **M4 开源发布资产** | README 与安装说明、`presets/chaoai-v3/` 独立发布说明、封面 1 + 截图 ≤6 + 图标 1、MIT（署名主体待 Owner）、`orca plugin release-entry` 输出、包体预算核账 | M1–M3 全绿（M2 可跳过）；干净 clone 上 `validate` 通过 | 包体 ≤2,000 文件 / 50 MiB 的实测读数；`release-entry` 可用；**实际发布不在本 Spec 内** |

#### 4.9.2 M1 / M2 四项实测探测门禁（R2 §5.2）

| 探测 | 阻塞 | 判据（必须记录读数） | 不通过的处置 |
| --- | --- | --- | --- |
| D1 worker 能否常驻 `listen()` | M1 的 MCP 落地路径 | 起一个最小 worker 监听 4739，`curl -sS -X POST http://127.0.0.1:4739/mcp` 有响应即 (a) | 降级为 (c)：`mcp-entry.mjs` 自带最小服务（§4.6.3），worker 只做 UI 桥与队列 |
| D2 components 面板的 `Image` 是否接受 `data:` | M1 的缩略图实现 | 真跑一次插件，`Image src="data:image/png;base64,…"` 是否渲染 | HTML 面板改用 `<img src="data:…">`（两套 CSP 的 `img-src` 交集含 `data:`）；仍不行则缩略图改为「点击后在真浏览器看」 |
| D3 面板内 `blob:` 视频可播 | **M2 的前置条件** | 真跑一次插件面板，`<video src=blob:…>` 播满 1 秒 | M2 取消，审片永久留浏览器；**这不被视为失败**（ADR-0007） |
| D4 两视图并存下 Custom Editor `merge` 的真实行为 | M2 的冲突体验 | 用 `mockEditorHost` 叠加一次真实外部写入，确认 `base` 取值与冲突表现 | M2 的合并只做「冲突即不写 + 提示」，退化为保守模式 |

四个探测（D1–D4）各是一张独立票，必须先于对应里程碑的代码票完成，且结论（含命令、输出片段、时间）写入该票的报告，作为下一里程碑的准入证据。

#### 4.9.3 每个里程碑都要过的四条门禁命令

| 门禁 | M0 | M1 | M2 | M3 | M4 |
| --- | --- | --- | --- | --- | --- |
| `orca plugin validate` | 必过 | 必过 | 必过 | 必过 | 必过（干净 clone） |
| `orca plugin check` | 必过（5 Tab 空态） | 必过（含 worker 与 `plugin.request`） | 必过（含 editor 静态检查） | 必过 | 必过 |
| `orca plugin test` | 必过 | 必过 | 必过 | 必过 | 必过 |
| `orca plugin shot` | 必过（面板 × 明暗两主题 × 360px 窄宽 + `--status-bar`） | 同左（+ Queue/Acceptance 实际数据） | 同左（+ `--editor` 双主题） | 同左（+ 状态栏 `tone` 变化） | 同左（+ 发布用截图） |

「双主题」指 `--theme light` 与 `--theme dark` 各一次；「360px 窄边栏」指 `--width 360` 一次。两者都是硬门禁，因为面板的默认位置就是侧边栏，而 360px 是最常见的实际宽度。

---

### 4.10 控制台 5 Tab 与队列/状态栏守卫

| Tab | 主对象 | 读 | 写 | 关键动作 |
| --- | --- | --- | --- | --- |
| Episodes | Episode 列表（含索引结果） | Episode Descriptor、索引 `confidence`、Stage 摘要 | 新建、采纳、迁移 | 筛选、纠正归类、打开一期 |
| Pipeline | 一期的九个 Stage | Stage State、输入指纹、`blocked.reason`/`unblockedBy`、Stale 原因 | `stage.run` / `stage.cancel` | 单 Stage 重跑、先看 Dry Run |
| Queue | 机器级串行队列（`tts`、`avatar-gpu`） | 活动 Job、排队数、阻塞原因 | 取消、转 `manual` | 看占用、取消、复制 `manual` 命令 |
| Acceptance | 一期的 Acceptance | Gate 逐条读数与证据位置、人工复核项 | 人工复核结论（存插件存储） | 重跑 Gate、标记已复核 |
| Settings | 全局设置与 Preset | Preset 发现结果与冲突、配置项、红线开关状态 | 目录、默认值、Preset 启用、规则开关 | 验证 Preset、看信任告知清单 |

**串行队列三条守卫**：
1. **机器级单飞**：同一 Port 同时只允许一个 `running` Job；第二次 `stage.run` 返回 `queued` 并排队，不并行起——`tts` 与 `avatar-gpu` 背后是外部共享资源，双跑会同时占两份 GPU 计费。
2. **双跑拦截**：队列空但存在 `running` 且 `runnerId` 认不回时，`stage.run` 直接拒绝（`error.code: "unrecovered-run"`），Queue Tab 只给 `recover` / `cancel` 两个动作；不允许用「再入队一次」绕过。
3. **状态栏读数**：`▸ TTS 1/3 · GPU 0/1`；`tone` 映射 `neutral`（空）/ `accent`（有 `running`）/ `warning`（有 `blocked`）/ `danger`（有 `failed` 或 `unrecovered-run`）。`statusBar.update` 只在读数变化时调用并合并到 ≤ 1 次/秒，不随进度百分比刷 UI；tooltip 至少包含活动 Job 名、`blocked.reason`，以及端口冲突提示（若有）。点状态栏项直达 Queue Tab。

---

## 5. Testing Decisions

**什么算好测试**：只断言**外部可观察行为**——通过插件入口（`mount` / `mountWorker` / `mockEditorHost` / CLI `plugin dev hook` / `plugin shot` / MCP 工具）观察到的输出、落盘产物与状态转移。判定标准是「换掉内部实现后这条测试还应不应该过」：应该过的留下，不应该过的说明它测了实现细节。

**接缝选择**：最高也是最少——插件入口。内层只为两个纯函数模块开单独接缝：判定内核（要跟旧脚本对拍）与合并器（要做冲突矩阵）。其余模块不设测试接缝，一律经入口间接覆盖。

| # | 被测行为 | 接缝 | 关键用例 | 里程碑 |
| --- | --- | --- | --- | --- |
| T1 | Episode Descriptor 往返与 `schemaVersion` 迁移 | `mountWorker` + 真实目录 | 1.0 往返字节稳定；`>1` 拒绝且 `descriptor-too-new`；缺版本拒绝写；`.chaoai.json` 只读加载并标弃用；`migrate` 生成 `.bak-<ISO8601>` 且原文件仍在；重复 `migrate` 不重复备份 | M0 |
| T2 | 七态状态机、`blocked` 必填字段、指纹、断点续跑 | `mountWorker`（不测内部 `transition`） | 上游重跑 ⇒ 下游 Stale 且 `lastGoodRunId` 保留；`blocked` 缺 `reason`/`unblockedBy` 被拒；`preset.version` 变 ⇒ 全 Stale；同指纹再跑 ⇒ `noop`；`running` 重启后 `recover()` 成功/失败两条路径 | M1 |
| T3 | 九个 Port 的三动词契约与 Runner 恢复 | `mountWorker` + fake Provider + stub 可执行文件 | 每个 Port 各一条「`probe()` 不可用时的 `remedy` 可读」与「`plan()` 产 Job 数正确」；`inline` 档 kill 掉 worker 后 Stage 变 `failed{interrupted:true}`；`launchd` 档用 shell stub 模拟 `KeepAlive` 拉起；`manual` 档生成的命令可被 `sh -n` 语法通过 | M1 |
| T4 | Preset 加载、兼容区间与冲突 | `video.preset.validate` handler + 临时目录 | 三向兼容各一条失败；重复 `id`；`port-binding-conflict`；未知键拒绝；`unknown-port` 拒绝；信任告知清单包含「绑定哪些 Port / 改哪些阈值」 | M0 |
| T5 | 通用判定与旧 `verify_v3_delivery.py` 对拍 | 判定内核（纯函数），同一输入两跑 | 同一组金标输入上，逐 Gate 的通过/不通过与数值（含容差）一致；**不一致即失败**；只比结论与数值，不比文案与顺序 | M1 |
| T6 | Hook 判定与 2s 预算 | `orca plugin dev hook <dir> <hook> --data '<json>'` | H1–H4 各一条 deny + 一条 pass；S1–S3 各一条 warn；Preset 规则关闭后放行且记「已放宽」；注入一个慢判定 stub ⇒ 超时放行且有日志 | M1（H 系列）/ M3（全量） |
| T7 | 三方合并 | `mockEditorHost`（纯函数边界） | 编辑等待期外部写入（`base` = 上次接受值）；未保存编辑下磁盘被改（`base` = 编辑起点文本）；Shot 同 id 双方改同字段 ⇒ `conflicts[]` 且 `applyEdit` 不写；Note 删除后编号不重排 | M2 |
| T8 | 面板与 worker 的插件级行为 | `mount` / `mountWorker` | 5 Tab 空态与非空态各渲染一次；`activate()` 不抛；storage 往返；`statusBar.update` 被调用且参数合法；360px 下无截断 | M0 / M1 |
| T9 | 索引与采纳 | `mountWorker` + 真实目录快照 | 扫描前后 `git status` 与 mtime 快照不变（只读硬断言）；`guessed` 标记存在；纠正被记住；`adopt` 幂等；备份存在；`deliveries/vN` 内容哈希不变 | M1 |
| T10 | 视觉与端到端门禁 | `orca plugin shot`（含 `--editor` 与 `--status-bar`） | 面板 × 明暗 × 360px；editor 双主题；状态栏 `tone` 四态各一张；PNG 里断言可读文字存在（人工看片，不写像素断言） | 每里程碑 |

**Prior art**：
- fixture 风格与临时目录管理参照引擎仓库的 `02-video-workflow/review-desk/server.test.cjs`（`node:test` + 临时目录 + 真实文件读写，只读参照，不修改）。
- 对拍金标参照 `02-video-workflow/scripts/verify_v3_delivery.py` 现有输入集与阈值，取其输出作为金标，不取其实现。
- 面板/编辑器测试参照 Orca 自带 test kit（`mount`、`mountWorker`、`mockEditorHost`、`defineCheck` 场景）。

**明确不做的测试**：不为 `transition()`、`decide()`、`index()` 的私有分支写单测（经入口覆盖）；不以「调用了某方法」为断言；不 mock 外部引擎 CLI（用 stub 可执行文件走真实进程边界）；不对 PNG 做像素级断言。

---

## 6. Out of Scope

1. **MIT 版权署名主体**：ADR-0002 只定了 SPDX 表达式；署名个人还是组织需 Owner 定，本 Spec 不代填。
2. **GitHub catalog 实际发布与第三方账号操作**：`orca plugin release-entry` 的产出可做，但提交到 catalog、用用户 GitHub 身份操作、发布公告一律不做。
3. **修改生产数据**：不修改 `chaoai-video-factory`（含 6 个 worktree 与 `ep-gemini-live-duplex-1`）、不修改 `.orca/bots/video-creator/projects/`（21 个目录）、不修改任何 `deliveries/vN`。
4. **脚本搬迁实施**：R2 §2 的 P4（新建独立插件仓库并收拢通用脚本）的实体搬迁属实施期；本 Spec 只锁边界（搬什么、不搬什么）与对拍要求（T5）。本轮不搬任何文件。
5. **业务源码**：本 Spec 不含实现，不建 `orca-plugin.json`，不跑 `plugin create`，不写 worker/面板代码。
6. **修改已定稿文档**：不改 `GLOSSARY.md`、`docs/adr/*`、`docs/grill/*`。若发现真实矛盾走 `orchestration ask` 升级，不自行改写。
7. **视觉设计定稿**：色值、字号、动效曲线属 Preset 与后续 UI 轮次；本 Spec 只要求「双主题 + 360px 可读」这条门禁。
8. **A1–A6 的编号顺序**：以 `presets/chaoai-v3/gates/` 的实际文件为准；本 Spec 只锁阈值集合与 Gate 形状。
9. **`contributes.skills` 的启用**：保留位不启用；流程指引走 Resource。
10. **跨平台完整实现**：M1–M3 的实测只在 macOS；Windows/Linux 走 `manual` 档兜底，完整平台适配不在本轮验收。
11. **M4 之后的生态**：多 Preset 市场、云端多租户、跨机 GPU 调度、多人实时协作审片、付费与计费系统。
12. **红线做成沙箱**：硬红线是网不是沙箱（§4.7.2 已声明边界），不承诺拦住 SSH 远端或经变量间接构造的命令。

---

## 7. Further Notes

### 7.1 对生产资产与在跑作业的保护要求（实施期必须遵守）

- `/Users/apple/workspace/chaoai-video-factory` 当前 `main` @ `e2a3f5a`，带**未提交改动**：`02-video-workflow/engine/lib/engine.js`（+4/−1）、`02-video-workflow/scripts/verify_v3_delivery.py`（+20/−11），以及两个未跟踪文件 `render-sfx-events.json`、`render-v3-telemetry.json`。
- 因此实施期的开场动作固定为三步**只读**取证：`git status --porcelain`、`git stash list`、`git worktree list`。**禁止** `git checkout --`、`git clean`、`git stash`、`git reset --hard`——它们会直接吃掉上面那两处未提交改动。
- `ep-gemini-live-duplex-1`（`b05383c`）及其它 5 个 worktree 一律只读，不进入。
- 正在跑的 Colab L4 与 `review-desk` 的 `127.0.0.1:4736` 进程不得被重启或杀掉；任何「重启一下再试」的念头都先按软红线 S1 处理。
- 收拢与对拍在工作内的独立分支与独立 worktree 完成，并在采信结论前跑一次同一输入的双跑对拍（T5）。

### 7.2 给 `R10 to-tickets` 的纵切输入

建议按「一个可演示、可探测、可回退的窄切片」切成 20 张票（其中 4 张是探测票），依赖用 `blockedBy` 表达：

| 票 | 里程碑 | 依赖 | 可观察结果 | 门禁 |
| --- | --- | --- | --- | --- |
| M0-1 插件骨架与清单 | M0 | — | `validate` 0 错、worker `activate()` 不抛 | validate + check |
| M0-2 Episode Descriptor 往返与迁移 | M0 | M0-1 | T1 全绿 | test |
| M0-3 控制台空态（5 Tab）+ 状态栏一项 | M0 | M0-1 | 双主题 × 360px 截图可读 | shot |
| D1 worker `listen()` 探测 | M1 准入 | M0-1 | 4739 有响应 / 无响应的结论与命令输出 | 实测记录 |
| D2 `Image` 接受 `data:` 探测 | M1 准入 | M0-3 | 缩略图渲染路径定案 | 实测记录 |
| M1-1 只读索引 | M1 | M0-2 | 21 目录被列出，扫描前后零写盘 | test（快照断言） |
| M1-2 采纳流程与备份幂等 | M1 | M1-1 | `adopt` 幂等、备份存在、`deliveries/vN` 哈希不变 | test |
| M1-3 七态状态机 + 指纹 + 断点续跑 | M1 | M0-2 | T2 全绿 | test |
| M1-4 串行队列 + 状态栏守卫 | M1 | M1-3、M0-3 | 双跑被拒；`tone` 四态 | test + shot --status-bar |
| M1-5 八个 Port 落地 + `inline` Runner | M1 | M1-3 | 每 Port 一条 `probe`/`plan`/`run` 真跑 | test |
| M1-6 A1–A6 Acceptance + 双轨唤起 Review Desk | M1、D2 | M1-5 | 六 Gate 读数 + `shell.openExternal` 打开 4736 | test + shot |
| D3 面板内 `blob:` 视频探测 | **M2 准入** | M1、M0-3 | 播放 1 秒的结论 | 实测记录 |
| D4 两视图并存 `merge` 探测 | M2 准入 | M2-1 | `base` 取值与冲突表现的结论 | 实测记录 |
| M2-1 合并器（按 id） | M2 | M0-2 | T7 全绿 | test（`mockEditorHost`） |
| M2-2 原生审片台 | M2 | D3、D4、M2-1 | `plugin shot --editor` 双主题 | shot |
| M3-1 4739 监听与端口冲突报错 | M3 | D1 | 占用时 `port_conflict` 含 pid/command | test + 实测 |
| M3-2 工具表 + Resource + `video://guide/workflow` | M3 | M3-1 | agent 跑通 list → status → Dry Run run | test |
| M3-3 四条 hooks | M3 | M1-3 | 每条 deny/pass 各一读数 | `plugin dev hook` |
| M4-1 发布资产（README/封面/截图/图标） | M4 | M1–M3 | `validate` 通过、截图齐备 | validate + shot |
| M4-2 包体预算核账 | M4 | M4-1 | `plugin inspect --json` 读数 ≤2,000 / 50 MiB | 实测读数 |

依赖纪律：**四张探测票（D1–D4）必须先于其里程碑的代码票结算**；M2 的全部票以 D3 结论为前置，D3 不通过则整组作废而不是延期（ADR-0007 明确「不视为失败」）。「可选权限追加评估」不单独出票，附在 M3-2 的报告里给书面结论。

### 7.3 术语纪律（写票时逐条对照）

- 一律用 `GLOSSARY.md` 的规范词：Episode、Episode Descriptor、Preset、Theme、Stage、Stage State、Stage Run、Stale、Blocked、Gate、Acceptance、Shot、Note、Delivery、Asset Manifest、Port、Provider、Runner、Job、Media Bridge、Dry Run、Review Desk、Claim、Rerender。
- `_Avoid_` 词一旦出现在票标题或验收条目里就应打回：项目/project（指 Episode）、配置/manifest（指描述符）、主题包/模版/皮肤（指 Preset）、步骤/task/phase（指 Stage）、状态码（指 Stage State）、分镜/scene/clip（指 Shot）、评论/comment/批注（指 Note）、输出目录/发布包/成品（指 Delivery）、素材表（指 Asset Manifest）、接口/adapter（指 Port）、后端/引擎（指 Provider）、执行器/scheduler/守护进程（指 Runner）、任务/批次（指 Job）、本地文件服务/静态服务（指 Media Bridge）、演练/预览模式/试运行（指 Dry Run）、播放器/审片页面（指 Review Desk）、领取/assign（指 Claim）、重出/重新渲染（指 Rerender）、check/校验规则（指 Gate）、验收报告/QA report（指 Acceptance）。
- 例外：`projects/<slug>/`、`orca-plugin.json`、`deliveries/vN/`、`rv.cjs`、`state.json` 这类**文件与路径的实名字面量**照抄，它们是外部事实而不是领域命名。

### 7.4 事实核对与变更纪律

- 本 Spec 的事实基线是 Orca `1.4.316`（`orca --version`）。实施期若版本变化，先按 R2 §3.1 的核验表重跑一遍「清单键名 / 上限 / Since」再动清单，不要凭本 Spec 的表格直接写代码。
- 已定稿 ADR 不得在本轮或实施期悄悄改写；发现真实矛盾走 `orchestration ask` 升级，新的技术结论走新 ADR。
- 包体预算必须在 M4 前用 `orca plugin inspect --json` 的**实测读数**核账，本 Spec 的分配表是预算而不是事实。

### 7.5 已知未决（由门禁承接，不在本轮解决）

| 未决项 | 承接位置 |
| --- | --- |
| worker 能否常驻 `listen()` | D1（M1 准入） |
| components 面板 `Image` 对 `data:` 的支持 | D2（M1 准入） |
| 面板内 `blob:` 视频可播性 | D3（**M2 准入**） |
| 两视图并存下 `merge` 的真实行为 | D4（M2 准入） |
| A1–A6 的编号顺序与最终阈值表 | R10 开票时以 `presets/chaoai-v3/gates/` 为准 |
| `episode.video.json` 是否作为对外稳定 schema 发布（R2 §5.1 #4） | 本 Spec 只定首版 `schemaVersion: 1` 与迁移机制；「对外稳定承诺」的说法待 Owner 决定 |
| MIT 署名主体 | 待 Owner 决定（Out of Scope） |

---

## 8. skill 执行证据（尾部）

| 项 | 值 |
| --- | --- |
| skill 名称 | `to-spec` |
| 绝对路径 | `/Users/apple/.agents/skills/to-spec/SKILL.md` |
| 加载方式 | **直接读取（非原生调用）**——宿主未暴露 `/to-spec` 斜杠命令 |
| 执行模式 | 「不重复访谈，只综合已有上下文」：R2 的 16 题已由 Owner 复核，故本轮未发 `orchestration ask`，未使用任何本地提问组件 |
| 模板遵循 | Problem Statement / Solution / User Stories / Implementation Decisions / Testing Decisions / Out of Scope / Further Notes 七节齐备；决定性 schema、状态机与类型形状以精简片段内联（模板允许的唯一例外），不含业务实现代码 |
| 消费的 R2 文档 | `GLOSSARY.md`（24 术语 / 5 组）、`docs/adr/0001`–`0012`（12 份定稿）、`docs/grill/r2-architecture-interview.md`（§3 事实核查、§5.2 待实测、§6 七项衔接输入） |
| 引用的 ADR | 0001（开源优先 / Preset）、0002（身份与能力下限）、0003（描述符唯一接缝）、0004（七态与续跑）、0005（九 Port 与 Preset 打包）、0006（长驻进程归属）、0007（媒体桥只搬字节）、0008（审片兼容与合并键）、0009（红线分层）、0010（脚本收拢边界）、0011（只读索引与采纳）、0012（MCP 表面） |
| 未做的事 | 未编写业务源码；未建 `orca-plugin.json`；未修改 `GLOSSARY.md`、`docs/adr/*`、`docs/grill/*`；未修改 `chaoai-video-factory`、`projects/` 或任何 `deliveries/vN`；未尝试 `gh issue create` / `git push` / 开 PR |
| 产物 | 本文件（`docs/spec/orca-video-studio-spec.md`），分支 `r9-to-spec` |
