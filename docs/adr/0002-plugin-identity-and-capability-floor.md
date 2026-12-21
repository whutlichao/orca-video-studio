# 插件身份用 `video-studio`，发布者由 Orca 派生且绝不写死

插件清单的 `id` 取 `video-studio`，显示名取 “Orca Video Studio”，许可证取 MIT；仓库目录名保持 `orca-video-studio` 不变。`publisher` 字段不写，因为 Orca 已废弃它并按安装来源派生安装身份：目录安装得 `local.video-studio`，发布到 GitHub 后同一个 `id` 变成 `<owner>.video-studio`。

## Considered Options

- **id 用 `orca-video-studio`**：与仓库名一致，读起来更顺。但 `id` 以 `orca-` 开头属官方保留，community catalog 会直接拒收。
- **手写 `publisher: "local"`**：看着能锁定本地身份，实际该字段被忽略，只会制造「以为写了但其实没生效」的错觉。

## Consequences

任何持久化键、缓存目录、设置键、CLI 别名、文档路径都不得包含 `local` 或某个具体 owner，否则本地安装与发布安装会各自读一套状态。这条约束在代码评审里应当作硬性检查项。

能力申请取最小集：`workspace:read`、`storage:own`、`settings:own`、`notifications:show`、`terminal:send`。不申请 `secrets:own`，因此首版不在插件内保管任何 provider 密钥，只读环境变量或外部配置文件；不申请 `agent:launch`，因此首版不起 agent，只往终端写字。`engines.orca` 取 `>=1.4.300`，因为队列进度要落在状态栏左侧（`statusBarItems.alignment` 自 1.4.300 起可用）。
