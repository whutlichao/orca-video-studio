# D2 探测：components 面板的 `Image` 是否接受 `data:`

- **结论：「不接受但 `<img>` 可用」。** 一次真实 Orca `1.4.316` 运行里，`ui: "components"` 面板的 `Image src="data:image/png;base64,…"` 被判为无效 `src`，面板上画出来的是虚线占位框「Image 在此版本的 Orca 中不可用」，360×1062 截图里目标色 `#ff0000` **0 像素**；同一帧里的控制项（`Image src="assets/control.png"`）正常出 `#00c800` 绿块 49928 像素，说明这是 `data:` 被拒，不是面板没渲染。同一插件的 `ui: "html"` 面板用 `<img src="data:image/png;base64,…">` 正常出 `#0000ff` 蓝块 3910 像素，`naturalWidth×naturalHeight = 64×64`。M1 的缩略图走 HTML 面板的内联 `<img>`，不需要退回「点击后在真浏览器看原图」。
- **探测票**：[#5](https://github.com/whutlichao/orca-video-studio/issues/5) · **父级**：`docs/spec/orca-video-studio-spec.md` §4.9.2、§7.2
- **`orca --version`**：`1.4.316`
- **探测分支**：`d2-image-data-url-probe`（基于 `main` 的 `fd9bb99`）
- **探测时刻**：2026-12-21T12:39:17Z – 12:40:51Z（CST 20:39:17 – 20:40:51）
- **交付物**：本文件。探测插件、生成脚本与截图只存在于 `/tmp/ovs-d2-probe/`、`/tmp/ovs-d2-shots/`，**不进仓库**。

## 加载的 skill（执行证据）

| skill | 绝对路径 | 加载方式 | 实际用途 |
| --- | --- | --- | --- |
| `implement` | `/Users/apple/.agents/skills/implement/SKILL.md` | 直接读取文件并遵循（宿主的 Skill 工具未原生调用 `/implement`，本条**不报为原生调用**） | 先从票取标题与验收条目、先取证后落盘、提交前核查 `git status` 与 `git diff --numstat` |
| `pr` | `/Users/apple/.agents/skills/pr/SKILL.md` | 直接读取文件并遵循（同上，非原生调用） | PR 正文用 `Summary` / `Evidence` / `Merge Danger` 三段式，`Merge Danger` 记 `Door: two-way` 与 `Blast Radius` |

`implement` 的 typecheck/test 全量门禁与 `code-review` 步骤本票不适用：本票只新增一份 Markdown 报告，不改源码、不新增测试；仓库四条门禁（`validate`/`check`/`test`/`shot`）属于 M0/M1 代码票，探测票的验收面是「实测读数 + 结论」（§4.9.2 末段）。

## 被测对象

一个只存在于 `/tmp` 的临时插件，形状与主插件一致以保证结论可迁移：

| 字段 | 取值 |
| --- | --- |
| `id` | `video-studio-d2-probe`（**不是** `video-studio`，避免与 `local.video-studio` 碰撞） |
| `manifestVersion` / `pluginApi` | `2` / `1` |
| `execution` | `sandboxed-ui`（**本票刻意取最小执行级别**：探测只需渲染面板，不需要 worker，因此没有 `main`） |
| `engines.orca` | `>=1.4.300` |
| `capabilities` | `[]`（严格最小权限：面板渲染不需要任何能力） |
| `contributes.panels[0]` | `id: "probe-components"`、`ui: "components"`、`entry: "src/panel.tsx"` |
| `contributes.panels[1]` | `id: "probe-html"`、`ui: "html"`、`entry: "src/panel.html"` |

`Image` 的判定发生在宿主绘制层（面板把渲染树交给 Orca，由 Orca 决定某个节点是画图片还是画占位），与有没有 worker、`execution` 取哪一档都无关；下面第 3 节用 `orca plugin check` 的 stand-in 宿主与第 6 节的真实 Orca 给出了同一结论，两者互相独立。

### 面板定义（探测载荷）

两个面板结构相同：**一个控制项 + 一个探测项**，这样「面板没渲染」与「`data:` 被拒」不会混为一谈。

| 面板 | 控制项 | 探测项 | 期望色 |
| --- | --- | --- | --- |
| `probe-components` | `Image src="assets/control.png"` 与 `Image src="src/assets/control.png"` | `Image src="data:image/png;base64,…"` | 控制 `#00c800` 绿 · 探测 `#ff0000` 红 |
| `probe-html` | `<img src="./assets/control.png">` | `<img src="data:image/png;base64,…">` | 控制 `#00c800` 绿 · 探测 `#0000ff` 蓝 |

三张 64×64 纯色 PNG 由 `tools/make-pngs.mjs`（`node:zlib` + 手写 PNG 编码，无依赖）现场生成，读数：`control.png` 133 字节、`probe-red.png` 132 字节、`probe-blue.png` 132 字节。探测用的 data URL 全长 198 字符（`data:image/png;base64,` 22 字符 + 176 字符 base64）：

```text
data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAA…8OJg6Ln3AAAAAElFTkSuQmCC   (198 chars)
```

## 探测过程与读数

### 1. 安全前置：没有端口、没有 live 数据、没有碰业务仓库

本次探测**不使用任何端口**（没有 `listen()`，未靠近 `4736`/`4739`），不读写 `projects/`、`deliveries/vN`、`chaoai-video-factory`、`ep-gemini-live-duplex-1`。全部写入只落在 `/tmp/ovs-d2-probe/` 与 `/tmp/ovs-d2-shots/`。

Orca 窗口的起始状态（`System Events` 读数，格式 `{frontmost, visible, count of windows}`）：

```console
$ osascript -e 'tell application "System Events" to tell process "Orca" to get {frontmost, visible, (count of windows)}'
true, true, 1
$ osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'
Orca
```

### 2. `validate`：0 错

```console
$ orca plugin validate /tmp/ovs-d2-probe
/tmp/ovs-d2-probe/orca-plugin.json: ok
local.video-studio-d2-probe 0.0.1 (sandboxed-ui)
  Shows its own code in sandboxed panels or editors inside Orca; an editor reads every file it opens.
  adds panels: D2 components Image
  adds panels: D2 html img
  Loading or enabling it needs --approve <fingerprint>; Orca prints the fingerprint.
# exit 0
```

### 3. `check`：**第一处硬读数**——`data:` 的 `Image` 降级成 `Unsupported` 节点

`orca plugin check` 会把每个 `ui: "components"` 面板在 stand-in 宿主上挂载一次，并报告「Orca 会丢掉的 props」：

```console
$ date -u '+CHECK_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin check /tmp/ovs-d2-probe --json
CHECK_AT 2026-12-21T12:39:17Z
{ "ok": true, "result": { "valid": true, "errors": [], "panels": [ … ] } }
# exit 0
```

`panels[0]` 汇总（`probe-components`，`elements: 8`）：

```json
{
  "panel": "probe-components",
  "entry": "src/panel.tsx",
  "elements": 8,
  "issues": [],
  "warnings": [
    "Image: ignored invalid src",
    "Image: missing required src; showing a placeholder"
  ]
}
```

渲染树里三个 `Image` 节点的真实形状（`result.panels[0].tree.children`，为便于阅读省略了 `Text` 节点与 `size`/`fit` 之外的部分）：

```json
[
  { "type": "Image", "props": { "src": "assets/control.png", "alt": "control green square", "size": "md", "fit": "contain" } },
  { "type": "Image", "props": { "src": "src/assets/control.png", "alt": "control green square 2", "size": "md", "fit": "contain" } },
  { "type": "Unsupported", "props": { "name": "Image" } }
]
```

即：**插件文件路径被保留为 `Image`，`data:` URL 被改写成 `Unsupported`**，并配两条 warning。这与 `.orca/types/orca/index.d.ts` 的类型注释一致（第 660 行）：

```ts
/** An image file in the plugin (`assets/logo.png`); never a URL. `alt: ''` for decoration. */
export type ImageProps = Leaf & { src: string; alt: string; … }
```

### 4. `dev load` 未批准 → `approval_required`（指纹来源）

```console
$ date -u '+LOAD_ATTEMPT_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev load /tmp/ovs-d2-probe --json
LOAD_ATTEMPT_AT 2026-12-21T12:39:30Z
"code": "approval_required"
"approvalFingerprint": "ap1-0dbfb70da07928438e4b5b56e83ff0f3"
"grants": { "execution": "sandboxed-ui", "capabilities": [], "contributions": [
  { "kind": "panels", "name": "D2 components Image" },
  { "kind": "panels", "name": "D2 html img" } ] }
# exit 0（JSON 里 ok: false）
```

### 5. `dev load --approve`：装上真实 Orca

```console
$ date -u '+LOAD_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev load /tmp/ovs-d2-probe --json --approve ap1-0dbfb70da07928438e4b5b56e83ff0f3
LOAD_AT 2026-12-21T12:39:35Z
{ "ok": true, "result": { "pluginKey": "local.video-studio-d2-probe", "added": true, "approval": "approve-flag", … } }
# exit 0

$ orca plugin list | grep d2-probe
local.video-studio-d2-probe 0.0.1  idle  sandboxed-ui, dev
```

`orca plugin shot` 只接受插件 key（传目录会报 `invalid_argument: Pass a plugin key such as acme.dusk`），所以下面所有截图命令都用 `local.video-studio-d2-probe`。

### 6. components 面板截图（判据读音 1）：`data:` 位置 0 个红像素

```console
$ date -u '+SHOT1_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin shot local.video-studio-d2-probe \
    --panel probe-components --width 360 --out /tmp/ovs-d2-shots/components-360.png --json
SHOT1_AT 2026-12-21T12:39:45Z
{ "ok": true, "result": {
    "path": "/tmp/ovs-d2-shots/components-360.png",
    "panelId": "probe-components", "width": 360, "height": 1062,
    "theme": "dark", "themeApplied": false, "settled": true,
    "errors": [], "pendingRequests": 0 } }
# exit 0
```

截图肉眼即见：两个绿色控制块正常，探测位置是一个虚线框 + 文案 **「Image 在此版本的 Orca 中不可用」**（英文串为 `not available in this version of Orca`，即 `Unsupported` 节点的固定渲染）。

像素采样（`tools/sample-png.mjs`：自己解 PNG 的 IHDR/IDAT、按 filter 0–4 反解、逐像素比对，容差 ±6）：

```console
$ node tools/sample-png.mjs /tmp/ovs-d2-shots/components-360.png
/tmp/ovs-d2-shots/components-360.png 360x1062 type=2 channels=3
  #00c800 green (control): 49928 px (13.06%) bbox 158x350 at (13,69)
  #ff0000 red (components probe): 0 px (0.00%)
  #0000ff blue (html probe): 0 px (0.00%)
```

也就是**控制项出像素、探测项一个像素都不出**。再取探测所在横带（y=430..500，恰好是虚线框那一行）的配色分布，确认那里只有面板背景与占位框，没有任何图像内容：

```console
components probe band y=430..500 top colours: [["21222c",15687],["20212b",2254],["23242f",516],["22232d",386],["23242e",176]]
red-ish in band: []
```

### 7. HTML 面板截图（判据读音 2）：`data:` 正常出蓝块

```console
$ date -u '+SHOT2_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin shot local.video-studio-d2-probe \
    --panel probe-html --width 360 --out /tmp/ovs-d2-shots/html-360.png --json
SHOT2_AT 2026-12-21T12:39:50Z
{ "ok": true, "result": { "panelId": "probe-html", "width": 360, "height": 1062,
    "theme": "dark", "settled": true, "errors": [] } }
# exit 0

$ node tools/sample-png.mjs /tmp/ovs-d2-shots/html-360.png
/tmp/ovs-d2-shots/html-360.png 360x1062 type=2 channels=3
  #00c800 green (control): 3786 px (0.99%) bbox 64x63 at (12,95)
  #ff0000 red (components probe): 0 px (0.00%)
  #0000ff blue (html probe): 3910 px (1.02%) bbox 64x63 at (12,186)
```

面板自带一行运行时读数（`<img>` 的 `complete`/`naturalWidth`/`naturalHeight`），截图里可见：

```text
control=complete/64x64 · probe=complete/64x64
```

蓝块 bbox 是 64×63 而不是 64×64，是 12px 内边距造成的半像素行被抗锯齿混色（3786/4096 与 3910/4096 个像素取到精确色），不是缩略图被裁切——`naturalWidth/Height` 同为 64×64。

`img-src` 侧的证据与 §4.9.2 的预期一致：应用包内两套 CSP 分别是 `img-src data:`（外壳 meta，`out/renderer/assets/inert-html-frame-head-*.js` 与生成外壳）与 `img-src 'self' data: blob:`（`orca-plugin-frame` 响应头），交集含 `data:`，与上面的实测互相印证。

### 8. 浅色主题：窗口可见时 `--theme` 不生效（顺带说明为什么要短暂隐藏窗口）

```console
$ date -u '+SHOT3_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin shot local.video-studio-d2-probe \
    --panel probe-components --width 360 --theme light --out /tmp/ovs-d2-shots/components-360-light.png --json
SHOT3_AT 2026-12-21T12:40:18Z
{ "ok": true, "result": { "theme": "dark", "themeApplied": false,
    "themeReason": "the Orca window is visible; capturing in the current theme so the app is not repainted", … } }
```

`--theme` 只在窗口隐藏或最小化时才真正重绘，否则按当前主题截图——这正是 Owner 授权「截图期间短暂隐藏窗口」的用途。

### 9. 短暂隐藏窗口（约 3 秒）取浅色读数，随即恢复

```console
$ bash /tmp/ovs-d2-hide-shot.sh
PRE_AT 2026-12-21T12:40:39Z
PRE_STATE false, true, 1                      # {frontmost, visible, windows}：可见、非最前
HIDDEN_AT 2026-12-21T12:40:40Z
HIDDEN_STATE false, false, 1                  # 已隐藏
{ "ok": true, "result": {
    "panelId": "probe-components", "theme": "light", "themeApplied": true,
    "settled": true, "errors": [], "pendingRequests": 0 } }
RESTORED_AT 2026-12-21T12:40:43Z
RESTORED_STATE true, true, 1                  # 已恢复显示（并 activate 回前台）
# exit 0
```

隐藏用 `System Events … set visible to false`、恢复用 `set visible to true` + `tell application "Orca" to activate`，脚本带 `trap restore EXIT`，即使截图失败也一定恢复。**没有动终端、没有改任何设置。**

浅色截图的像素读数与深色完全一致，说明「不出图」不是深色主题的渲染问题：

```console
$ node tools/sample-png.mjs /tmp/ovs-d2-shots/components-360-light.png
/tmp/ovs-d2-shots/components-360-light.png 360x1062 type=2 channels=3
  #00c800 green (control): 49928 px (13.06%) bbox 158x350 at (13,69)
  #ff0000 red (components probe): 0 px (0.00%)
```

三张截图尺寸（`sips`）：`components-360.png`、`components-360-light.png`、`html-360.png` 均为 **360×1062**。

窗口状态汇报：隐藏前 `frontmost=false, visible=true`；隐藏期间 `visible=false`；恢复后 `frontmost=true, visible=true, windows=1`（恢复时执行了 `activate`，所以 `frontmost` 从隐藏前的 `false` 变为 `true`——这是把窗口带回用户眼前的那一步，如实记录）。

### 10. `plugin logs`：一条都没有

```console
$ orca plugin logs local.video-studio-d2-probe
No log lines from local.video-studio-d2-probe.
```

即 `Image` 拒绝 `data:` 是**静默降级**：面板不抛错、`shot --json` 的 `errors` 为空、日志无痕，唯一可观察的症状是占位框与不出像素。这一点要写进 M1-6 的验收：不能靠「面板没报错」来判断缩略图是否真的出来了。

### 11. 卸载与残留核验

```console
$ date -u '+UNLOAD_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev unload /tmp/ovs-d2-probe
UNLOAD_AT 2026-12-21T12:40:51Z
Unloaded local.video-studio-d2-probe (/private/tmp/ovs-d2-probe).
$ orca plugin list | grep -i d2-probe
no video-studio-d2-probe in plugin list
$ osascript -e 'tell application "System Events" to tell process "Orca" to get {frontmost, visible, (count of windows)}'
true, true, 1
```

## 三重读数一致性

三条互相独立的证据指向同一结论，没有一条反向证据：

| 证据来源 | components 面板的 `data:` | HTML 面板的 `data:` |
| --- | --- | --- |
| 渲染树（`orca plugin check`，stand-in 宿主） | 节点被改写成 `Unsupported`，warning `Image: ignored invalid src` + `Image: missing required src; showing a placeholder` | 不在 `check` 的覆盖范围（它只挂载 components 面板），由下面的实跑覆盖 |
| 截图肉眼 | 虚线占位框 +「Image 在此版本的 Orca 中不可用」 | 蓝色方块 + `probe=complete/64x64` |
| 像素采样（深色/浅色各一张） | `#ff0000` **0 px**（两轮） | `#0000ff` **3910 px**，bbox 64×63 |

## 前后对照

| 项 | 探测前（12:39:17Z） | 探测后（12:40:51Z） |
| --- | --- | --- |
| `orca plugin list` 中的 `video-studio-d2-probe` | 不存在 | 不存在（已 `dev unload`） |
| Orca 窗口 | `visible=true, frontmost=true` | `visible=true, frontmost=true`（中途隐藏 3 秒后恢复） |
| 端口 `4736` / `4739` | 未触碰 | 未触碰（本次探测不起任何监听） |
| `projects/`、`deliveries/`、业务仓库 | 未触碰 | 未触碰（写入只在 `/tmp`） |
| 仓库工作区 | 干净 | 只新增 `docs/probes/d2-image-data-url.md` |

## 对下游票的结论

### 三条路径的对应关系（供 M1-6 按结论取用）

| 结论 | 缩略图实现路径 | 代价与边界 |
| --- | --- | --- |
| 「接受」 | components 面板里直接 `Image src="data:image/png;base64,…"` | 不成立：本票实测被降级为 `Unsupported` 占位 |
| **「不接受但 `<img>` 可用」← 本票结论** | **HTML 面板里 `<img src="data:image/png;base64,…">`** | 视图必须是 `ui: "html"`；主插件控制台 `orca-plugin.json` 已声明 `"ui": "html"`，**不需要改面板形态**，直接可用 |
| 「两条都不行」 | 缩略图只做「点击后在真浏览器看原图」（`shell.openExternal` 打开 4736 Review Desk） | 失效，无需采用；仅在将来 Orca 收紧 `img-src` 时才需要重新评估 |

### 落进 M1 的具体约束

1. **控制台面板保持 `ui: "html"`。** 这条不只是现状，而是被本票钉住的设计约束：一旦为了用 `Image` 组件把控制台迁到 `ui: "components"`，缩略图就没有载体了——components 面板的 `Image` 只认插件自带资产（`orca-plugin-image://sha/…` 或 `installed/<pluginKey>/<contentHash>/<slot>`，见 ADR-0007 与 `docs/grill/r2-architecture-interview.md` E3），放不进运行时帧。`Image` 仍可用于插件自带的图标/封面类静态资产，只是不能承载 Episode 帧。
2. **缩略图链路的失败是静默的。** 本票实测：`data:` 被拒时面板不抛错、`shot --json` 的 `errors` 为空、`plugin logs` 无行。M1-6 若在 HTML 面板里写 `<img>`，必须自己判 `img.complete && img.naturalWidth > 0`，失败时给可读退化（文件名 + 「在 Review Desk 打开」），并覆盖一条「坏 data URL 不出图」的用例，而不是等 Orca 报错。
3. **体积预算。** 用的是 198 字符的 64×64 纯色 PNG；真实缩略图按 base64 放大 4/3，一次塞多张会把面板主线程与内存抬起来。缩略图应限尺寸（例如最长边 ≤ 320px、`image/jpeg` 质量 ≤ 0.8），列表懒加载，别一次交回整集。
4. **不要从本读数外推视频。** 本次只证明 `img-src` 允许 `data:`；`media-src` 是另一条 CSP 行，面板内 `<video src=blob:…>` 的可播性由 D3 单独探测（M2 前置条件，ADR-0007）。
5. **升级即重跑。** 结论绑定 `orca --version 1.4.316`。Orca 版本变化后，`Image` 是否接受 `data:` 需要用同一套 `/tmp` 探针重跑一次（本文件第 3、6、7 节即可复现的最小命令序列），不要沿用旧结论。

### 复现这一段（全部在 `/tmp`，不进仓库）

```sh
orca plugin create /tmp/ovs-d2-probe --template components --id video-studio-d2-probe
# 写入 orca-plugin.json 的两个面板 + src/panel.tsx + src/panel.html + assets/*.png + tools/make-pngs.mjs
orca plugin validate /tmp/ovs-d2-probe
orca plugin check    /tmp/ovs-d2-probe --json
orca plugin dev load /tmp/ovs-d2-probe --json --approve <fingerprint>
orca plugin shot local.video-studio-d2-probe --panel probe-components --width 360 --out /tmp/ovs-d2-shots/components-360.png --json
orca plugin shot local.video-studio-d2-probe --panel probe-html       --width 360 --out /tmp/ovs-d2-shots/html-360.png       --json
node /tmp/ovs-d2-probe/tools/sample-png.mjs /tmp/ovs-d2-shots/*.png
orca plugin dev unload /tmp/ovs-d2-probe && orca plugin list | grep -i d2-probe
```

`/tmp/ovs-d2-probe/`（插件、PNG 生成脚本、采样脚本）与 `/tmp/ovs-d2-shots/`（三张截图）在卸载后保留在 `/tmp`，**未进入仓库**；仓库只新增本文件。
