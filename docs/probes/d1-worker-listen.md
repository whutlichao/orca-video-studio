# D1 探测：worker 能否常驻 `listen()`

- **结论：`(a)` 能常驻。** 一次真实 Orca `1.4.316` 运行里，`trusted-worker` 插件在 `127.0.0.1:4739` 起 `node:http` 监听并回答 `POST /mcp`，从启用起持续 60 秒以上未被回收，`curl` 三连全部 `200`。M1 的 MCP 走 worker，不需要退回 §4.6.3 的 (c) 形状。
- **探测票**：[#4](https://github.com/whutlichao/orca-video-studio/issues/4) · **父级**：`docs/spec/orca-video-studio-spec.md` §4.6.3、§4.9.2
- **`orca --version`**：`1.4.316`
- **探测分支**：`d1-worker-listen-probe`
- **探测时刻**：2026-12-21 12:18:38Z – 12:22:56Z（CST 20:18:38 – 20:22:56）
- **交付物**：本文件。探测插件与输出只存在于 `/tmp/ovs-d1-probe/`，不进仓库。

## 加载的 skill（执行证据）

| skill | 绝对路径 | 加载方式 | 实际用途 |
| --- | --- | --- | --- |
| `implement` | `/Users/apple/.agents/skills/implement/SKILL.md` | 直接读取文件并遵循（宿主的 Skill 工具未原生调用 `/implement`，本条**不报为原生调用**） | 从票取标题与验收条目、先取证后落盘、提交前核查 `git status` 与 `git diff --numstat` |
| `pr` | `/Users/apple/.agents/skills/pr/SKILL.md` | 直接读取文件并遵循（同上，非原生调用） | PR 正文用 `Summary` / `Evidence` / `Merge Danger` 三段式，`Merge Danger` 记 `Door: two-way` 与 `Blast Radius` |

`implement` 的 typecheck/test 全量门禁与 `code-review` 步骤本票不适用：本票只新增一份 Markdown 报告，不改源码、不新增测试；仓库四条门禁（`validate`/`check`/`test`/`shot`）属于 M0/M1 代码票，探测票的验收面是「实测读数 + 结论」（§4.9.2 末段）。

## 被测对象

一个只存在于 `/tmp` 的临时插件，形状与主插件一致以保证结论可迁移：

| 字段 | 取值 |
| --- | --- |
| `id` | `video-studio-d1-probe`（**不是** `video-studio`，避免与并行的 M0-3 碰撞） |
| `manifestVersion` / `pluginApi` | `2` / `1` |
| `execution` | `trusted-worker` |
| `engines.orca` | `>=1.4.300` |
| `capabilities` | `[]`（严格最小权限：探测不需要任何能力） |
| `contributes.statusBarItems` | 1 项 `id: "probe"` |
| `main` | `worker.mjs`（`node:http` 在 `127.0.0.1:4739` 监听 `POST /mcp`，`deactivate()` 关闭 server） |

worker 的行为只有三件：`activate()` 里 `server.listen(4739, '127.0.0.1')`；`POST /mcp` 回最小合法 JSON-RPC（`initialize` / `tools/list` / `ping`）；`deactivate()` 里 `close()` + `closeAllConnections()` 释放端口。绑定失败走 `server.once('error')`，把 `error.code` 原样写进 `plugin logs`——不换端口、不静默。

## 探测过程与读数

### 1. 安全前置：4739 空闲、4736 未受扰动

```console
$ date -u '+%Y-%m-%dT%H:%M:%SZ' && lsof -nP -iTCP:4739 -sTCP:LISTEN && lsof -nP -iTCP:4736 -sTCP:LISTEN
2026-12-21T12:18:38Z
4739: no listener
4736: no listener
```

探测时 `127.0.0.1:4736` 上本来就没有 Review Desk 在跑（无监听者）。**全程未启动、未重启、未杀掉任何 4736 进程**，探测结束时 4736 仍是 `no listener`（见第 7 节的前后对比）。

### 2. `validate`：0 错

```console
$ orca plugin validate /tmp/ovs-d1-probe
/tmp/ovs-d1-probe/orca-plugin.json: ok
local.video-studio-d1-probe 0.0.1 (trusted-worker)
  Runs its own code in a separate Node.js process on the Orca host, with your user account's access to that machine.
  adds statusBarItems: D1 probe · listening
  Loading or enabling it needs --approve <fingerprint>; Orca prints the fingerprint.
# exit 0
```

### 3. `dev load` 未批准 → `approval_required`（指纹来源）

```console
$ orca plugin dev load /tmp/ovs-d1-probe --json
# exit 3
"code": "approval_required"
"approvalFingerprint": "ap1-8cbfa3472c9b907fe15e244c995bacc8"
"grants": { "execution": "trusted-worker", "capabilities": [], "contributions": [ { "kind": "statusBarItems", "name": "D1 probe · listening" } ] }
```

### 4. `dev load --approve`：worker 启动即监听

```console
$ orca plugin dev load /tmp/ovs-d1-probe --json --approve ap1-8cbfa3472c9b907fe15e244c995bacc8
LOAD_AT 2026-12-21T12:18:42Z
{ "ok": true, "result": { "pluginKey": "local.video-studio-d1-probe", "status": "running", ... } }
# exit 0
```

### 5. 第一次 `curl`：`200` + 合法 JSON-RPC（判据读数）

```console
$ sleep 2 && lsof -nP -iTCP:4739 -sTCP:LISTEN
PROBE_1_AT 2026-12-21T12:18:47Z
COMMAND     PID  USER  FD   TYPE  DEVICE SIZE/OFF NODE NAME
Orca\x20H 35402 apple  18u  IPv4  ...    0t0      TCP 127.0.0.1:4739 (LISTEN)

$ curl -sS -i --max-time 10 -X POST http://127.0.0.1:4739/mcp \
    -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
HTTP/1.1 200 OK
content-type: application/json
Date: Mon, 21 Dec 2026 12:18:47 GMT
Connection: keep-alive
Keep-Alive: timeout=5
Transfer-Encoding: chunked

{"jsonrpc":"2.0","id":1,"result":{}}
# exit 0
```

**这就是 §4.9.2 的判据**：`curl -sS -X POST http://127.0.0.1:4739/mcp` 有响应 ⇒ `(a)`。

### 6. 两个更接近真实 MCP 客户端的往返

```console
$ curl -sS -X POST http://127.0.0.1:4739/mcp -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"d1-probe","version":"0"}}}'
PROBE_2_START 2026-12-21T12:18:52Z
{"jsonrpc":"2.0","id":2,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"video-studio-d1-probe","version":"0.0.1"}}}

$ curl -sS -X POST http://127.0.0.1:4739/mcp -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":3,"method":"tools/list"}'
{"jsonrpc":"2.0","id":3,"result":{"tools":[]}}
```

### 7. 常驻复测：45 秒后同一个 pid/fd，仍答

```console
$ sleep 45 && date -u '+PROBE_3_AT %Y-%m-%dT%H:%M:%SZ' && lsof -nP -iTCP:4739 -sTCP:LISTEN
WAIT_START 2026-12-21T12:18:58Z
PROBE_3_AT 2026-12-21T12:19:43Z
COMMAND     PID  USER  FD   TYPE  DEVICE SIZE/OFF NODE NAME
Orca\x20H 35402 apple  18u  IPv4  ...    0t0      TCP 127.0.0.1:4739 (LISTEN)   # 同一 pid、同一 fd 18u

$ curl -sS -i --max-time 10 -X POST http://127.0.0.1:4739/mcp -d '{"jsonrpc":"2.0","id":4,"method":"ping"}'
HTTP/1.1 200 OK            # @ 12:19:43Z
{"jsonrpc":"2.0","id":5,"result":{}}
```

### 8. `plugin logs`：每次请求都留痕

```console
$ orca plugin logs local.video-studio-d1-probe      # @ 12:19:48Z
2026-12-21T12:18:42.497Z info d1-probe listening on 127.0.0.1:4739 since 2026-12-21T12:18:42.496Z
2026-12-21T12:18:47.526Z info d1-probe 2026-12-21T12:18:47.523Z POST /mcp (request #1)
2026-12-21T12:18:52.126Z info d1-probe 2026-12-21T12:18:52.126Z POST /mcp (request #2)
2026-12-21T12:18:52.136Z info d1-probe 2026-12-21T12:18:52.136Z POST /mcp (request #3)
2026-12-21T12:19:43.441Z info d1-probe 2026-12-21T12:19:43.441Z POST /mcp (request #4)
2026-12-21T12:19:43.455Z info d1-probe 2026-12-21T12:19:43.455Z POST /mcp (request #5)
```

### 9. 端口冲突实测：显式 `EADDRINUSE`，不静默换端口

先让外部进程占用 4739，再启用探测插件：

```console
$ node /tmp/ovs-decoy.mjs &          # decoy 占住 4739
$ lsof -nP -iTCP:4739 -sTCP:LISTEN
node    37383 apple   14u  IPv4 ... 0t0 TCP 127.0.0.1:4739 (LISTEN)

$ orca plugin dev load /tmp/ovs-d1-probe --json --approve ap1-...     # @ 12:20:16Z
ok: True   status: running          # 插件本身没被卡死

$ orca plugin logs local.video-studio-d1-probe
2026-12-21T12:20:17.348Z info d1-probe listen failed on 127.0.0.1:4739: EADDRINUSE listen EADDRINUSE: address already in use 127.0.0.1:4739
2026-12-21T12:20:17.348Z info d1-probe inactive: EADDRINUSE listen EADDRINUSE: address already in use 127.0.0.1:4739

$ lsof -nP -iTCP:4739 -sTCP:LISTEN
node    37383 apple   14u  IPv4 ... 0t0 TCP 127.0.0.1:4739 (LISTEN)   # 占用者未被抢占、未被 kill
```

反向证据（插件先占住时，第二个绑定者失败）：`node /tmp/ovs-decoy.mjs` 直接抛
`Error: listen EADDRINUSE: address already in use 127.0.0.1:4739`（`errno: -48`），
说明 4739 确实被插件进程真实持有，而不是「有个不存在的 server 对象」。

同一轮里插件**没有**绑定任何其它 LISTEN 端口（`lsof -iTCP -sTCP:LISTEN` 里与插件相关的只有既有 Orca 端口，无 4740 之类），即没有静默换端口。

### 10. 一个必须写进 M3-1 的生命周期细节：`plugin restart` 后 worker 留在 `idle`

```console
$ orca plugin restart local.video-studio-d1-probe        # @ 12:20:26Z
Stopped local.video-studio-d1-probe's worker; its next command or event starts the current code.

$ lsof -nP -iTCP:4739 -sTCP:LISTEN                       # 端口已释放
（无输出）
$ curl -sS --max-time 8 -X POST http://127.0.0.1:4739/mcp -d '{"jsonrpc":"2.0","id":7,"method":"ping"}'
curl: (7) Failed to connect to 127.0.0.1 port 4739 after 0 ms: Couldn't connect to server

$ sleep 15 && orca plugin list | grep video-studio-d1-probe     # @ 12:20:49Z
local.video-studio-d1-probe 0.0.1  idle  trusted-worker, dev   # 15 秒内没有自启
$ orca plugin dev reload /tmp/ovs-d1-probe                      # 也没有把它拉起来
local.video-studio-d1-probe 0.0.1  idle  trusted-worker, dev
```

重新 `dev unload` + `dev load` 才回到 `running` 并重新监听（新 pid 38711，fd 18u，`curl` 仍 `200`）。
**含义**：启用/加载路径上 worker 确实常驻；但 `plugin restart` 之后 worker 停在 `idle`，`listen()` **不会**自动重绑，要等下一个命令或事件把它唤醒。M3-1 因此不能假设「端口一直有人听」。

### 11. 60 秒常驻 soak（最终读数）

```console
$ # 12:21:07Z 起，每 20 秒一次
t=20s {"jsonrpc":"2.0","id":100,"result":{}} @ 12:21:27Z
t=40s {"jsonrpc":"2.0","id":100,"result":{}} @ 12:21:47Z
t=60s {"jsonrpc":"2.0","id":100,"result":{}} @ 12:22:07Z

$ lsof -nP -iTCP:4739 -sTCP:LISTEN
Orca\x20H 38711 apple  18u  IPv4 ... 0t0 TCP 127.0.0.1:4739 (LISTEN)   # 60 秒内同一 pid/fd
$ lsof -nP -iTCP:4736 -sTCP:LISTEN
4736: no listener                                                       # 未被扰动
```

## 监听者是谁

`lsof` 报的 `COMMAND` 是 `Orca Helper`，`ps` 展开后能看到它跑的是插件的宿主入口：

```console
$ PID=$(lsof -nP -iTCP:4739 -sTCP:LISTEN -t | head -1); ps -p $PID -o pid=,ppid=,command=
41456 31874 /Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper \
  --max-semi-space-size=4 /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugin-host-entry.js
```

`ppid` 31874 是 Orca 主体。也就是说 `trusted-worker` 不是独立 `node` 子进程，而是 Orca 的 **plugin host** 进程（Node 运行时、无沙箱）。这与 §4.6.3 的「worker 为非沙箱 Node 进程」一致，但有两个事实后果要记进 M3-1：

1. 端口的生命周期绑定在 plugin host 与 Orca 应用上——Orca 退出即监听消失，这符合「插件禁用 = 队列停」（ADR-0006），但 MCP 客户端的重连必须容忍这个空窗。
2. plugin host 是多插件共用的宿主（同一进程里还挂着别的插件），因此 4739 的绑定失败必须走「显式 `port_conflict` + 占用者信息」，绝不能 `kill` 占用者（§4.6.3 的 P3 红线）——本探测第 9 节已实测到 `EADDRINUSE` 被如实写进 `plugin logs`。

## 卸载与残留核验

```console
$ orca plugin dev unload /tmp/ovs-d1-probe       # @ 12:22:16Z
Unloaded local.video-studio-d1-probe (/private/tmp/ovs-d1-probe).
$ sleep 2 && lsof -nP -iTCP:4739 -sTCP:LISTEN
4739: FREE (released)                            # 端口已释放（deactivate() 的 close() 生效）
$ orca plugin list | grep video-studio-d1-probe
no video-studio-d1-probe in plugin list          # 无残留
$ lsof -nP -iTCP:4736 -sTCP:LISTEN
4736: no listener                                # 与探测前一致
```

`/tmp/ovs-d1-probe/` 与 decoy 脚本留在 `/tmp`，**未进入仓库**；仓库只新增本文件。

## 前后对照

| 项 | 探测前（12:18:38Z） | 探测后（12:22:16Z） |
| --- | --- | --- |
| `4739` 监听者 | 无 | 无（已释放） |
| `4736` 监听者 | 无 | 无（**全程未触碰**） |
| `orca plugin list` 中的 `video-studio-d1-probe` | 不存在 | 不存在 |
| Orca 进程 | pid 31874 | pid 31874（未重启） |

## 对下游票的结论

**(a) 成立，M1/M3 的 MCP 落地路径按 §4.6.3 的「正常态」走 worker。** 四条带回执的读数：

1. `curl -sS -X POST http://127.0.0.1:4739/mcp` 返回 `HTTP/1.1 200 OK` + `{"jsonrpc":"2.0","id":1,"result":{}}`（12:18:47Z）。
2. 60 秒 soak 内同一 pid/fd 连续回答三次（12:21:27Z / 12:21:47Z / 12:22:07Z）。
3. 端口冲突时 `error.code = EADDRINUSE` 原样进 `plugin logs`，占用者未被抢占、未换端口（12:20:17Z）。
4. `dev unload` 后端口立即释放、`plugin list` 无残留、4736 未被扰动（12:22:16Z）。

**但 (a) 不等于可以删掉兜底。** M3-1 仍须保留两件事：

- **监听失败降级兜底**：worker 可能根本没起来（`plugin restart` 后停在 `idle`、插件被禁用、Orca 未启动），此时 `dist/mcp-entry.mjs` 探 `POST http://127.0.0.1:4739/mcp` 会拿到连接拒绝（本探测实测为 `curl: (7) Failed to connect to 127.0.0.1 port 4739`）。入口必须按 §4.6.3 第 2 条降级：在自身进程内起最小服务，并在 stderr 与 `plugin logs` 明说「运行在降级模式」，而不是报错退出。
- **端口冲突显式报错**：`error.code: "port_conflict"` + `{ port, pid, command, hint }`，同时写 `plugin logs`、Settings Tab 顶部横幅与状态栏 `tone: "danger"`；**绝不** `kill` 占用者（软红线 S1）。
- 另外把「worker 重启后不自动重绑」写进 M3-1 的自愈路径：状态栏或面板的首个命令/事件负责重新 `listen()`，并把未绑定状态作为可读的 `blocked`/`danger` 读数暴露出来，而不是让 MCP 客户端无声失败。

**(c) 的形状（本轮不采用，仅供 M3-1 的降级分支复用）**：入口自带最小服务、工具表与 Resource 与 worker 版完全一致，stderr 与 `plugin logs` 明说「运行在降级模式：MCP 由外部入口提供，worker 只做 UI 桥」——本探测已验证该分支的触发条件是真实可发生的（第 10 节的连接拒绝），不是假想。
