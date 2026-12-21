# D3 探测：插件面板内 `blob:` 视频能否播满 1 秒

- **结论：「可播满 1 秒」。** 一次真实 Orca `1.4.316` 运行里，`ui: "html"` 面板经 `probe.meta` / `probe.chunk` 从 worker 取回 MP4 字节、拼成 `Blob` 后挂到 `<video src="blob:…">`，`play()` 成功，`currentTime` 从 `0.0004` 走到 `1.5`（片段全长 1.5s）并在 `1555 ms` 收到 `ended`；同一份字节的 `data:` 控制项读数相同。第二组用 14 片分片（213,066 B）复跑，`currentTime` 同样到 `1.5`，`ended` 在 `1621 ms`，`securitypolicyviolation` **0 条**。**M2 的原生审片台因此不被本票否决**（D3 门禁通过；`M2-2` `#15` 按原计划走，`M2-1` `#13` 已交付、不受影响）。
- **探测票**：[#12](https://github.com/whutlichao/orca-video-studio/issues/12) · **父级**：`docs/spec/orca-video-studio-spec.md` §4.9.2、§7.2、`docs/adr/0007-media-bridge-bytes-not-paths.md`
- **`orca --version`**：`1.4.316`
- **探测分支**：`d3-blob-video-probe`（基于 `main` 的 `dd16d60`）
- **探测时刻**：2026-12-21T14:13:04Z – 14:24:37Z（CST 22:13:04 – 22:24:37）；两轮实测分别为 `14:13`–`14:14`（单分片）与 `14:20`–`14:24`（多分片）
- **交付物**：本文件。探测插件、测试 MP4、截图与 Gemini 任务目录只存在于 `/tmp/ovs-d3-probe/`、`/tmp/ovs-d3-shots/`、`/tmp/ovs-d3-gemini-task/`，**不进仓库**。

## 加载的 skill（执行证据）

| skill | 绝对路径 | 加载方式 | 实际用途 |
| --- | --- | --- | --- |
| `gemini-offload` | `/Users/apple/.agents/skills/gemini-offload/SKILL.md` | **直接读取文件并遵循，宿主未原生调用 `/gemini-offload`，本条不报为原生调用** | 探测插件 4 个文件与 2 份文档草稿交给本机 Gemini.app 任务模式编写；`check` / `resolve-mount` / `prepare-pool` 前置核对 |
| `implement` | `/Users/apple/.agents/skills/implement/SKILL.md` | 直接读取文件并遵循（同上，非原生调用） | 先取证后落盘、严守只写交付目录、提交前核查工作区干净 |
| `pr` | `/Users/apple/.agents/skills/pr/SKILL.md` | 直接读取文件并遵循（同上，非原生调用） | PR 正文用 `Summary` / `Evidence` / `Merge Danger` 三段式 |

**文件编写确实经 Gemini 任务模式完成，终端实测全部由 Orca worker 执行**（Gemini 的任务书明令禁止执行任何命令）：

| 任务 | `task_id` | `conv_id` | `result.md` | 交付 |
| --- | --- | --- | --- | --- |
| 首轮：插件 4 文件 + 报告草稿 + PR 草稿 | `20261221-221003` | `sidebar.conversation.c_7032f6615eb1ef55` | `/tmp/ovs-d3-gemini-task/20261221-221003/result.md`（末行 `DONE`，耗时 2m24s） | `probe/orca-plugin.json`、`probe/src/worker.mjs`、`probe/src/panel.html`、`probe/src/panel.js`、`report-draft.md`、`pr-body-draft.md` |
| 追问：修多分片 base64 解码 bug | `20261221-222121` | 同上（`--conv-id` 复用同一会话） | `/tmp/ovs-d3-gemini-task/20261221-222121/result.md`（末行 `DONE`，耗时 1m23s） | 只改 `probe/src/panel.js`（逐片解码 + `bytesToBase64` + `bytesOk` 自检） |

`/tmp` 未挂载到 Gemini.app（`resolve-mount --dir /tmp/ovs-d3-probe` 返回 `unconnected`），因此落点改在工作树内 `.gemini-task/deliverables/`，用完整体搬到 `/tmp/ovs-d3-gemini-task/` 后从工作树删除；**`.gemini-task/` 既未 track 也未 stage**（见第 11 节）。

## 被测对象

一个只存在于 `/tmp/ovs-d3-probe/` 的临时探测插件，形态贴近主插件的 `ui: "html"` + `trusted-worker`，权限收到最小：

| 字段 | 取值 |
| --- | --- |
| `id` | `video-studio-d3-probe`（**不是** `video-studio`，避免与 `local.video-studio` 碰撞；宿主加前缀后为 `local.video-studio-d3-probe`） |
| `manifestVersion` / `pluginApi` | `2` / `1` |
| `execution` | `trusted-worker`（只有 worker 能读磁盘字节；ADR-0007 的字节桥就是这个形状） |
| `engines.orca` | `>=1.4.300` |
| `main` | `src/worker.mjs`（纯 ESM，仅 `node:fs`、`node:crypto`） |
| `capabilities` | `[]`（严格最小权限：探测不需要任何能力） |
| `contributes.panels[0]` | `id: "probe-video"`、`title: "D3 blob video"`、`icon: "play"`、`ui: "html"`、`entry: "src/panel.html"`、`whenHidden: "keep"` |

数据通路只有一条，且**探测项与控制项消费同一份字节**，所以「播不动」不会被误读成「字节没送到」：

```text
panel.js ──plugin.request('probe.meta')──────────────▶ worker.mjs ──readFileSync──▶ /tmp/ovs-d3-probe/assets/probe.mp4
         ──plugin.request('probe.chunk',{index}) × N──▶            （16 KiB 原始字节 → base64）
         ──逐片 atob → Uint8Array 拼接
         ──new Blob([bytes]) ──URL.createObjectURL──▶ <video id="v-blob" muted playsinline>   （探测项）
         ──bytesToBase64(bytes) ──data:video/mp4────▶ <video id="v-data" muted playsinline>   （控制项）
         ──采样 t=0/250/500/1000/1500/2500ms────────▶ currentTime / readyState / paused / duration / error
         ──plugin.request('probe.report', readings)─▶ worker 以固定前缀 `D3-READINGS ` 写 `orca plugin logs`
```

面板只走 `orca.plugin.request`，不发任何网络请求、不用 `MediaSource` / `srcObject`、不含内联 `<script>`/`<style>`，也不碰 `127.0.0.1:4736`。

两轮被测 fixture（`ffmpeg` 生成，只放 `/tmp`）：

| 轮次 | 文件 | 字节 | 分片 | 编码 | sha256 前 16 位 |
| --- | --- | --- | --- | --- | --- |
| A（单分片） | `testsrc` 160×120 10fps 1.5s | 7,201 | 1 | h264 baseline / yuv420p | `81b51291f637225c` |
| B（多分片） | `testsrc2` 480×360 30fps 1.5s | 213,066 | 14 | h264 main / yuv420p | `d85bc4f4538fedb9` |

```console
$ ffmpeg -hide_banner -loglevel error -f lavfi -i "testsrc=size=160x120:rate=10:duration=1.5" \
    -c:v libx264 -profile:v baseline -level 3.0 -pix_fmt yuv420p -g 5 -crf 34 -movflags +faststart -an -y probe.mp4
$ ls -l probe.mp4 && ffprobe ... probe.mp4 && shasum -a 256 probe.mp4
-rw-r--r--@ 1 apple  wheel  7201 Dec 21 22:13 probe.mp4
codec_name=h264
width=160
height=120
r_frame_rate=10/1
nb_frames=15
duration=1.500000
size=7201
81b51291f637225c40b128501beee50553da3d6e9b47bdc2000b7fcc14833cf9  probe.mp4
```

## 探测过程与读数

### 1. 安全前置：没有端口、没有 live 数据、没有碰业务仓库

本次探测**不使用任何端口**（没有 `listen()`，未靠近 `4736`/`4739`），不读写 `projects/`、`deliveries/vN`、`chaoai-video-factory`、`ep-gemini-live-duplex-1`。全部写入只落在 `/tmp/ovs-d3-probe/` 与 `/tmp/ovs-d3-shots/`。

窗口起始状态（`System Events` 读数，格式 `{frontmost, visible, count of windows}`），探测前后各取一次：

```console
$ osascript -e 'tell application "System Events" to tell process "Orca" to get {frontmost, visible, (count of windows)}'
false, true, 1                 # 开始：可见、非最前（前台是 WeChat）
```

### 2. `validate`：0 错

```console
$ date -u '+VALIDATE_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin validate /tmp/ovs-d3-probe
VALIDATE_AT 2026-12-21T14:13:13Z
/tmp/ovs-d3-probe/orca-plugin.json: ok
local.video-studio-d3-probe 0.0.1 (trusted-worker)
  Runs its own code in a separate Node.js process on the Orca host, with your user account’s access to that machine.
  adds panels: D3 blob video
  Loading or enabling it needs --approve <fingerprint>; Orca prints the fingerprint.
# exit 0
```

### 3. `dev load` 未批准 → `approval_required`（指纹来源）

```console
$ date -u '+LOAD_ATTEMPT_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev load /tmp/ovs-d3-probe --json
LOAD_ATTEMPT_AT 2026-12-21T14:13:18Z
"code": "approval_required"
"approvalFingerprint": "ap1-c0c5d0c160e7bf76008840bb7c10e84b"
"grants": { "execution": "trusted-worker", "capabilities": [], "contributions": [
  { "kind": "panels", "name": "D3 blob video" } ] }
# exit 0（JSON 里 ok: false）
```

### 4. `dev load --approve`：装上真实 Orca

Owner 已书面授权（`item:89:e1942`）对隔离目录执行这次批准；指纹与上面一致才继续。

```console
$ date -u '+LOAD_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev load /tmp/ovs-d3-probe --json --approve ap1-c0c5d0c160e7bf76008840bb7c10e84b
LOAD_AT 2026-12-21T14:13:22Z
{ "ok": true, "result": { "path": "/private/tmp/ovs-d3-probe", "pluginKey": "local.video-studio-d3-probe",
  "added": true, "approval": "approve-flag", "plugin": { … "execution": "trusted-worker", "isDev": true } } }
# exit 0

$ orca plugin list | grep d3-probe
local.video-studio-d3-probe 0.0.1  idle  trusted-worker, dev
```

### 5. `shot` 的时机：html 面板「页面加载完」就截，第一次必然是 `pending`

`orca plugin shot` 对 html 面板的等待条件是**页面加载完成**，不等页面里的异步字节请求与采样；所以第一次截图抓到的是刚加载的样子（下面这条读数本身也是证据：面板确实被装进了 `orca-plugin-frame://` 帧）：

```console
$ date -u '+SHOT1_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin shot local.video-studio-d3-probe \
    --panel probe-video --width 360 --out /tmp/ovs-d3-shots/probe-360.png --json
SHOT1_AT 2026-12-21T14:13:26Z
{ "ok": true, "result": { "panelId": "probe-video", "width": 360, "height": 1062,
    "theme": "dark", "themeApplied": false, "settled": true, "errors": [] } }
# exit 0
```

截图里 `status=loading…`、`verdict=VERDICT pending…`、`env` 已给出帧地址与 UA：

```text
href=orca-plugin-frame://116f830b2bfc035e/src/panel.html?rev=dev-8f1adcbe-1
origin=orca-plugin-frame://116f830b2bfc035e
ua=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) … Chrome/156.0.8078.129 Electron/45.6.1 Safari/537.36
```

**操作要点（后续复用）**：先 `orca plugin open` 让面板常驻，等异步通路跑完，再 `orca plugin shot`；`open` 本身「never brings the window forward or takes focus」。

### 6. 面板常驻后截图：判据读音 1（轮次 A）

```console
$ date -u '+OPEN_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin open local.video-studio-d3-probe --panel probe-video --json
OPEN_AT 2026-12-21T14:13:38Z
{ "ok": true, "result": { "pluginKey": "local.video-studio-d3-probe", "kind": "panel",
  "panelId": "probe-video", "title": "D3 blob video" } }
$ sleep 5 && date -u '+SHOT2_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin shot local.video-studio-d3-probe \
    --panel probe-video --width 360 --out /tmp/ovs-d3-shots/probe-360-live-final.png --json
SHOT2_AT 2026-12-21T14:13:43Z
{ "ok": true, "result": { "panelId": "probe-video", "width": 360, "height": 1062,
    "theme": "dark", "settled": true, "errors": [] } }
# exit 0
```

360×1062 截图 `/tmp/ovs-d3-shots/probe-360-live-final.png` 上可见：`status=reported`、两个 `<video>` 各画出一帧 160×120 的 `testsrc` 彩条（**视频帧真的解码并绘制了**，不是只有时间轴在走），以及一行大字：

```text
VERDICT blob: currentTime=1.500s (>=1s: YES) · data: currentTime=1.500s
```

同一面板 720px 宽的截图 `/tmp/ovs-d3-shots/probe-720-live.png` 另外把 `env` / `readings` 全文摊开（`meta: 7201B / 1 chunks / video/mp4`、`csp: 0 violation(s)`、`blob events: play@8,waiting@8,loadedmetadata@13,suspend@53,loadeddata@53,canplay@53,playing@53,timeupdate@271,ended@1555`）。

### 7. `orca plugin logs`：`D3-READINGS ` 单行是原始读数（轮次 A）

面板把读数交回 worker，worker 用固定前缀落日志，所以截图之外的原始数值也能用 CLI 复取（`orca plugin logs` 的 4 行）：

```console
$ date -u '+LOGS_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin logs local.video-studio-d3-probe
LOGS_AT 2026-12-21T14:13:54Z
2026-12-21T14:13:27.397Z info d3 probe worker activated
2026-12-21T14:13:27.401Z info probe.meta -> 7201 bytes, 1 chunks
2026-12-21T14:13:27.404Z info probe.chunk -> index 0/0 (7201 bytes)
2026-12-21T14:13:29.969Z info D3-READINGS {"env":{…},"meta":{…},"blob":{…},"data":{…},"csp":[]}
```

`D3-READINGS` 的 JSON（`blob` 段全文，`data` 段同形）：

```json
{
  "env": { "href": "orca-plugin-frame://116f830b2bfc035e/src/panel.html?rev=dev-8f1adcbe-1",
           "origin": "orca-plugin-frame://116f830b2bfc035e",
           "blobUrlPrefix": "blob:orca-plugin-frame:/…", "dataUrlChars": 9626 },
  "meta": { "path": "/tmp/ovs-d3-probe/assets/probe.mp4", "bytes": 7201, "chunkSize": 16384,
            "chunks": 1, "mime": "video/mp4", "sha256Prefix": "81b51291f637225c" },
  "blob": {
    "events": [{ "name": "play", "t": 8 }, { "name": "waiting", "t": 8 },
               { "name": "loadedmetadata", "t": 13 }, { "name": "suspend", "t": 53 },
               { "name": "loadeddata", "t": 53 }, { "name": "canplay", "t": 53 },
               { "name": "playing", "t": 53 }, { "name": "timeupdate", "t": 271 },
               { "name": "ended", "t": 1555 }],
    "play": { "ok": true, "name": null, "message": null },
    "samples": [
      { "t": 0,    "currentTime": 0.0004, "readyState": 4, "paused": false, "duration": 1.5, "error": null },
      { "t": 250,  "currentTime": 0.2513, "readyState": 4, "paused": false, "duration": 1.5, "error": null },
      { "t": 500,  "currentTime": 0.5031, "readyState": 4, "paused": false, "duration": 1.5, "error": null },
      { "t": 1000, "currentTime": 1.0019, "readyState": 4, "paused": false, "duration": 1.5, "error": null },
      { "t": 1500, "currentTime": 1.5,    "readyState": 4, "paused": true,  "duration": 1.5, "error": null },
      { "t": 2500, "currentTime": 1.5,    "readyState": 4, "paused": true,  "duration": 1.5, "error": null }
    ],
    "playedMs": 1500
  },
  "data": { "play": { "ok": true }, "playedMs": 1500, "samples": [ "…与 blob 同形（0.0002 → 0.2510 → 0.5028 → 1.0017 → 1.5 → 1.5）" ] },
  "csp": []
}
```

| 视频项 | `currentTime`（t=1000ms） | `currentTime`（末次） | `readyState` | `paused` | `error` | `duration` |
| --- | --- | --- | --- | --- | --- | --- |
| `v-blob`（探测项） | `1.0019` | `1.5` | `4` | `true`（已 `ended`） | `null` | `1.5` |
| `v-data`（控制项） | `1.0017` | `1.5` | `4` | `true`（已 `ended`） | `null` | `1.5` |

`readyState 4` = `HAVE_ENOUGH_DATA`；`ended` 分别在起播后 `1555 ms`，即整段 1.5s 播完并自然收尾。

### 8. 多分片复跑：先真跑出一个 bug，再复跑通过（轮次 B）

单分片不足以证明字节桥的分片路径。把 fixture 换成 213,066 B（14 片）后第一次复跑直接失败——**这是本次探测最有价值的工程读数**：

```console
$ orca plugin logs local.video-studio-d3-probe | grep D3-READINGS     # 14:20:17Z 那次
"meta": { "bytes": 213066, "chunkSize": 16384, "chunks": 14 },
"error": { "name": "InvalidCharacterError",
           "message": "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.",
           "stack": "… at decodeBase64ToBytes (orca-plugin-frame://…/src/panel.js:75:15)\n    at run (…/src/panel.js:199:19)" }
```

根因：面板把每片各自 base64 的字符串**直接拼成一条长串再 `atob` 一次**。`CHUNK = 16384`，`16384 % 3 = 1`，所以每片末尾都带自己的 `=` 补位，拼接后不再是合法 base64。单分片时恰好没暴露。

修复（同一 Gemini 会话追问完成）是**逐片解码、按字节拼接**，`data:` 控制项也改由拼接后的字节重新编码，并加一条 `bytesOk = decodedBytes === meta.bytes` 自检。复跑（`rev=dev-8f1adcbe-4`）：

```console
$ date -u '+REOPEN2_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin open local.video-studio-d3-probe --panel probe-video --json
REOPEN2_AT 2026-12-21T14:24:03Z
{ "ok": true, "result": { "panelId": "probe-video" } }
$ sleep 10 && orca plugin shot local.video-studio-d3-probe --panel probe-video --width 720 \
    --out /tmp/ovs-d3-shots/probe-big-720-fixed3.png --json
{ "ok": true, "result": { "panelId": "probe-video", "width": 720, "settled": true, "errors": [] } }
```

日志（分片 0/13 … 13/13 全部取回，末片 74 字节）：

```console
2026-12-21T14:24:03.873Z info probe.meta -> 213066 bytes, 14 chunks
2026-12-21T14:24:03.874Z info probe.chunk -> index 0/13 (16384 bytes)
   … index 1/13 … 12/13 …
2026-12-21T14:24:03.889Z info probe.chunk -> index 13/13 (74 bytes)
2026-12-21T14:24:06.522Z info D3-READINGS {"env":{…},"meta":{…},"bytesOk":true,…}
```

`D3-READINGS` 关键字段（轮次 B，`/tmp/ovs-d3-shots/readings-final.json`）：

```json
{
  "env": { "href": "orca-plugin-frame://116f830b2bfc035e/src/panel.html?rev=dev-8f1adcbe-4",
           "chunks": 14, "blobUrlPrefix": "blob:orca-plugin-frame://116f830…", "dataUrlChars": 284110 },
  "meta": { "bytes": 213066, "chunkSize": 16384, "chunks": 14, "mime": "video/mp4",
            "sha256Prefix": "d85bc4f4538fedb9" },
  "bytesOk": true, "decodedBytes": 213066,
  "blob": { "play": { "ok": true },
            "events": [{ "name": "play", "t": 9 }, { "name": "waiting", "t": 9 },
                       { "name": "loadedmetadata", "t": 16 }, { "name": "suspend", "t": 119 },
                       { "name": "loadeddata", "t": 119 }, { "name": "canplay", "t": 119 },
                       { "name": "playing", "t": 119 }, { "name": "timeupdate", "t": 274 },
                       { "name": "ended", "t": 1621 }],
            "samples": [
              { "t": 0,    "currentTime": 0.0003, "readyState": 4, "paused": false, "error": null },
              { "t": 250,  "currentTime": 0.25,   "readyState": 4, "paused": false, "error": null },
              { "t": 500,  "currentTime": 0.5012, "readyState": 4, "paused": false, "error": null },
              { "t": 1000, "currentTime": 1.0016, "readyState": 4, "paused": false, "error": null },
              { "t": 1500, "currentTime": 1.5,    "readyState": 4, "paused": false, "error": null },
              { "t": 2500, "currentTime": 1.5,    "readyState": 4, "paused": true,  "error": null }
            ],
            "playedMs": 1500 },
  "data": { "play": { "ok": true }, "playedMs": 1500 },
  "csp": []
}
```

| 视频项 | `currentTime`（t=1000ms） | `currentTime`（末次） | `readyState` | `paused` | `error` | `duration` |
| --- | --- | --- | --- | --- | --- | --- |
| `v-blob`（探测项） | `1.0016` | `1.5` | `4` | `true`（已 `ended`） | `null` | `1.5` |
| `v-data`（控制项） | `1.0016` | `1.5` | `4` | `true`（已 `ended`） | `null` | `1.5` |

720px 截图 `/tmp/ovs-d3-shots/probe-big-720-fixed3.png` 同样显示 `status=reported`、两帧彩条与 `VERDICT blob: currentTime=1.500s (>=1s: YES) · data: currentTime=1.500s`。

### 9. CSP 读数：0 条违例，两套策略里放行媒体的是帧那一套

`panel.html` 在脚本第一件事就挂了 `securitypolicyviolation` 监听，两轮实测的 `csp` 数组都是空的——**没有任何一条策略把 `blob:` 或 `data:` 的媒体加载拦下来**：

```console
csp: 0 violation(s)      # 轮次 A 与轮次 B 相同
```

旁证（**静态 grep，不作为判据**，判据是上面的运行时读数）：`/Applications/Orca.app/Contents/Resources/app.asar` 里，媒体方案只有一处被放行——

```text
vari … = `default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' data: blob:;
worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
（`strings -a app.asar` 第 2639 行；另有 4 处外壳 inert-frame 政策串是 `media-src 'none'`）
```

即 ADR-0007 记下的「完全没有 `media-src`、视频被 `default-src 'none'` 禁掉」这条风险，在 `1.4.316` 的插件帧上**没有成立**：帧自己的政策串显式给了 `media-src 'self' data: blob:`。这条静态证据只解释「为什么能播」，结论仍以第 6–8 节的实测为准。

### 10. 多分片修复过程中附带排掉的两个坑

1. **`dev restart` + `open` 的竞态**：`orca plugin restart` 正在停 worker 时面板恰好发 `plugin.request`，读数会变成 `Error: plugin worker activation was cancelled`（截图 `/tmp/ovs-d3-shots/probe-big-720-fixed2.png`，`rev=dev-8f1adcbe-3`）。顺序应是「先 `dev reload` 让帧换 rev，等 worker 起来，再 `open`」。
2. **`orca plugin open` 不会重载已存在的帧**：同一个 `rev` 下重复 `open`，画面仍是上一次的错误状态；要让面板重新跑，必须靠 `dev reload`（或改文件）把 `rev` 推上去。

### 11. `dev unload` 与残留核实

```console
$ date -u '+UNLOAD_AT %Y-%m-%dT%H:%M:%SZ' && orca plugin dev unload /tmp/ovs-d3-probe --json
UNLOAD_AT 2026-12-21T14:24:37Z
{ "ok": true, "result": { "path": "/private/tmp/ovs-d3-probe", "pluginKey": "local.video-studio-d3-probe" } }
# exit 0

$ orca plugin list | grep -c d3-probe
0
$ orca plugin list | head -3                       # 列表回到常规内容，无探测插件
stablyai.orca-portuguese 1.0.0  disabled  data, official
stablyai.orca-multipass-recipes 2.0.1  disabled  declarative, official
stablyai.orca-dracula-theme 1.0.0  idle  data, official

$ osascript -e 'tell application "System Events" to tell process "Orca" to get {frontmost, visible, (count of windows)}'
false, true, 1                 # 结束：与开始时一致，visible=true
UNLOAD_DONE_AT 2026-12-21T14:24:37Z
```

探测全程**没有隐藏、没有最小化、也没有主动激活过 Orca 窗口**（本次没有调用任何改可见性或 `activate` 的语句）；采样到的两次 `frontmost` —— 开始时与 `dev unload` 后各一次 —— 都是 `false`，`visible` 恒为 `true`。交付收尾的最后一次复核读到 `frontmost=true`（窗口仍 `visible=true`），那是这次复核之前的窗口切换留下的，不在探测窗口内。`plugin open` 与 `plugin shot` 都不抢前台，因此本次不需要动用 Owner 授权的「短暂隐藏窗口」。

## 结论与影响

**结论：「可播满 1 秒」。** 两轮真实读数（单分片 7,201 B、多分片 213,066 B）都跑完全长 1.5s 并自然 `ended`，`currentTime` 依次 `1.0019` / `1.0016`（t=1000ms）→ `1.5`，`readyState` 恒为 `4`，`error` 恒为 `null`，`securitypolicyviolation` 0 条；同一份字节的 `data:` 控制项读数一致，说明字节桥把完整 MP4 送到了帧里，且 `blob:` 与 `data:` 两种方案都被帧的策略放行。

因此 **D3 门禁通过**，本票**不触发**「D3 不通过则 M2 整组按 ADR-0007 合法取消、不视为失败」那条处置：`M2-2`（`#15`）按原计划继续，`M2-1`（`#13`）已交付、不受影响。M2 仍须自己过 §4.9.2 的 `D4`（两视图并存下 Custom Editor `merge` 的真实行为）与 §4.9.3 的 `--editor` 双主题 `shot` 门禁；本票不替它通过。

对 M2 实现的三条硬约束（来自本次实测，不是推测）：

1. **分片 base64 不能字符串拼接**：`plugin.request` 每片独立 base64 带自己的 `=` 补位，拼接后 `atob` 会抛 `InvalidCharacterError`。要么逐片解码后按字节拼 `Uint8Array`，要么让 worker 按 `ArrayBuffer`/整体 base64 回传。这是 14 片那次真跑出来的，单分片测不出来。
2. **`<video>` 必须在 DOM 里**且带 `muted playsinline`，否则 `play()` 可能被自动播放策略拒绝（本次两轮都是 `play ok=true`，从未出现 `NotAllowedError`）。
3. **`data:` 可用但体积 4/3**：213,066 B 的片子转成 `data:` URL 是 284,110 字符；`blob:` 的 origin 是 `orca-plugin-frame://<frame-key>`（读数 `blob:orca-plugin-frame://116f830…`），与帧同源、不入网络栈。真审片应走 `blob:`。

ADR-0007 里「外壳 CSP 严格到 `connect-src 'none'`、`img-src data:`、完全没有 `media-src`」的那半句，就 `1.4.316` 的插件帧而言已被本次读数推翻（第 9 节）。按本票 Ownership，**本次不改 `docs/adr/0007-*.md`**；是否修订该 ADR 由后续 ADR 票决定，本报告即其证据来源。

## 边界与未做

- 只做面板内 `<video src="blob:…">` 与 `<video src="data:…">` 的对比探测；未测 `MediaSource`、`srcObject`、跨帧播放、全屏与画中画。
- 未跑真实审片业务（圈注、Claim、Rerender、三方合并）——本票不落原生审片台业务代码。
- 未直连 `127.0.0.1:4736`，未起任何监听、未发任何外部网络请求。
- 未修改 `src/`、`orca-plugin.json`、`GLOSSARY.md`、`docs/adr/*`、`docs/spec/*`、`docs/tickets/*`；仓库内只新增本报告。
- 未触碰 `chaoai-video-factory`、`ep-gemini-live-duplex-1`、既有 `projects/` 与 `deliveries/vN`。
- 未在浅色主题下复跑：本次问的是解码与 CSP 放行，与主题无关；D2 已证明主题只影响 `shot` 的重绘。
- 探测插件、MP4、PNG、日志与 `.gemini-task/` 全部只留在 `/tmp/ovs-d3-probe/`、`/tmp/ovs-d3-shots/`、`/tmp/ovs-d3-gemini-task/`，**未进仓库**。
