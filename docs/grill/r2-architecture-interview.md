# R2 架构访谈：Orca 视频工作流插件（首版即开源通用）

> **状态**：第 1 轮 5 题由 **Owner 逐题确认**（human-decided，全部采纳推荐方案）。第 2–4 轮共 11 题**未经 Owner 答复**：第 2 轮已真实发出（`msg_68ba8d448caa`）但 coordinator 停运；第 3–4 轮为避免把任务永久冻结在挂起的提问上而未发问。这 11 题由 worker 在 coordinator 两次书面授权（`msg_ae7350fca581`、`msg_c70617216da4`）下代裁，**逐条标注「代裁 · 待 Owner 复核」**。
> 因此 frontier 已穷举、设计树无静默假设节点，但「Owner 确认达成共识」这一步**只完成了第 1 轮**。本文档按 provisional-settled 提交：内容可执行、结论可推翻，Owner 复核后即为 settled。
> 第 1 轮提问经 `orca orchestration ask` 真实发出（消息 `msg_ae7350fca581`）；coordinator（`RUN_83BDD6F44CA9`）一度停运并书面授权代裁，随后 Owner 逐题答复（消息 `msg_4a7a2abdfdf0`），故第 1 轮以 human-decided 记录。第 2–4 轮的处理见 §4：第 2 轮已发出未获答复，第 3–4 轮未发问，均由 worker 代裁并标注待复核。
> 本轮为纯设计与文档：未编写插件业务源码，未修改 `chaoai-video-factory`、`.orca/bots/video-creator/projects/` 或任何 `deliveries/vN`，未进入 `ep-gemini-live-duplex-1` worktree。

## 0. skill 执行证据

| skill | 绝对路径 | 加载方式 | 说明 |
| --- | --- | --- | --- |
| `grill-with-docs` | `/Users/apple/.agents/skills/grill-with-docs/SKILL.md` | **直接读取（非原生调用）** | 宿主未暴露该 skill 名，按任务约定回退读取并执行；其正文只要求「调用 grilling 与 domain-modeling 两次」。 |
| `grilling` | `/Users/apple/.agents/skills/grilling/SKILL.md` | **直接读取（非原生调用）** | 遵循其设计树 / frontier / 每轮编号加推荐答案 / 等答复再推进的协议。 |
| `domain-modeling` | `/Users/apple/.agents/skills/domain-modeling/SKILL.md` | **直接读取（非原生调用）** | 遵循其术语冲突即时叫停、术语固化即落盘、ADR 三条件门槛。 |
| `domain-modeling/GLOSSARY-FORMAT.md` | `/Users/apple/.agents/skills/domain-modeling/GLOSSARY-FORMAT.md` | 直接读取 | 约束 `GLOSSARY.md` 格式（分组、`_Avoid_`、交叉加粗）。 |
| `domain-modeling/ADR-FORMAT.md` | `/Users/apple/.agents/skills/domain-modeling/ADR-FORMAT.md` | 直接读取 | 约束 `docs/adr/000N-*.md` 格式（标题即决策、1–3 句、可选 Considered Options / Consequences）。 |

辅助事实来源（非设计 skill）：`orca skills get orca-plugin-authoring` 及 8 份 `references/*.md`，并只读解包 `/Applications/Orca.app/Contents/Resources/app.asar`。

**问答通道**：决策问题一律经 `orca orchestration ask` 发回 coordinator 转述 Owner，本文件未使用任何本地提问组件（未使用 `AskUserQuestion`）。

## 1. 决策归属

| 归属 | 内容 | 标记 |
| --- | --- | --- |
| Owner 已拍板 | P1 首版即开源通用；P2 审片台 M0→M4 节奏；P3 本地 MCP 开启；P4 新建独立插件仓库并收拢通用脚本；P5 先做仓库内架构访谈 | 直接采用，不再提问 |
| **Owner 已确认（human-decided）** | 第 1 轮 Q1–Q5：身份与命名、能力最小集、版本下限、媒体桥双轨、长驻进程归属（见 §4 第 1 轮） | 已定，可直接落 ADR |
| **代裁 · 待 Owner 复核** | 第 2 轮 Q6–Q9（已发出、未获答复）与第 3–4 轮 Q10–Q16（未发问）：核心接缝、执行与跨平台、agent 表面与数据边界 | 每题保留推荐与代价；Owner 复核后逐条转正 |

边界：凡涉及人类决策、凭证、第三方账号、付费服务、人工审批或不可逆 live 数据操作者，本轮**一律未代办**，而是留作未决（见 §5）。

## 2. 已拍板前置（Owner）

| # | 决策 | 落点 |
| --- | --- | --- |
| P1 | 首版即开源通用：第一天抽离主题、Provider 与规则；ChaoAI V3 是首个预设/适配器 | ADR-0001 |
| P2 | 审片台按原路线：M0→M1 控制台/队列/验收并唤起 `review-desk`；M2 原生化进 Custom Editor；M3 MCP/Hooks；M4 开源发布资产/打磨 | ADR-0007 |
| P3 | 本地 MCP 服务开启，端口冲突显式报错、不静默抢占 | ADR-0006 |
| P4 | 新建独立插件仓库并把通用脚本收拢进去（实施阶段执行） | ADR-0010 |
| P5 | 规划入口为先做仓库内架构访谈（即本轮） | 本文档 |

## 3. 事实核查（只读；Orca **1.4.316**）

`orca --version` → `1.4.316`。每条标注出处；与任务书（交接文档）不一致者集中列在 §3.4。

### 3.1 插件契约核验表

出处 `[F]`：`orca skills get orca-plugin-authoring` 与其 `--reference references/{manifest,host-api,recipes,components,events,workflow,cli}.md`。这些 references 抬头写明由 `config/scripts/generate-plugin-authoring-skill-references.mjs` 生成，即与本机 Orca 版本对应。

| 编号 | 主题 | 实测契约 | Since | 与任务书 |
| --- | --- | --- | --- | --- |
| F1 | 清单格式 | `manifestVersion: 2` 必填；格式 2 要求 `engines.orca >= 1.4.245`；未知键一律拒绝 | 1.4.245 | 一致 |
| F2 | 执行档位 | `execution` 为**单值**，取最高所需：`data` < `declarative` < `sandboxed-ui` < `trusted-worker`；超出档位的贡献校验失败 | 1.4.245 | 一致 |
| F3 | 面板 | `contributes.panels` ≤ 64；`ui: "html" \| "components"`；`whenHidden: "close" \| "keep"` | 1.4.160 / 1.4.246 / 1.4.291 | 一致 |
| F4 | 状态栏 | `contributes.statusBarItems` ≤ 8；`tone`/`command`/`tooltip`；`alignment: left\|right`；**带 `main` 且有状态栏项的插件，worker 在启用期间常驻**，可用 `statusBar.update` 主动刷新 | 1.4.248 / 1.4.300 | 一致 |
| F5 | 自定义编辑器 | `contributes.customEditors` ≤ 16；`contentKind: text\|bytes`；`frame: any\|isolated`（`isolated` 在浏览器客户端退回 Source 并提示需要桌面端）；**编辑器帧拿不到文件路径、无文件系统访问**；同步走 `orca.document.session()`，冲突按 id 合并；Orca 不保留撤销历史 | 1.4.245 / 1.4.248 | 一致，但"三方合并键"必须由插件自定义（Q16） |
| F6 | MCP 声明 | `contributes.mcpServers` ≤ 16；每项二选一 `url`（Streamable HTTP）或 `command`+`args`+`env`（本地 stdio）；列在 Settings → MCP servers 的 From plugins，**供给 Orca 启用的 agent** | **1.4.276** | **需修正，见 C3** |
| F7 | `skills` 保留位 | `agentHarnesses`、`skills`、`taskSources`、`connections`、`sidebarCards` **必须留空数组、不可构建** | — | 一致 |
| F8 | Hooks | ≤ 8；8 个事件含 `agent.tool.before`、`terminal.send`、`editor.save.before`；`onError: pass\|deny`；**超 2 秒或抛错即当作放行**；`editor.save.before` **只拦手动保存、不拦自动保存**；`agent.tool.before` 的 `{deny}` 依赖具体 agent（文档点名 Claude Code 会等） | 1.4.248 | 一致，补齐两个坑 |
| F9 | 包体上限 | 单插件 **≤ 2,000 文件且 ≤ 50 MiB**；单转译文件 ≤ 1 MiB；编辑器/面板脚本 ≤ 16 MiB；截图 ≤ 6 张且合计 ≤ 8 MB；封面 ≤ 1024 KB；图标 ≤ 256 KB（PNG/WEBP、≥128×128、正方形） | — | 任务书只说"上限"未给数，补齐 |
| F10 | 身份与命名 | 安装身份为 `<publisher>.<id>`；**`publisher` 已废弃、由来源派生**（目录安装 = `local`，catalog/Git 安装 = 仓库 owner）；`publisher` 写值被忽略；`id` 为 kebab-case，**以 `orca-` 开头属官方保留**；保留 owner 含 `stablyai`/`official`/`anthropic`/`openai`/`github`/`orca*` | 1.4.160 / 1.4.246 | **需修正，见 C1** |
| F11 | License | `license` 为 SPDX 表达式 | 1.4.245 | 一致 |

### 3.2 沙箱与媒体桥：源码级证据

任务书要求核验「沙箱禁网与媒体桥限制」。此处不只依赖文档，而是只读解包 `app.asar`（`npx @electron/asar extract`）后检索，得到以下结论。

#### E1 · 每个插件独立 session 分区，且被强制走本地代理

`out/main/chunks/main-lazy-plugins-BvvkD2c6.js`：

```js
async function Bt(e){
  let t = O.session.fromPartition(a.fd(e)), n = await E.F();
  await t.setProxy({ mode:'fixed_servers', proxyRules:`127.0.0.1:${n}`, proxyBypassRules:'<-loopback>' });
  t.protocol.isProtocolHandled('orca-plugin-frame') || t.protocol.handle(a.ad, ...);
}
```

`<-loopback>` 的语义是**取消 loopback 的隐式直连豁免**，即发往 `127.0.0.1` 的请求同样被代理接管。结论：插件帧在 session 层就拿不到外网，也拿不到本机 `127.0.0.1` 上的服务——包含现成的审片台 `127.0.0.1:4736`。

#### E2 · 插件帧存在两条 CSP，严格程度不同

第一条是生成外壳里的 meta CSP（`_e()`，供 `readShell()` 包住入口）：

```text
default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data:; font-src data:; base-uri 'none'; form-action 'none'
```

无 `media-src` ⇒ 回落 `default-src 'none'`，视频与音频被完全禁止；`img-src` 只允许 `data:`（不含 `blob:`、不含 `'self'`）；脚本只允许内联。

第二条是 `orca-plugin-frame` 协议响应头 CSP（随 `{"Content-Security-Policy": ve, "X-Content-Type-Options":"nosniff", "Cache-Control":"no-store"}` 返回）：

```text
default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src data: 'self'; media-src 'self' data: blob:;
connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'none'; object-src 'none';
base-uri 'none'; form-action 'none'
```

两条都禁止任何外部 origin。若同时生效（meta 与 header 取交集），交集由第一条主导。

#### E3 · 图片走专用协议，只认插件自有槽位

`out/main/chunks/packed-backend-startup-CXV4gnm_.js`：`orca-plugin-image://` 只接受 `sha/<64 hex>`，或 `installed/<pluginKey>/<contentHash>/<slot>`，其中 slot 必须匹配 `icon`、`cover`、`screenshot-\d{1,2}`、`editor-\d{1,2}`、`new-file-\d{1,2}`、`theme-\d{1,3}(-video)?`、`font-\d-\d`。因此 `Image` 组件**无法指向项目目录里的任意图片**，只能是插件自身资产。

#### E4 · components 面板没有媒体组件

`references/components.md` 的完整组件表里只有 `Image`，没有 `Video`/`Audio`/`Canvas`；组件面板由 Orca 原生绘制（无 DOM、无 hooks）。「在 components 面板里播放视频」不是既有能力。

#### E5 · 尚未定论、必须实测的一条

面板顶层文档最终走第一条外壳 CSP 还是仅第二条响应头 CSP，决定 `blob:` 视频能否在面板内播放。本轮为纯只读核查、**未运行任何插件**，因此不把「面板内可播视频」当作既有能力，并在 ADR-0007 里把它设为 M2 的前置探测门。

### 3.3 生产资产只读盘点

#### 引擎仓库 `/Users/apple/workspace/chaoai-video-factory`

分支 `main`，HEAD `e2a3f5a`。只读核验到的未提交改动与任务书**完全吻合**，本轮未触碰：

```text
 M 02-video-workflow/engine/lib/engine.js            (+4  / -1)
 M 02-video-workflow/scripts/verify_v3_delivery.py   (+20 / -11)
?? 02-video-workflow/render-sfx-events.json
?? 02-video-workflow/render-v3-telemetry.json
```

`git worktree list` 显示 6 个工作树，含 `ep-gemini-live-duplex-1`（`b05383c`）。本轮未进入该 worktree，未运行任何写操作。

#### 通用与预设的天然分界（初判）

| 路径 | 形态 | 判断 |
| --- | --- | --- |
| `02-video-workflow/engine/render.mjs` | 参数化渲染入口（`--page/--from/--to/--fps/--workers/--out/--audio/--stills/--sfx-out/--telemetry-out`） | 通用渲染契约 |
| `02-video-workflow/engine/lib/{engine,lint}.{js,mjs}` | 时间轴引擎、规则引擎 | 通用内核 |
| `02-video-workflow/engine/lib/kit-chaoai-v3.js`（48 KB） | 视觉组件包 | **预设资产** |
| `02-video-workflow/engine/lib/kit-editorial.js`（89 KB） | 另一套视觉组件包 | 预设资产（说明内核确实可挂多套） |
| `02-video-workflow/engine/tools/` | `curvecheck.mjs`、`make-subs.py`、`motioncheck.py`、`new-project.sh` | 通用工具 |
| `02-video-workflow/brand/brand-theme.v3.*` | 暖曜工作室风令牌 | **预设资产**，必须外置 |
| `02-video-workflow/scripts/` | `scaffold_v3_project.py`、`verify_v3_delivery.py`、`make_v3_transition_sheet.py` | 收拢候选；验收脚本内含 ChaoAI 专属阈值 |
| `02-video-workflow/review-desk/` | `server.cjs`、`rv.cjs`、`codex-note.cjs`、`web/`、`server.test.cjs` | 已是独立本地 HTTP 服务（`127.0.0.1:4736`），天然是插件的外部引擎 |
| `02-video-workflow/audio/` | `mix.py`、`mix_v3.py`、`build-sfx*.py`、`sfx-manifest*.json`、`sfx/`、`sfx-v3/` | `mix.py` 通用；`sfx-v3` 与 `sfx-manifest.v3` 属预设 |
| `02-video-workflow/handbook/` | `script-v3.template.md`、`design-tokens.json`、`检查表.md`、`制作手册.md` | `script-v3` 属预设；设计令牌可能通用 |

#### 项目真源 `/Users/apple/.orca/bots/video-creator/projects/`

`README.md` 声明 21 个项目且为「唯一真源」；`engine`、`brand` 两个符号链接指回仓库。已确认 `douyin-mg-template`（模板/基础设施，标注「勿删」）与散落脚本点 `openai-skydive/scripts/`（17 个脚本：`build_episode_data.py`、`package_delivery.py`、`stitch_ip_frames.py`、`capture_docs*.mjs`、`h3_*.py|sh`、`render_covers.mjs`、`align_highlights.py` 等）。

#### 规范文档 `/Users/apple/.orca/bots/video-creator/memory/` 与技能

`production-standard-v3.md`（62 行，Owner 十项纠偏定版）、`colab-ops.md`、`long-running-jobs.md`、`ego-lite.md`；`skills/{chaoai-v3-blueprint,chaoai-cinematography,chaipian}/SKILL.md`（90 / 84 / 69 行）。

三条与架构直接相关的事实，已写进 ADR：

1. `setsid`/`nohup` 起的驱动会在 automation run 结束后约 5–6 分钟被回收，PPID 已为 1 也照杀；要跨 run 存活必须用 `launchd`（`KeepAlive={SuccessfulExit:false}`、包装脚本先 `pgrep`）。
2. 长驻驱动里长 `time.sleep()` 会被吞掉且静默（`nanosleep` 不返回、日志停在同一行、CPU 几乎不涨）；退避须改 20s 分片 + `time.monotonic()` 截止。
3. 等 Colab 槽位脚本**不能** `pkill`，会把正在使用的 `run.sh` 子进程一起收掉、`finally` 立刻释放刚拿到的 L4；孤儿判据是 `colab sessions` 显示 `[?]` + `sessions.json` 为空 + 仍按 2.73/hr 计费，必须 `release_gpus.py` 后核对 `Active assignments: 0` 与 `0.00/hr`。

### 3.4 与交接文档的差异：纠正 3 条、补齐 2 条

| 编号 | 交接文档说法 | 实测结论 | 影响 |
| --- | --- | --- | --- |
| C1 | 「Plugin ID、License 与包结构（`local.*` 与发布态命名）」暗示可自己写 `local.` 前缀 | **不可**。`publisher` 已废弃且由来源派生：目录安装才得到 `local.<id>`，发布到 GitHub 后同一 `id` 的安装身份变 `<owner>.<id>` | 命名、存储键、设置键、文档路径均须与 publisher 解耦，否则本地装与发布装各读一套状态（ADR-0002） |
| C2 | 「沙箱禁网」 | 更精确：`connect-src 'self' data: blob:`（外壳变体为 `'none'`），外加 **session 级强制本地代理 + `<-loopback>`**。效果上外网与本机回环都不可达，但 `data:`/`blob:` 放行 | 媒体桥只能搬「字节」，不能搬「路径」或「URL」；`Image` 还额外受 `orca-plugin-image://` 槽位限制（ADR-0007） |
| C3 | 「本地 MCP 服务：开启（`contributes.mcpServers`，如 `127.0.0.1:4739/mcp`）」读起来像插件自己起监听 | `contributes.mcpServers` 只是**声明**，二选一 `url` 或 `command`+`args`+`env`，由 Orca 提供给**它启用的 agent**；监听进程归属需单独决定 | 进程归属成为必须拍板的架构问题（ADR-0006） |
| C4（补齐） | 包体上限无数字 | ≤ 2,000 文件 / ≤ 50 MiB / 单转译文件 1 MiB / 脚本 16 MiB / 截图 6 张合计 8 MB | 决定能否把 vendor 库（画布、图表）打进包：成片与素材永远不能进包 |
| C5（补齐） | Custom Editor「能拿到文件」语焉不详 | **编辑器帧拿不到文件路径、无 FS 访问**，只有文档文本 + `plugin.request` 回 worker | 审片台 M2 必须「worker 读盘 → 回传字节」，不能靠相对路径 |

## 4. 访谈记录

第 1 轮经 `orchestration ask` 真实发出（`msg_ae7350fca581`，含 5 题与每题推荐、代价），Owner 逐题确认（`msg_4a7a2abdfdf0`）。第 2 轮发出后（`msg_68ba8d448caa`，含 Q6–Q9）coordinator 停运，仅收到「Decide it yourself」（`msg_c70617216da4`）。第 3–4 轮不再发问：两次提问均以挂起告终，继续发问会使任务永久停在未答问题上，与「交出可执行的设计」直接冲突。因此 Q6–Q16 由 worker 代裁，每题保留推荐与代价，供 Owner 复核。

### 第 1 轮 · frontier 1（身份 / 授权 / 分发 / 媒体桥 / 长驻进程）

#### Q1 · 插件身份与命名

**问**：`id` 不能以 `orca-` 开头（F10），`publisher` 由来源派生。选项：(a) `id: video-studio`、仓库仍叫 `orca-video-studio`、name "Orca Video Studio"、license MIT；(b) `id: orca-video`；(c) 其它。

**答复**：Owner 确认采纳推荐方案（human-decided）：(a)。** 仓库名带 `orca-` 不受限，限制只针对 manifest 的 `id`；`id` 必须干净否则官方 catalog 直接拒收。代价：任何持久化键、缓存目录、CLI 别名不得写死 `local` 或 owner。

→ ADR-0002

#### Q2 · 执行档位与能力最小集

**问**：`execution` 取 `trusted-worker`（F2）。能力清单选项：(a) 只 5 项 `workspace:read`/`storage:own`/`settings:own`/`notifications:show`/`terminal:send`；(b) 追加 `secrets:own` 与 `agent:launch`；(c) 一次要齐含 `workspace:write`、`automation:*`。

**答复**：Owner 确认采纳推荐方案（human-decided）：(a)。** 开源首发的授权面越小越可信，每多一项都是安装时的一道审批门槛。代价：首版不在插件内保管 provider 密钥（只读环境变量或外部配置）；不能一键起 agent（只往终端写字）。两者可在 M3 追加，追加会触发一次重新审批。

→ ADR-0002

#### Q3 · 分发形态与版本下限

**问**：先「Git 仓库 + 文件夹安装」，M4 再进 community catalog。`engines.orca` 下限：(a) `>=1.4.300`；(b) `>=1.4.276`（刚好覆盖 `mcpServers`）；(c) `>=1.4.248`（只要 hooks 与状态栏）。

**答复**：Owner 确认采纳推荐方案（human-decided）：(a) `>=1.4.300`。** 1.4.316 是本机实测版本，1.4.300 起才有状态栏 `alignment` 左对齐，而「队列进度」最自然的落点就是状态栏左侧。代价：排除 1.4.276–1.4.299 的用户；若更看重早期安装量可降到 (b)，但队列进度只能留在右侧或改走面板。

→ ADR-0002

#### Q4 · 媒体桥策略

**问**：由 E1–E5 倒逼。选项：(a) 双轨——播放与圈注留在 Review Desk 真浏览器（`shell.openExternal` 打开），面板只做控制台/队列/验收与 `data:` 帧缩略图；(b) 坚持面板内播视频（需先实测 `blob:`）；(c) 面板直连审片台 HTTP。

**答复**：Owner 确认采纳推荐方案（human-decided）：(a)。** (c) 已被代码证据否掉（E1 强制代理 + E2 `connect-src`）；(b) 在只读核查中无法证明可行，若外壳 CSP 生效则彻底不行。代价：M1 是「两个窗口」体验，换来零风险与 M1 即可交付；M2 原生化成为带前置探测门的里程碑。

→ ADR-0007、ADR-0008

#### Q5 · 长驻进程归属

**问**：同时决定「后台队列」与「MCP 谁在 4739 监听」（C3 已澄清 `contributes.mcpServers` 只是声明）。选项：(a) 均由插件 worker 内建（worker 为非沙箱 Node 进程），`launchd` 降为重型任务的 Runner 适配层；(b) 全部外置守护；(c) 混合反向（MCP 在 worker、队列在 launchd）。

**答复**：Owner 确认采纳推荐方案（human-decided）：(a)，并附自保条款。** worker 能否常驻 `listen()` 尚未实测（文档未禁止，但本轮未运行插件），故实现必须把「监听成功」当作可失败前置：失败即降级为 (c)，不得把插件卡死。代价：「插件禁用 = 队列停」，因此 Stage Run 必须持久化、`running` 必须可重入。

→ ADR-0006、ADR-0004

### 第 2 轮 · frontier 2（核心接缝）

#### Q6 · Episode Descriptor 的形状、扩展名与向后兼容

**问**：扩展名选项 `*.video.json` / `*.chaoai.json` / `*.episode.json`；描述符是内嵌全部物料还是只做索引；旧格式如何处理。

**答复**：提问已发出（`msg_68ba8d448caa`），未获答复。**裁定（代裁 · 待 Owner 复核）**：文件名 `episode.video.json`，只含 `schemaVersion` 与对其它产物的**相对路径引用**，不内嵌。选 `.video.json` 的直接理由是 F5 的编辑器优先级规则——`.json` 被 Orca 自己接管、永远只作为「可选视图」，而更长后缀（如 `.video.json`）不在该名单内、**默认可视化打开**；若用纯 `.json`，审片视图永远要用户手切。`*.chaoai.json` 只读不写：遇到即按别名加载并提示已弃用，迁移写入前必须先备份、绝不原地静默改写。

→ ADR-0003

#### Q7 · Workflow Stage 状态机

**问**：四态够不够；`stale` 与 `blocked` 是否要独立；断点续跑如何判定。

**答复**：提问已发出（`msg_68ba8d448caa`），未获答复。**裁定（代裁 · 待 Owner 复核）**：七态 `pending`/`running`/`succeeded`/`failed`/`blocked`/`stale`/`skipped`，只有 `running` 非终态。`blocked` 专指等人（如等 Owner 审片），`failed` 专指有错要修——若合并，重试逻辑会去修一个并不存在的错。`stale` 指曾经成功但输入指纹已变，保留「上次可用结果 + 它已过期」两条信息，而不是直接回退 `pending` 丢掉后者。指纹 = 输入文件内容哈希 + Provider 版本 + Preset 版本 + 相关设置规范化快照。上游由 `succeeded` 转 `running` 时，下游一律降 `stale`。

→ ADR-0004

#### Q8 · Provider 端口划分

**问**：九个端口（`script`/`tts`/`avatar-gpu`/`render`/`audio-mix`/`qa`/`review-desk`/`delivery`/`hygiene`）是否合适；接口多大。

**答复**：提问已发出（`msg_68ba8d448caa`），未获答复。**裁定（代裁 · 待 Owner 复核）**：采纳这九个端口，每个接口只三件事——`probe()` 报可用性与不可用原因、`plan()` 把输入变成若干 Job、`run()` 执行一个 Job 并交出 Stage Run。这是本轮最重要的 deep-module 决定：接口窄到只有三个动词，而背后藏着 provider 选择、重试、超时、货币/配额与产物命名。九个端口按能力而非按供应商命名，因此换供应商不破坏契约。

→ ADR-0005

#### Q9 · Preset 包机制与 ChaoAI V3 落点

**问**：Preset 是插件内的配置段，还是独立目录包；ChaoAI V3 落在哪里；第三方预设如何装。

**答复**：提问已发出（`msg_68ba8d448caa`），未获答复。**裁定（代裁 · 待 Owner 复核）**：Preset 是独立目录包——`preset.json`（id、version、兼容区间、Provider 绑定、Gate 阈值、模板引用）、`theme.json`、`templates/`、`gates/`；从设置里声明的预设目录发现，第三方不必 fork 插件。ChaoAI V3 为 `presets/chaoai-v3/`：暖曜工作室风令牌、`kit-chaoai-v3.js`、`FULL_STAGE`/`BADGE_BR`/`BADGE_TR` 双态机位、F 型避让、A1–A6 阈值、开场与收尾文案规范全部进包。关键边界：Provider 写进 Preset 会让两家预设各抄一份「本地 ffmpeg 混音」，所以 Provider 是实现、Preset 只做绑定与阈值。

→ ADR-0005、ADR-0001

### 第 3 轮 · frontier 3（执行与跨平台）

#### Q10 · 脚本收拢边界

**问**：哪些散落脚本迁入插件仓库、哪些参数化逻辑抽成通用 CLI、如何避免硬编码路径且不惊动活跃 worktree。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：迁入插件的是**与预设无关的骨架**——`verify_v3_delivery.py` 拆出的通用判定（文件存在性、ffprobe 规格、R128 响度与真峰、帧差扫描）、`scaffold_v3_project.py` 的通用脚手架、`mix.py` 的响度核算、`make_v3_transition_sheet.py` 的排版内核。留在原仓库的是引擎本体与预设资产：`render.mjs`、`lib/*`、`review-desk/*`、`chaipian/`、`handbook/`、`brand/`。ChaoAI 阈值随 Preset 走。插件对外部引擎只走已存在的命令行契约（`render.mjs --page --from --to --fps --workers --out`；`rv.cjs init|list|claim|show|reply|rerender`），**不 import 其内部实现**。硬编码路径（`~/.orca/bots/video-creator/...`）改为参数或环境显式注入，默认按当前 workspace 推导。搬迁在独立分支与独立 worktree 完成，在产 worktree 一律只读。

→ ADR-0010

#### Q11 · Runner 接口与跨平台边界

**问**：`launchd` 适配层 vs 通用 Runner 接口；Windows/Linux 如何。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：Runner 作为 Port，接口 `start`/`poll`/`cancel`/`recover`。适配器三档：`inline`（worker 子进程，短任务）、`launchd`（macOS 重型长任务，`KeepAlive={SuccessfulExit:false}`、包装脚本先 `pgrep` 防重复）、`manual`（打印命令让用户自己跑，全平台兜底）。判据来自 §3.3 的生产事实：`setsid`/`nohup` 起的驱动会被回收，跨 run 只能靠 `launchd`；长 `time.sleep()` 会被静默吞掉，退避须 20s 分片 + 单调时钟截止并在单片超 300s 时 `os._exit(4)` 交给 `KeepAlive` 拉起。

→ ADR-0006

#### Q12 · GPU 抢卡、孤儿保护与代理回退如何配置化

**问**：这些是写死在代码里、写进 Preset 阈值、还是用户设置。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：既不是硬编码也不是审美，而是**配置项 + Gate**。配置：`h3_idle_timeout`（默认 1800）、`h3_max_timeout`（默认 21600）、`proxy_fallback`（`proxy-first` / `direct-first`）、重试窗口上限（每时间窗最多探 1–2 次）。Gate：释放后必须核到 `Active assignments: 0` 与 `0.00/hr` 才算通过，孤儿判据为 `colab sessions` 显示 `[?]` 且 `sessions.json` 为空。代理策略：代理失败一次即切直连，A100 保留直连兜底。这些默认值来自生产事故记录，不是猜测，因此写进 Preset 的 `gates/` 与设置默认值而非代码常量。

→ ADR-0005、ADR-0009

### 第 4 轮 · frontier 4（面向 agent 的表面、红线与数据边界）

#### Q13 · MCP 工具命名与 Resource 暴露

**问**：工具如何命名；只读信息用工具还是 Resource；`contributes.skills` 仍是保留位（F7）时流程指引放哪。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：工具命名 `video.<verb>.<noun>`（如 `video.episode.list`、`video.stage.run`、`video.review.pull`），前缀用于与用户自带 MCP server 共存；工具集合**镜像 Stage 状态机**而不按 Provider 暴露，否则每换供应商就要改工具表。只读信息走 MCP Resource：`video://episode/<slug>/{descriptor,status,notes}`。流程指引因 `skills` 为保留位，以 Resource `video://guide/workflow` 与 prompt 形式提供，不伪装成 skill；未来该位开放时内容原样迁成 skill，URI 保留为兼容别名。

→ ADR-0012

#### Q14 · 安全红线 Hooks 分层、干跑与端口冲突

**问**：哪些红线不可关、哪些随 Preset 可关；`onError` 怎么配；干跑与端口冲突策略。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：**通用硬红线**编译进插件、不可关、以 `onError: "deny"` 声明（失败关闭）：拒绝任何对 `deliveries/vN/` 的写入或删除（交付不可变）、拒绝跨 workspace 写入、拒绝 `rm -rf /` 与 `rm -rf ~`、拒绝向已推送分支 `git push --force` 或 `reset --hard`。**Preset 规则**以数据给出、用户可关、默认 `onError: "pass"`。**软红线**只警告：按名字杀进程（`pkill` 会连带收掉 `run.sh` 并立刻释放刚拿到的 L4）、未核对 `0.00/hr` 就宣告「已释放」。三条实现约束因 F8 而定：hook 有 2 秒预算、超时即放行，所以必须先出判定再 `void` 发通知；`editor.save.before` 不拦自动保存，故红线必须同时在终端层生效；`agent.tool.before` 的 `{deny}` 依赖具体 agent，不能单选。破坏性 MCP 工具默认 `dryRun: true`；端口冲突显式报错并附占用者，不静默换端口（P3）。

→ ADR-0009、ADR-0012

#### Q15 · 21 个既有项目的零破坏索引与迁入

**问**：首次接入如何发现既有项目；是否改造其目录；写入边界。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：首次接入只做**只读**扫描——先找 `episode.video.json`（及旧别名 `.chaoai.json`），找不到则按 `deliveries/vN/` 与 `copy_v*/script_v*` 的存在性启发式归类；索引存插件自己的存储，不写回项目目录。写入只有「采纳」（adopt）一条路径，且必须逐期显式触发、触碰既有文件前先备份；`deliveries/vN/` 任何情况下不改写。`.cache`、抽帧缓存一律不索引。启发式归类一定会错，因此界面必须把「这是猜的」标出来，不得伪装成事实。

→ ADR-0011

#### Q16 · 三方合并键与 `review/notes/N001/` 兼容

**问**：自定义编辑器原生化后，外部写入与草稿冲突按什么合并；既有审片数据是否沿用。

**答复**：未发问（两次提问均因 coordinator 停运而未获答复，继续发问会使任务永久挂起）。**裁定（代裁 · 待 Owner 复核）**：沿用既有形态——一条 Note 落在 `review/notes/<Nxxx>/`（原图 + 圈注图 + 文字），`state.json` 存镜头/版本/意见状态，`queue.jsonl` 记新意见；插件读写这些既有产物，不另立第二套。合并一律按标识不按下标：镜头按 Shot 的 `id`，意见按 Note 的 `id`。这与 F5 一致——编辑器帧没有路径也没有 FS 访问，只能靠 `orca.document.session()` 的 `merge(base, outside, mine)` 自行合并，不实现 `merge` 时外部写入会直接覆盖草稿。`N001` 一旦分配不复用，删除只标记不重排，否则按 id 合并的前提消失。

→ ADR-0008

### 4.5 frontier 状态

| 分支 | 覆盖问题 | 状态 |
| --- | --- | --- |
| 身份 / 授权 / 分发 | Q1–Q3 | 已裁定 |
| 媒体桥 / 审片台落地 | Q4、Q16 | 已裁定 |
| 长驻进程 / 队列 / 跨平台 | Q5、Q11、Q12 | 已裁定 |
| 核心接缝（描述符 / 状态机 / 端口 / 预设） | Q6–Q9 | 已裁定 |
| 脚本收拢 | Q10 | 已裁定 |
| 面向 agent 的表面与红线 | Q13、Q14 | 已裁定 |
| 既有数据边界 | Q15、Q16 | 已裁定 |

frontier 已穷举：设计树的每个分支都访问过（身份与授权、分发、媒体桥与审片台、长驻进程与跨平台、核心接缝、脚本收拢、agent 表面与红线、既有数据边界），没有留作静默假设的节点。第 1 轮已获 Owner 确认；第 2–4 轮为代裁，**「共同理解」需 Owner 复核后才成立**。

## 5. 未决与 Out-of-Scope

### 5.1 必须由人决定（本轮明确未代办）

1. **是否接受第 2–4 轮 Q6–Q16 的 11 条代裁**，尤其是 Q6 的 `.video.json` 扩展名、Q9 的预设包边界与 Q14 的红线清单。
2. **许可证主体**：MIT 与 `chaoai-video-factory` 一致，但开源主体署名（个人/组织）需 Owner 定。
3. **catalog 发布**：F10 规定发布使用用户 GitHub 身份，属第三方账号操作，本轮未做。
4. **`episode.video.json` 是否要成为对外稳定 schema**（一旦发布即契约），以及 schema 版本号策略。

### 5.2 待实测（不阻塞文档，阻塞对应里程碑）

| 项 | 阻塞 | 判据 |
| --- | --- | --- |
| worker 能否常驻 `listen()` | M1 的 MCP 落地 | 起一个最小 worker 监听 4739，成功即 (a)，失败降级 (c) |
| 面板内 `blob:` 视频可播性（E5） | M2 审片台原生化 | 真跑一次插件面板，用 `<video src=blob:>` 播 1 秒 |
| `orca-plugin-image://` 是否接受 `data:` | 面板缩略图实现 | 实测 `Image src="data:image/png;base64,..."` 是否渲染 |
| Custom Editor `merge` 在两视图并存下的行为 | Q16 的冲突体验 | 用 `mockEditorHost` 叠加一次真实外部写入 |

### 5.3 Out-of-Scope（本轮明确不做）

- 不编写任何插件业务源码、不建 `orca-plugin.json`、不跑 `plugin create`。
- 不修改 `chaoai-video-factory`（含其 6 个工作树）、不修改 `.orca/bots/video-creator/projects/` 与任何 `deliveries/vN`。
- 不做脚本搬迁（属 P4 实施阶段）、不做 21 个项目迁移、不发 catalog、不动凭证与付费服务。
- 不决定视觉设计细节（色值、字号、动效曲线），这些属 Preset 与后续 UI 轮次。

## 6. 留给 `R9 to-spec` 的衔接输入

R9 可直接消费本轮产出，不需要再回读事实核查：

1. **契约面**：`episode.video.json` 的字段表与 `schemaVersion` 迁移规则（ADR-0003）；七态状态机与指纹定义（ADR-0004）；九个 Port 的三动词接口签名（ADR-0005）。
2. **包结构**：`presets/<id>/{preset.json,theme.json,templates/,gates/}` 的字段清单与兼容区间校验（ADR-0005）；插件目录布局与 2,000 文件 / 50 MiB 预算的分配（F9）。
3. **MCP 表面**：`video.<verb>.<noun>` 工具表初稿与 `video://` 资源清单（ADR-0012），每项标注 `dryRun` 语义。
4. **红线规则表**：硬红线的匹配式与 `deny` 文案、`onError` 取值、软红线的警告文案（ADR-0009）。
5. **里程碑门**：M1 的两条探测（worker listen、`orca-plugin-image://` 对 `data:`）与 M2 的前置探测（`blob:` 视频），作为 M2 的准入条件（ADR-0007、§5.2）。
6. **迁移脚本**：`.chaoai.json` → `.video.json` 的别名读取与备份式迁移（ADR-0003）；「采纳」流程的备份与幂等要求（ADR-0011）。
7. **验收对拍**：拆出的通用判定与旧 `verify_v3_delivery.py` 在同一输入上结论必须一致（ADR-0010）。
