# Orca 视频工作流

一个把「一期视频」从脚本做到交付的工作流领域。插件负责编排、队列与验收，具体生产手段由可替换的能力实现提供；「超AI」V3 只是其中一套具名预设，不是内核。

## Language

### 工作单位

**Episode**:
一期视频的全部物料、脚本、审片记录与交付的集合，由一个 **Episode Descriptor** 描述，slug 全局唯一。
_Avoid_: 项目、project、片子、期数

**Episode Descriptor**:
描述一个 **Episode** 的机器可读契约，也是本领域与外部引擎之间唯一的公开接缝；它只指出各产物在哪里、处于什么 **Stage State**，不描述怎么做。
_Avoid_: 配置、manifest、项目配置

**Preset**:
一套具名的可替换表达：视觉令牌、模板、**Gate** 阈值与 **Provider** 绑定。「超AI」V3 是首个 **Preset**。
_Avoid_: 主题包、theme pack、皮肤、模版

**Theme**:
某个 **Preset** 的视觉令牌集合：画布色、字体栈、圆角、字幕样式。
_Avoid_: 样式表、skin

### 工作流

**Stage**:
生产流程中一个有名字、可单独重跑的步骤，例如脚本、配音、口型、渲染、混音、质检、审片、交付、清理。
_Avoid_: 步骤、task、phase

**Stage State**:
一个 **Stage** 的当前状态，取值 `pending`、`running`、`succeeded`、`failed`、`blocked`、`stale`、`skipped`。
_Avoid_: 状态码、status

**Stage Run**:
一个 **Stage** 的一次具体执行记录，带输入指纹、结果与产物清单。
_Avoid_: 运行记录、log、构建

**Stale**:
一个曾经 `succeeded` 的 **Stage**，因其上游输入指纹已变化而不再可信的状态。
_Avoid_: 过期、dirty、失效

**Blocked**:
一个 **Stage** 停下来等**人**的状态，与 `failed` 有别：并不存在需要修的错。
_Avoid_: 卡住、等待中

**Gate**:
一条机器可判定的通过条件，属于某个 **Stage** 或属于 **Acceptance**。
_Avoid_: check、断言、校验规则

**Acceptance**:
一期视频的双轨验收结论：机器判定的 **Gate** 结果，加人工复核项。
_Avoid_: 验收报告、QA report

### 物料

**Shot**:
一个镜头，由唯一 id（如 `S01`）与时间区间界定。
_Avoid_: 分镜、scene、clip

**Note**:
审片台上针对某个 **Shot** 的一条意见，id 形如 `N001`。
_Avoid_: 评论、comment、批注

**Delivery**:
一次不可变的交付快照，按版本分区，一经产出不再修改。
_Avoid_: 输出目录、out、发布包、成品

**Asset Manifest**:
一期视频所需素材的声明式清单：路径、规格要求、归属方、是否就位。
_Avoid_: 素材表、资源清单

### 执行

**Port**:
一类能力的抽象约定，按能力命名，可被替换实现。
_Avoid_: 接口、adapter、插件

**Provider**:
某个 **Port** 的一个具体实现，例如把口型交给某家 GPU 服务。
_Avoid_: 后端、backend、引擎

**Runner**:
执行外部长任务的 **Port**，负责启动、观察、取消与恢复。
_Avoid_: 执行器、scheduler、守护进程

**Job**:
队列中一个可恢复的执行单元，由某个 **Provider** 为一个 **Stage** 产出。
_Avoid_: 任务、task、批次

**Media Bridge**:
插件界面取得画面字节的唯一通道；只传字节，不传路径。
_Avoid_: 本地文件服务、静态服务

**Dry Run**:
只计算与报告、不产生任何副作用的一次执行。
_Avoid_: 演练、预览模式、试运行

### 审片台

**Review Desk**:
逐帧播放、圈注、认领与回复的本地审片界面。
_Avoid_: 播放器、审片页面

**Claim**:
某个执行者接手一条 **Note** 的动作，使其从待办变为在手。
_Avoid_: 领取、assign

**Rerender**:
只重渲受若干 **Note** 影响的 **Shot**，而不是整片。
_Avoid_: 重出、重新渲染、rebuild
