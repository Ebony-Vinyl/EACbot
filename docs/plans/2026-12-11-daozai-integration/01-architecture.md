# 架构与接口计划

状态：合同草案，未实现。文件名、消息、数值与新增接口均为拟议设计；现有复用点单列。

## 1. 代码与进程边界

拟在 EACbot 仓库中以 `native/daozai/` 保存固定版本的上游源码与本地修改，保留其 `Cargo.lock`、必要的 `vendor/` 补丁及许可证。`third_party/daozai/` 保存来源、导入清单和分发所需许可副本。采用可离线查看的源码快照，不把首次构建依赖于一个漂移的远端分支。

| 层 | 所有权 | 明确职责 |
| --- | --- | --- |
| Rust 岛仔进程 | 原生外观与本地组件 | egui 绘制、动画、停靠、命中、系统媒体/指标、已授权的本地待办/日历/专注/置物 |
| Electron 主进程 | 桌面权限与生命周期 | 启停与监督子进程、设置、工作区代次、消息校验、文件交接代理、锁屏与退出 |
| 当前可信工作区页面 | 业务适配与交互 | 订阅已有状态、转成显示摘要、处理受限语义动作、复用当前工作区认证与原业务入口 |
| EACbot 服务与任务核心 | 业务权威 | 消息、任务、审批、音乐队列、文件权限、运行结果、命令去重与版本冲突 |

消息流为：业务权威 → 当前页面适配器 → Electron → Rust；用户动作反向经相同工作区边界执行，结果再次由业务权威回流。

Rust 不建立 EACbot 的第二套业务数据库，不持有 EACbot cookie、bearer token、模型 Key 或任意 HTTP 调用权。桥接使用子进程 stdin/stdout 的有界 NDJSON，不新开监听端口；诊断写 stderr。

## 2. 现有复用点与缺口

下表路径相对 EACbot 根目录，均已只读检查。实现期间需再次核对基线。

| 领域 | 已有来源 | 需要补齐 |
| --- | --- | --- |
| 普通会话 | `src/state/store.tsx`、`src/components/SidebarBotActivity.tsx`、`src/state/turn-status.ts` | 跨线程实时订阅、非当前聊天也工作的轻量适配、动作的显式结果 |
| 停止 | `src/lib/stop-turn.ts`、store 的 `interrupt` / `interruptGroup` | 岛按钮绑定可见时的执行身份；处理后回读状态，防止停止新一轮 |
| 中央收件箱 | `src/state/inbox.ts`、`src/components/inbox/use-inbox-actions.ts`、`inbox-view.ts` | 与完整卡片共享决策服务；保留请求、回答线程、审核摘要与复杂问题类型 |
| 线程导航 | `src/state/thread-navigation.ts`、`src/hooks/use-external-chat-links.ts` | 可缓存到 hydration 完成的有类型导航请求，目标删除时的结果 |
| mission | `src/next/foundation/api.ts`、`src/next/personal/actions.ts`、`packages/agent-protocol/` | 页面之外的共享订阅、异步 ingestion 后的真实事件发布、权威待审批枚举和原生审批/input dispatch；精确选中 mission 的导航，当前 UI 有空 `onSelect` 落点 |
| Herdr | `src/next/workbench/HerdrPage.tsx`、`HerdrConversation.tsx`、`packages/agent-protocol/herdr.ts` | 批量后台状态与事件；共享数据/动作端口；本轮执行标识、写入幂等、结构化审批与精确导航 |
| 任务/自动化 | `src/features/tasks/api.ts`、store 的 `routines` / `routineRuns`、`shared/routines.ts` | 跨来源关联、结果跳转与事件去重，不修改权威计划算法 |
| 音乐 | `src/lib/music/store.ts`、`shared/music.ts`、`src/lib/music/focus-bridge.ts` | 岛上的受限控制、歌词摘要、来源仲裁和音频焦点回执 |
| 文件 | `src/components/ComputerFilesPane.tsx`、`server/message-file.test.ts` 对应访问约束 | 原生拖放到消息附件的授权交接和只读产物引用 |
| 桌面 | `electron/desktop-notifications.mjs`、`desktop-prefs.mjs`、`music-main.mjs` | 专用子进程控制器、受限 preload、独立设置与原生测试 |
| 业务插件 | `server/host/plugins-mcp.ts`、`server/plugins/`、`shared/plugins/` | 以受限本地能力适配岛仔；不把其插件脚本接入 EACbot 权限上下文 |

`/api/health` 表示服务存活，不能当 CPU / RAM 数据；`showHealth` 打开个人健康域，不能当电脑管理页。额度和计量账本也必须分开命名。

## 3. 三类工作来源

拟议 `WorkTarget` 为带标签的联合类型，而不是一个可混用的字符串 ID：

```ts
type WorkTarget =
  | { kind: "bot-thread"; botId: string; threadId: string; groupId?: string }
  | { kind: "mission"; missionId: string }
  | { kind: "herdr-session"; sessionId: string };
```

每个 `WorkItem` 拟包括 `target`、显示名称、来源、原始状态、归一化展示状态、可用动作、开始时间、摘要、更新时间和执行令牌。归一化只用于展示，不能抹掉 `waiting_children`、`interrupted`、`failed` 与 `succeeded` 的区别。

### 3.1 普通 Bot 与群聊

- 汇总 `crossBotAttentionThreads`，显式合入其未覆盖的运行中自动化。
- 对已知运行线程订阅 `turnLive` 的变化，不能只等 React reducer 更新；工具进度位于独立实时存储。
- 通过 `turnNowPhrases` / `nowSteps` 显示真实活动，限制摘要长度；不把工具输入、完整命令、密钥或全文 transcript 直接复制到桌面浮层。
- 停止动作绑定 `threadId` 与显示时的 `turnId`；群聊使用对应群聊停止语义。

### 3.2 mission

- 复用 `/api/v1` 客户端与事件游标，保留任务树和权威 revision。
- 现有 HTTP mutation 会发布通知，但不能据此认定异步 adapter ingestion 与 terminal 状态已经全部发布。T08 将权威落盘后的变更接到统一通知入口，客户端按游标通知重取快照；补事件断档和 resync。
- 变更使用原 `commandId` 和用户看到的 `expectedRevision`。同意图重试复用 ID；版本冲突刷新后由用户再次选择。
- 中断、取消、继续和补充输入是不同动作；不得把 `interrupt` 渲染为任务已经取消。
- 已结束 mission 不自动新建执行；`reconcile` 仍走既有恢复规则。
- 待审批从权威 approval store 枚举；`approvalIds` 和一页 history 不能当作完整 pending 列表。现有 `approval.resolve` / `run.submit_input` HTTP helper 不足以证明会送到原生 Agent，T08/T10 必须接通 runtime/adapter 的响应通路并验证真正继续执行。

### 3.3 Herdr

- 使用会话列表和 conversation 合同，工具活动由真实消息派生。
- 当前列表无 running/approval 等聚合状态，conversation 仅随选中页面轮询；T09 建立常驻批量投影和状态事件，不对每个会话持续抓全文来凑后台支持。
- 当前调查所见的 `running: boolean` 不能唯一标识执行；T09 先补充权威运行令牌或等价前置条件，再开放岛上的停止。
- “停止本轮”使用 interrupt 语义；结束会话是独立、需要明确确认的动作，不能作为停止按钮的实现。
- conversation 里的 approvals 不推测为普通 Bot 卡片或 mission 审批；若缺少结构化回答合同，进入原审核界面，T09/T10 补合同后才能提供岛内决策。

## 4. 工作区与 preload 边界

### 4.1 工作区绑定

由 Electron 生成 `workspaceId` 和递增的 `generation`。身份来自已打开的本地环境或已保存且已授权的服务器，不采信页面自行声明的工作区标识。

切换环境、主框架导航、退出登录、撤销配对或 renderer 崩溃时：

1. 主进程立即增加 generation，取消尚未分发的动作，发出 `workspace.reset`。
2. 岛上清除前一工作区的正文、文件引用、计数和快捷目标，显示连接状态。
3. 已发出的请求记录为“结果待核实”，其回包不能更新新工作区；不能宣称取消了服务端已接受的操作。
4. 新页面重新绑定身份、声明能力并发送完整快照后，才启用工作操作。

本地待办、设备和计时仍属于这台桌面；其与旧工作区的关联保持可见但不可被误用到新工作区。

### 4.2 两个拟议桥面

- `ogb.daozaiDesktop`：启停、偏好、授权管理、本地组件操作。只给可信本地桌面页面。
- `ogb.daozaiWorkspace`：取得主进程分配的绑定、发布摘要、监听动作、回复动作结果。只给当前主窗口、主框架、身份已绑定的工作区页面。

不把完整桥加入 `REMOTE_SAFE` 或 `HOME_PAGE` 的全局名单。T22 若开放自己的 Cloud 或已配对服务器，必须按当前受信页面单独暴露最小 `daozaiWorkspace`，并在主进程逐次重新验证；原生设置、路径访问和进程权限仍保持本地专属。

每次调用同时校验：当前 mainWindow 的精确 webContents、精确主框架、受信来源、generation、协议格式和能力。仅匹配 URL origin 不足以区分 rail、viewer 或同源子框架。

### 4.3 后台可用性

- 业务协调器挂在应用根部，生命周期独立于当前页面选择；只在启用灵动岛时维持必要后台订阅。
- 最小化、关闭到托盘时不能卸载协调器；评估并限定相关 renderer 的后台节流策略，避免用高频轮询补偿。
- 同一播放器和同一业务协调器只创建一次。React StrictMode 重挂必须可清理、可重入。
- 页面丢失、未登录或宿主退出时业务动作不可用，不伪装在线；不为这个功能额外创建第二个音频 renderer。

## 5. 进程通信合同

### 5.1 信封和消息

拟议公共合同放在 `shared/daozai.ts` 与 Rust 对应 schema；共享样本同时验证 TypeScript / Rust 解码。

```json
{
  "protocol": 1,
  "type": "workspace.snapshot",
  "id": "snapshot-0001",
  "workspaceId": "workspace-opaque-id",
  "generation": 3,
  "sequence": 18,
  "payload": {}
}
```

| 消息 | 方向 | 语义 |
| --- | --- | --- |
| `hello` / `ready` | 双向 | 协议、能力、构建身份；不兼容时停止业务通信并给出修复入口 |
| `workspace.reset` | 宿主 → 岛 | 清空工作区信息与旧操作 |
| `workspace.snapshot` | 宿主 → 岛 | 有界完整快照；首版优先使用合并快照，暂不实现复杂增量重放 |
| `action.request` | 岛 → 宿主 | 用户意图、精确目标、前置令牌和操作 ID |
| `action.result` | 宿主 → 岛 | 业务受理、排队、已完成、失败或结果未知；带权威结果引用 |
| `local.request` / `local.result` | 双向 | 经授权的本地 todo / focus / calendar / device 能力；与业务动作分开 |
| `native.event` | 岛 → 宿主 | 专注完成等白名单事件，带事件 ID、发生时间和来源 |
| `ping` / `pong` | 双向 | 进程活性，不等同工作区已连接 |
| `shutdown` | 宿主 → 岛 | 正常退出，落盘本地数据并停止工作线程 |

### 5.2 预算与超时

以下是首版拟定预算，T03 固定为常量和测试，T23 按实测调优并记录差异：

| 项目 | 初始约束 |
| --- | --- |
| 帧大小 | 每帧最多 256 KiB UTF-8，先按字节判断再解析；超限、非法 JSON、未知版本拒绝 |
| 列表 | 每类最多 100 个摘要，显示总数与截断标志；详情进入原界面 |
| 字段 | 标题最多 160 个 Unicode 字符、预览最多 600；快捷输入最多 8,000；底层业务更严时取其上限 |
| 二进制 | 不在管道传文件、音频或任意图片 base64；本地受控缓存与有界引用另走能力 |
| 快照频率 | 有变化最多 4 次/秒，稳定时不发重复帧；审批变化优先；时间进度本地插值且定期校正 |
| 握手 | 5 秒；超时归为启动失败，不无限等待 |
| 心跳 | 每 5 秒，15 秒无响应标记失联；休眠时间单独处理 |
| 动作受理 | 2 秒无明确答复显示处理中，不能当作失败后自动重发 |
| 结果核实 | 15 秒未收敛显示结果未知并提供刷新；长任务受理后追踪工作项，不等待整个任务完成 |
| 背压 | 最多 1 MiB 或 128 帧待写；快照合并为最新，动作结果不可丢；持续阻塞时结束连接并报告 |
| 进程恢复 | 非主动退出最多 3 次自动重启，退避 1/3/10 秒；稳定运行 5 分钟后重置次数 |
| 正常关闭 | 等待 3 秒，然后仅终止宿主持有的子进程；不得按进程名批量结束 |

### 5.3 动作前置条件与回执

`action.request` 必须包括 `actionId`、`generation`、`target`、`operation` 和源能力允许的前置条件。停止使用执行令牌，审批使用原请求标识，mission 使用 revision，音乐使用播放 revision，文件使用短期授权引用。

动作分为导航、本地界面、业务变更三类。导航允许在 hydration 后完成；变更不能跨刷新、换代或重启自动重放。页面的“已 dispatch”或管道写成功都不代表业务成功。

T07–T11 提取或补齐返回显式结果的共享 action port。它复用现有校验、去重和路由，必要时改造原 UI 一起调用；不能在岛适配器里绕过权限直接拼装替代业务逻辑。

去重分层处理：管道短期缓存同一 `actionId` 的结果；支持持久幂等的业务使用同一命令 ID；不支持的路径不得宣称 exactly-once，结果未知时先查原业务状态，不能盲目重发。

## 6. 业务快照与显示规则

快照拟包含 `connection`、`capabilities`、`work`、`needsYou`、`routines`、`tasks`、`music`、`notifications`、`files`、`usage` 和桌面内容隐藏偏好。

- 能力值必须说明 `available`、`unavailable`、`needs-auth`、`stale` 或 `unsupported`，并给出用户可理解的原因。
- 快照只有必要摘要和不透明引用，不包含 transcript 全文、工具输出全文、附件内容或凭据。
- 订阅存在但尚未收到数据时显示加载；没有权限与确实为空不能用相同空列表掩盖。
- 本地设备数据、第三方服务额度与 EACbot 使用账本各自显示来源、单位、更新时间和失败状态。
- 完成提醒键至少包含来源、执行身份和事件类型；同一结果出现在聊天、简报和收件箱时不重复提醒。

## 7. 文件、音乐和本地工具

### 7.1 文件交接

原生拖入 → 岛上暂存路径 → 用户选择目标和操作 → Electron 校验用户这次交接的文件 → 复用附件上传 → 原系统返回附件/消息引用 → 才显示已交给 Bot。

路径不是通用文件访问许可。每次交接绑定工作区、目标、文件身份、有效期和一次性 claim；跟随重解析点或文件内容变化时要重新检查。失效时保留草稿并提示重新选择。

Bot 产物只通过原 message/thread 授权读取；摘要里的磁盘路径不能当下载授权。置物移除只删引用；需要删除原文件时走原有明确流程。

### 7.2 音乐与语音

- EACbot 音乐以 `musicStore` 和服务端 queue/revision 为准，Rust 只显示和发送控制；播放成功由音频 receipt 证明。
- 外部播放器沿用岛仔 SMTC，显示独立来源，切换焦点后按来源分发控制。
- EACbot 在 OS 媒体会话中出现时去重，避免一首歌显示为两个播放器或同时接受两次控制。
- 语音、朗读与通话继续走已有音频焦点；用户手动暂停后，语音结束不能擅自恢复。
- 歌词带 track/source 标识，换曲立即废弃旧歌词；无匹配时显示无歌词，不伪造内容。
- Windows 语音入口依据实际 capability 开放，不能把现有 macOS hold-to-talk 接口直接宣称 Windows 可用。首版文字快捷提问为必交，语音若加入需独立本机验收。

### 7.3 Bot 到岛仔的受限能力

首批拟议能力：`island.todo.list/add/complete`、`island.calendar.list`、`island.focus.status/start/pause/reset`、`island.device.summary`、`island.shelf.list-shared`。

日程读取和设备摘要为只读；写本地日程、任意文件打开、系统电源、剪贴板全文或执行脚本不进入首批工具。

EACbot 现有插件/工具宿主 → 已授权且在线的桌面连接 → Electron → Rust 本地能力服务 → 有结构的结果和操作记录。不能从服务端猜测用户数据目录，不能为了调用而关闭用户权限提示。

上游 MCP 已有 add todo / list calendar / focus timer 可参考，但现有端口与权限并非 EACbot 的授权。T16/T21 将逻辑提取成可复用本地服务；stdio 桥、原 UI 和可保留的上游 MCP 共用它，避免三份状态。

服务化前先完成本地模型修正：todo 有稳定持久 ID，calendar 引用保留 UID/source，shelf 写盘失败返回失败，focus 状态和完成事件能按已定义语义跨重启恢复。现有 UI 下标、裁剪日程数组和吞写盘错误的存储方法不作为公共工具合同。

远端 Bot 只有在当前桌面会话存在、用户授权指定工作区和能力、连接经过身份校验时才能调用；断线立即 unavailable。T21 必须验证真实工具调用路径，不能以 Rust 单测替代 Bot 调用证据。

## 8. 本地数据、隐私与更新

- EACbot 管桌面偏好，例如 `userData/daozai.json`；Rust 数据使用 `userData/daozai-data/` 并由宿主设置 `DAOZAI_DATA_DIR`。
- 岛仔 todo、focus、mail 等仍由它各自的本地存储负责；Bot 任务和报告不复制成另一份权威记录。
- 导入独立岛仔设置或旧岛设置需显式选择、备份与转换；不自动读取 `%APPDATA%/Daozai`。
- 系统账号缓存识别、通知正文、剪贴板监听、邮件、健康数据同步分别授权；撤销后停止监听并清除暂存内容。
- 本地喝水/久坐记录不会自动等于医疗记录；用户选择同步后写入现有健康服务，保留单位、来源、时间、修正和删除语义。
- 托管模式禁用上游自更新和独立自启，EACbot 统一管理；独立实例使用不同单实例身份，不能互相唤起或抢配置。
- `sdk-js` / `sdk-material` / `sdk-wasm` 等特性逐项明确，不能声称默认构建已经覆盖插件市场全部能力。

## 9. 拟议文件布局

所有以下新增文件均属于未来实施，不是当前已存在的交付代码：

```text
native/daozai/                    固定上游源码、必要补丁和 EACbot 宿主模式
third_party/daozai/               LICENSE、第三方声明、来源与构建材料
shared/daozai.ts                  消息、目标、动作、预算与校验
shared/daozai-fixtures/           双语言合同样本
electron/daozai-main.mjs          IPC 装配和进程监督入口
electron/daozai-process.mjs       子进程与管道
electron/daozai-prefs.mjs         独立偏好
electron/daozai-authority.mjs     页面绑定、换代和能力检查
src/components/DaozaiBridge.tsx   应用根部协调器
src/components/DaozaiSettings.tsx 桌面设置
src/lib/daozai/                   普通会话、mission、Herdr 等适配与动作端口
scripts/build-daozai.mjs          受控本地构建和资源暂存
scripts/verify-daozai*.mjs        新增隔离验证入口
```

实际拆分应按职责和现有体积约束调整。`electron/main.mjs`、`preload.cjs`、`App.tsx` 只做必要组合，业务逻辑放入专用模块。
