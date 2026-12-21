# Orca Video Studio

> An [Orca](https://orca.dev) plugin that runs one video **Episode** from script to **Delivery**: a
> console with Episodes, the nine Stages, a machine-wide serial Queue, dual-track Acceptance, and a
> Review Desk. It ships no engine and no media — it orchestrates yours. The first bundled **Preset**
> is「超AI」V3.
>
> **Status**: `0.1.0`, pre-release. Not published to the Orca catalog yet; install it from a folder.
> **License**: SPDX `MIT`. The copyright holder is deliberately still blank — see [许可证](#许可证).

Orca 的视频工作流控制台：把「一期视频」从脚本做到交付，装进 Orca 的侧边栏。
本文件是使用说明；领域词以 [`GLOSSARY.md`](GLOSSARY.md) 为准，设计取舍见 [`docs/spec/`](docs/spec/)。

---

## 这是什么

**一个薄插件，不是一套生产管线。** 内核只做五件事：编排、队列、验收、审片、红线。真正出片的
手段（TTS、口型 GPU、渲染、混音）全部由**外部引擎**提供，通过公开命令行契约调用；物料留在
**你自己的项目目录**里，插件只读索引、只写自己那份描述符。

由此有三条后果，决定了这个仓库的形状：

1. **开源通用。** 「一期视频长什么样」写成 **Episode Descriptor**（`episode.video.json`），
   它是本领域与外部引擎之间**唯一的公开接缝**。插件不 `import` 任何引擎内部实现。
2. **表达可换。** 视觉令牌、模板、Gate 阈值、Provider 绑定合称一个 **Preset**，是数据。
   「超AI」V3 只是第一个，见 [`presets/chaoai-v3/`](presets/chaoai-v3/)。
3. **权限最小。** 只申请五项：`workspace:read`、`storage:own`、`settings:own`、
   `notifications:show`、`terminal:send`。不申请 `secrets:own` ⇒ 插件不保管任何 Provider 密钥，
   只读环境变量或外部配置文件；不申请 `agent:launch` ⇒ 首版不起 agent，只往终端写字。

它贡献了什么：

| 位置 | 内容 |
| --- | --- |
| 侧边栏面板 | **Video Studio** 控制台，5 个 Tab：Episodes / Pipeline / Queue / Acceptance / Settings |
| 自定义编辑器 | `.video.json` 的原生审片台（Shots、Notes、Claim、Rerender、帧缩略图） |
| 状态栏（左侧） | 队列读数 `▸ TTS 1/3 · GPU 0/1`（空闲时 `Video Studio · Idle`）；点击直达 Queue |
| MCP server | 20 个 `video.<verb>.<noun>` 工具 + 5 个 Resource（含 `video://guide/workflow`） |
| Hooks | 4 条：`terminal.send`、`agent.tool.before`、`agent.tool.after`、`editor.save.before` |

九个 Stage 固定按序，Stage 名是描述符契约；Port 名是内核契约，换 Provider 不改 Stage 名：

| # | Stage | Port | 典型 Provider |
| --- | --- | --- | --- |
| 1 | `script` | `script` | 脚本模板 / 外部脚本生成器 |
| 2 | `voice` | `tts` | 任一 TTS CLI（串行，单飞） |
| 3 | `lip-sync` | `avatar-gpu` | GPU 服务 CLI（串行，单飞） |
| 4 | `render` | `render` | 外部渲染入口 `render.mjs` |
| 5 | `mix` | `audio-mix` | `ffmpeg` 混音 |
| 6 | `qa` | `qa` | 通用判定内核 |
| 7 | `review` | `review-desk` | Review Desk CLI `rv.cjs` |
| 8 | `delivery` | `delivery` | 交付快照写入 `deliveries/vN/` |
| 9 | `hygiene` | `hygiene` | 可重建缓存清理 |

要求：Orca **≥ 1.4.300**（状态栏左对齐自该版本可用）、`execution: trusted-worker`。
没有构建步骤 —— Orca 直接加载 `src/` 里的 `.ts`。

---

## 安装与启用

```sh
git clone https://github.com/<owner>/orca-video-studio
cd orca-video-studio

# 1) 离线静态检查：清单、上限、execution profile、条目文件、图标与主题
orca plugin validate .

# 2) 安装。会跑代码的插件必须先批准，第一次必然失败并给出 fingerprint
orca plugin install . --json          # → approval_required，输出里带 ap1-…
orca plugin install . --approve ap1-…  # 把上一步给的那串原样粘进来

# 3) 确认它拿到了什么
orca plugin list
orca plugin inspect .
```

开发态加载（改文件自动重载，省掉反复安装）：

```sh
orca plugin dev load . --approve ap1-…
orca plugin dev unload .          # 收工时移除，别留在 Development folders 里
```

**关于命名空间，别写死。** 清单里**没有** `publisher` 字段：Orca 由**安装来源**派生它 ——
目录安装得到 `local.video-studio`，从 GitHub 安装得到 `<owner>.video-studio`。因此本仓库所有
持久化键、缓存目录、设置键与文档路径都不含 `local` 或某个具体 owner，否则本地装与发布装会各读
一套状态、队列凭空消失。这条由 `src/manifest.test.mjs` 强制。

`--approve` 的 fingerprint 绑定到「这个插件 × 这个版本 × 这组文件 × 这组权限」；文件或权限一
变就要重新批准。这是特性，不是麻烦。

---

## 跑通第一期

假设你已经有一个在出片的项目目录（本仓库**不附带**任何 Episode、素材或成片）。

**0. Settings Tab** — 设 `projectsRoot`（默认按当前 workspace 推导），并添加一个 Preset 目录。
添加 Preset 时界面会列出：它将绑定的 Port 与 Provider、它会改的阈值（旧值 → 新值）、它会加的
附加别名、它的可关规则默认开关。看清楚再启用。

**1. 只读索引（Episodes Tab）** — 扫描 `projectsRoot`，**零写盘**。发现顺序依次是
`episode.video.json` → 别名 `*.chaoai.json` → 启发式（存在 `deliveries/vN/` 且存在
`copy_v*/script_v*`）→ 否则 `unrecognized`。每条带 `confidence`：`declared` / `alias` /
`guessed`；**`guessed` 会明确标成「这是猜的」**，不会伪装成事实。归类错了就在界面上纠正，
纠正结果持久化在插件自己的存储里，重扫优先于启发式。

**2. 采纳（Adopt）** — 采纳只是为既有目录写描述符与九个 Stage Run 目录，**不移动任何文件**。
磁盘上已有同名文件时，先备份成 `<name>.bak-<ISO8601>` 再动；采纳是幂等的（第二次不备份、
不加目录）。`deliveries/vN/` 的内容哈希在采纳前后必须一致 —— 有测试守着这条。

**3. Stage 与 Queue（Pipeline / Queue Tab）** — 每个 Stage 三动词：`plan` → `run` → `status`。
七态：`pending`、`running`、`succeeded`、`failed`、`blocked`、`stale`、`skipped`。
`blocked` 是**等人**，不是出错，必须带 `reason`（闭集 `human-review` / `owner-credential` /
`quota` / `external-approval`）与机器可读的 `unblockedBy`（如 `acceptance.approved`）。

Queue Tab 守三条：

- **机器级单飞**：同一 Port 同时只允许一个 `running` Job，第二次 `stage.run` 返回 `queued` 而
  不并行起 —— `tts` 与 `avatar-gpu` 背后是共享外部资源，双跑会同时占两份计费。
- **双跑拦截**：队列空但存在 `running` 且认不回 Runner 时，直接拒绝
  （`error.code: "unrecovered-run"`），只给 `recover` / `cancel` 两个动作，不允许「再入队一次」绕过。
- **读数不刷屏**：状态栏只在读数变化时更新，合并到 ≤ 1 次/秒；`tone` 映射
  `neutral`（空）/ `accent`（有 running）/ `warning`（有 blocked）/ `danger`（有 failed 或
  unrecovered）。

**4. Acceptance Tab** — 双轨验收：机器判定的 Gate（逐条读数 + 证据位置）加人工复核项（要人签）。
机器全过而人工未签时，结论是 **Awaiting review**，不是通过。Gate 可以重跑；重跑只读磁盘，不改
交付。

**5. 审片（双轨）** — 两条路并存：

- **Review Desk（外部）** — 面板上的 `Open Review Desk` 用 `shell.openExternal` 打开真浏览器里的
  既有审片台（`127.0.0.1:4736`）。逐帧播放、圈注、认领、回复都在那里。
- **原生审片台（自定义编辑器）** — 直接打开 `.video.json`：Shots 表、Note（`N001` 起）、Claim、
  Rerender、帧缩略图。帧只经 Media Bridge 以字节 + `data:` URL 进来，插件不声明任何静态资源目录
  或本地文件服务。两视图并存时用三方合并：冲突就不写，给你提示，绝不用其中一边覆盖另一边。

**6. 交付** — `video.delivery.publish` 把一期写进 `deliveries/<as>/`，`as` **必填** `vN` 且
**绝不自动递增**；默认 `dryRun: true`，不传 `dryRun: false` 不落任何目录。交付快照一经产出
即不可变，要出新版本请生成 `vN+1`（硬红线 H1 守着这条）。

> **`episode.video.json` 目前是 `1.x` 演进期。** `schemaVersion: 1` 是首版，迁移机制齐备
> （`video.episode.migrate` 会留 `.bak-<ISO8601>` 备份，原文件仍在；重复迁移不重复备份），但
> **尚未承诺对外稳定**：`>1` 的描述符会被拒绝（`descriptor-too-new`），插件自身也还在 `0.x`。
> 要做长期自动化，请按描述符读，别按当前字段顺序猜。

Agent 协作者可以一路用 MCP 做完：`video.episode.list` → `video.episode.get` →
`video.stage.plan` → `video.stage.run`（先 Dry Run）→ `video.acceptance.check` →
`video.delivery.publish`。所有破坏性工具默认 `dryRun: true`，只有 `video.stage.cancel` 没有
`dryRun` 参数（执行即取消）。预置的 `video://guide/workflow` 把这些约定写成了 Agent 能读的文本。

---

## 接自己的 Preset

一个 Preset 就是**一个目录，只含 JSON 与 Markdown**：

```text
presets/<id>/
  preset.json      # 身份、版本、兼容区间、Provider 绑定、Gate 阈值、模板引用、附加别名、可关规则
  theme.json       # 视觉令牌：画布色、字体栈、圆角、字幕样式
  templates/       # 脚本模板、Shot 表模板、交付检查表（纯文本 / Markdown）
  gates/           # Gate 定义（数据）：id、阈值、单位、严重度、证据来源
```

```jsonc
{
  "id": "my-preset",
  "name": "My Preset",
  "version": "1.0.0",
  "compatible": { "plugin": ">=0.1 <1.0", "descriptor": [1] },
  "providers": { "render": { "id": "engine-cli", "config": {} } },
  "theme": "theme.json",
  "templates": { "script": "templates/script.md", "shots": "templates/shots.md" },
  "gates": "gates/",
  "redLines": []
}
```

**数据边界（这是纪律，不是风格）**：

- `providers` **只做绑定**，`id` 必须是插件内置或已注册的 Provider，**不允许内联实现**。
  否则两家 Preset 会各抄一份「本地 ffmpeg 混音」。
- 不带任何二进制、任何可执行脚本。视觉组件包不进 Preset 包（体量预算不允许），需要时由
  `providers.render.config.kitPath` 指向，路径由设置或参数注入，**绝不硬编码用户目录**。
- 未知键一律拒绝（与 Orca 清单同纪律）。

**兼容区间是三向验证**，都在加载期完成、每条失败都有可读原因：`compatible.descriptor`
不包含描述符版本 ⇒ 拒绝加载到该 Episode；`compatible.plugin` 不含插件版本 ⇒ 列出双向区间要求
升级其一；Episode 记录的 Preset `version` 与当前不同 ⇒ **不拒绝**，把上游 Stage 标 `stale` 并
提示可升级。

冲突一次报全，不静默取后者：`duplicate-id`（两个目录同 `id`）、`port-binding-conflict`（两个
同时启用的 Preset 给同一 Port 绑了不同 Provider）、`invalid-preset`（未知键或非法 `id`）、
`unknown-port`（Port 名是内核契约）。

校验是只读的，先跑它再启用：

```sh
# MCP 工具，纯只读，绝不安装或写文件；参数是 dir
video.preset.validate { "dir": "presets/my-preset" }
```

**信任边界**：Preset 是数据，但它的 `providers` 决定调用哪些命令行、`gates/` 决定验收阈值，
所以**安装一个 Preset 等价于信任它的作者**。插件不做签名、不做沙箱、不做权限隔离 —— 引入签名
体系就要密钥托管与分发方账号，首版用「显式告知 + 可见影响面」代替。

---

## 安全红线：这是网，不是沙箱

四条 hooks 分三层。**硬红线编译进插件、不可关、`onError: "deny"`**（拒不了就当作拒）：

| # | 规则 | 拦什么 |
| --- | --- | --- |
| **H1** | Delivery 不可变 | 指向 `deliveries/vN/` 的写 / 删：`rm`、`mv`、`cp` 覆盖、`>`/`>>` 重定向、`tee`、`truncate`、`sed -i`、`git checkout --`、`git clean` |
| **H2** | 跨 workspace 写入 | 解析后落在当前 workspace 根之外的写 / 删（保护正在出片的其它 worktree） |
| **H3** | 根目录删除 | `rm -rf /`、`/*`、`~`、`$HOME`、`--no-preserve-root` |
| **H4** | 历史改写 | 对**已有上游**的分支 `git push --force`/`-f`/`--force-with-lease`、`git reset --hard` |

**软红线只警告、绝不拦**（`onError: "pass"`）：**S1** `pkill`/`killall` 按名字杀进程；
**S2** 宣告 `release`/`已释放`/`freed` 但同一命令序列里没有 `Active assignments: 0` 与
`0.00/hr` 读数；**S3** `setsid`/`nohup` 起长驱动。

**Preset 规则**以数据给出（`preset.json.redLines[]`），默认 `onError: "pass"`，逐条可关。关掉
一条就写入设置并标注**「已放宽」**，Acceptance Tab 常显一条「有 N 条 Preset 规则已放宽」——
放宽是可见的，不是悄悄消失。Preset 规则**不能**覆盖或削弱硬红线：加载期就拒绝与 H1–H4 同
`id` 的规则。

> ### ⚠️ 这是网，不是沙箱
>
> 三道防线（`terminal.send`、`agent.tool.before`、`editor.save.before`）用**原始文本的词法与
> 子串匹配**判定，不做 shell 解析，因此**拦不住**：经变量间接构造的命令、写进脚本再执行的命令、
> 以及**插件看不到的终端**（SSH 远端、非 Orca 终端）。`agent.tool.before` 的拒绝还依赖具体
> agent 是否真的等待。
>
> 把它当成「提醒你别手滑」的网，而不是「保证不会出事」的隔离。每个命令仍然要你自己判断。

插件另外永不代做的事：**凭证登录与付费操作**（只把 Stage 置 `blocked` 升级给人）、**强行终止
外部进程**、**静默切换监听端口**（4739 被占就报 `port_conflict` 并给出 PID 与命令）。

---

## 四类读者的下一步

**创作者** — 装好插件，先把 `projectsRoot` 指向一个你真在做的项目，看索引把你认成
`declared` 还是 `guessed`。然后只跑 `script` 一个 Stage：先 `plan` 看它算出什么，再 `run`。
第一期走通前别急着开第二个 Episode。

**审片人** — 从 Acceptance Tab 进：先看机器 Gate 的读数与证据位置（`evidence` 指向哪个文件），
再签你的人工项。要逐帧看的用 `Open Review Desk`，那才是真播放器。一处要改就用 Note 圈出来 +
Claim 认领，别直接把整片打回。

**Agent 协作者** — 先读 `video://guide/workflow`（它写着 Stage 顺序、七态含义、Dry Run 约定、
红线清单、如何解除 `blocked`、Preset 信任边界），再 `video.episode.list` 找目标。破坏性动作
一律先 Dry Run；`blocked` 不是你可以自己解的，`unblockedBy` 是机器可读谓词，等它成立再重跑。

**第三方 Preset 作者** — 从 `presets/chaoai-v3/README.md` 抄结构，别抄内容。只提交 JSON 与
Markdown，`providers` 只绑定不实现，`version` 按语义化升级（改阈值或模板语义就要升，否则下游
Episode 永远不会收到 `stale` 提示）。发之前跑一次 `video.preset.validate`。

---

## 截图

`assets/screenshots/` 里的 6 张都是 `orca plugin shot` 的**真实输出**，不是修图。360px 是侧栏的
实际宽度，`editor-*` 是 900px 宽的编辑器视图。

| 文件 | 内容 | 来源里程碑 | 字节 |
| --- | --- | --- | --- |
| `acceptance-dark.png` | Acceptance（深色）：结论、人工复核、Frames、机器 Gate A1–A3 读数 | M1-6 | 217,425 |
| `acceptance-light.png` | 同一 Acceptance 的浅色版 | M1-6 | 206,739 |
| `queue-dark.png` | Queue（深色）：状态栏读数、TTS 与 GPU 两个槽位、逐 Job 行 | M1-6 | 99,086 |
| `editor-dark.png` | 原生审片台（深色）：Shots、Notes、Claim、Media Bridge 帧缩略图 | M2-2 | 113,455 |
| `editor-light.png` | 同一 Episode 的浅色版 | M2-2 | 111,423 |
| `settings-conflict-dark.png` | Settings（深色）：MCP 端口冲突横幅（4739 + PID） | M3-1 | 81,437 |

合计 **829,565 字节（约 810 KB）**，6 张，均在 Spec §4.4.5 的「≤ 6 张且合计 ≤ 8 MB」内。

拍摄时点早于 M3-3，因此**不含 M3-3 在 Settings Tab 新增的红线区文案** —— `settings-conflict-dark.png`
里红线区还不存在，仍是「Nothing configured yet」空态。另需注意 Orca 的 `screenshots[]` 要求
每张 ≥ 1280×800，这些图是侧栏真实宽度，所以它们只在 README 与 `assets/` 里，不在清单里
（清单只声明 `icon` 与 `cover`）。

封面 `assets/cover.png`（1600×900，580,542 字节）与图标 `assets/icon.png`（512×512，127,833 字节）
都是本地用 HTML/SVG + 系统字体渲染的矢量形状，**没有下载任何外部素材**，也不含成片或路径。

---

## 仓库结构

```text
orca-plugin.json          # 清单：五项权限、1 面板、1 编辑器、1 状态栏项、1 MCP server、4 hooks
src/                      # 无构建步骤，Orca 直接加载这些 .ts / .html / .mjs
  worker.ts               # 插件入口
  console.html/.js        # 5 Tab 控制台
  episode.html/.js        # 原生审片台
  stages.ts  ports.ts     # 九 Stage 状态机、八个 Port
  avatar-gpu.ts           # 第九个 Port（lip-sync）
  queue.ts   acceptance.ts review-editor.ts merge.ts
  hooks.ts                # H1–H4 / S1–S3 分层判定
  mcp-server.ts mcp-tools.ts mcp-entry.mjs   # 20 工具 + 5 Resource
  manifest.test.mjs       # 清单契约与发布资产预算
presets/chaoai-v3/        # 第一个 Preset 的独立发布说明
assets/                   # 封面、图标、6 张截图
docs/spec/  docs/adr/  docs/grill/  docs/probes/  docs/tickets/
GLOSSARY.md               # 领域词表：写票、写码、写文档都按它来
```

自检（四条门禁，全本地、离线）：

```sh
orca plugin types . && npx tsc -p .   # .orca/types 由第一步生成，已在 .gitignore 里
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
```

---

## 许可证

SPDX 表达式：**`MIT`**。标准条款见 [`LICENSE`](LICENSE)。

**版权署名主体尚未确定** —— `LICENSE` 里那一行仍是占位
`[Copyright Holder — 待 Owner 确认]`，本仓库**不代填**任何个人或组织名。署名主体确定后，
需要同时更新 `LICENSE`、`orca-plugin.json` 的 `license` 字段保持 `MIT` 不变，以及
`presets/chaoai-v3/` 的对应说明。

本仓库**尚未**向 Orca 插件目录（catalog）提交任何内容，也没有做任何第三方账号操作；
`orca plugin release-entry` 的输出可用，但发布是另一个动作，要单独决定。
