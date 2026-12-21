# D4 探测：两视图并存时自定义编辑器 `merge(base, outside, mine)` 拿到的 base

- **结论：符合 Spec §4.8.4 全量实现（不需要退化为保守模式）。** 在两视图并存的两种情形下，被测 `merge(base, outside, mine)` 拿到的 `base` 均为「上次接受值」（digest `b1bcc5d4018d5141`，`S02.vo` 为 `"特写（重录）"`），而非开窗时的初始文本（digest `2c5afb7f1e34f569`，`S02.vo` 为 `"特写"`）。
- **情形 A（编辑等待期外部写入）**：`applyEdit` 被拒（`refused: "conflict"`），`base` 为上次接受值 `b1bcc5d4018d5141`，`outside` 为 `adff4decaa73b230`，`mine` 为 `f661850f4780a80d`。
- **情形 B（未保存编辑下磁盘被改）**：在 `mockEditorHost` 中，`replace()` 投递的文档不带 `ancestor`，落盘时刻 `merge` 调用 0 次（`mergesAtReplace: 0`），实际经下一次 `applyEdit` 被拒的同一通道触发，拿到 `base` = `b1bcc5d4018d5141`；在真实桌面宿主的 `ancestor` 通道里，将同一份 `ancestor`（上次接受值）传入仓库 `mergeDocuments`，得到完全相同的 `base` digest（`b1bcc5d4018d5141`）与同一条冲突。
- **`conflicts[]` 非空时不写入（实测）**：情形 A 与情形 B 在 `conflicts[]` 含 `shots/S01/status` 冲突时，`save()` 均返回 `{ "status": "conflicted", ... }`，`applyEdit` 均返回 `refused: "conflict"`，`hostTextAfter.stillTheDiskWrite` 均为 `true`（磁盘未被覆盖）。只有情形 A 在 `resolve` 选定 `outside` 后，第二次 `save()` 才返回 `{ "status": "applied" }` 并落盘。
- **对照组一致**：无已接受编辑时（B-1），`base` 为开窗文本（digest `2c5afb7f1e34f569`）；标签页干净而磁盘被改时（C），`merge` 调用 0 次，标签页直接取磁盘值。
- **探测票**：GitHub Issue #14 · **父级**：`docs/spec/orca-video-studio-spec.md` §4.8.4
- **`orca --version`**：`1.4.316`（`node`: `v26.13.1`）
- **探测分支**：`d4-merge-probe`（基于 `main` 的 `5782fca`）
- **探测时刻**：两次复跑分别为 `2026-12-21T14:34:41.279Z`（`elapsedMs`: `8`）与 `2026-12-21T14:34:41.462Z`（`elapsedMs`: `31`）
- **交付物**：本文件；探测脚本与读数只在 `/tmp/ovs-d4-probe/`，**不进仓库**。

## 加载的 skill（执行证据）

| skill | 绝对路径 | 加载方式 | 实际用途 |
| --- | --- | --- | --- |
| `gemini-offload` | `/Users/apple/.agents/skills/gemini-offload/SKILL.md` | **直接读取文件并遵循，宿主未原生调用 `/gemini-offload`，本条不报为原生调用** | 探测报告编写委托给本机 Gemini.app 任务模式 |
| `implement` | `/Users/apple/.agents/skills/implement/SKILL.md` | **直接读取文件并遵循，宿主未原生调用 `/implement`，本条不报为原生调用** | 严守只写目标文件、先取证后落盘 |
| `pr` | `/Users/apple/.agents/skills/pr/SKILL.md` | **直接读取文件并遵循，宿主未原生调用 `/pr`，本条不报为原生调用** | 对齐仓库探测报告与 PR 证据组织规范 |

**本报告由 Gemini 任务模式按任务书撰写，终端实测全部由 Orca worker 执行**（Gemini 的任务书明令禁止执行任何命令）：

| `task_id` | `conv_id` | `result.md` | 交付 |
| --- | --- | --- | --- |
| `20261221-223708` | `sidebar.conversation.c_b8a926623e547307` | `/tmp/ovs-d4-probe/gemini-task/20261221-223708/result.md`（末行 `DONE`，本机计时 2m21s：排队 8.6s / 派发 8.5s / 生成 141.6s） | `docs/probes/d4-dual-view-merge.md`（由 Gemini 任务模式按本任务书撰写，终端实测全部由 Orca worker 执行） |

## 被测对象与装置

- **被测实现**：仓库自身的 `src/merge.ts`（路径 `/Users/apple/orca/workspaces/orca-video-studio/d4-merge-probe/src/merge.ts`）中的 `createMergeHandler`（其内部调用的 `mergeDocuments` 为纯函数，无文件系统、无网络依赖）。
- **测试宿主**：Orca 自带的 `mockEditorHost`（来自 `orca/testing`，实际模块路径 `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/resources/plugins/declarative/orca-testing.mjs`）。
- **Fixture**：与 `review/state.json` 同形的 JSON 对象，包含 `shots` 表、`notes` 表与标量 `nextNote`（以及 `schemaVersion`、`version`、`updatedAt`、`fps`）。
- **观测方式**：在传给会话的 `merge` 回调外包一层记录参数，执行 `trace.merges.push({ base, outside, mine })` 后原样转交给 `createMergeHandler` 自己的 `merge`。

装置核心调用形如：

```text
mockEditorHost({ text })
handler.change(...)
host.conflictNext(text(outside))
host.replace(text(outside))
await handler.save()
```

首轮探测元数据（初始 `state` 含 `S01`/`S02`、`N001`–`N003`、`nextNote: 4`）：

```json
{
  "branch": "d4-merge-probe",
  "at": "2026-12-21T14:34:41.279Z",
  "elapsedMs": 8,
  "orca": "1.4.316",
  "node": "v26.13.1",
  "testing": "/Applications/Orca.app/Contents/Resources/app.asar.unpacked/resources/plugins/declarative/orca-testing.mjs",
  "merge": "/Users/apple/orca/workspaces/orca-video-studio/d4-merge-probe/src/merge.ts",
  "state": {
    "schemaVersion": 1,
    "version": 3,
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "fps": 30,
    "shots": [
      {
        "id": "S01",
        "k0": 0,
        "k1": 90,
        "vo": "开场",
        "status": "none"
      },
      {
        "id": "S02",
        "k0": 90,
        "k1": 180,
        "vo": "特写",
        "status": "none"
      }
    ],
    "notes": [
      {
        "id": "N001",
        "shot": "S01",
        "time": 0.5,
        "text": "开场太慢",
        "status": "待改"
      },
      {
        "id": "N002",
        "shot": "S01",
        "time": 1.5,
        "text": "字幕错位",
        "status": "待改"
      },
      {
        "id": "N003",
        "shot": "S02",
        "time": 3.5,
        "text": "手抖",
        "status": "待改"
      }
    ],
    "nextNote": 4
  }
}
```

## 探测过程与读数

### 1. 情形 A：编辑等待期外部写入

先做一次被接受的编辑（把 `S02.vo` 改为 `"特写（重录）"`），`firstSave.status` 为 `"applied"`，对应 `acceptedText.digest` = `b1bcc5d4018d5141`。随后本地草稿把 `S01.status` 改为 `"通过"`、`N003.status` 改为 `"改中"`（`mine` digest `f661850f4780a80d`），同时通过 `host.conflictNext` 注入外部写入（`S01.status` 改为 `"驳回"`、`S02.status` 改为 `"通过"`、新增 `N004`、`nextNote` 为 `5`，`outside` digest `adff4decaa73b230`）。

关键读数：

- `base` 实际取值：digest `b1bcc5d4018d5141`，`baseChecks.isOpenText` 为 `false`、`baseChecks.isLastAccepted` 为 `true`；`baseS02vo` 为 `"特写（重录）"`、`baseS01status` 为 `"none"`、`baseHasN004` 为 `false`、`baseNextNote` 为 `4`。证明 `base` 是「上次接受值」，不是开窗文本。
- `outside` / `mine` digest：`adff4decaa73b230` / `f661850f4780a80d`。
- `applyEdit` 调用结果：第一次 `baseVersion: 1`、`refused: null`、`textBytes: 708`；第二次 `baseVersion: 1`、`refused: "conflict"`、`textBytes: 702`。
- `save()` 返回值：`status: "conflicted"`，带 `conflicts[]`。
- 磁盘是否被写入：`hostTextAfter.stillTheDiskWrite` 为 `true`（digest 仍为 `adff4decaa73b230`），未覆盖磁盘。
- 解决冲突后（选 `outside`）：`secondSave.status` 为 `"applied"`，第三次 `applyEdit` 为 `baseVersion: 2`、`refused: null`、`textBytes: 816`。

完整 `conflicts[]`（来自读数 `conflicts` 字段）：

```json
[
  {
    "key": "shots/S01/status",
    "table": "shots",
    "id": "S01",
    "field": "status",
    "base": "none",
    "outside": "驳回",
    "mine": "通过",
    "resolution": null
  }
]
```

情形 A 完整读数 JSON：

```json
{
  "firstSave": {
    "status": "applied"
  },
  "acceptedText": {
    "digest": "b1bcc5d4018d5141",
    "text": "{\"schemaVersion\":1,\"version\":3,\"updatedAt\":\"2026-01-01T00:00:00.000Z\",\"fps\":30,\"shots\":[{\"id\":\"S01\",\"k0\":0,\"k1\":90,\"vo\":\"开场\",\"status\":\"none\"},{\"id\":\"S02\",\"k0\":90,\"k1\":180,\"vo\":\"特写（重录）\",\"status\":\"none\"}],\"notes\":[{\"id\":\"N001\",\"shot\":\"S01\",\"time\":0.5,\"text\":\"开场太慢\",\"status\":\"待改\"},{\"id\":\"N002\",\"shot\":\"S01\",\"time\":1.5,\"text\":\"字幕错位\",\"status\":\"待改\"},{\"id\":\"N003\",\"shot\":\"S02\",\"time\":3.5,\"text\":\"手抖\",\"status\":\"待改\"}],\"nextNote\":4}"
  },
  "change": {
    "at": 3,
    "digest": "f661850f4780a80d"
  },
  "outside": {
    "at": 3,
    "digest": "adff4decaa73b230",
    "document": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "驳回"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "通过"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        },
        {
          "id": "N004",
          "shot": "S02",
          "time": 4.5,
          "text": "转场生硬",
          "status": "待改"
        }
      ],
      "nextNote": 5
    }
  },
  "save": {
    "status": "conflicted",
    "conflicts": [
      {
        "table": "shots",
        "id": "S01",
        "field": "status",
        "base": "none",
        "outside": "驳回",
        "mine": "通过"
      }
    ]
  },
  "merge": {
    "at": 3,
    "digest": {
      "base": "b1bcc5d4018d5141",
      "outside": "adff4decaa73b230",
      "mine": "f661850f4780a80d"
    },
    "base": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "none"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写（重录）",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    },
    "outside": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "驳回"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "通过"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        },
        {
          "id": "N004",
          "shot": "S02",
          "time": 4.5,
          "text": "转场生硬",
          "status": "待改"
        }
      ],
      "nextNote": 5
    },
    "mine": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "通过"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "改中"
        }
      ],
      "nextNote": 4
    }
  },
  "baseChecks": {
    "isOpenText": false,
    "isLastAccepted": true,
    "baseS02vo": "特写（重录）",
    "baseS02status": "none",
    "baseS01status": "none",
    "baseHasN004": false,
    "baseNextNote": 4
  },
  "sideChecks": {
    "mineIsDraft": true,
    "outsideIsDisk": true,
    "mineS01status": "通过",
    "outsideS01status": "驳回"
  },
  "conflicts": [
    {
      "key": "shots/S01/status",
      "table": "shots",
      "id": "S01",
      "field": "status",
      "base": "none",
      "outside": "驳回",
      "mine": "通过",
      "resolution": null
    }
  ],
  "settled": [],
  "mergedAt": 4,
  "writeAt": 4,
  "edits": [
    {
      "baseVersion": 1,
      "refused": null,
      "textBytes": 708
    },
    {
      "baseVersion": 1,
      "refused": "conflict",
      "textBytes": 702
    }
  ],
  "deliveries": [
    {
      "at": 1,
      "version": 1,
      "ancestor": "absent",
      "keys": "content,readOnly,version"
    },
    {
      "at": 3,
      "version": 2,
      "ancestor": "absent",
      "keys": "content,readOnly,version"
    }
  ],
  "tabValueAfter": {
    "fps": 30,
    "nextNote": 5,
    "notes": [
      {
        "id": "N001",
        "shot": "S01",
        "status": "待改",
        "text": "开场太慢",
        "time": 0.5
      },
      {
        "id": "N002",
        "shot": "S01",
        "status": "待改",
        "text": "字幕错位",
        "time": 1.5
      },
      {
        "id": "N003",
        "shot": "S02",
        "status": "改中",
        "text": "手抖",
        "time": 3.5
      },
      {
        "id": "N004",
        "shot": "S02",
        "status": "待改",
        "text": "转场生硬",
        "time": 4.5
      }
    ],
    "schemaVersion": 1,
    "shots": [
      {
        "id": "S01",
        "k0": 0,
        "k1": 90,
        "status": "通过",
        "vo": "开场"
      },
      {
        "id": "S02",
        "k0": 90,
        "k1": 180,
        "status": "通过",
        "vo": "特写"
      }
    ],
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "version": 3
  },
  "hostTextAfter": {
    "digest": "adff4decaa73b230",
    "stillTheDiskWrite": true
  },
  "afterResolve": {
    "conflicts": [],
    "settled": [
      {
        "key": "shots/S01/status",
        "table": "shots",
        "id": "S01",
        "field": "status",
        "base": "none",
        "outside": "驳回",
        "mine": "通过",
        "resolution": "outside"
      }
    ]
  },
  "secondSave": {
    "status": "applied"
  },
  "written": {
    "fps": 30,
    "nextNote": 5,
    "notes": [
      {
        "id": "N001",
        "shot": "S01",
        "status": "待改",
        "text": "开场太慢",
        "time": 0.5
      },
      {
        "id": "N002",
        "shot": "S01",
        "status": "待改",
        "text": "字幕错位",
        "time": 1.5
      },
      {
        "id": "N003",
        "shot": "S02",
        "status": "改中",
        "text": "手抖",
        "time": 3.5
      },
      {
        "id": "N004",
        "shot": "S02",
        "status": "待改",
        "text": "转场生硬",
        "time": 4.5
      }
    ],
    "schemaVersion": 1,
    "shots": [
      {
        "id": "S01",
        "k0": 0,
        "k1": 90,
        "status": "驳回",
        "vo": "开场"
      },
      {
        "id": "S02",
        "k0": 90,
        "k1": 180,
        "status": "通过",
        "vo": "特写"
      }
    ],
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "version": 3
  },
  "editsAfterResolve": [
    {
      "baseVersion": 1,
      "refused": null,
      "textBytes": 708
    },
    {
      "baseVersion": 1,
      "refused": "conflict",
      "textBytes": 702
    },
    {
      "baseVersion": 2,
      "refused": null,
      "textBytes": 816
    }
  ]
}
```

### 2. 情形 B：未保存编辑下磁盘被改

同样在有一次已接受编辑（`acceptedText.digest` = `b1bcc5d4018d5141`）的前提下，本地持有未保存草稿（`mine` digest `f661850f4780a80d`），调用 `host.replace(...)` 模拟磁盘外部写入（`S01.status` 改为 `"驳回"`、新增 `S03`、删除 `N001`，`outside` digest `2017234dfab5a7d8`）。

关键读数：

- `base` 实际取值：digest `b1bcc5d4018d5141`，`baseChecks.isOpenText` 为 `false`、`baseChecks.isLastAccepted` 为 `true`；`baseS02vo` 为 `"特写（重录）"`、`baseS01status` 为 `"none"`、`baseNoteIds` 为 `["N001", "N002", "N003"]`。证明 `base` 仍是「上次接受值」，而非开窗文本。
- `outside` / `mine` digest：`2017234dfab5a7d8` / `f661850f4780a80d`。
- `applyEdit` 调用结果：第一次 `baseVersion: 1`、`refused: null`、`textBytes: 708`；第二次 `baseVersion: 1`、`refused: "conflict"`、`textBytes: 702`。
- `save()` 返回值：`status: "conflicted"`，带 `conflicts[]`。
- 磁盘是否被写入：`hostTextAfter.stillTheDiskWrite` 为 `true`（digest 仍为 `2017234dfab5a7d8`）。
- 祖先口径的合并结果（读数 `ancestorReading.document`）里 `N001` 保留为 `"deleted": true` 墓碑，`S03` 被并入 `shots`（`S01,S02,S03`），`S01.status` 保持 `mine` 的 `"通过"`——冲突未解决前不选边。该结果只是对同一份未知内容的纯函数调用，本情形磁盘同样未被写。

完整 `conflicts[]`（来自读数 `conflicts` 字段）：

```json
[
  {
    "key": "shots/S01/status",
    "table": "shots",
    "id": "S01",
    "field": "status",
    "base": "none",
    "outside": "驳回",
    "mine": "通过",
    "resolution": null
  }
]
```

情形 B 完整读数 JSON：

```json
{
  "acceptedText": {
    "digest": "b1bcc5d4018d5141"
  },
  "change": {
    "at": 5,
    "digest": "f661850f4780a80d"
  },
  "outside": {
    "at": 5,
    "digest": "2017234dfab5a7d8",
    "document": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "驳回"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        },
        {
          "id": "S03",
          "k0": 180,
          "k1": 240,
          "vo": "收尾",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    }
  },
  "save": {
    "status": "conflicted",
    "conflicts": [
      {
        "table": "shots",
        "id": "S01",
        "field": "status",
        "base": "none",
        "outside": "驳回",
        "mine": "通过"
      }
    ]
  },
  "merge": {
    "at": 5,
    "digest": {
      "base": "b1bcc5d4018d5141",
      "outside": "2017234dfab5a7d8",
      "mine": "f661850f4780a80d"
    },
    "base": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "none"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写（重录）",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    },
    "outside": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "驳回"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        },
        {
          "id": "S03",
          "k0": 180,
          "k1": 240,
          "vo": "收尾",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    },
    "mine": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "通过"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "改中"
        }
      ],
      "nextNote": 4
    }
  },
  "mergesAtReplace": 0,
  "mergeCalls": 1,
  "baseChecks": {
    "isOpenText": false,
    "isLastAccepted": true,
    "baseS02vo": "特写（重录）",
    "baseS01status": "none",
    "baseNoteIds": [
      "N001",
      "N002",
      "N003"
    ]
  },
  "sideChecks": {
    "mineIsDraft": true,
    "outsideIsDisk": true
  },
  "conflicts": [
    {
      "key": "shots/S01/status",
      "table": "shots",
      "id": "S01",
      "field": "status",
      "base": "none",
      "outside": "驳回",
      "mine": "通过",
      "resolution": null
    }
  ],
  "valueAfterReplace": {
    "digest": "f661850f4780a80d",
    "document": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "通过"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "改中"
        }
      ],
      "nextNote": 4
    }
  },
  "mergedAt": 6,
  "edits": [
    {
      "baseVersion": 1,
      "refused": null,
      "textBytes": 708
    },
    {
      "baseVersion": 1,
      "refused": "conflict",
      "textBytes": 702
    }
  ],
  "deliveries": [
    {
      "at": 5,
      "version": 1,
      "ancestor": "absent",
      "keys": "content,readOnly,version"
    },
    {
      "at": 5,
      "version": 2,
      "ancestor": "absent",
      "keys": "content,readOnly,version"
    }
  ],
  "tabValueAfter": {
    "fps": 30,
    "nextNote": 4,
    "notes": [
      {
        "id": "N001",
        "deleted": true,
        "shot": "S01",
        "status": "待改",
        "text": "开场太慢",
        "time": 0.5
      },
      {
        "id": "N002",
        "shot": "S01",
        "status": "待改",
        "text": "字幕错位",
        "time": 1.5
      },
      {
        "id": "N003",
        "shot": "S02",
        "status": "改中",
        "text": "手抖",
        "time": 3.5
      }
    ],
    "schemaVersion": 1,
    "shots": [
      {
        "id": "S01",
        "k0": 0,
        "k1": 90,
        "status": "通过",
        "vo": "开场"
      },
      {
        "id": "S02",
        "k0": 90,
        "k1": 180,
        "status": "none",
        "vo": "特写"
      },
      {
        "id": "S03",
        "k0": 180,
        "k1": 240,
        "status": "none",
        "vo": "收尾"
      }
    ],
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "version": 3
  },
  "hostTextAfter": {
    "digest": "2017234dfab5a7d8",
    "stillTheDiskWrite": true
  },
  "ancestorReading": {
    "base": {
      "digest": "b1bcc5d4018d5141"
    },
    "conflicts": [
      {
        "key": "shots/S01/status",
        "table": "shots",
        "id": "S01",
        "field": "status",
        "base": "none",
        "outside": "驳回",
        "mine": "通过",
        "resolution": null
      }
    ],
    "document": {
      "fps": 30,
      "nextNote": 4,
      "notes": [
        {
          "id": "N001",
          "deleted": true,
          "shot": "S01",
          "status": "待改",
          "text": "开场太慢",
          "time": 0.5
        },
        {
          "id": "N002",
          "shot": "S01",
          "status": "待改",
          "text": "字幕错位",
          "time": 1.5
        },
        {
          "id": "N003",
          "shot": "S02",
          "status": "改中",
          "text": "手抖",
          "time": 3.5
        }
      ],
      "schemaVersion": 1,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "status": "通过",
          "vo": "开场"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "status": "none",
          "vo": "特写"
        },
        {
          "id": "S03",
          "k0": 180,
          "k1": 240,
          "status": "none",
          "vo": "收尾"
        }
      ],
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "version": 3
    }
  }
}
```

#### `mockEditorHost` 与真实桌面宿主的差异

`mockEditorHost` 的 `replace()` 投递的编辑器文档**不带 `ancestor`**（两条 `deliveries` 均为 `"ancestor": "absent"`），落盘那一刻 `merge` 调用 0 次（`"mergesAtReplace": 0`），因此情形 B 在 mock 里只能走「下一次 `applyEdit` 被拒」这条同一通道。而真实桌面宿主的 `EditorPanel` 在外部写入时走 `mergeOutsideChange`，发出带 `ancestor` 的文档，shipped editor frame shell 用 `merge(decode(next.ancestor), decode(next.content), value)`。把同一份 `ancestor`（= 上次接受值）喂给仓库的 `mergeDocuments`，得到与 mock 通道**完全相同的 base digest（`b1bcc5d4018d5141`）和同一条冲突（`shots/S01/status`）**，所以两条通道取值等价，差别只在通道与时序。

以下为源码与契约摘录（逐字引用）：

`mockEditorHost` 拼装下发文档的 `h()` 函数（不含 `ancestor`）：

```text
h=()=>{n+=1;let F={version:n,readOnly:t.readOnly??!1,content:Hm(o),...i==="bytes"&&t.fileType?{fileType:t.fileType}:{}};m({kind:"evt",event:pn.editorDocument,payload:F})},_=()=>({colorScheme:r,tokens:""}),$=!1,A=F=>{if(wx(F,Mm)>Mm)return $=!0,vx;let de=bx(F.params);if(!de)return
```

`mockEditorHost` 的 `replace` / `conflictNext` 公开面：

```text
let X={orca:N,get text(){return o.kind==="text"?o.text:void 0},get bytes(){return o.kind==="bytes"?new Uint8Array(o.bytes.slice(0)):void 0},get version(){return n},edits:d,replace(F){o=Vm(F),h()},conflictNext(F){s=F===void 0?{}:{outside:Vm(F)}},flush(){let F=c++;return new Promise((de,Pe)=>{let Ve=setTimeout(()=>{l.delete(F),Pe(
```

`mockEditorHost` 的 `applyEdit` 中 `conflictNext` 分支（先落地 `outside`，再以 `conflict` 拒绝）：

```text
let Pe=Ve=>(d.push({...de,refused:Ve.code}),Ve);if(s){let Ve=s.outside;return s=null,Ve&&(o=Ve,h()),Pe(Zm)}return t.readOnly?Pe(Lt("not_permitted","This document is read-only.")):de.content.kind!==i?Pe(Lt("invalid_params",`content.kind: this editor edits ${i}`)):de.baseVersion!==n?Pe(Zm):($=!1,o=Hm(de.content),d.push({...de,content:Hm(de.content)}),null)},x=F=>{a||(F.kind==="evt"&&F.event===pn.ready?(m({kind:"evt",event:pn.hello,payload:E()}),h()):F.kind==="req"&&F.method===pr.applyEdit?g(F.id,A(F)):F.kind==="req"?
```

真实宿主 `EditorPanel` 中的 `mergeOutsideChange`（发出带 `ancestor` 的文档）：

```text
|=r},onResponse(e){u.get(e.id)?.(e.error===void 0),u.delete(e.id)}},syncDocument(){T(!1)},mergeOutsideChange(t,n){if(!i||!g||e.getBinaryDocument)return Promise.resolve(null);c+=1;let a={kind:`text`,text:n},{readOnly:o}=e.getDocument();return C({version:c,readOnly:o,content:{kind:`text`,text:t},ancestor:a}),_.begin(c,r)},flush(){if(!i||(O(),e.getDocument().readOnly||!e.getFrameWindow()))return Promise.resolve(!h);let t=l++;return new Promise(e=>{let n=n=>{u.delete(t),O(),e(n&&!h)},i=setTimeout(()=>n(!1),r);u.set(t,e
```

shipped editor frame shell 的 `refused()`（被拒时 `base` = 上次接受值）：

```text
function refused(error) {
        if (disposed || !error || error.code !== 'conflict' || doc.version === baseVersion) throw error
        var previous = base
        var mine = value
        var outside = rebase(doc)
        // Without merge the outside document wins: an agent's write must never be lost silently.
        if (!merge) {
          value = outside
          dirty = false
          discards += 1
          emitReplace(outside)
          throw error
        }
        value = merge(previous, outside, mine)
        emitReplace(value)
        return send()
      }
      function snapshot(content) {
        return content && content.bytes instanceof ArrayBuffer
          ? { kind: content.kind, bytes: content.bytes.slice(0) }
          : content
      }
      // One edit in flight at a time: every send waits for the last to settle.
      function send() {
        clearTimer()
```

shipped editor frame shell 的 `if (next.ancestor && merge)` 分支（带 `ancestor` 的文档 → `base` = `ancestor`）：

```text
var documents = on(E.editorDocument, function (next) {
        if (disposed || next.version === doc.version) return
        // A disk change under the tab's unsaved edits: merge it with them and send the result.
        // Nothing moves unless the merge succeeds, so a later edit never acknowledges a failed one.
        if (next.ancestor && merge) {
          var merged
          try {
            merged = merge(decode(next.ancestor), decode(next.content), value)
          } catch (error) {
            console.error(error)
            return
          }
          rebase(next)
          value = merged
          dirty = true
          generation += 1
          emitReplace(value)
          if (!inFlight) send().catch(function () {})
          return
        }
        doc = next
        // Unaccepted work waits for its edit's conflict, where merge runs.
        if (dirty || inFlight) return
        if (sameContent(next.content, baseContent)) { baseVersion = next.version; return }
        value = rebase(next)
        emitReplace(value)
      })
      // Orca drains its held edits during a
```

`.orca/types/orca-frame` 中 `EditorDocument.ancestor` 的契约注释：

```text
export type EditorDocument = {
    /** Rises with each document Orca sends, not with your own edits. */
    readonly version: number
    readonly readOnly: boolean
    readonly content: EditorContent
    /** Bytes documents: the manifest suffix that matched, e.g. `xlsx`. */
    readonly fileType?: string
    /** Only for a session with `merge`: the file changed on disk while the tab had unsaved edits;
     *  this is the disk content those edits started from. */
    readonly ancestor?: EditorContent
  }
  /** The w
```

`.orca/types/orca-frame` 中 `EditorSessionOptions.merge` 的两条 `base` 语义契约注释：

```text
export type EditorSessionOptions<T> = {
    decode?: (content: EditorContent) => T
    encode?: (value: T) => EditorContent
    /** On a conflict `base` is the last accepted value; when the file changes on disk under the
     *  tab's unsaved edits, `base` is the disk content those edits started from and Orca skips its
     *  banner. Without it the outside document wins, or Orca shows its banner. */
    merge?: (base: T, outside: T, mine: T) => T
    /** Wait after the last change before sending it; default 250. */
    debounceMs?: number
  }
  export type EditorSession<T> = {
    /** The latest value, including changes Orca has not accepted yet. */
    readonly value: T
    readonly readOnly: boolean
    /** Schedules an edit; one is in flight at a time and later chan
```

### 3. 对照组：B-1 与 C

**情形 B-1（没有已接受编辑时的同一场景）**：没有先前的 `applied` 编辑时，`baseChecks.isOpenText` 为 `true`，`base` 就是开窗文本（digest `2c5afb7f1e34f569`），`outside` digest 为 `d81af663508386f9`，`mine` digest 为 `6518d142d7e6c549`，`save()` 返回 `conflicted`，`edits` 仅含一条 `{ "baseVersion": 1, "refused": "conflict", "textBytes": 702 }`。

```json
{
  "save": {
    "status": "conflicted",
    "conflicts": [
      {
        "table": "shots",
        "id": "S01",
        "field": "status",
        "base": "none",
        "outside": "驳回",
        "mine": "通过"
      }
    ]
  },
  "merge": {
    "at": 6,
    "digest": {
      "base": "2c5afb7f1e34f569",
      "outside": "d81af663508386f9",
      "mine": "6518d142d7e6c549"
    },
    "base": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "none"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    },
    "outside": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "驳回"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    },
    "mine": {
      "schemaVersion": 1,
      "version": 3,
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "fps": 30,
      "shots": [
        {
          "id": "S01",
          "k0": 0,
          "k1": 90,
          "vo": "开场",
          "status": "通过"
        },
        {
          "id": "S02",
          "k0": 90,
          "k1": 180,
          "vo": "特写",
          "status": "none"
        }
      ],
      "notes": [
        {
          "id": "N001",
          "shot": "S01",
          "time": 0.5,
          "text": "开场太慢",
          "status": "待改"
        },
        {
          "id": "N002",
          "shot": "S01",
          "time": 1.5,
          "text": "字幕错位",
          "status": "待改"
        },
        {
          "id": "N003",
          "shot": "S02",
          "time": 3.5,
          "text": "手抖",
          "status": "待改"
        }
      ],
      "nextNote": 4
    }
  },
  "baseChecks": {
    "isOpenText": true
  },
  "conflicts": [
    {
      "key": "shots/S01/status",
      "table": "shots",
      "id": "S01",
      "field": "status",
      "base": "none",
      "outside": "驳回",
      "mine": "通过",
      "resolution": null
    }
  ],
  "edits": [
    {
      "baseVersion": 1,
      "refused": "conflict",
      "textBytes": 702
    }
  ]
}
```

**情形 C（磁盘被改而标签页干净，对照组）**：`mergeCalls` 为 `0`，`tabTookDisk` 为 `true`，`edits` 为 `[]`，标签页直接采用磁盘值（`S01.status` 为 `"驳回"`）。

```json
{
  "mergeCalls": 0,
  "tabValue": {
    "schemaVersion": 1,
    "version": 3,
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "fps": 30,
    "shots": [
      {
        "id": "S01",
        "k0": 0,
        "k1": 90,
        "vo": "开场",
        "status": "驳回"
      },
      {
        "id": "S02",
        "k0": 90,
        "k1": 180,
        "vo": "特写",
        "status": "none"
      }
    ],
    "notes": [
      {
        "id": "N001",
        "shot": "S01",
        "time": 0.5,
        "text": "开场太慢",
        "status": "待改"
      },
      {
        "id": "N002",
        "shot": "S01",
        "time": 1.5,
        "text": "字幕错位",
        "status": "待改"
      },
      {
        "id": "N003",
        "shot": "S02",
        "time": 3.5,
        "text": "手抖",
        "status": "待改"
      }
    ],
    "nextNote": 4
  },
  "tabTookDisk": true,
  "edits": []
}
```

### 4. 两次复跑读数一致

同一份脚本连续运行两次，`probe.at` 与 `elapsedMs` 不同：

| 轮次 | `probe.at` | `elapsedMs` | `orca` / `node` |
| --- | --- | --- | --- |
| 第 1 次 | `2026-12-21T14:34:41.279Z` | `8` | `1.4.316` / `v26.13.1` |
| 第 2 次 | `2026-12-21T14:34:41.462Z` | `31` | `1.4.316` / `v26.13.1` |

剔除时间字段后，两次运行的 `readings` JSON 完全相同（各情形 `digest`、`conflicts[]`、`edits`、`save()` 均一致）。

## 结论与影响

- **判定结论**：符合 **Spec §4.8.4 全量实现**。两条通道的 `base` 取值与 Spec 的两种预期一致（冲突拒绝通道取上次接受值，真实宿主 `ancestor` 通道取未保存编辑所基于的磁盘内容），因此**不需要**退化成保守模式，**受影响验收项为空**。
- **M2 仍需守的出口门禁**：Spec §4.9.1 的 M2 出口门禁原文「两视图并存下外部写入不覆盖草稿」照旧成立，本票不取消、不放宽；外加本条实现自带的约束：`conflicts[]` 非空时不得写入磁盘，须等人工 `resolve` 后再提交。判为全量实现后，M2 仍需过 M2 自身的真机验证门禁。
- **受影响验收项**：无。若 `base` 与 Spec 不一致而退化为保守模式，将影响 §4.9.1 M2 出口门禁的「两视图并存下外部写入不覆盖草稿」与 §4.8.4「编辑器必须显示冲突条数与逐条解决入口」两项；本票判为全量实现，这两项都不需要降级。
- **风险提示（源码推断，待 M2 真机复核）**：在 shipped editor frame shell 的 `ancestor` 通道里，当 `merge(decode(next.ancestor), decode(next.content), value)` 抛错时，shell 只执行 `console.error(error)` 后 `return`，不调用 `rebase(next)`、不发 `onReplace`，会话 `baseVersion` 停在旧值，要等宿主再送一次编辑器文档。本条**未实测**，明确标注为源码推断，待 M2 真机复核。

## 边界与未做

- 没有执行 `orca plugin dev load`（并行票 M3-1 正在使用，避免冲突）。
- 没有真桌面宿主运行期读数（真实宿主行为仅通过 `EditorPanel`、shipped editor frame shell 与 `.orca/types/orca-frame` 源码/契约摘录核对）。
- 没改 `src/`，没写业务代码，没碰 `chaoai-video-factory`、`ep-gemini-live-duplex-1`、既有 `projects/` 与 `deliveries/vN`。
- 仓库内只新增 `docs/probes/d4-dual-view-merge.md`；探测脚本与原始读数只留在 `/tmp/ovs-d4-probe/`，不进仓库。
- Gemini 任务目录（`brief.md` + `result.md`）由工具写在工作树内 `.gemini-task/20261221-223708/`，跑完整体搬到 `/tmp/ovs-d4-probe/gemini-task/20261221-223708/` 并删掉空目录；`.gemini-task/` 既未 track 也未 stage（提交前 `git status` 只有本文件这一条未跟踪项）。
