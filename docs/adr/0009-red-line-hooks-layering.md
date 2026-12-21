# 安全红线分两层：通用硬红线失败关闭，Preset 规则默认放行

红线分两层。**通用硬红线**编译进插件、不可关、以 `onError: "deny"` 声明（失败关闭），因为它们护的是不可逆损失：拒绝对 `deliveries/vN/` 的任何写入或删除（交付不可变）；拒绝跨 workspace 写入（尤其保护正在出片的其它 worktree）；拒绝 `rm -rf /`、`rm -rf ~` 一类命令；拒绝向已推送分支 `git push --force` 或 `reset --hard`。**Preset 规则**由预设以数据形式给出、用户可关、默认 `onError: "pass"`。

第二批「软红线」只警告不拦，因为它们是工程习惯而非不可逆损失：按名字杀进程（生产上 `pkill` 会把正在使用的 `run.sh` 子进程一起收掉，`finally` 立刻释放刚拿到的 L4）、在 Colab 未确认 `Active assignments: 0` 与 `0.00/hr` 前宣告「已释放」。

## Considered Options

- **全部规则都失败关闭**：一条自己写错的 Preset 正则就能让用户的终端完全无法输入，代价远大于收益。
- **全部规则都可关**：等于把「交付不可变」这条纪律交给用户自觉，而生产记录里已经发生过并发 run 撞同一 `deliveries/vN` 的事故。

## Consequences

三条实现约束由 Orca 1.4.316 实测决定，写在此处以免被「优化」掉：hook 有 2 秒预算，超时或抛错一律视为放行，所以必须先出判定再 `void` 发通知（`await` 一次 `notifications.show` 就可能让本该拦下的动作通过）；`editor.save.before` **不拦自动保存**，所以不能把红线只挂在这一处；`agent.tool.before` 的 `{deny}` 依赖具体 agent（文档点名 Claude Code 会等），因此这道防线必须与终端层红线并存，不能单选一个。

破坏性 MCP 工具默认 `dryRun: true`，必须显式传 `dryRun: false` 才产生副作用；端口冲突必须显式报错附占用者，不静默换端口。
