# 实现任务清单

状态：**T01–T24 全部未实施**。本文件是后续实施安排，不是当前执行记录。

2026-12-11 执行更新：本轮已落地部分任务，逐项真实状态见 [STATUS.md](STATUS.md)；本文件仍保留原始任务设计。

每个任务结束须报告：代码身份、修改文件、覆盖的 R/V 编号、运行命令、操作与结果证据、未验证项、已知限制、回退方式。只有下一任务所依赖的合同和验收通过，才能把它作为稳定前置。

路径说明：标为“现有”的文件已经存在；标为“拟新增”的文件只规定责任落点。不得为了与文档名字相同而复制已有实现；若复用现有文件能保持职责清晰，应同步更新本计划。

## M1：原生底座

### T01：固定上游、功能盘点与授权清单

- 依赖：用户审阅计划并授权实施。
- 现有落点：`NOTICE`、`electron-builder.yml`、`docs/` 的现有发行与验证说明。
- 拟新增：`third_party/daozai/README.md`、`UPSTREAM_COMMIT`、`LICENSE`、`THIRD_PARTY_NOTICES.txt`、源码导入清单。
- 步骤：核对固定提交；列出必需源码、带补丁的 vendor、资产、构建脚本及可选组件；逐项区分源码许可证、品牌素材、在线服务和插件许可。
- 对照上游功能建立保留表，记录每项使用的 Cargo feature、外部工具、系统权限、账号和回归用例。
- 确定基础、JS 插件、材质插件、WASM 和可选设备组件的构建档；可选特性未构建时不得宣称插件兼容。
- 不复制上游开发者专用的分支、绝对机器路径和交付流程作为 EACbot 的工程指令；来源说明记录其存在，导入目录继续遵循本仓库规则。
- 交付：可复现来源清单、许可矩阵和商用处理结论。
- 通过：V01；每个实际纳入组件有许可依据，未明确组件不能进入商业候选包。

### T02：导入并建立 EACbot 宿主模式

- 依赖：T01。
- 拟新增：`native/daozai/`、`scripts/build-daozai.mjs`；修改未来导入的 `Cargo.toml`、`src/main.rs`、`model.rs`、`tray.rs` 和更新入口。
- 步骤：导入固定快照，保留构建必需的 `src`、`spike`、vendor、assets、build script 和资源；建立 EACbot 专用入口或 `--eacbot-hosted` 模式。
- 宿主模式明确独立应用身份、数据根、单实例、托盘、凭据 namespace、注册表、自启、诊断与更新策略；不能只设置 `DAOZAI_DATA_DIR`。
- 独立岛仔实例继续使用自己的身份；EACbot 不激活、覆盖或退出它。托管模式不注册独立自启，不访问上游更新源或感谢墙/市场等未授权外网入口。
- 先构建基础档，再验证计划保留的 feature；记录 Rust/MSVC/SDK 版本、锁文件摘要和产物身份。
- 交付：可启动的原生二改底座、受控构建入口、身份隔离测试。
- 通过：V01、V02；独立岛仔与 fixture 并存无配置或注册表冲突；本任务不接真实 Bot。

### T03：冻结消息、目标与动作合同

- 依赖：T02；冻结后其余适配器才能并行编码。
- 拟新增：`shared/daozai.ts`、双语言合同样本、Rust `src/eacbot/protocol.rs` 与 parser 测试。
- 步骤：落实 [接口计划](01-architecture.md) 中的信封、能力、工作目标、执行令牌、快照和结果类型；明确字节预算、截断和错误码。
- 所有入站字段运行时校验；目标为判别联合，不允许把 bot/thread/mission/session 混作一个 ID。
- 固定 reset、sequence、generation、握手兼容和升级失败行为；动作 ID 只去重同一意图，不作为通用授权。
- 共享样本至少包含三类目标、版本冲突、Unicode、超限帧、非法字段、重复动作、过期代次和未知能力。
- 交付：TypeScript/Rust 公共合同、schema 样本与协议兼容说明。
- 通过：V03；双方对有效样本和拒绝样本结论一致，没有“parse 后强转为合法类型”。

### T04：原生进程监督与通信

- 依赖：T03。
- 现有组合点：`electron/main.mjs` 的 ready、before-quit、更新退出与 renderer 故障路径。
- 拟新增：`electron/daozai-main.mjs`、`daozai-process.mjs`、Rust bridge worker、进程级 fixture。
- 步骤：使用固定绝对 executable 路径和参数数组启动，`shell: false`、无控制台窗口；stdin/stdout 传协议，stderr 有界诊断。
- 实现 handshake、心跳、背压、最新快照合并、动作结果保留、崩溃退避和正常关闭；异常只影响岛，不拖垮主应用。
- EOF、父进程退出、更新退出、重复 before-quit、超时与 Windows 子线程退出均有清理路径；若允许再启动子进程，验证整个受管进程树的清理。
- 诊断不记录工作正文、文件内容和凭据；状态区分未开启、启动、在线、工作区离线、失联与恢复失败。
- 交付：可注入 fake transport 的监督器和真实原生通道测试。
- 通过：V04–V06；自动恢复次数有界、未重放变更、无残留进程。

### T05：工作区绑定、preload 与后台协调器

- 依赖：T04。
- 现有：`electron/preload.cjs`、`electron/desktop-notifications.mjs` 的精确 owner 检查、`src/types/ogb.d.ts`、`src/App.tsx`。
- 拟新增：`electron/daozai-authority.mjs`、`src/components/DaozaiBridge.tsx`、`src/lib/daozai/coordinator.ts`。
- 步骤：建立本地 `daozaiDesktop` 与受限 `daozaiWorkspace`；初期仅本地可信主页面可绑定。主进程校验 owner、main frame、origin、代次和能力。
- 页面切换不卸载协调器；隐藏到托盘和最小化继续订阅。销毁、重挂、登出和导航先 reset 再重连，未绑定阶段禁用业务动作。
- 对已加载但非当前页面的数据采用共享资源订阅，不为每个卡片创建轮询器；初始化失败显示明确原因。
- 测试 rail、viewer、子框架、任意远端页和旧页面都不能伪装主窗口写入；远端开放在 T22 单独完成。
- 交付：工作区状态机、最小 preload 类型和根部协调器。
- 通过：V07、V08；旧工作区回包不能影响新工作区，StrictMode 不造成双进程或双订阅。

### T06：设置与原生页面框架

- 依赖：T05。
- 现有：`electron/desktop-prefs.mjs` 的原子文件 helper、`SettingsModal.tsx`、`electron/menu.mjs`、`system-tray.mjs`、本地化体系。
- 拟新增：`electron/daozai-prefs.mjs`、`DaozaiSettings.tsx`、Rust EACbot 页面导航与设置 schema。
- 步骤：统一启停、形态、停靠、屏幕、缩放、主题、页面顺序、常驻项、免打扰、预览和授权入口。首次默认关闭敏感采集。
- 桌面通用偏好和工作区绑定偏好分开；屏幕移除回退到有效工作区；保存失败显示提示，不把未落盘状态假称成功。
- 开启后的最简欢迎引导说明 Bot 联动和本地功能可独立开关；退出岛与退出 Bot 应有不同操作文案。
- 交付：可配置的原生壳、桌面设置与托盘控制，M1 演示仅用明确标注的 fixture 数据。
- 通过：V02、V08、V31；配置重启保留，关闭模块后后台工作也停止。

## M2：工作闭环

### T07：普通 Bot、群聊与运行进度

- 依赖：T03、T05。
- 现有：`store.tsx`、`SidebarBotActivity.tsx`、`turn-status.ts`、`live-activity.ts`、`now-steps.ts`、`stop-turn.ts`、`thread-navigation.ts`。
- 拟新增：`src/lib/daozai/bot-adapter.ts`、共享线程动作端口与适配测试。
- 步骤：汇总工作、等待、未读、排队和自动化线程，订阅独立 live store，输出脱敏进度和耗时。
- 把原有 send/interrupt/decide 路径需要的结果接口提取为共享端口；现有 UI 也调用同一实现，保留原先的执行钉住、去重与错误处理。
- 显式区分群聊目标和执行 Bot，目标删除或无权访问时拒绝操作并刷新。
- 交付：真实普通会话适配器和可打开、可停止的工作卡。
- 通过：V09、V10；两个 Bot 和同一 Bot 的两个线程可独立展示，停止不会波及其他或更新的执行。

### T08：mission 与个人 Agent 适配

- 依赖：T03、T05；与 T07 可并行。
- 现有：`src/next/foundation/api.ts`、`personal/actions.ts`、`personal/foundation.ts`、`MissionCenter.tsx`、`packages/agent-protocol/`、`core/missions/runtime.ts`、`core/http/routes.ts` 和 `core/bootstrap/`。
- 拟新增：`src/lib/daozai/mission-adapter.ts`；必要时提取共享 mission 资源与导航目标。
- 步骤：在任务页之外订阅列表、任务树、事件与审批；保留 revision、commandId、run 身份和终态区分。
- 补齐异步 adapter ingestion 和 terminal 状态在权威写入后发布通知的通路，不能只靠现有 HTTP mutation 的 publish；事件断档后重新拉取状态，根视图外也持续观测。
- 增加权威待审批读取端口，并将 `approval.resolve` / `run.submit_input` 接到真实 AgentSession/adapter 响应；现有 REST helper 返回不构成 Agent 已继续的证据。先补核心合同，再开放岛上操作。
- 完成创建/补充输入、中断、继续、取消的能力映射；取消子树和结束任务提供原系统同等明确的确认。
- 接通精确选中 mission 的真实页面导航，修复当前仅切页面或空 onSelect 无法定位的问题。
- 交付：任务核心工作卡、父子状态、动作回执和精确导航。
- 通过：V11、V12；旧 revision 拒绝，重复 commandId 不创建两项任务，中断不等于取消。

### T09：Herdr 共享合同与执行身份

- 依赖：T03、T05；与 T07/T08 可并行。
- 现有：`packages/agent-protocol/herdr.ts`、`src/next/workbench/HerdrPage.tsx`、`HerdrConversation.tsx`、`core/bootstrap/herdr.ts` 及其路由/服务。
- 拟新增：`src/lib/daozai/herdr-adapter.ts`、共享 session 资源和带前置条件的 Herdr action port。
- 步骤：先把列表、conversation、running 与真实可获得的工具活动提取为共享来源；按 session identity 和生命周期清理订阅。
- 增加批量有界摘要和后台状态通知；在控制器/服务持久观测，不能以每个卡片抓取完整 transcript 的轮询替代。未知或陈旧状态明确标示。
- 服务端补齐明确的执行令牌或等价前置条件与写入去重，合同覆盖发送、停止本轮和独立结束会话。不能以“查到 running 后直接 interrupt”替代原子前置条件。
- 检查并补齐 pending approval 的结构化来源与回答合同；当前只读调查所见 approvals 不能视为已可用。
- Codex 原生对话与只有终端的工具明确分开：只提供实际可证明的能力；终端已连接不能当作 Agent 正在思考，无结构化审核时打开原终端。
- 接通 sessionId 的精确导航，保留 conversation/terminal 模式和原草稿。
- 交付：Herdr 原生会话适配和补齐的公共合同。
- 通过：V13、V14；旧执行停止被拒绝，结束与停止语义独立；能力未知时正确禁用，不能伪装已完成结构化接入。

### T10：中央收件箱与跨来源审批/问题

- 依赖：T07、T08、T09。
- 现有：`shared/inbox.ts`、`src/state/inbox.ts`、`components/inbox/inbox-view.ts`、`use-inbox-actions.ts`、原审核组件。
- 拟新增：`src/lib/daozai/attention-adapter.ts`、受限决策结果端口、Rust 需要我页面。
- 步骤：普通 Bot 用中央收件箱，mission/Herdr 用各自的权威请求，不扫描当前已加载 transcript 推断全部待处理事项。
- 将单选、多选、文字、结构化问题和审核卡分型；简单问题按原格式回答；skill hash 审核、账号/密钥输入、复杂操作打开原完整界面。
- 对复制到团队收件箱的问题，回答原请求所需的线程；保留请求版本/摘要、失效和已回答状态。
- 允许/拒绝都以服务端受理和状态回流为准；等待中的旧卡不能审批新请求。
- 交付：三来源待处理聚合与可靠处理路径。
- 通过：V12、V15、V16；后台问题出现，回答恢复正确执行，重复操作有明确结果，秘密不进入协议。

### T11：快捷提问、上下文动作和精确打开

- 依赖：T07–T10。
- 现有：send/task 创建语义、mission actions、Herdr actions、`thread-navigation.ts`、`CommandPageView.tsx`。
- 拟新增：`src/lib/daozai/quick-ask.ts`、`navigation.ts`、Rust composer 与目标选择器。
- 步骤：目标选择显示工作区和类型；普通 Bot 可选现有线程或专用 Quick asks，创建后按 Bot/工作区保存，不能把所有提问送给默认 EACbot。
- mission 支持明确的新建/补充输入，Herdr 使用其会话发送合同；禁止把普通消息 action 强套三个来源。
- 中文输入法组合态不误发送；草稿按目标保留；失败和排队保留真实回执；快捷键先检测冲突，可关闭或重设。
- 本任务必交文字输入。可选语音先做 Windows 能力评估，具备权限、收音、转写和音频焦点的真实闭环后才开放。
- 交付：跨来源快捷工作入口和统一导航。
- 通过：V17、V18；快速切换目标不串发，导航恢复同一工作且不覆盖原草稿。

## M3：生产力闭环

### T12：看板、自动化、运行报告与简报

- 依赖：T07、T08、T11。
- 现有：`src/features/tasks/api.ts`、`TaskCenter.tsx`、store routine actions、`shared/routines.ts`、`server/host/brief.ts`。
- 拟新增：`src/lib/daozai/tasks-adapter.ts`、`routines-adapter.ts`、任务/自动化原生页。
- 步骤：分别聚合看板、mission 和 routine，不通过标题相同猜测相同任务；关联以已有 ID 或新建的显式关联记录为准。
- 显示下一次运行、暂停/检查异常、运行中、等待、失败和日志；手动启动/取消走原调度器，重复操作服从原并发规则。
- 简报打开真实 chat widget 或报告，不从聊天正文正则解析出另一个简报模型。
- 交付：任务与自动化操作页、结果与简报跳转。
- 通过：V19、V20；断线不误称运行成功，计划执行和手动执行不会被重复调度。

### T13：EACbot 与系统音乐来源

- 依赖：T03、T05；音乐页面操作可在 T11 后接入统一导航。
- 现有：`src/lib/music/store.ts`、`engine.ts`、`shared/music.ts`、`electron/music-main.mjs`；未来导入的岛仔 SMTC 模块。
- 拟新增：`src/lib/daozai/music-adapter.ts`、Rust 播放来源仲裁与 EACbot 控制页。
- 步骤：EACbot 快照保留 revision、current、播放状态、进度、音量和 confirmed；控制走原 musicStore 与服务端。
- 系统音乐走 SMTC；来源有独立标识和焦点，用户明确选择。识别 EACbot 自身系统媒体会话并去重。
- 暂停/上一首/下一首/进度/音量仅显示来源确实支持的动作；收藏复用 EACbot 对应能力，不向外部播放器伪造支持。
- 交付：一个 EACbot 音频主人、多个明确媒体来源的岛上控制。
- 通过：V21、V22；旧 revision 拒绝，buffering 不显示为已播放，两处控制同一队列。

### T14：歌词、朗读与通话音频焦点

- 依赖：T13。
- 现有：音乐歌词接口、`src/lib/music/focus-bridge.ts`、朗读与通话服务、岛仔歌词/动画模块。
- 拟新增：歌词摘要适配、媒体状态与伙伴动作映射、焦点集成测试。
- 步骤：歌词按 track/source/revision 匹配；更新只传所需行和时间信息，切歌取消旧请求；用户能关闭岛上歌词。
- 系统播放器继续使用其合法来源与回归逻辑；歌词不可用显示原因或无歌词，不把某服务的结果缓存到另一首。
- 朗读、麦克风和通话使用既有音频焦点；手动暂停优先于自动恢复，断线释放或过期租约。
- 交付：歌词和语音状态跟随真实播放与焦点。
- 通过：V22、V23；换曲/拖动/暂停同步，语音结束后尊重人的暂停选择。

### T15：置物架、附件交接与工作接力

- 依赖：T05、T11。
- 现有：附件上传、`ComputerFilesPane.tsx`、message-file 访问合同、原生拖放；必要时复用已有文件发送服务。
- 拟新增：`src/lib/daozai/files-adapter.ts`、`electron/daozai-files.mjs`、短期文件交接记录和 Rust 交接 UI。
- 步骤：保留上游文件收集/定位/拖出；交给 Bot 前显示目标与文件名单，使用有界一次性授权；通过已有附件上传与消息发送完成交接。
- 修改 shelf 持久化为可返回错误的事务式接口，失败不发成功回执；引用使用稳定身份，不能将 UI 下标或已变更路径当作原授权。
- 处理路径变化、文件删除、重解析点、大小/类型上限和目标撤销；失败保留草稿，不自动重新上传或换目标。
- Bot 产物采用 thread/message/attachment 引用；另一个 Bot 接力时建立明确新请求并保留原来源。
- 云端文件与本地路径分型，下载使用原 grant；置物架移除与删除原文件分开。
- 交付：拖入 → 选择 Bot → 真实处理 → 产物返回 → 再交接的完整链路。
- 通过：V24、V25；未共享路径不可下载、换工作区 grant 失效、重复点击不发送两份相同意图。

### T16：专注、健康与本地能力内核

- 依赖：T03、T05、T12；本地服务提取可先于任务绑定。
- 现有：岛仔 focus/todo/water/MCP、EACbot 健康服务与自动化。
- 拟新增：Rust `src/eacbot/local_service.rs`、专注事件和明确关联记录、可选健康同步适配。
- 步骤：从 UI/MCP 中提取共享本地服务，focus 与 todo 操作共用原存储；实现受限幂等请求与结构化回执。
- 为已有 todo 数据向后兼容地增加持久 ID，不能把请求去重 ID 或列表下标当作 item ID。日历输出补齐 UID/source 与截断标记；focus 增加明确的状态持久化与事件落盘。
- 计时可关联 target；完成事件只发生一次。默认提供“总结本轮”按钮，用户预先设置的自动化才可自动运行。
- 喝水/久坐保持本地功能，医疗记录同步单独授权；记录包含来源、单位、时间和修正，防止重启重复上报。
- 睡眠期间计时采用明确语义并在恢复时校正，不补发一串过期提醒。
- 交付：任务绑定专注、健康联动、本地能力共享实现。
- 通过：V26；重启恢复、重复事件与任务切换行为明确；后续 T21 才能把本地单测算作 Bot 工具联动。

## M4：日常与扩展

### T17：日程与邮件到 Bot 的交接

- 依赖：T11、T12、T16。
- 现有：岛仔 calendar/mail/credential 模块、EACbot routine 和外部消息审批机制。
- 拟新增：受限内容分享适配、日程/任务关联、邮件派生工作动作。
- 步骤：保留本机与远程只读日历来源；日程交给 Bot 时由用户选择内容范围，关联 task/routine 必须有明确 ID 和提醒责任方。
- 邮件支持用户主动选择“总结、提取待办、准备回复”；草稿回到原邮件目标或 EACbot 审核界面。发送、删除与同步远端状态遵循原授权。
- 验证码默认不进模型、不写共享快照与诊断；用户需要复制时只在本地短时显示。
- 账号凭据在各服务安全存储中，协议只传必要引用；避免同一个邮箱被两个服务重复标记已读或重复提醒。
- 交付：日程/邮件 → 工作 → 结果/草稿的受控交接。
- 通过：V27、V28；模拟账号通过后仍单列真实服务商验证状态。

### T18：统一通知、提醒和工作简报入口

- 依赖：T07、T10、T12、T17。
- 现有：`src/lib/notification-preferences.ts`、`NotificationsPanel.tsx`、`electron/desktop-notifications.mjs`、岛仔系统通知模块。
- 拟新增：`src/lib/daozai/notifications-adapter.ts`、事件去重与提醒优先级模块。
- 步骤：区分工作通知、系统通知、收件箱事件和日程提醒；同一来源事件有稳定去重键与原目标。
- 点击确认、已读和完成按原语义持久化；工作摘要去重但不擅自把审批标记已解决。
- 免打扰、全屏、锁屏与敏感预览有一致策略；优先级切换不能吞掉需要用户决定的事项。
- 交付：统一提醒与精确跳转，既有桌面通知保持兼容。
- 通过：V28、V33；重连不重复弹旧通知，已读状态重启后保留。

### T19：电脑、系统性能、额度与账本

- 依赖：T05、T08。
- 现有：岛仔 performance/battery/bluetooth/quota、EACbot desktop capabilities、`src/hooks/use-usage-snapshot.ts` 与计量接口。
- 拟新增：设备和 usage 适配、脱敏读摘要合同、状态页。
- 步骤：本机 CPU/RAM/温度来自实际支持的系统采集；不具备传感器时显示不可用，不返回 0 冒充。
- 本机/云电脑标明机器和 readiness/connection 状态；个人医疗健康使用独立页面与权限。
- 服务商额度、点数/API 余额与 EACbot 累计用量分别展示，带来源、单位、更新时间和过期状态；不默认扫描账号缓存。
- 设备能力向 Bot 开放仅通过 T21 受限读摘要；系统电源操作、任意设备控制不顺带开放。
- 交付：可解释的设备与用量页，刷新开关控制实际采集服务。
- 通过：V29；无设备、离线、额度失败与真实为零均可区分。

### T20：视觉、伙伴、交互与可访问性

- 依赖：T06；按 T07–T19 每页落地迭代，最终在全功能就绪后验收。
- 现有：岛仔动画、皮肤、shape、side_dock、pet；EACbot 品牌和中文化。
- 拟新增：EACbot 页面组件、图标与状态映射、交互规范和视觉样例。
- 步骤：保留上游弹簧与原生窗口能力，定义收起/展开/切页/提醒/输入/拖放的完整状态，不用静态卡片冒充原生二改。
- 工作状态与伙伴行为分离，避免低优先级动画遮住审批；主题、长名称、空状态、错误与小屏都设计。
- 完成 Tab 顺序、键盘发送与取消、中文 IME、可读对比、减少动态效果、系统文字缩放和原生读屏可达性验证。
- egui/自定义绘制的语义可访问性需要实测；关键动作不可达时补 UI 或提供明确可达入口，并记录原生限制。
- 交付：真实窗口的完整交互与视觉验收材料。
- 通过：V02、V31–V33；没有被透明窗口拦住的桌面区域或不可恢复的屏外位置。

### T21：Bot 本地工具与双插件边界

- 依赖：T03、T05、T16、T17、T19。
- 现有：`server/host/plugins-mcp.ts`、`server/plugins/`、`shared/plugins/`、岛仔 SDK 与本地服务。
- 拟新增：EACbot island 能力适配、桌面在线路由、授权/撤销、工具回执、岛仔页面插件只读插槽。
- 步骤：实现接口计划列出的首批 todo/calendar/focus/device/shelf 能力，服务端不直接读 Rust 数据文件；离线明确 unavailable。
- 工具授权绑定用户、桌面、工作区、Bot 与能力；远端调用必须走已认证在线连接，不新建无身份本地 HTTP 入口。
- Bot 用户消息、工具调用和 native event 有不同身份；岛仔插件脚本不能伪造用户批准或原生桌面操作。
- EACbot 插件可申请受限展示插槽；岛仔第三方插件另行安装、审核与授权，不继承 EACbot 工具/模型/文件权限。
- 每个工具回执和专注事件去重持久化到正确域；撤销后立即停止路由。
- 交付：真实 Bot 使用岛上能力的闭环、两个插件系统的边界与例子。
- 通过：V30、V39；至少完成“Bot 建待办 → 岛上出现 → 人完成 → 原关联可读”与“Bot 开专注 → 状态回读”两条真实 fixture 路径。

### T22：自己的 Cloud 与已配对服务器

- 依赖：T05、T07、T08、T09；必须在本地边界通过后开展。
- 现有：主窗口环境/Cloud 切换、远端 preload 子集、会话权限与 taskCore 绑定。
- 拟新增：受限工作区桥的受信页面类别、最小能力暴露和远端负面 fixture。
- 步骤：当前主窗口显示已保存、已认证且用户允许接入的工作区时，只暴露摘要/业务意图桥；不能借此开放本地设置和文件权限。
- 每次 IPC 再校验 owner、框架、来源、身份、generation 与当前角色；桥不能被任意 URL、rail 或同源 iframe 获取。
- 远端页的摘要视为该工作区的内容，不将它携带的任意路径或 URL 解释为宿主动作。
- 工作区切换先清空；Cloud 醒来、登出、配对撤销和权限变化的能力立即收敛。Bot 反向本地工具仍须 T21 独立授权。
- 交付：本地、自己的 Cloud、已配对服务器的能力矩阵和实际切换体验。
- 通过：V07、V08、V38；任意未配对来源不可用，远端页面不能写本地偏好或读取任意文件。

## M5–M6：验证与发行

### T23：整合、原生验收与性能恢复

- 依赖：T01–T22 相关交付完成；可提前建设 fixture，但不能提前宣称通过。
- 现有：`scripts/control-omb.ts`、`scripts/testing/preview-fixture.ts`、现有 Electron smoke、各领域 fixture。
- 拟新增：`scripts/verify-daozai.mjs`、`verify-daozai-native.mjs`、`docs/verification/daozai.md` 与证据目录。
- 步骤：落实 V01–V40 分层测试，重点验证真实 Rust 二进制与真实隔离业务服务组合；新 recipe 在可执行后才加入验证索引。
- 用 fake provider、假账号和临时 home；不对用户正在运行的 App、独立岛仔或数据做 mutation。
- 执行并发/重启/睡眠/换代/退化/长时间运行；采集 Electron+Rust 的增量 CPU/RSS、时延与清理，不只测 Rust 内存。
- Windows 原生多屏/DPI/任务栏/输入/拖放/锁屏手测按设备矩阵记录；没有设备或账号时如实标记待验收。
- 交付：完整验收报告、未通过清单、性能对比和可复查操作证据。
- 通过：V34、V37 及其他必交场景；没有未解决的串工作区、误操作、数据泄露、数据损坏、启动/退出阻断。

### T24：构建、商业候选包、升级回退与旧入口退役

- 依赖：T23、T01 的发行许可结论。
- 现有：`package.json`、`electron-builder.yml`、`scripts/after-pack.mjs`、`.github/workflows/package-win.yml`、相关 release 工作流。
- 拟新增：锁定工具链、构建暂存与制品 manifest、packaged smoke、版本升级/回退 fixture、使用说明和交付报告。
- 步骤：从同一源码身份构建原生程序和 Electron，Rust 二进制放 resources 外部；基础/完整特性档和可选组件明确命名，不静默下载漂移产物。
- Windows CI 加 Rust/MSVC/必要可选工具与缓存验证；本机/CI/发布入口一致，macOS/Linux 不因 Windows 原生依赖而失败。
- 附安装包、便携包、SHA256、二进制/协议/feature 身份、许可、来源、诊断与已知限制；证书与公开发行另行授权。
- 验证旧 0.2.0 工作区和岛设置的备份、升级与回退；schema 不可回读时使用明确恢复副本，不覆盖新数据。
- 若旧岛工作树的实现以后被合入，先核查可达入口再退役；当前 main 没有旧入口，不为了“删除旧岛”误删独立工作树、歌词或语音浮层。
- 交付：可审阅的完整候选交付物和版本说明，不自动发布到 GitHub 或更新源。
- 通过：V35、V36、V40；安装后运行真实打包原生程序，版本/摘要正确，退出干净，升级不触碰独立岛仔数据。

## 任务完成记录模板

实施后在每批报告中记录，不提前将本文件中的未来能力改成已支持：

```text
任务：Txx
状态：未实施 / 进行中 / 待验收 / 通过 / 失败 / 阻断
源码身份：EACbot commit + 本地修改标识；上游 commit；native feature 档
交付文件：
需求：Rxx
验收：Vxx（逐个写结果）
命令与环境：
操作证据：
原系统结果证据：
未验证或外部条件：
已知问题与处理：
回退方法：
```
