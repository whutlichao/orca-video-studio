# M4-2 包体预算核账（Spec §4.4.5）

**结论：无超限项，无需瘦身。** 入库包体实测 **78 文件 / 2,795,906 字节（2.666 MiB）**，
`orca plugin inspect` 在干净归档树上读到同样的 **78 文件 / 2,795,906 字节**；在本机工作树里读数是
**80–89 文件 / 9.40–9.51 MiB**（多出来的全是没入库的本地缓存，见 §6）。三档口径都远低于
Spec §4.4.5 的 **2,000 文件 / 50 MiB** 上限；单文件、面板与编辑器脚本合计、发布资产、
硬性禁令四项也全部合规。

- 测量时点：`main` `d8c3e4c`（`docs: ship M4-1 release assets, README and MIT license (#19) (#42)`），worktree 干净。
- 口径：文件数与体积一律取**实测命令输出**，不用 §4.4.5 的分配表反推。分配表是预算，不是事实。
- 入库口径用 `git ls-files`（干净 clone 里 `orca plugin inspect` 看到的正是这批文件），
  安装口径用 `orca plugin inspect --json`（会额外哈希工作树里残留的工具缓存，见 §6）。

### Acceptance 对照（Issue #20）

| Issue #20 检查项 | 本报告位置 | 实测结果 |
| --- | --- | --- |
| `inspect --json` ≤ 2,000 文件 / 50 MiB，且贴原始输出片段 | §1、§6 | 干净树 78–79 文件 / 2.67–2.68 MiB；本机工作树 80–89 文件 / 9.40–9.51 MiB |
| 单转译产物 ≤ 1 MiB；面板与编辑器脚本合计 ≤ 16 MiB | §2 | 67,502 B（6.4%）；88,414 B（0.53%） |
| 分区读数表与 §4.4.5 逐行对照 | §3 | 五分区全部合规，见逐行表 |
| 硬性禁令自查（成片 / 素材 / `.cache` / 抽帧缓存 / `node_modules` / vendor） | §5 | 全部 0 命中 |
| 超限项已瘦身，并给出前后读数与做法 | 开头结论 | **无超限项，无需瘦身**（无可附的前后读数） |
| `validate` / `check` / `test` / `shot` 仍全过 | §7 | 前三项 exit 0、248 断言全绿；`shot` 因本机锁屏未强跑，复用 M4-1 截图并如实标注 |
| 不修改 `GLOSSARY.md`、`docs/adr/*`、`docs/spec/*` | 本文件末尾 | 本票只新增本报告 |

---

## 1. `orca plugin inspect . --json` 原始读数

```text
$ orca plugin inspect . --json        # exit 0
```

```jsonc
{
  "ok": true,
  "result": {
    "kind": "plugin",
    "valid": true,
    "errors": [],
    "plugin": {
      "pluginKey": "local.video-studio",
      "name": "Orca Video Studio",
      "version": "0.1.0",
      "needsApproval": true,
      "grants": {
        "execution": "trusted-worker",
        "capabilities": [
          { "kind": "workspace:read" },
          { "kind": "storage:own" },
          { "kind": "settings:own" },
          { "kind": "notifications:show" },
          { "kind": "terminal:send" }
        ],
        "contributions": [
          { "kind": "panels",         "name": "Video Studio" },
          { "kind": "commands",       "name": "Video Studio: Open Queue" },
          { "kind": "events",         "name": "workspace.created" },
          { "kind": "events",         "name": "workspace.removed" },
          { "kind": "hooks",          "name": "terminal.send" },
          { "kind": "hooks",          "name": "agent.tool.before" },
          { "kind": "hooks",          "name": "agent.tool.after" },
          { "kind": "hooks",          "name": "editor.save.before" },
          { "kind": "customEditors",  "name": "Episode", "detail": ".video.json" },
          { "kind": "statusBarItems", "name": "Video Studio · Idle" },
          { "kind": "mcpServers",     "name": "video-studio", "detail": "node src/mcp-entry.mjs" }
        ]
      }
    },
    "contentHash": "8f4b420f79ce7ea11261acb1ec130917a9b11167e2ed9e491e90378cd4b8acc8",
    "fileCount": 80,
    "totalBytes": 9857639
  }
}
```

（原文 2,862 字节，此处省去 `path` / `file` / `executionDescription` / 每条 capability 的
`description` 长文本，其余逐字照抄。）

| 上限 | 预算 | 实测 | 占用 | 判定 |
| --- | ---: | ---: | ---: | --- |
| 总文件数 | ≤ 2,000 | **80** | 4.0% | 合规 |
| 总体积 | ≤ 50 MiB（52,428,800 B） | **9,857,639 B（9.400 MiB）** | 18.8% | 合规 |

同一份内容在**干净归档树**（`git archive HEAD | tar -x -C /tmp/m42-clean`，
即 clone 后安装的真实输入）上再测一次，得到与 `git ls-files` 完全一致的口径：

```text
$ orca plugin inspect /tmp/m42-clean --json      # exit 0
ok: true | valid: true | fileCount: 78 | totalBytes: 2795906
contentHash: ce390930198eba00877b7f3366c077f76cd1a55d444942f5f332215ac7bc12d1
```

| 口径 | 文件数 | 体积 | 内容哈希 |
| --- | ---: | ---: | --- |
| 本机工作树（`orca plugin inspect .`） | 80 | 9,857,639 B | `8f4b420f…` |
| 干净归档树（`git archive HEAD`） | 78 | 2,795,906 B | `ce390930…` |

差出来的 2 文件 / 7,061,733 字节全部是本机 `.codegraph/` 工具缓存（这一次读数时 `.orca/` 还没
由 `orca plugin types .` 生成）。跑完类型检查后工作树读数会再变一次，§6 把三次读数逐项对上了。

## 2. 单文件与脚本合计

**单个源码/转译产物 ≤ 1 MiB。** 本仓库**无构建步骤**（`package.json`:
"The Orca Video Studio plugin. Orca loads src/ as written, so there is no build step."；
`orca-plugin.json` 的 `main` / `entry` 直指 `src/`），因此「转译产物」就是 `src/` 本身按原样加载。

```sh
git ls-files -z | xargs -0 stat -f '%z %N' | sort -rn | head -1     # 全包最大单文件
git ls-files 'src/**' -z | xargs -0 stat -f '%z %N' | sort -rn | head -1   # src/ 最大单文件
```

| 项 | 文件 | 字节 | 对比 1 MiB（1,048,576 B） |
| --- | --- | ---: | ---: |
| 全包最大单文件 | `assets/cover.png` | 580,542 | 55.4%（且该项受封面 ≤ 1024 KB 约束，见 §4） |
| 最大源码文件（= 最大「转译产物」） | `src/mcp-tools.ts` | **67,502** | **6.4%** |
| 最大测试文件 | `src/acceptance.test.ts` | 50,874 | 4.9% |
| 最大文档文件 | `docs/spec/orca-video-studio-spec.md` | 82,604 | 7.9% |

**面板与编辑器脚本合计 ≤ 16 MiB。** 直接进面板与原生编辑器的 5 个文件：

```sh
stat -f '%z %N' src/console.html src/console.js src/episode.html src/episode.js src/skeleton.css
```

| 文件 | 字节 | 角色 |
| --- | ---: | --- |
| `src/console.js` | 29,254 | 面板 5 Tab 控制台脚本 |
| `src/episode.js` | 27,576 | 编辑器审片台脚本 |
| `src/skeleton.css` | 18,406 | 两处共用的视觉骨架 |
| `src/console.html` | 10,895 | 面板入口 |
| `src/episode.html` | 2,283 | 编辑器入口 |
| **合计** | **88,414（86.3 KiB / 0.084 MiB）** | 对比 16 MiB（16,777,216 B）= **0.53%** |

即便把口径放宽到「`src/` 下全部非测试脚本与标记文件」（24 文件，含 `worker.ts`、
`mcp-entry.mjs`、9 个 Stage/Port 模块等），合计也只有 **579,048 字节（0.552 MiB）**，
占 16 MiB 的 3.5%。两条口径均合规。

## 3. 逐分区对照（Spec §4.4.5）

统计命令（逐分区一次同一形态，`files` 是行数、`bytes` 是 `stat -f '%z'` 求和）：

```sh
git ls-files -z <该分区路径集> | xargs -0 stat -f '%z' | awk '{s+=$1} END {print NR, s}'
```

分区归属（互斥、无遗漏，78 = 28+1+17+24+8）：

```sh
# 1 骨架与源码
git ls-files .gitignore orca-plugin.json package.json tsconfig.json 'src/**' ':!src/*.test.*'
# 2 presets/chaoai-v3/
git ls-files 'presets/**'
# 3 测试与 fixture
git ls-files 'src/*.test.*'
# 4 文档与插图
git ls-files README.md LICENSE GLOSSARY.md 'docs/**'
# 5 发布资产
git ls-files 'assets/**'
```

| 分区 | 预算文件 | 实测文件 | 预算体积 | 实测体积 | 文件占用 | 体积占用 | 分区内最大文件 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 插件骨架与源码（清单、worker、面板与编辑器脚本、`src/` 模块、配置） | ≤ 600 | **28** | ≤ 12 MiB | **581,942 B（0.555 MiB）** | 4.7% | 4.6% | `src/mcp-tools.ts` 67,502 |
| 2 `presets/chaoai-v3/` | ≤ 300 | **1** | ≤ 4 MiB | **5,193 B（0.005 MiB）** | 0.3% | 0.1% | `presets/chaoai-v3/README.md` 5,193 |
| 3 测试与 fixture | ≤ 400 | **17** | ≤ 6 MiB | **393,591 B（0.375 MiB）** | 4.3% | 6.3% | `src/acceptance.test.ts` 50,874 |
| 4 文档与插图 | ≤ 200 | **24** | ≤ 6 MiB | **277,240 B（0.264 MiB）** | 12.0% | 4.4% | `docs/spec/orca-video-studio-spec.md` 82,604 |
| 5 发布资产（封面 1 + 截图 6 + 图标 1） | ≤ 8 | **8** | ≤ 9 MiB | **1,537,940 B（1.467 MiB）** | **100%** | 16.3% | `assets/cover.png` 580,542 |
| **合计** | **2,000** | **78**（余量 1,922） | **50 MiB** | **2,795,906 B（2.666 MiB）** | **3.9%** | **5.3%**（余量 47.3 MiB） | `assets/cover.png` 580,542 |

与 §4.4.5 逐行对照后：**五个分区无一超限**，且每个分区都有余量。
唯一需要点名的是分区 5 的**文件数已顶格（8/8）**——Spec 的 9 MiB 体积预算还剩 83.7%，但
「封面 1 + 截图 ≤ 6 + 图标 1」这条形状已经把 8 个名额用完；后续要加视觉资产必须**替换**现有文件，
不能新增，否则要先改 Spec 的预算形状。

分区 2 `presets/chaoai-v3/` 目前只有一个 `README.md` 占位（Spec §4.4.4 划分的 `preset.json` /
`theme.json` / `templates/` / `gates/` 归 R10 那张票），所以 1 文件 / 5,193 字节是准确读数，
不是漏统——`.json`/`.md` 数据将来落进来时仍受 ≤ 300 文件 / ≤ 4 MiB 约束。

## 4. 发布资产细分（§4.4.5 的四个单项上限）

```sh
sips -g pixelWidth -g pixelHeight -g format assets/cover.png assets/icon.png
stat -f '%z' assets/screenshots/*.png | awk '{s+=$1} END {print NR, s}'
```

| 资产 | 尺寸 | 字节 | 预算 | 占用 | 判定 |
| --- | --- | ---: | ---: | ---: | --- |
| `assets/cover.png` | 1600×900 PNG | 580,542 | ≤ 1024 KB（1,048,576 B） | 55.4% | 合规 |
| `assets/icon.png` | 512×512 PNG（正方形） | 127,833 | ≤ 256 KB（262,144 B）、≥ 128×128 | 48.8% | 合规 |
| `assets/screenshots/*.png`（6 张） | 360×1062 / 900×1100 | 829,565 | ≤ 6 张、合计 ≤ 8 MB | 6/6 张、9.9% | 合规 |
| **8 个发布资产合计** | | **1,537,940** | ≤ 8 文件、≤ 9 MiB | 16.3% | 合规 |

截图逐张字节数（与 `README.md` 的资产表逐行一致）：`acceptance-dark` 217,425；`acceptance-light`
206,739；`editor-dark` 113,455；`editor-light` 111,423；`queue-dark` 99,086；
`settings-conflict-dark` 81,437。

## 5. 硬性禁令自查（包内一律不许出现）

```sh
git ls-files | grep -Eic '\.(mp4|mov|wav|mp3|m4a|aac|flac|webm|mkv|avi)$'   # → 0
git ls-files | grep -Ec '(^|/)(\.cache|node_modules|vendor|frames?)(/|$)'    # → 0
git ls-files | grep -Ec '(^|/)\.gemini-task(/|$)'                            # → 0
git ls-files | sed 's/.*\.//' | sort | uniq -c                               # 扩展名普查
```

三条 `grep` 的退出码都是 1（grep 的「无匹配」），与读数 0 一致。

| 检查项 | 命令读数 | 判定 |
| --- | ---: | --- |
| 成片（`.mp4` / `.mov` / `.webm` / `.mkv` / `.avi`） | 0 | 合规 |
| 音视频素材（`.wav` / `.mp3` / `.m4a` / `.aac` / `.flac`） | 0 | 合规 |
| `.cache/` | 0 | 合规 |
| 抽帧缓存（`frames/` / `frame/`） | 0 | 合规 |
| `node_modules/` | 0 | 合规 |
| vendor 大包（`vendor/`） | 0 | 合规 |
| `.gemini-task/` | 0 | 合规 |
| 其他二进制（`.gif` 等） | 0 | 合规 |

扩展名普查（78 个入库文件全在这张表里，没有任何未分类的二进制）：

```text
   1 LICENSE
   1 css
   1 gitignore
   2 html
   2 js
   3 json
  24 md
   4 mjs
   8 png
  32 ts
```

`png` 的 8 个正是 §4 的 8 个发布资产，除此之外包内**不存在任何二进制**。

## 6. 三种读数：入库包体、干净归档树、本机工作树

`orca plugin inspect` 的统计口径是**目录里除 `.git` 外的全部文件 —— 它不读 `.gitignore`**。
所以同一个 commit，在不同机器、不同时刻跑出的 `fileCount` / `totalBytes` 会不一样，差别全在
本地缓存与已生成的类型目录。本票在三个状态下各实测一次，差额可以逐项对上：

| 读数 | 状态 | 文件数 | 体积 | 50 MiB 占用 | `contentHash` |
| --- | --- | ---: | ---: | ---: | --- |
| **A** | 干净归档树 `git archive d8c3e4c`（`main`，本票改动前） | **78** | **2,795,906（2.666 MiB）** | 5.3% | `ce390930…` |
| **B** | 本机工作树，`.codegraph/` 在、而 `.orca/` 与本报告都还没写入时 | 80 | 9,857,639（9.400 MiB） | 18.8% | `8f4b420f…` |
| **C** | 本机工作树，`.codegraph/` + `.orca/` 都在（跑过 `orca plugin types .`） | **89** | 9,964,926（9.503 MiB） | 19.0% | —（含本报告，随其内容变） |

C 的 89 文件 / 9,964,926 字节可以逐项拆开，一分不差：

| 组成 | 文件 | 字节 | 是否入库 |
| --- | ---: | ---: | --- |
| `git ls-files`（`d8c3e4c`） | 78 | 2,795,906 | 是 |
| `.codegraph/codegraph.db` + `.codegraph/.gitignore`（本机 codegraph 索引缓存） | 2 | 7,061,733 | 否（`.gitignore` 第 6 行） |
| `.orca/types/*.d.ts` + `.orca/types/tsconfig.json` + `.orca/.gitignore`（`orca plugin types .` 生成） | 8 | 89,150 | 否（`.gitignore` 第 2 行） |
| **小计（不含本报告）** | **88** | **9,946,789** | — |
| 本报告 `docs/reports/m4-2-package-budget.md` | 1 | 18,137 | 是 |
| **合计 = 读数 C** | **89** | **9,964,926** | — |

复现用的三条命令：

```sh
git archive HEAD | tar -x -C /tmp/m42-clean && orca plugin inspect /tmp/m42-clean --json   # A 口径
orca plugin inspect . --json                                                               # B / C 口径
git check-ignore -v .codegraph/codegraph.db .orca/types/tsconfig.json                      # 两行 gitignore 依据
```

四条结论：

1. **对预算没有影响。** 最坏的一档（C，两个本地缓存都在）也只有 89 文件 / 9.503 MiB，占 2,000 的
   4.5%、50 MiB 的 19.0%；发布态（A）只有 78 文件 / 2.666 MiB，占 5.3%。因此本票**不需要瘦身**。
2. **`.orca/` 与 `.codegraph/` 不改也不删。** 前者是 `npx tsc -p .` 的前置（`tsconfig.json` 从
   `.orca/types/tsconfig.json` 继承），后者是 Orca 自己的索引缓存；两者都已在 `.gitignore` 里声明、
   都不进 git 包，也都不在本票 Ownership 内。
3. **clone 之后只有 A 那一档。** `.gitignore` 已排除这两个目录，所以发布态读数就是 2.666 MiB；
   本票新增的这一个报告让它变成 79 文件 / 2.666 MiB + 本报告字节数，判定不变。
4. **哈希互相印证。** A 档 `inspect` 的 `contentHash` 是 `ce390930198eba00…`，与
   `orca plugin release-entry . --json` 在 `d8c3e4c` 上算出的 `ce390930198eba00…` **逐字符相同**
   （两条命令各算一次，互不依赖）。

因此**要在本机复现发布态读数，必须对干净 clone 或 `git archive` 出来的目录跑 `orca plugin inspect`**；
在开发工作树里直接跑会看到 9.40–9.51 MiB，而且这个数字会随「tooling 是否跑过」继续漂移。
这条写进报告而不是改代码：`inspect` 是否尊重 `.gitignore` 由 Orca 决定，不在本票可改范围。

## 7. 门禁复验

```sh
orca plugin types . && npx tsc -p .    # exit 0
orca plugin validate . --json          # exit 0
orca plugin check . --json             # exit 0
orca plugin test . --json              # exit 0
```

| 门禁 | 退出码 | 读数 |
| --- | --- | --- |
| `orca plugin types . && npx tsc -p .` | 0 | `tsc` 输出 0 行，**0 errors** |
| `orca plugin validate . --json` | 0 | `ok: true`、`valid: true`、`errors: []` |
| `orca plugin check . --json` | 0 | `ok: true`、`valid: true`、`errors: []`；`editors: episode → src/episode.html`（`files: src/episode.html, src/episode.js`，`issues: []`、`warnings: []`）；`panels: []`（面板 `ui: "html"` 由 `src/console.html` 承担，check 不单列） |
| `orca plugin test . --json` | 0 | `runner: node`、`code: 0`、**17 个测试文件**、**248 个测试全 pass**、`fail 0`、`skipped 0`、`duration_ms 6729`（单次采样，运行间会波动） |

本报告是纯文档新增（`docs/reports/` 之前不存在，无代码、无清单、无 UI 改动），
四条门禁在提交前后读数一致。

**`shot` 项：本机锁屏，未强跑。** 实测状态：

```text
$ ioreg -n Root -d1 -a | grep -A 2 IOConsoleLocked
	<key>IOConsoleLocked</key>
	<true/>
```

`IOConsoleLocked = true`（真密码锁屏），且 `orca plugin shot` 需要拉起窗口做真实截图，
锁屏下强跑只会拿到空窗或失败读数。本票**不跑** `orca plugin shot`、不 `load`/`unload`，
沿用 `M4-1` 已入库的 6 张实测截图（`assets/screenshots/`，见 §4 逐张字节数）作为 UI 证据 ——
本票只新增核账报告，未改任何代码与 UI，既有截图仍然如实代表当前界面。

## 8. 观察与后续（不在本票范围内，留给协调者）

1. **发布资产分区文件数顶格 8/8**：体积还有 83.7% 余量，但名额用完了。要加图先减图，或先改 Spec。
2. **`.orca/` 与 `.codegraph/` 会计入本机 install 哈希**：开发树上 `inspect` 报 9.40–9.51 MiB、
   干净树报 2.67–2.68 MiB。如果将来预算逼近上限，这是第一个要理解的口径差异，而不是包体变大了。
3. **`presets/chaoai-v3/` 只有占位 README**：真正的 `preset.json` / `theme.json` / `templates/` /
   `gates/` 属 R10，落进来后重跑一次本报告的 §3 即可。

## 附：执行方式

本票按 `implement`（`~/.agents/skills/implement/SKILL.md`）、`code-review`
（`~/.agents/skills/code-review/SKILL.md`）、`pr`
（`~/.agents/skills/pr/SKILL.md`）三个 skill 执行，宿主无 Skill 工具，
**逐个直接读取 SKILL.md 并按其中流程手工执行**（fetch issue → 实现 → 两轴自审 → 按 pr 模板写 body）。

本票**只新增**本文件（`docs/reports/m4-2-package-budget.md`），未触碰 `GLOSSARY.md`、
`docs/adr/*`、`docs/spec/*`、`orca-plugin.json`、`package.json` 或任何业务源码。
因实测无超限项，不存在瘦身改动。
