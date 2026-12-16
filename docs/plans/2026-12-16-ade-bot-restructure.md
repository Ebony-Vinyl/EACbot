# EACbot 重整计划：ADE + Bot 双模式

2026-12-16 · **已启动阶段 0**。范围决定见[第 11 节](#11-决定与待确认项)，待确认项保持现状。

代码基线：`origin/main@7410e14`（PR #43）。参考对象：`pingdotgg/t3code` 与 `stablyai/orca` 当日 `main`，两者都是 MIT。

体量与参考位置来自上述基线的代码阅读。启动、首屏和安装包的实测口径随阶段 0 单独记录。QQ 登记开关已通过隔离测试并合入 [#44](https://github.com/Ebony-Vinyl/EACbot/pull/44)。后续改动的参考文件和落点见[第 12 节](#12-参考位置按-pr-编号)。

## 1. 方向

EACbot 重整为一个本地优先的 Agent 工作台，同一套会话底座上提供两种模式：

- **开发模式（ADE）**：项目 → 工作区（worktree）→ 会话。多个 Agent 并行改代码，各自隔离，看差异、写批注、提 PR。
- **Bot 模式**支持有身份、记忆、技能和自动化的长期助手。应用内会话可以派 worker 到独立工作区，外部渠道另行排期。

分工上，**底层工程结构学 T3 Code，产品形态和 Bot 模式学 Orca**。

四个决定：

1. **不 fork Orca 或 T3 Code，在 EACbot 内演进。** Orca 仓库约 4.7 万个文件，T3 Code 的服务端建立在 Effect 框架上。fork 等于放弃现有资产，并长期承担上游合并。两者都是 MIT，单个模块可以移植并保留署名，仓库里 `third_party/t3-code` 已有先例。
2. **`core/` 逐步接管后端，`server/` 仅维护、修复和迁移。** `core/` 已有命令编号、修订号、SQLite 持久化和按能力声明的适配器。
3. **先做出一条完整的 ADE 竖切，再迁 Bot。** 现在缺的是 ADE，Bot 能力已经很厚。
4. **每个阶段结束时应用都可用、可发版。** 不做一次性重写。

## 2. 现状

### 2.1 体量

单位是行，不含测试 / 仅测试。

| 目录 | 代码 | 测试 | 说明 |
| --- | ---: | ---: | --- |
| `server/` | 262,014 | 340,089 | 旧后端。`index.ts` 单文件 15,740 行、441 条 import |
| `src/` | 161,168 | 127,161 | 前端。`src/state/store.tsx` 仍是全局 reducer |
| `native/daozai/src` | 119,134 | — | 12 月 12 日并入的 Windows 灵动岛 |
| `electron/` | 31,576 | 43,816 | `main.mjs` 超过 3,000 行 |
| `core/` | 23,843 | 16,483 | 新后端 |
| `apps/android` | 11,458 | — | 已接入 `/api/v1` |

`server/` 非测试代码约 26 万行，单个入口就有约 1.6 万行。迁移按能力分批验收，再逐块移除旧实现。行数上限以阶段 0 检查脚本的文件集合和计数规则为准。

### 2.2 重复的系统

| 概念 | 并存的实现 |
| --- | --- |
| 后端进程 | `server/`（工具进程）与 `core/`（另起子进程、随机端口、另一套配对令牌） |
| 工作记录 | `server/runtime` 的 Assignment、`core/missions` 的 Mission、`core/herdr` 的 JSON 会话、`server/tasks` |
| Agent 驱动 | `server/drivers`（26 个注册驱动，约 3.1 万行）与 `core/agents`（约 5,000 行） |
| 持久化 | `messages.db`、`runtime.db`、`missions.db`，以及 `bots.json`、`groups.json`、`routines.json` 等大量 JSON |
| 远程执行与访问 | SSH 主机、VPS、Boat、lent、fleet、connector、companion、relay、Cloudflare 控制面 |
| 导航 | `activeView` 有 17 个平级视图，Herdr、Hermes、任务、终端各占一页，彼此不共享上下文 |

### 2.3 距离 ADE 的缺口

- **缺少面向用户的 git worktree 管理。** ADE 需要为任务创建、绑定和安全回收独立工作区。
- **没有项目和工作区实体。** 工作目录只是 Bot 或会话上的一个路径。
- **Mission 不能指定目录。** `AdapterStartRequest` 没有工作目录字段，`cwd` 只能在桥接层统一设一个。
- **同类 Agent 只能用一个实例。** 任务命令只能写 `hermes` 这类种类名，第一个启用的实例承接全部任务。
- **对话视图只支持 Codex。** Herdr 的其他 Agent 只能在原生终端里操作，结构化审批不可用。
- **没有差异审查、提交、PR 流程。**
- **事件流只发“有变化”通知**，客户端收到后重新拉取，不适合逐字流式对话。

### 2.4 已经有、而且好用的部分

- `core/missions`：命令幂等、修订号、崩溃后对账。缺发件箱（outbox）。
- `core/agents`：Claude、Codex、OpenCode、Hermes、Pi 与通用 ACP 适配器，按能力声明。
- `core/terminal`：经 herdr-core 的真实终端，支持接管和断线重连。
- `core/orchestration`：12 个带作用域的 MCP 编排工具。
- `server/checkpoints.ts`：影子 git 仓库做逐回合快照，从不碰用户自己的 `.git`。
- `server/runtime` 的规则：同一请求只答一次、子任务提问唤醒上级、无进展自动停。
- Bot 目录已有 `SOUL.md`、`MEMORY.md`、`memory/`、技能，**与 Orca Bot 的格式几乎一致**。

## 3. 从参考项目拿什么

| 主题 | 采用 | 来源 | 不采用 |
| --- | --- | --- | --- |
| 执行边界 | 执行只发生在拥有工作区的那台机器上；客户端只是遥控器 | T3 | |
| 命令处理 | 命令 → 判定 → 同一事务写事件、投影、回执、发件箱 → 提交后再执行副作用 | T3 | Effect 全家桶，继续用普通 TypeScript |
| 客户端连接 | 网页、桌面共用一个连接运行时，重连只有一个负责人 | T3 `client-runtime` | |
| Agent 接入 | 按实例路由而非按种类；其余 Agent 一律走标准 ACP，不加特例 | T3 | 为每家模型各写一个驱动 |
| 回合与快照 | 回合结束和快照完成是两个独立里程碑 | T3 | 隐藏 git ref，沿用现有影子仓库 |
| 工作区 | 每个任务一个 worktree，后台创建，支持 `.worktreeinclude` | Orca | 多仓库项目（后置） |
| 布局 | 标签 + 分屏，可并排放对话、终端、差异、浏览器 | Orca | Monaco 完整编辑器（后置） |
| 状态 | 工作中、等你、完成、受阻、空闲，全局统一图标 | Orca | |
| Bot | Bot 主页、事项（等你 / 进行中 / 计划 / 完成）、worker 挂在 Bot 下面 | Orca | 依赖官方云的 Slack / Linear 接入 |
| Bot 安全 | 谁能找它、它能碰什么，分开设置 | Orca | |
| 编排 | 主 Agent 派发、worker 独立工作区、完成后唤醒一次 | Orca | 新造编排层，复用 `core/orchestration` |

T3 Code 的 `TRADEMARK.md` 明确其商标和整体外观不在 MIT 授权内。所以**借结构和交互，不照搬视觉**。EACbot 保留自己的皮肤、背景和语义颜色。

## 4. 目标架构

```
 网页 / 桌面 / 安卓 / 灵动岛
            │   packages/client-runtime（连接、重连、缓存）
            ▼   packages/contracts（唯一的线上合同）
 ┌──────────────────────── core ────────────────────────┐
 │ http          鉴权、命令、订阅流、终端流               │
 │ orchestration 命令判定 → 事件 + 投影 + 回执 + 发件箱   │
 │ projects      项目、工作区、worktree、差异、提交、PR   │
 │ threads       会话、回合、消息、审批、快照             │
 │ bots          身份、记忆、技能、事项、自动化、群聊      │
 │ attention     “需要我”的唯一来源                      │
 │ environments  本机与 SSH 主机                         │
 └───────┬───────────────┬───────────────┬──────────────┘
   providers        connectors        plugins
   Claude / Codex   既有 QQ（保留）    音乐 / 健康 / 家居
   OpenCode / ACP   新接入后移         Live2D / 内容平台
```

### 4.1 领域模型

```
Environment（一台机器）
└─ Project（一个仓库或文件夹）
   └─ Workspace（主检出 | worktree | 普通文件夹）
      └─ Thread（会话，可换 Agent，进程退出后仍在）
         └─ Run（一次回合）→ 消息、工具调用、审批、快照

Bot（身份 + 主目录 + 默认 Agent 实例 + 权限）
├─ 主会话            → Thread
├─ 事项 Item         → 可关联 Thread 或 Mission
├─ 自动化            → 定时 | 网页钩子 | 平台事件
└─ worker            → Mission + 独立 Workspace + Thread

Mission（被派发的工作，可嵌套）→ 指向执行它的 Thread
```

- **会话是唯一的对话载体。** 开发会话、Bot 主会话、群聊成员回合、worker 全部是 Thread，共用同一套消息、审批和快照。
- **Mission 是唯一的派发记录。** 保留这个线上名称，安卓和灵动岛已经依赖它。新增 `threadId`、`workspaceId`、`agentInstanceId`。`server/runtime` 的规则搬进来，Assignment 随后退役。
- **“需要我”是投影，不是新表。** 它汇总待审批、待回答、失败和待审查，三端与灵动岛读同一份。

### 4.2 Agent 接入

| 层级 | Agent | 做法 |
| --- | --- | --- |
| 一等 | Claude Code、Codex | 原生协议，完整对话、审批、续接 |
| 二等 | OpenCode、Pi、Hermes | 现有 `core/agents` 适配器 |
| 通用 | Cursor、Gemini、Grok、Qwen、Kimi、Cline、Copilot 等 | 同一个 ACP 适配器，缺什么能力就如实显示 |
| 终端 | 其余命令行工具 | 只提供原生终端 |

**自定义渠道（D5）**。保留一个自定义接口，删除 Mistral、Groq、Cerebras、MiniMax、OpenRouter 免费、Greenference 等厂商专用直连 API 驱动及各自的工具循环。Claude Code、Codex 等用户自行安装的 Agent 仍按上表接入。

**待确认**的是接口细节。当前提案由用户填写地址、Key 和模型，使用 OpenAI 兼容格式。确认后再定协议范围和迁移映射，不能假定旧用户已经安装 OpenCode 或 Pi。迁移预检列出无法自动转换的模型和配置，保留旧设置供回退，不输出 Key。

## 5. 产品形态

```
┌────────────────┬──────────────────────────────────┬───────────┐
│ [开发] [Bot]    │ 对话 │ 终端 │ 差异 │ 浏览器 │ 文件  │ 详情       │
│                │                                  │           │
│ 需要我  3       │   可分屏，布局按工作区记忆           │ 变更文件    │
│                │                                  │ 提交 / PR  │
│ 开发：          │                                  │ 检查结果    │
│ ▾ EACbot       │                                  │           │
│   ● 登录重构     │                                  │ Bot：      │
│   ? 修复支付     │                                  │ 事项       │
│ ▸ 另一个项目     │                                  │ 自动化      │
│                │                                  │ 记忆       │
│ 电脑 · 设置      │  输入框：Agent、模型、权限、分支     │ 技能       │
└────────────────┴──────────────────────────────────┴───────────┘
```

- 模式切换只改变左侧列表和右侧详情，中间的面板完全共用。
- Bot 模式的列表是 Bot 和群聊，worker 会话挂在所属 Bot 下面，点进去就是开发模式里的同一个工作区。
- 现有 Herdr、Hermes、任务、终端、Agent 五个页面取消独立入口：前四个并入工作区、Bot 和事项，Agent 并入设置。
- 文件归入工作区。音乐、健康、家居、Live2D 和平台看板移到“应用”，启用后才出现。

## 6. 取舍清单

### 保留并迁入 `core/`

| 能力 | 处理 |
| --- | --- |
| 记忆（`MEMORY.md`、归档、撤销、回忆） | 原样迁移，成为 Bot 主目录的一部分 |
| `SOUL.md`、技能、MCP、按 Bot 限定工具 | 原样迁移 |
| 自动化 | 统一应用内与定时任务。保留现有触发行为，外部渠道的新增与整合随 4.8 后移 |
| 群聊与 @ 交接 | 迁移，成员回合改为 Thread |
| 审批级别 | 迁移；仅暴露 Agent 原生支持的级别 |
| 快照 | 从“Bot + 文件夹”改为按工作区记录 |
| 派发规则 | 写入 Mission，替代 Assignment |
| 内置浏览器、电脑操控 | 作为会话面板和工具保留 |
| 自有云电脑（SSH、桌面画面） | 作为 Environment 的一种 |
| Herdr 终端 | 成为工作区的终端标签 |
| QQ 与平台入站 | 保留现有桥和会话允许列表，先补登记开关与普通成员管理。新渠道和统一接入见后移的 4.8 |
| 皮肤、背景、中文界面 | 保留，新界面只用现有语义颜色 |
| 安卓客户端 | 保留，跟随新合同补齐会话与工作区 |

### 转为可选插件，默认关闭

音乐、健康、家居和 Live2D 助手转为可选插件。新安装默认关闭，升级按用户原有的启用状态迁移，不能把已开启的插件关掉，也不能替用户打开已关闭的插件。迁移测试分别覆盖开启、关闭和无历史配置。

B 站、抖音、小红书、闲鱼、贴吧维持可选插件安排。插件进程尚无系统级沙箱，现阶段只允许官方插件。扩展目录过期继续搁置，不续签。

### 冻结，不再加功能

- **灵动岛 `native/daozai`** 冻结到阶段 5。保留现有三套数据入口，在 5.5 改读稳定的 `attention` 投影。
- **Tauri 宿主**：桌面端继续用 Electron。

### 删除范围和暂不处理的模块

| 对象 | 决定与范围 |
| --- | --- |
| 团队云、托管工作区（hosted）、计费、套餐、付费入口、`cloudflare/` 控制面等所有付费能力 | **确认删除**。沿配置、入口、服务、部署和文档逐块清退，不收费，不销售云电脑。保留用户自有主机的 SSH 与桌面连接 |
| 厂商专用直连 API 驱动 | **确认删除**。仅保留一个自定义渠道。地址、Key、模型及 OpenAI 兼容格式的解释待确认，见 4.2 |
| Boat（用户自带 Key 的第三方云桌面）、lent（把本机借给 Bot）、fleet（多实例） | **三项均待确认**。先不动，也不通过删除共用依赖使它们失效。遇到与付费代码耦合处先分离并保留现有行为 |
| Grok Bot 迁移、根目录的开发预览页面 | 按原计划在阶段 6 逐项核对引用后清理。阶段 0 不清理用户文件 |

`enterprise/` 有独立许可证，本计划保持不动。上表是计划范围，实施删除前需验证每个模块的替代、数据去向及回滚路径。

### 0.2.1 提前发版

[QQ 登记开关](https://github.com/Ebony-Vinyl/EACbot/pull/44)、[阶段 0 守卫](https://github.com/Ebony-Vinyl/EACbot/pull/46)、[普通成员管理](https://github.com/Ebony-Vinyl/EACbot/pull/47)和[审批回归](https://github.com/Ebony-Vinyl/EACbot/pull/48)已合入主线。此次维护版不等待阶段 6，也不引入新渠道。升级和回退注意事项见[发布说明](../releases/v0.2.1.md)。

1. 确认目标提交含 QQ 修复，记录完整 SHA。手动运行 `release.yml`，将 `ref` 指向该提交，设置 `publish=false`、`verify_only=false`、`ship_without_ci=true`。主线版本变动触发的自动运行仍走 CI 门禁，保留现有守卫。
2. 只组装草稿，核对 macOS 两种架构、Windows 安装包、Ubuntu DEB 与 AppImage、各平台 `latest*.yml`、对应 blockmap、`SHA256SUMS.txt` 和固定名副本。确认清单与文件匹配，固定名与版本名同字节，更新文件指向真实资产。
3. 在干净环境检查 0.2.0 升级、数据保留和回退，优先实测 Windows 应用内更新。草稿不等于公开更新源。macOS 使用临时签名，无法验证自动安装时明确写出手动下载更新步骤。未测项列在交付记录里。
4. 保持草稿，用户另行确认后才可正式发布。不发 npm，不移动或删除 tag，不做正式签名或公证。音乐等插件迁移和付费能力删除仍按阶段 6 排期。

预估 **2–4 人日**，单独核算版本、产物和升级验证。平台机器或授权等待按实际记录。

## 7. 分阶段计划

每个 PR 只做一件事，编号与第 12 节对应。审查以实际 diff 和本地验证为准，不等 GitHub CI。

**工作量口径**按熟悉仓库的工程师计算，包含实现、测试、文档和一轮修正。阶段 0–6 共约 **162–255 人日**，是工作量估算，不代表日历工期。0.2.1 单列，4.8 和待确认的可选项未计入。阶段 2.4 完成协议回放后按实测重新估算。

### 阶段 0：定基线，止住增长

**3–5 人日**。覆盖边界与行数检查、性能基线、交接和 QQ 登记安全修复。

| PR | 内容 |
| --- | --- |
| 0.1 | 从最新 `origin/main` 创建独立工作分支。保留 `work/stage1-acceptance` 和原检出，本轮不删除分支 |
| 0.2 | 消除 `core/herdr/images.ts` 对 `server/message-file.ts` 的引用，在本地推送前禁止 `core/` 依赖 `server/`。新前端代码面向 `/api/v1`，旧页面按阶段 1 过渡 |
| 0.3 | 在单文件和路由上限之外增加 `server/` 总行数上限，统计纳入 `core/`、`packages/`。超限优先抽取职责，不能通过提高阈值消除失败 |
| 0.4 | 重写 [交接文档](../HANDOFF.md)，保留产品约束，移除旧的整体切换方案 |
| QQ 补项 | 已在同一账户卡片提供添加成员（QQ 号、名称）、列表和移除。已用隔离数据检查登记后可用、移除后被忽略、跨账户不生效和主人保护 |

**阶段 0 状态**。边界、行数、交接与 QQ 两项保护已合入。默认 `pnpm typecheck` 已覆盖全部 69 个 core 测试文件，临时加入错误赋值可复现 TS2322，撤回后通过。生产编译范围不变。

macOS 和 Windows 的 Release 任务在上传前复制本机架构的桌面产物到仓库外，使用空配置和数据目录启动，核对内置服务 PID、健康响应、可见工作区、预加载桥与正常退出。Mac ARM64 目录包已本地验证。Windows 原生和两个托管任务的首次运行仍待取证。Mac 的另一架构沿用既有归档与服务检查。

本地复验用 `node scripts/smoke-desktop.mjs release/mac-arm64/EACbot.app`。Intel 主机选 `release/mac/EACbot.app`，Windows x64 选 `release/win-unpacked`。使用对应平台的全新打包目录，保留退出码及输出中的进程号。主程序未加载、空白页、服务身份不符、超过 150 秒或非正常退出都不能上传。Windows 还需用同版安装包在空白虚拟机安装，确认首次启动、退出和重开后数据保留。不要在日常数据目录试验。

**通过条件**：故意加一条越界引用会被本地检查拦下；记录启动耗时、首屏耗时、安装包大小，作为之后的对比值。

### 阶段 1：一个入口、一份合同

**状态（2026-12-16）**　1.1–1.4 已合入（#54–#57），1.5 已完成本地隔离验证。登录映射与同源网关已覆盖，桌面 UI 与自托管网页的真实单次登录、安卓和 Windows 实机仍待验收。

一条共享 SSE 传递具名通知。服务端将选中任务 16 ms 内的连续更新合成一帧 `mission.history`，凭日志序号与事件 ID 续传。未指定任务的连接不带正文。并行订阅时首个任务接收正文推送，其他任务按通知增量拉取。全局 SSE 游标只用于通知重放。缺失或不匹配的日志断点、超过 128 条或编码后超过 1 MiB 时改读快照，每页最多 500 条，整份读完再替换。关闭订阅或切换凭据时丢弃本地断点。阶段 2 引入 Thread 前，使用 missionId 标识会话。

复验运行 `EAC_TEST_OFFLINE_30S=1 pnpm exec vitest run --config core/vitest.config.ts core/http/api.test.ts core/http/streams.test.ts`。临时回环服务关闭 SSE 连接 30 秒，期间写入交错通知及合成文本，恢复后拼接得到“一二三”，再次续传为空。此项没有切断宿主机网络。真机复验时在隔离账户打开两段会话，断网 30 秒，另一端分别追加可辨认的文本。恢复后对照两份任务历史检查顺序、重复、串话和是否要求再次登录。

**12–19 人日**。协议包和同源代理 4–6，身份统一 3–5，客户端重连与增量订阅 5–8。

| PR | 内容 |
| --- | --- |
| 1.1 | `packages/agent-protocol` 升格为 `packages/contracts`，线上类型只在这里定义 |
| 1.2 | 旧服务端启动并代理 `core`，`/api` 与 `/api/v1` 同源。仅放行受信任的本机主人和个人自托管管理员。拒绝 client、service、受限共享身份、团队身份和伴侣设备，返回 403 和 `core_owner_required` |
| 1.3 | 登录一次即可访问两边，去掉桌面主人的第二套配对。安卓等设备继续使用独立 core 的原有配对、令牌与直连地址，按资源授权留到阶段 5 |
| 1.4 | 从 `src/next/foundation` 抽出 `packages/client-runtime`，统一重连与缓存 |
| 1.5 | 订阅流支持按会话续传增量文本，保留断点游标 |

旧服务端先留在前面，因为登录、更新、数据目录切换和崩溃恢复都还挂在它上面。阶段 6 再对调。

**通过条件**：桌面版与自托管网页都只登录一次；断网 30 秒恢复后消息不重不漏；旧功能无变化。

### 阶段 2：ADE 竖切

**状态**　四项本机隔离验收通过。#70 已补充差异临时目录清理。

**45–68 人日**。2.1–2.3 数据模型、实例路由与 worktree 12–18，2.4 适配器 18–28，2.5–2.8 终端、快照、差异与 PR 15–22。

目标是一条完整的路：打开仓库，并行跑两个 Agent，看差异，提 PR。先用最朴素的界面。

| PR | 内容 |
| --- | --- |
| 2.1 | 新表：项目、工作区、会话、回合条目、发件箱；副作用改为提交后执行 |
| 2.2 | 启动请求加入工作目录与 Agent 实例，解除“一类一个实例” |
| 2.3 | worktree：后台创建、`.worktreeinclude`、初始化命令、安全删除 |
| 2.4 | Claude 与 Codex 的结构化对话、审批、提问、续接、打断 |
| 2.5 | 终端绑定工作区，可在对话与原生终端间切换 |
| 2.6 | 快照迁入，支持按回合查看和回退 |
| 2.7 | 差异面板：对比基准分支、对比单个回合 |
| 2.8 | 提交、推送、建 PR，使用用户自己的 `git` 与 `gh` 登录 |

#### 2.4 结构化对话细估

两种 Agent 共 **18–28 人日**，已计入阶段 2。按下表逐项交付，同一套行为用例跑两个驱动。

| 工作 | 人日 | 可验收结果 |
| --- | ---: | --- |
| 会话契约与样本 | 2–3 | 固定 CLI 版本，录制并脱敏单轮、多轮、错误及重启样本，可重复回放 |
| Claude Code 原生适配 | 4–6 | 握手、增量消息、工具事件与会话续接，明确区分失败和结束 |
| Codex 原生适配 | 4–6 | 映射线程与回合，支持增量与恢复，移除视图对单一驱动的绑定 |
| 审批、提问与打断 | 3–4 | 人工答复只生效一次，拒绝和取消能够结束等待，晚到的事件不复活回合 |
| 故障恢复 | 3–5 | 覆盖额度用尽、握手卡住、进程退出和服务重启对账，副作用不重复 |
| 真实联调和回归 | 2–4 | 两个真实 CLI 分别完成会话、审批、打断和恢复，留存版本与运行结果，核实 Windows 行为 |

#### 2.4 完成后的工作区后续项

三项已在 #68 合入。

1. 启动时核对 `managed_worktrees` 关联的 `workspaces.directory IS NULL` 记录。仅在确认目录不存在时清理数据库记录。目录仍存在就标为失败，允许用户预览风险后删除。分别覆盖路径不存在、存在、无法读取三种情况。
2. 按项目和初始化命令内容摘要持久化批准结果。相同项目与摘要复用已批准决定，变更命令、切换项目时重新询问。跳过初始化不计为批准。
3. 区分初始化命令超时和其他失败，在界面显示实际命令和 120 秒超时原因。使用隔离夹具模拟超时，确认失败后不会启动 Agent。

#### 2.6 快照后续项

已在 #69 合入。保护 home 的上级、系统盘根、macOS 的 /Users 和 /Volumes、APPDATA、LOCALAPPDATA、~/Library 及这些路径的上级，补平台路径测试。界面提示多文件回退中途强杀不保证原子性，重启识别备份已写但回退未完成的记录，提供用备份恢复的入口。已撤销的回退不能误报为中断。


#### 工作区保护

worktree 有未提交或未推送内容时默认拒绝删除。强制删除需再次确认，并列出会丢失的被忽略文件（例如改过的 `.env`）。

初始化命令来自仓库本身，首次运行前需要你批准，命令内容变化后重新询问。

**通过条件**：

1. 同一仓库里 Claude 与 Codex 同时改同一个文件，互不影响，各自得到一个 PR。
2. 回合进行中强杀后端。重启后不自动重试，owner 显式选择继续后，从原生游标续接，且不重复执行原任务。
3. 非 git 文件夹也能开会话，只是隐藏分支与差异。
4. 真实 Claude 与 Codex 各跑一次完整流程。假引擎通过不算通过。

#### 中断恢复验证（2026-12-16）

- 首次使用临时 SQLite 和独立 MissionRuntime 进程复现 running 无法直接进入 resuming。修复后启动对账按 running → interrupted 处理，不重放已领取或结果不确定的发件箱操作。只有主人确认后才继续、放弃或从头重来。继续只发送新的进度核对消息，支持改写。从头重来才发送原始任务，并明确提示重复副作用的风险。
- `node --experimental-strip-types scripts/verify-stage2-restart.mjs` 运行真实子进程和隔离的记录型适配器，首进程在已有四条进度时收到 SIGKILL。第二个进程读回原回合和游标。重复创建与重复恢复各被去重，实际 start 和 resume 各一次，最终 completed。此项验证后端状态机，不代表真实外部 CLI 进程已经终止。
- Claude Code 2.1.332 在临时工作树用原生游标续接，使用 plan、禁用外部 MCP、仅开放 Read/Glob/Grep。普通模式第一次验证达到外层 120 秒期限，放宽测试进程期限至 240 秒复验完成。另一次使用临时设置文件允许 Bash。两次完成的会话都返回相同游标，写文件与 touch 的目标均不存在。没有修改用户设置。验证的是组合限制，不证明仅靠 plan 即可阻止所有写操作。
- Codex 0.178.0-alpha.3 在 thread/resume 与 turn/start 都指定只读和 untrusted，关闭沙箱网络访问。真实续接收到文件修改审批与 touch 命令审批，分别拒绝后两份目标文件均不存在。此项没有对真实外部服务发起写请求。
- 没有游标、控制结果未决、适配器无法提供受限续接时隐藏继续。桌面工作台及任务页已接入。阶段 3 侧栏仍需汇总，Windows 与安卓实机未验收。

#### 阶段 2 统一验收记录（2026-12-16）

| 通过条件 | 实测及证据 |
| --- | --- |
| 两个 Agent 同时修改同名文件 | 同一个临时 Git 仓库，两个独立工作树。UTC 09:24:37.012 和 09:24:37.014 分别启动真实 Claude 和 Codex。两者只改 shared.txt。Codex 于 09:24:47.707、Claude 于 09:28:27.779 完成。逐个核对仅此文件变化，随后通过 Delivery 各自预览、确认提交、推送、模拟创建 PR。 |
| 重启不重放 | 重新执行 `node --experimental-strip-types scripts/verify-stage2-restart.mjs`。首进程 98905 被 SIGKILL 终止，98942 重启后等待确认。检查使用新消息和原游标，结果为 starts=1、resumes=1、runs=1、completed。 |
| 非 Git 文件夹 | 同一进程测试在普通目录启动任务，校验启动及续接 cwd。隔离 HTTP 对普通文件夹返回 git=false，回合差异请求被拒，ReviewPanel 的 DOM 测试确认分支、差异和交付入口均不显示。 |
| 两种真实 CLI | Claude Code 2.1.332 首次并行测试等待工具超时。第二次只对临时 shared.txt 指定 Read、Edit 许可后完成。Codex 0.178.0-alpha.3 同轮完成。真实只读续接的条件和边界见上文。 |

本地裸远端逐一读回记录如下。gh 仅使用模拟实现，返回值不对应 GitHub 上的真实 PR。没有把测试提交发到真实远端。

| 分支 | 提交 | shared.txt | 模拟 PR |
| --- | --- | --- | --- |
| main | 初始提交未变 | BASE | 无 |
| check/claude | `01501c2e027cfb89a8a36fc744c7d0b6875f39c7` | CLAUDE | 1 |
| check/codex | `b72c27b2a588555eb9c313ea736aacb888d85bc9` | CODEX | 2 |

合入记录按 PR 编号排列。#59 7107bb9、#60 d5f3747、#61 8b84fbe、#62 10cfe5e、#63 fce043d、#64 8612a34、#65 b9e35ba、#66 9d31a04、#67 18b29aa、#68 5a3ed46、#69 ea7606d、#70 4d4b748、#71 018e787、#72 deae1b7。

以上为本机隔离验收。Windows 真机、安卓完整应用、真实远端 gh 写入和外部 CLI 进程在宿主强杀后的存活情况均未验证。

恢复检查结束后，主人输入新消息并确认即可在同一原生会话恢复正常权限。失败和取消后的普通续接也使用新消息。临时 Git 仓库中，`core/missions/resume-modes.test.ts` 用 FakeAdapter 核对同一游标先只读后写入、拒绝原任务文本。另用两个独立的临时工作树实测生产适配器，分别连续传入 readOnlyResume=true 和 false。每轮都收到 session.resumed 和成功的 turn.completed，原生游标与该工作树的初始游标相同。只读轮要求读取文件，正常轮明确要求改写。Claude 夹具只批准目标文件的读取或编辑。未通过真实桌面 UI 发起。

| 真实 CLI | 只读检查后 | 正常续接后 | Git 状态 |
| --- | --- | --- | --- |
| Claude Code 2.1.332 | CLAUDE | CLAUDE-NORMAL，观察到审批并确认 | 从干净变为仅 shared.txt 修改 |
| Codex 0.178.0-alpha.3 | CODEX | CODEX-NORMAL | 从干净变为仅 shared.txt 修改 |

本轮回归运行 `pnpm exec vitest run --config core/vitest.config.ts`（1157 通过、6 跳过）与 `pnpm exec vitest run src/next/workbench src/next/personal`（344 通过），lint 和 typecheck 均通过。

### 阶段 3：新外壳

**状态**　3.1–3.7 功能已接入，统一测试待执行。新布局开关保留，尚未切换默认值。

**20–32 人日**。导航与布局 8–12，差异审查和快捷键 5–8，状态拆分、入口切换与无障碍回归 7–12。

| PR | 内容 |
| --- | --- |
| 3.1 | 侧栏：模式切换、“需要我”、项目与工作区树、统一状态图标 |
| 3.2 | 标签与分屏，扩展现有 `pane-tree.ts`，布局按工作区保存 |
| 3.3 | 右侧详情：变更、提交、PR、检查结果 |
| 3.4 | 差异行内批注，一键发回会话 |
| 3.5 | 命令面板与快捷键覆盖新建、切换、分屏、审批 |
| 3.6 | 拆 `store.tsx`：服务器数据交给 client-runtime，界面状态留在本地 |
| 3.7 | 移除 Herdr、任务、终端、Agent 的独立页面 |

新外壳放在开关后面，与旧布局并存，验收后再切为默认。开关是应用内的布局设置，**不新建第二个 HTML 入口**，避免重演 `HANDOFF.md` 记录过的问题。

**通过条件**：键盘可完成阶段 2 的整条路；390 像素宽度可用；深浅色与现有皮肤对比度检查通过；减弱动态效果时仍可用。

### 阶段 4：Bot 模式

状态：4.1 至 4.7、4.4b 和 4.9 的首版功能已提交，4.8 后移。尚未执行统一验收，不能据此切换旧库。

**32–50 人日**。身份、会话和主页 10–16，worker 与 Mission 8–12，自动化和群聊 6–10，旧数据导入与校验 8–12。4.8 全部后移，不计入工作量与通过条件。

| PR | 内容 |
| --- | --- |
| 4.1 | Bot 迁入 `core/`：身份、主目录、`SOUL.md`、记忆、技能、默认 Agent 实例 |
| 4.2 | 主会话与其他会话改用 Thread |
| 4.3 | 事项与 Bot 主页：等你、进行中、计划、完成 |
| 4.4 | Bot 派 worker：新 worktree、独立会话、完成后唤醒一次 |
| 4.4b | Claude、Codex 的 Bot 回合可通过 propose_worker 提议，由主人复核并确认 |
| 4.5 | 派发规则并入 Mission，新路径不使用 Assignment，旧路径冻结，阶段 6 停写 |
| 4.6 | 迁移定时和应用内自动化。保留既有触发行为，网页钩子与平台事件接入整合随 4.8 排期 |
| 4.7 | 群聊迁移 |
| 4.8 | **整项后移，暂不排期**。外部渠道统一接入、QQ 扩展、网页钩子、新的配对和渠道权限界面都不属于阶段 4 |
| 4.9 | 旧数据导入，见第 8 节 |

Hermes 不再单列一页，改为一个预置 Bot。

保留现有 QQ 功能和阶段 0 的发送者保护。未来接入外部渠道时，外部文字按不可信资料处理，分别检查谁能联系 Bot、Bot 可操作哪些资源，默认要求批准。

**通过条件**：

1. 从应用内 Bot 会话发起“修这个问题”，Bot 派 worker 在独立 worktree 改完并提 PR，结果和 PR 链接回到原会话。该路径不依赖 QQ 或任何其他外部渠道。
2. Bot 有疑问时，“需要我”里出现一条，在任一端回答后都会消失。
3. 导入前后的 Bot 数、会话数、消息数、记忆文件逐一相符。

### 阶段 5：远程与移动

待办：安卓或 Node 复用 client-runtime 前，把 supervisor 对 document 可见性和网络恢复事件的依赖改为由宿主注入。检查灵动岛退出时迟到的 getPrefs 响应。

**20–33 人日**。SSH 和自有主机桌面 8–12，远程访问收敛 4–7，安卓、灵动岛与跨网真机验收 8–14。

| PR | 内容 |
| --- | --- |
| 5.1 | SSH 主机可作为工作区的运行位置，worktree 与终端都在远端 |
| 5.2 | 自有云电脑并入 Environment，桌面画面成为一个标签 |
| 5.3 | 远程访问只留一条主路径，从 relay、companion、connector 中评估后选定 |
| 5.4 | 安卓：需要我、会话、审批、差异只读 |
| 5.5 | 灵动岛改读 `attention` |

**通过条件**：在 SSH 主机上重跑阶段 2 的验收；笔记本合盖后远端 Agent 继续；Issue #24 的真机项目完成取证。

### 阶段 6：拆除与收尾

清理本机的 `eacbot.workbench.workspace.*` 布局记录。删除工作区时移除对应项，或启动时只保留最近使用的有限数量，保留经典布局。

归档任务事件时同步处理引用事件序号的 `turn_items`。阶段 2 各类副作用确定后，为已完成的 `effect_outbox` 记录制定保留策略，未确认记录继续保留供对账。

**30–48 人日**。插件化和启用状态迁移 8–12，已确认的删除与旧服务逐项退出 12–20，入口接管、目录迁移、升级回退与发版 10–16。

| PR | 内容 |
| --- | --- |
| 6.1 | 音乐、健康、家居、Live2D 转插件。新装默认关闭，迁移既有用户的启用状态 |
| 6.2 | 执行第 6 节确认的付费能力和专用直连驱动删除，保留自定义渠道。待确认项不动 |
| 6.3 | `core` 对调到前面，接管更新、数据目录切换与崩溃恢复 |
| 6.4 | 已迁移能力通过行为和回退验证后再移除 `server/` 的对应剩余部分 |
| 6.5 | 目录改为 `apps/server`、`apps/web`、`apps/desktop`、`packages/*`，纯移动，单独提交 |
| 6.6 | 在 0.2.1 提前发版的基础上回归安装包、自动更新、迁移与回退，走 `release.yml` 的常规发行流程 |

目录改名放在最后。打包配置、类型配置和脚本都写死了现有路径，提前移动只会制造冲突。

**通过条件**：仓库中没有对 `server/` 的引用；从 0.2.0 升级后数据完整；安装包不大于阶段 0 的记录值。

### 依赖关系

```
0 → 1 → 2 ─┬→ 3 ─┐
           └→ 4 ─┴→ 5 → 6
```

阶段 3 与 4 可以并行：前者主要改 `src/`，后者主要改 `core/`。交汇点是 4.3 的 Bot 主页，等 3.1 完成后再做。

## 8. 数据迁移与回退

同一 Bot、会话或派发只能有一个写入端。并行运行时导入的会话只读，禁止在 core 开新回合。旧库新增内容重复导入时按旧编号去重，core 的新增内容不回写。切换后才能开放导入会话写入。

阶段 6 停写并移除旧 Assignment 之前，须同时满足以下条件。

- 4.9 导入通过阶段 4 通过条件 3 的统一验收。
- 现有 QQ 桥接迁入 core，保留只回应登记者与成员管理。此项属于迁移，不属于后移的 4.8。
- 4.7 群聊已在 core 可用。
- 旧自动化的每类触发行为均有等价实现。只有用户明确同意放弃的类型可以例外，不能自行跳过。

切换前逐条列出未结束的 Assignment，包括运行任务、挂起提问和待确认卡片。默认拒绝切换，先由主人在旧界面处理。主人可显式选择“以中断状态导入”，按 interrupted 处理，不重试，不重发原 prompt。旧提问只能查看历史，无法作答。导入报告逐条列出处理结果。

旧 Bot 工作目录与可信数据重叠时，4.9 导入改用专用空白工作区，在报告和 Bot 主页展示原路径及原因，供主人重新选择。

可信人格仅取 eac.db 的 owner 确认记录，导入 BotRecord.soul 时重算 SHA-256，保留原提示词与 24000 字节限制。独立镜像缺失时重建，已有差异只报告。采纳或丢弃必须由主人显式提交 expectedRevision 和 fileText。数据与镜像不得落入 Agent 可写目录，工作区按真实路径检查。系统说明不得替代人格。

4.9 将旧 SOUL.md、MEMORY.md 和 memory/ 逐字节复制并校验，导入报告列出漂移。记忆优先级低于人格。技能只保存引用，重复导入不得新增工具、MCP 或审批权限。

1. 新数据写入新的 `eac.db`，**旧文件只读、不改、不删**。
2. 导入前先出报告：将导入多少 Bot、会话、消息、自动化，哪些无法对应。
3. 导入可重复执行，按旧编号去重。
4. 记忆与 `SOUL.md` 复制到新位置，逐文件校验摘要。
5. 自动化导入后默认暂停，防止新旧两边各跑一次。
6. 保留音乐、健康、家居和 Live2D 的启用状态。用同一份合成数据重复导入两次，确认不会重置开关或扩大权限。
7. 回退时关闭新外壳并继续用旧数据目录。切换后新增的内容不会写回旧库，切换前要明确说明。

迁移只在合成数据和用户主动提供的副本上验证，绝不动正在使用的数据目录。

### 8.1 只读导入与切换

主人在工作台 Bot 页选择离线副本，先预检再确认。导入前核对来源和目标摘要，任何在途 Assignment 都默认阻止导入。明确选择中断导入时只归档，不恢复执行。历史按类别和旧编号去重，消息另按会话分区。同编号不同内容保留首次版本并报告；重复导入只允许刷新未绑定的 MCP 引用摘要。已经激活的配置不受影响。副本大小上限 512 MiB。导入中断可能留下没有数据库记录的目录，阶段 6 清理前须核对归属和内容。

每个 Bot 只归档 MCP 服务名、类型、可执行文件名、协议和主机以及完整配置的 SHA-256。切换时逐项由主人决定重新填写或从所选副本的 config.json 重读。只有摘要一致才可一键绑定，否则要求重新填写。凭据单独保存在 core 数据目录，目录权限 0700、文件 0600，不进入 eac.db 普通行，接口只显示打码值。切换前不加载归档服务。

音乐、健康、家居按 bots.json 的 musicAccess、healthTools、homeAccess 和 homeZones，以及 config.json 的 music.botAccess、health.shareWithModels、home.botAccess 保留原始设定。Live2D 的 eac-live2d-enabled 存在客户端 localStorage，导入不读写。D3 插件首次启用状态仅初始化一次，以后以插件设置为准。

HermesView 读取现有 Mission、历史与任务树。旧 core 任务和原生游标原地保留，不复制。旧 server 的固定编号和其他编号一样映射到新 UUID，历史只读。预置 Bot 默认名 Hermes，可改名，主人必须显式选择本机 Claude 或 Codex 实例，标题标出实际引擎。Hermes 引擎继续用于普通任务，无 cwd 的远程 Bot 另行评估。阶段 6 删除独立页前，须在工作台任务标签和 Bot 主页核对全部旧历史，通过统一验收，用 git grep 列全引用，迁移灵动岛等全部跳转。

## 9. 工程规则

- 验证遵循 [`docs/verification/README.md`](../verification/README.md)，一律用隔离实例。
- 适配器测试使用真实 Agent 录制的记录回放，不手写猜测的协议内容。
- 迁移一个功能的完成标准是：新实现上线、旧代码与旧测试在同一轮删除。只加不删不算完成。
- 缺少的能力如实显示“不支持”，不模拟。
- 移植参考项目的代码时，在 `NOTICE` 与 `third_party/` 写明来源和版本。
- 引入新界面组件前，先核实组件名和参数并征得你同意。仓库目前没有 `components.json`，是否初始化 shadcn 在 3.1 之前单独问你。

## 10. 风险

接管关闭时旧 QQ 路径不变，撤销登记后仍可能补发已入队的旧正文，发送成功但 ack 前崩溃也可能重复发送。随 6.4 旧链退役一并移除。新链领取后若无法确认外部结果，需要主人核对，不能保证外部恰好一次。旧 core 无法识别最低读取版本，手动降级前必须先恢复对应快照。跨平台桌面自动降级仍待决定。

SQLite 文件锁依赖本地文件系统，网络盘锁语义可能不可靠，当前不自动检测。源码或预览构建的旧 core 未使用该锁，升级前须停掉命令行启动的旧进程，否则可能并发访问同一目录。

团队沿用邮箱身份。企业邮箱重新分配后，未清理干净的资料可能由同邮箱的新成员继承。现有读取入口也有此风险，导出沿用同一可见范围，不提供管理员代取。团队云退役后该入口关闭。

同一系统用户下，完全访问或获批的 Agent 可能改写 personal-connector-approvals.json 和 legacy-capabilities 记录。阶段 6 的 CLI 路径拒绝名单应覆盖两处，并核实真实 CLI 是否生效。授权读取后续按 mtime 和 size 缓存，文件替换、撤销或读取异常时必须失效。

worker 与 EACbot 使用同一个系统用户。对外写入和推送需要主人通过 CLI 审批或交付确认，应用不自动批准。Claude 的本机 allow 规则（如 Bash(git push:*)）或 Codex 完全访问配置可能使推送未经询问即执行。命令限制、禁用网络和过滤指定环境变量只是额外防护，无法隔离本机凭据。本轮不做系统级隔离。

原生 CLI 与 EACbot 使用同一系统用户。应用发起的会话检查真实工作目录，无指定目录时按任务分配专用空白目录。Codex workspace-write 和 Claude 默认审批配合目录检查能降低误写和注入风险。完全访问、跳过审批或批准 shell 命令后，Agent 仍可能写入包括 eac.db 在内的任意用户可写路径。手动终端及 Herdr 保持原行为。

阶段 6 后续核对真实 CLI 版本支持的路径拒绝规则，支持时将数据目录加入拒绝名单。

| 风险 | 应对 |
| --- | --- |
| 新旧并存拖得太久，重复系统变成三套 | 阶段 0 的上限只减不增；每个迁移 PR 必须带删除 |
| 旧测试有 34 万行，难以判断哪些仍有价值 | 随功能走：迁移时只带走描述行为的用例，其余与旧代码一起删 |
| 范围过大，ADE 迟迟不可用 | 阶段 2 是硬门槛，未通过不得开始阶段 4 |
| 结构化对话的工作量远超预期（T3 的 Claude 适配器有 1.8 万行） | 第一版只做第 12 节列出的契约场景，其余能力如实显示“不支持” |
| Claude 与 Codex 的协议变动 | 适配器内部消化，录制回放及时更新，记录已验证的版本 |
| worktree 误删造成丢失 | 默认拒绝删除有改动的工作区，分支保留 |
| 外部消息诱导 Bot 执行操作 | 标为资料、限制可找它的人、默认需要批准 |
| Windows 上路径、长文件名、文件占用 | 阶段 2 的验收同时在 Windows 上执行 |

## 11. 决定与待确认项

先按决定列执行。标有“待确认”的细节继续保持现状，相关删除或迁移在得到确认后再开始。

| 编号 | 问题 | 原默认方案 | 最晚决定 | 决定 |
| --- | --- | --- | --- | --- |
| D1 | 演进位置 | `core/` 逐步接管 | 阶段 0 | **已定**。在 EACbot 内演进，借鉴 T3 Code、Orca 的结构和小模块，保留许可与归属，不 fork |
| D2 | 云与计费 | 删除付费能力 | 阶段 6 | **已定**。团队云、hosted、计费、`cloudflare/` 控制面等收费相关全部删除。Boat、lent、fleet **待确认**，先不动 |
| D3 | 音乐、健康、家居、Live2D | 转插件 | 阶段 3 | **已定**。新装默认关闭，升级保留原有启用状态 |
| D4 | 灵动岛 | 冻结 | 阶段 1 | **已定**。冻结到阶段 5，届时统一读取 `attention` |
| D5 | 直连模型 | 借助 OpenCode 或 Pi | 阶段 2 | **已定**。删除各家专用直连 API 驱动，留一个自定义渠道。填写地址、Key、模型并兼容 OpenAI 格式的解释**待确认** |
| D6 | 外部渠道 | QQ 与网页钩子先行 | 阶段 4 | **已定**。4.8 整项后移，阶段 4 从应用内发起。保留现有 QQ，单独完成登记保护与成员管理 |

## 12. 参考位置（按 PR 编号）

链接固定在 T3 Code `ffbbc5d` 和 Orca `1eabe2f`（2026-12-16），带行号的直接跳到要看的那一段。上游以后改名或移动文件，不影响这里。EACbot 的落点以 `origin/main@7410e14` 为准。

**两家代码的用法不同。** T3 Code 的服务端和连接层用 Effect 写成，EACbot 不引入 Effect，所以只学结构，不搬代码。Orca 的小型纯函数是普通 TypeScript，可以移植，搬的时候按第 9 节写明来源。下表标了“可移植”的就是这一类。

### 先读这十个

想先判断方向对不对，看这十个就够：

1. [`EventSink.ts`][t-sink]（T3）：事件和副作用怎样写进同一个事务。
2. [`EffectOutbox.ts`][t-outbox]（T3）：哪些副作用重启后能重放，哪些不能。
3. [`ProviderAdapter.ts`][t-adapter]（T3）：Agent 适配器接口，工作目录属于运行策略。
4. [`adapterContract.ts`][t-contract]（T3）：每个适配器都要通过的同一组场景。
5. [`ThreadStream.ts`][t-resume]（T3）：断线后补发还是重发快照，判定只有十几行。
6. [`worktree-include-file.ts`][o-include]（Orca）：`.worktreeinclude` 的完整规则，120 行。
7. [`worktree-removal-safety.ts`][o-rmsafe]（Orca）：哪些目录绝不能删。
8. [`workspace-layout-model.ts`][o-layout]（Orca）：标签、分组、分屏的数据结构。
9. [`bot-items.ts`][o-items]（Orca）：Bot 事项的状态定义。
10. [`worker-report-settlement.ts`][o-settle]（Orca）：worker 报告怎样只结算一次。

### 阶段 0

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 0.2 | T3 [`oxlint-plugin-t3code`][t-lint] | 团队规矩写成自动检查，不靠评审时记得 | 新建边界测试，挂进 `scripts/pre-push-check.mjs`；先消掉 `core/herdr/images.ts:1` 对 `server/message-file.ts` 的引用 |
| 0.3 | EACbot 自己的 `scripts/testing/file-size-ratchet.test.ts` 与 `index-route-ratchet.test.ts` | 只减不增的做法已经有了 | 加一条 `server/` 总行数；把 `core/`、`packages/` 加进统计范围 |

0.1 和 0.4 是仓库内部整理，没有外部参考。

### 阶段 1

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 1.1 | T3 [`contracts/orchestrationV2.ts`][t-contracts] | 命令、事件、投影只在一个包里定义，两端都从这里引入 | `packages/agent-protocol/*`；`ModelRef` 现有两份（`agents.ts:66`、`core/agents/contracts.ts:81`），合成一份 |
| 1.2 | 无直接对应 | — | `electron/core-service.mjs:4`、`electron/main.mjs:2528`、`server/routes/upgrades.ts:36`（WebSocket 转发从这里接） |
| 1.3 | T3 [登录设计][t-auth] | 配对只能授予不超过自己的权限；长连接用短时票据，长期令牌不进网址 | `server/request-auth.ts:591`、`core/identity/service.ts`、`src/next/pages/PairingGate.tsx`、`electron/preload.cjs:192` |
| 1.4 | T3 [`supervisor.ts`][t-supervisor]、[`registry.ts`][t-registry]、[`wakeups.ts`][t-wakeups] | 重连只有一个负责人；网络恢复、切回前台、凭据变化都作为“唤醒原因”交给它 | `src/next/foundation/{live,http,api,use-live-events,mission-store}.ts` |
| 1.5 | T3 [`ThreadStream.ts`][t-resume]、[`ThreadLiveEventCoalescer.ts`][t-coalesce] | 落后不超过 128 条且不超过 1 MiB 就补发，否则发一份当前快照；连续更新先合并再发 | `core/events/hub.ts:91`、`core/http/sse.ts:16`、`core/http/events-route.ts:20` |

1.5 的全局通知沿用 `Last-Event-ID`；`mission.history` 独立使用任务日志断点，避免用进程内通知序号代替持久化的会话进度。

### 阶段 2

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 2.1 | T3 [`EventSink.ts`][t-sink]、[`EffectOutbox.ts`][t-outbox]、[`EffectWorker.ts`][t-worker]、[发件箱表结构][t-tables] | 事件与待执行的副作用同一事务落库，提交后由 worker 领取 | `core/missions/schema.ts`、`core/missions/command-service.ts:17`、`core/missions/store.ts:46` |
| 2.2 | T3 [`ProviderAdapter.ts`][t-adapter]、[`instanceIdentity.ts`][t-instance] | 工作目录和权限一起放进运行策略；按实例编号找适配器 | `packages/contracts/adapter.ts:7`、`core/missions/bridge.ts:73,200`、`core/bootstrap/production.ts:208-222` |
| 2.3 | 见下方单列 | | 新建 `core/workspaces/` |
| 2.4 | T3 [`adapterContract.ts`][t-contract]、[`replayTranscript.ts`][t-replay]、[`CodexAdapter.ts`][t-codex]、[`ClaudeAdapter.ts`][t-claude]、[`ProviderRuntimeRecoveryService.ts`][t-recover] | 同一组场景测所有适配器；录制真实会话再回放；重启后先对账再接新任务 | `core/agents/adapters/{claude,codex}/`；行为对照 `server/drivers/{claude,codex}.ts`；解除 `core/herdr/sessions.ts:79,87,167` 的 Codex 限定 |
| 2.5 | Orca [`workspace-layout-model.ts`][o-layout]；T3 [`terminal/Manager.ts`][t-term] | 对话和终端是同一个标签的两种视图（`viewMode`） | `core/terminal/service.ts:294`、`src/next/workbench/{HerdrConversation,TerminalSurface}.tsx` |
| 2.6 | T3 [`CheckpointService.ts`][t-ckpt]、[`CheckpointCaptureService.ts`][t-ckcap]、[`CheckpointRollbackService.ts`][t-ckroll] | 快照由发件箱执行，不拖住回合结束 | `server/checkpoints.ts:464,515` 迁入 `core/`，键从 `botId` 改为工作区；旧调用点 `server/index.ts:5638,8496` |
| 2.7 | T3 [`CheckpointDiffQuery.ts`][t-diffq]、[`ReviewService.ts`][t-review]、[`DiffPanel.tsx`][t-diffui] | “单个回合的差异”和“整条分支的差异”是两个独立查询 | 新建 `core/review/`；高亮用已有的 `shiki` |
| 2.8 | T3 [`GitWorkflowService.ts`][t-git]、[`GitActionsControl.logic.ts`][t-gitui]；Orca [`hosted-review-creation.ts`][o-pr] | 先算出能不能建 PR、为什么不能，再决定按钮显示什么 | 新建 `core/source-control/` |

**2.1 要点。** T3 把副作用分成两类。捕获快照、清理、生成标题，重启后可以重放；开始回合、插话、打断、回复审批绑定在当时的进程上，不能盲目重放。EACbot 照这个分法建表，就能满足阶段 2 的“强杀后不重复执行”。

**2.2 比看上去小。** Claude、Codex、ACP 的会话层早已接受 `cwd`（`core/agents/contracts.ts:64`），缺的只是外层启动请求把它传进来。

**2.3 worktree 的参考：**

| 环节 | 参考 | 规则 |
| --- | --- | --- |
| 选基准分支 | Orca [`worktree-create-base.ts`][o-base]（可移植） | 用户指定优先，其次项目设置，最后仓库默认；查询失败要报错，不能猜 |
| 起名 | Orca [`worktree-create-candidates.ts`][o-names]（可移植） | 重名时加序号 |
| 复制被忽略的文件 | Orca [`worktree-include-file.ts`][o-include]、[复制上限][o-budget]（可移植） | 只认字面路径，只复制确实被 git 忽略的文件；默认上限 2 GiB、5 万个文件 |
| 进度 | T3 [`worktreeSetup.ts`][t-setup]、[`ThreadLaunchService.ts`][t-launch] | 分步显示：检查、拉取、检出、子模块、初始化、启动 Agent |
| 初始化命令 | Orca [`created-worktree-setup-trust.ts`][o-trust] | 命令来自仓库，等于运行陌生代码；按内容摘要批准，内容变了重新问 |
| 删除 | Orca [路径保护][o-rmsafe]、[未提交检查][o-rmclean]、[会丢失的文件][o-rmrisk]；T3 [`worktreeRemoval.ts`][t-rmtree] | 不删主检出、仓库上级和用户主目录；列出主检出里没有相同副本的被忽略文件，例如改过的 `.env`；不跟随目录链接 |

**2.4 是全计划最难估的一项。** T3 的 Claude 适配器有 18,373 行，Codex 适配器有 11,302 行；EACbot `core` 里对应的会话文件只有 275 行和 328 行。第一版不追求功能对齐，以 `adapterContract.ts` 的场景为验收范围：单回合、多回合、打断、审批往返、回合失败、额度用尽、进程中途退出、握手卡住。

### 阶段 3

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 3.1 | Orca [`SidebarBotsSplit.tsx`][o-split]、[`AgentStateDot.tsx`][o-dot]、[`needs-you-fold.ts`][o-fold]（可移植）；T3 [`Sidebar.logic.ts`][t-sidebar] | 受阻、等待、待批准共用“需要你”图标，红色只留给失败；没有证据时显示“无法确认”，不显示完成 | `src/components/Sidebar.tsx`、`SidebarAttentionPanel.tsx`、`src/next/workbench/status.ts` |
| 3.2 | Orca [布局模型][o-layout]、[`applyLayoutCommand`][o-layoutcmd]、[布局规则检查][o-layoutrule] | 所有布局改动走同一个命令函数，规则单独可测 | `src/next/workbench/pane-tree.ts:16`（现在一格只能放终端）、`layout-storage.ts:11`（现在全局只存一份） |
| 3.3 | T3 [`ThreadDetailsPanel.tsx`][t-details] | 一栏看完变更、PR、检查和子任务 | `src/components/InspectorPanel.tsx` |
| 3.4 | Orca [`DiffCommentPopover.tsx`][o-note]、[批注格式][o-notefmt]（可移植）、[发送菜单][o-notesend]；T3 [`reviewCommentContext.ts`][t-rctx] | 批注转成固定文本：文件、行号、内容，任何 Agent 都能读 | 2.7 的差异面板；经现有 `steer` 接口发回会话 |
| 3.5 | T3 [`shortcuts/dispatcher.ts`][t-keys]、[`CommandPalette.logic.ts`][t-palette] | 按键先映射成命令，再由当前界面处理 | `src/components/CommandPalette.tsx`、`src/lib/keyboard-shortcuts.ts` |
| 3.6 | T3 [`state/shell.ts`][t-shell]、[`state/threads.ts`][t-threads] | 侧栏列表一条轻量流，打开的会话各自一条详细流 | `src/state/store.tsx` |
| 3.7 | 无，纯删除 | — | `src/state/store.tsx:567,592`、`SidebarCommandPages.tsx`、`src/next/pages/CommandPageView.tsx` |

### 阶段 4

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 4.1 | Orca [`bot-home.ts`][o-home]、[`bot-preamble.ts`][o-preamble]、[`bot-session-instructions.ts`][o-instr] | 系统文件随时可重写；`SOUL.md` 和 `MEMORY.md` 属于用户，只在缺失时创建 | `server/workspace.ts`、`server/bot-folder.ts`、`server/memory-store.ts` 迁入 `core/bots/` |
| 4.2 | Orca [`bot-chat-session.ts`][o-chat] | Bot 会话就是普通会话加一段身份说明 | `server/store.ts`、`server/message-db.ts` |
| 4.3 | Orca [`bot-items.ts`][o-items]、[分组][o-itemgrp]、[表结构][o-itemsql]、[worker 关联][o-itemlink] | “等外部”和“等你”是两种状态；一条事项可关联派发、PR、网址、文件 | 新建 `core/bots/items`；前端 Bot 主页 |
| 4.4 | Orca [`worker-report-settlement.ts`][o-settle]、[`bot-background-completion-wakeup.ts`][o-wake]、[编排技能][o-skill] | 报告在一个事务里结算，重复报告只返回“已处理”；各 Agent 能否被后台完成唤醒要逐个验证 | `core/orchestration/schemas.ts:86` 的 `create_mission` 加工作区参数、`tool-service.ts`、`mcp.ts` |
| 4.5 | EACbot `docs/runtime-contract.md`、`server/runtime/invariants.ts`；Orca [需要处理的判定][o-attention] | 规则用自己的；“是否需要你”由事实算出，不由 Agent 自报 | `core/missions/reduce.ts:69` |
| 4.6 | Orca [`automation-definition.ts`][o-auto]、[重启后补跑][o-catchup]、T3 [`ScheduledTaskService.ts`][t-sched] | 错过的定时任务在宽限期内只补一次，超时就记为错过 | `server/routines.ts`、`server/routine-recovery.ts` |
| 4.7 | Orca [`bot-group-mention-handoffs.ts`][o-mention] | 代码块和引用里的 `@` 不算点名 | `server/host/room-sessions.ts:122` |
| 4.8（后移） | Orca [`local-connector-admission.ts`][o-admit]、[`bot-access-reach.ts`][o-reach]、[`lark-router.ts`][o-router]、[`telegram-claim-codes.ts`][o-claim]、T3 [签名校验][t-hooksig]、[去重][t-hookdup] | 以后再评估外部消息的发送者、权限、配对与防重复递送 | `plugins/eac/qq/map.mjs`、`server/plugins/platform-accounts.ts`、`server/host/platform-inbound.ts`、`server/webhook-ingress.ts` |
| 4.9 | Orca [`bot-import-sources.ts`][o-import] | 先扫描并列出能导入什么，再让用户选 | `server/package-import.ts`、`server/runtime/import-legacy.ts` |

**4.8 暂不实施。** 现有 QQ 桥继续按会话放行。独立的安全修复 [#44](https://github.com/Ebony-Vinyl/EACbot/pull/44) 让宿主再按账户检查登记。隔离用例见 `server/qq-inbound.e2e.test.ts`。成员管理补项见阶段 0，两者都不代表统一渠道接入已完成。

### 阶段 5

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 5.1 | T3 [`ssh/tunnel.ts`][t-ssh]、[远程设计][t-remote]；Orca [`ssh-reconnect-ladder.ts`][o-ladder] | 连接方式只是路线，机器身份不随地址变；发凭据前先确认对方就是那台机器 | `core/environments/{connect,ssh,hostkey,store}.ts` |
| 5.2 | T3 [`ServerEnvironment.ts`][t-env] | 每台机器一个持久编号 | `server/remote-hosts/*`、`docs/owned-cloud-computers.md` |
| 5.3 | T3 [远程设计][t-remote] | 直连、Tailscale、SSH 走同一套协议，不为某条线路另做一套接口 | `relay/`、`companion/`、`connector/` |
| 5.4 | T3 [手机批注][t-mreview]；Orca [手机事项页][o-mitems] | 只参考交互；两者是 React Native，代码不能用于 Kotlin | `apps/android/core/…/{CoreApi,LiveEvents,MissionCommands}.kt`、`apps/android/app/…/ui/` |
| 5.5 | 无直接对应 | — | `src/lib/daozai/{mission,herdr,bot}-adapter.ts` 合成一个 |

### 阶段 6

| PR | 先看 | 借什么 | EACbot 落点 |
| --- | --- | --- | --- |
| 6.1 | EACbot `docs/plugins/`、`packages/plugin-sdk` | 用现有插件机制 | 音乐、健康、家居、Live2D 各自的目录 |
| 6.3、6.6 | T3 [更新设计][t-update] | 升级前先给数据库拍快照；新版本试运行通过才算数，失败自动退回 | `electron/main.mjs:1109,1620-1638` |

6.2、6.4、6.5 是删除和移动，没有外部参考。

### 设计文档

- T3 Code：[架构][t-arch]、[术语][t-gloss]、[Agent 接入][t-prov]、[连接运行时][t-conn]、[测试取舍][t-testing]、[商标政策][t-tm]
- Orca：[Bot][o-docbots]、[Bot 安全][o-docsec]、[接入渠道][o-docconn]、[worktree][o-docwt]、[编排][o-docorch]
- EACbot：`core/ARCHITECTURE.md`、`docs/runtime-contract.md`、`docs/HANDOFF.md`、`docs/memory.md`

[t-lint]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/oxlint-plugin-t3code/index.ts#L44
[t-contracts]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/contracts/src/orchestrationV2.ts
[t-auth]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/04_environment-auth.md
[t-remote]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/05_remote.md
[t-update]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/07_server-updates.md
[t-testing]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/15_testing.md
[t-arch]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/01_architecture.md
[t-gloss]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/00_glossary.md
[t-prov]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/03_providers.md
[t-conn]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/docs/internals/09_connection-runtime.md
[t-tm]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/TRADEMARK.md
[t-supervisor]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/client-runtime/src/connection/supervisor.ts#L355
[t-registry]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/client-runtime/src/connection/registry.ts#L107
[t-wakeups]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/client-runtime/src/connection/wakeups.ts#L5
[t-resume]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/ThreadStream.ts#L126
[t-coalesce]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/ThreadLiveEventCoalescer.ts#L52
[t-sink]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/EventSink.ts#L135
[t-outbox]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/EffectOutbox.ts#L150
[t-worker]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/EffectWorker.ts#L818
[t-tables]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/persistence/Migrations/OrchestrationV2/Foundation.ts#L102
[t-adapter]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/provider-core/src/server/ProviderAdapter.ts#L65
[t-instance]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/provider-core/src/server/instanceIdentity.ts#L6
[t-launch]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/ThreadLaunchService.ts#L82
[t-setup]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/contracts/src/worktreeSetup.ts#L16
[t-rmtree]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/vcs/worktreeRemoval.ts#L100
[t-contract]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/provider-testing/src/adapterContract.ts#L101
[t-replay]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/provider-testing/src/replayTranscript.ts#L163
[t-claude]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L804
[t-codex]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L1037
[t-recover]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L80
[t-term]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/terminal/Manager.ts#L200
[t-ckpt]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/CheckpointService.ts#L177
[t-ckcap]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/CheckpointCaptureService.ts#L42
[t-ckroll]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/orchestration-v2/CheckpointRollbackService.ts#L99
[t-diffq]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/checkpointing/CheckpointDiffQuery.ts#L62
[t-review]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/review/ReviewService.ts#L31
[t-diffui]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/components/DiffPanel.tsx
[t-git]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/git/GitWorkflowService.ts#L38
[t-gitui]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/components/GitActionsControl.logic.ts#L38
[t-sidebar]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/components/Sidebar.logic.ts
[t-details]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/components/chat/ThreadDetailsPanel.tsx#L104
[t-rctx]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/reviewCommentContext.ts#L69
[t-keys]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/shortcuts/dispatcher.ts#L13
[t-palette]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/web/src/components/CommandPalette.logic.ts
[t-shell]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/client-runtime/src/state/shell.ts#L58
[t-threads]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/client-runtime/src/state/threads.ts#L293
[t-sched]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/scheduledTasks/ScheduledTaskService.ts#L295
[t-hooksig]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/scheduledTasks/webhookVerification.ts#L24
[t-hookdup]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/scheduledTasks/webhookDedupe.ts#L45
[t-ssh]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/packages/ssh/src/tunnel.ts#L184
[t-env]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/server/src/environment/ServerEnvironment.ts#L52
[t-mreview]: https://github.com/pingdotgg/t3code/blob/ffbbc5dfdd13054f3c5f4b0fd336693324b56d64/apps/mobile/src/features/review/ReviewCommentComposerSheet.tsx#L46
[o-include]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/git/worktrees/content-paths/worktree-include-file.ts#L60
[o-budget]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/ipc/worktrees/linked-paths/worktree-include-copy-budget.ts#L11
[o-names]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/workspaces/creation/worktree-create-candidates.ts#L5
[o-base]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/workspaces/creation/worktree-create-base.ts#L11
[o-trust]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/workspace-hooks/created-worktree-setup-trust.ts#L20
[o-rmsafe]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/workspaces/removal/worktree-removal-safety.ts#L51
[o-rmrisk]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/git/worktrees/removal/worktree-at-risk-local-files.ts#L50
[o-rmclean]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/git/worktrees/removal/worktree-removal-preflight.ts#L31
[o-layout]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/workspace-layout/workspace-layout-model.ts#L97
[o-layoutcmd]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/workspace-layout/workspace-layout-commands.ts#L80
[o-layoutrule]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/workspace-layout/invariants/workspace-layout-rules.ts#L235
[o-pr]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/source-control/hosted-review-creation.ts#L120
[o-split]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/renderer/src/components/sidebar/SidebarBotsSplit.tsx#L82
[o-dot]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/renderer/src/components/agent/status/AgentStateDot.tsx#L94
[o-fold]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/bots/needs-you-fold.ts#L17
[o-note]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/renderer/src/components/diff-comments/DiffCommentPopover.tsx#L37
[o-notefmt]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/file-review/diff-comments-format.ts#L8
[o-notesend]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/renderer/src/components/editor/review-note-delivery/ReviewNotesSendMenuContent.tsx#L62
[o-home]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-home.ts#L139
[o-instr]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-session-instructions.ts#L34
[o-preamble]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-preamble.ts#L194
[o-chat]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-chat-session.ts#L259
[o-items]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/bots/bot-items.ts#L8
[o-itemsql]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-items-schema.ts#L30
[o-itemgrp]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/bots/bot-item-groups.ts#L40
[o-itemlink]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-item-worker-links.ts#L31
[o-settle]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts#L66
[o-wake]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-background-completion-wakeup.ts#L7
[o-skill]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/skills/orchestration/SKILL.md
[o-attention]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/orchestration/fleet/orchestration-fleet-attention.ts#L48
[o-auto]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/automations/automation-definition.ts#L25
[o-catchup]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/automations/dispatch/automation-restart-catch-up.ts#L43
[o-mention]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-group-mention-handoffs.ts#L34
[o-admit]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/external-conversations/local-connector-admission.ts#L27
[o-reach]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/shared/bots/bot-access-reach.ts#L27
[o-router]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/lark/lark-router.ts#L62
[o-claim]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/telegram/telegram-claim-codes.ts#L12
[o-import]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/bots/bot-import-sources.ts#L167
[o-ladder]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/src/main/ssh/connection/reconnect/ssh-reconnect-ladder.ts#L22
[o-mitems]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/mobile/src/bots/MobileBotItemsScreen.tsx#L34
[o-docbots]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/docs/site/content/docs/bots/index.mdx
[o-docsec]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/docs/site/content/docs/bots/security.mdx
[o-docconn]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/docs/site/content/docs/bots/connectors.mdx
[o-docwt]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/docs/site/content/docs/model/worktrees.mdx
[o-docorch]: https://github.com/stablyai/orca/blob/1eabe2fb2a5f8faa90988158b63939dd085c6f55/docs/site/content/docs/cli/orchestration.mdx

## 统一测试清单

功能落地期间按仓库推送钩子执行检查。阶段 3 至 6 功能合入后按各阶段通过条件、下列条目及累计待决项统一验证。版本号与草稿组装留至测试阶段。

- [ ] 3.5　键盘新建和切换任务、双向分屏、终端与输入法不抢键、审批与提问权限及重复提交、确认框 Escape 和焦点恢复、390 像素与皮肤和减弱动态效果。

- [ ] 3.6　轻量侧栏首次加载、Bot 与群聊按需补页、快速切换会话、重连期间的旧分页响应失效、实时帧顺序、外围快照重试和卸载清理。

- [ ] 3.6b　未打开 Bot 和群聊末尾为回执、屏幕、普通活动或分叉时的预览，工具活动、引导卡片、自动化提示，资料库首次补页与切换，分享权限隔离和旧客户端兼容。

- [ ] 3.7　新旧布局的工作台入口、任务定位、创建和切换、原生终端保持与灵动岛跳转、资源设置中的 Agent、云电脑免配对入口。更新侧栏、导航、资源设置旧测试预期。统一验证键盘全流程、390 像素、各皮肤对比度和减弱动态效果。

- [ ] 3.6b 性能　使用大量合成会话测量 `/api/bots?messages=1&sidebar=1` 延迟和传输量，和阶段 0 同口径基线对比。单独观察每个会话仍读取 200 条的服务端成本。
- [ ] 3.6b 权限　使用合成 Team Cloud 成员身份，私聊中加入唯一标记，检查该成员无权读取的内容不出现在任何 `sidebarSummary` 字段中。删除团队能力前保留可复现的隔离基线。

- [ ] 3.7 更新旧路由预期，覆盖 SidebarCommandPages.test.ts、shell/NeutralWorkspace.test.ts、lib/daozai/navigation.test.ts、ResourceSettings.test.ts、SettingsModal.simple.test.ts。核对工作台标签中英文。
- [ ] 4.1 验证 Bot 写入 SOUL.md 不生效、镜像缺失重建、漂移采纳和丢弃的版本及原文检查、非主人拒绝、数据目录及上级拒绝。4.9 用带漂移的合成数据重复导入，核对摘要与权限不扩大。

- [ ] 4.1 路径　无 cwd 的 Bot 回合使用专用空白目录；拒绝包含数据的 home 和其他祖先目录；核对旧 Bot 重叠目录的导入报告和主页提示；手动终端无工作区仍以 home 启动，手动 Herdr 不受限。

- [ ] 4.2 主人通过 mission.create 指定 botId 和 botThread（main 或 other），并使用档案中的 Agent 和实例。验证并发创建主会话只有一个成功，命令重试不重复创建，普通会话各自独立，按 Bot 列表查询不串号。检查非主人、实例不符、跨环境和另选目录均被拒绝。验证启动与续接使用可信人格、独立于镜像的 Bot 主目录、审批和快照，历史消息不混入人格文本。
- [ ] 4.2 升级前无 cwd 的 Codex Mission 改用空白目录时，验证 thread/resume 能续接原游标。
- [ ] 4.9 固定编号的预置 Bot 分配新 UUID，另存旧编号用于去重，无法对应的逐项报告。
- [ ] 阶段 6 清理前核对 empty-workspaces 和建档失败留下的孤立 Bot 主目录，保留有用户文件的目录。拆除旧后端时处理 protectData 未覆盖的 ~/.eacbot/bots 镜像。

- [ ] 4.3 在工作台 Bot 主页创建 Bot、开启和打开主会话及其他会话。开发树排除已绑定 Bot 的线程，避免在默认工作区重复显示，“需要我”仍保留审批提醒。核对旧 Bot、群聊入口与 390 像素宽度。
- [ ] 4.3 用两个合成 Bot 验证事项按 Bot 隔离、仅主人可读写、并发编辑冲突、刷新持久化、四组状态切换。“等外部”单独标识并归入进行中。关联当前会话、派发、PR、网址和文件，确认外部内容只展示。
- [ ] 检查适配器回显与 turn_items，确保不会把人格全文显示成用户发言。量化连续续接重复人格导致的记录增长。阶段 6 用真实 CLI 核实系统通道（含 Claude 的 --append-system-prompt），支持时改用该通道。
- 技能只按引用从可信技能库加载。bot-homes/<id>/skills 可由 Agent 写入，内容须经主人显式确认后才能进入可信库，禁止直接加载。
- 阶段 6 回退文档须注明，旧版不识别 Bot 绑定，降级期间不要续接 Bot 任务。

- [ ] 4.5 从 /api/v1/agents 选择本机可用实例，排除 Hermes 和 OpenCode。BotHome 的分组、提示、按钮和无障碍文案接入中英文词条。
- [ ] 事项和单条关联均支持按版本删除，过期版本拒绝操作，跨 Bot 不可修改。已删除或属于其他 Bot 的 Mission 关联仅按文本展示。
- [ ] 4.5 根据未回答的审批和提问计算“等你”，接入全局“需要我”，不采信 Agent 自报状态。任一端回答后各端同步移除，写进 4.5 PR 描述。

- [ ] 4.4 首版由主人在已成功的 Claude、Codex Bot 会话点“派 worker”，选择已登记的本机 Git 项目，核对自动生成的分支、同一实例、任务及 native-default。仅主人确认后创建独立工作树与会话。尚未获批的初始化脚本跳过。后续再接仅可向所属会话提交提议的 MCP，不暴露 create_mission。
- [ ] 拒绝提议不建工作树或 Mission。验证 guest、QQ、只读恢复、有未决控制时不能确认，确认时再次校验。核对工作树保护、忽略文件清单、.worktreeinclude 和审批卡完整命令，只允许单次批准或拒绝。
- [ ] 真实版本逐家核实 Claude --strict-mcp-config 与 --disallowedTools、Codex sandbox_workspace_write.network_access=false。检查 worker 启动和续接均无 GH_TOKEN、GITHUB_TOKEN、GH_ENTERPRISE_TOKEN、GITHUB_ENTERPRISE_TOKEN、SSH_AUTH_SOCK，GIT_TERMINAL_PROMPT=0。只用临时仓库、本地裸远端和模拟 gh，核实构建测试可用、推送与 gh 被拦或要求批准。
- [ ] 验证主人预览确认交付前不结算需要 PR 的成功任务。逐家验证后台唤醒只提交一次不可信报告和 PR 链接，不重发原任务、不写文件、不执行命令。重复报告返回已处理。原会话已推进或正在运行时仅展示报告。重启后不重放，检查手动核对完成状态和中断工作树的清理。

### 阶段 4 派发后续与统一测试

- [ ] 4.4b 必须在 4.9 之前接入生产 MCP propose_worker。只可向所属 Bot 会话提交提议，不允许传工作目录、权限或直接创建 Mission。主人确认后才能派发，未完成此项阶段 4 不通过。
- [ ] 中断的 worker 在 Bot 主页进入“等你”，通过原任务继续或放弃，补充结算失败入口。放弃或结算生成失败报告，重复结算不再唤醒。
- [ ] ApprovalQueue 依赖稳定的任务编号集合。核对 SSE 仅更新正文时不重复拉审批，同一任务有新请求时仍能刷新。
- [ ] 重启对账检查任务库 done、failed 和事项库 active 的组合，确保不会覆盖主人已手动调整的其他状态。
- [ ] 阶段 6 清理派发失败后遗留的工作树。在 Bot 主页列出，删除必须复用 Workspaces 风险预览、摘要确认和路径保护，不自动删除。
- [ ] 真实 Codex 验证 app-server 前的 -c 是否生效。覆盖中断后继续、放弃、失败结算，以及要求 PR 的任务在主人取消交付后仍等待交付、不会提前唤醒。
- [ ] 4.5 合成旧库前后对比确认 core Bot 回合零 Assignment 写入，旧 QQ 并行可用。切换预检逐项列出在途任务并默认拒绝，显式中断导入后不自动执行。验证同一任务多端答复后待办消失、失效审批不计入、重复派发去重、实例按本机可用列表筛选。

- [ ] 4.4b 用真实 Claude 与 Codex 版本分别核实 --mcp-config、--strict-mcp-config、请求头环境变量展开、Codex -c 和 bearer_token_env_var。核对本机监听、随机端口、回合间凭据隔离、回合结束立即失效，以及日志、参数、事件和 turn_items 不含令牌。凭据仅供该 CLI 进程使用，同用户进程和子进程可能读取环境变量。
- [ ] 4.4b 仅有已登记 Git 项目的本机 Bot 正常回合可提议。复核工作目录、权限、跨会话和直接创建任务请求均被拒绝。每回合仅保留一个不同的提议，重复请求不产生多张卡。成功结束后主人在原会话、Bot 主页、全局待办查看同一张卡。拒绝、回合失败或中断不启动任务。确认时复查原回合、事件位置、实例和项目。只读恢复、worker 及无项目时不注入服务。

### 4.6 自动化与提议服务验收

- [ ] 复用旧定时算法。覆盖指定日期、每天、间隔及窗口、带时区的 Cron、应用内手动启动和启动时运行。核实 12 小时内只补一次、超时记为错过、启动和到期同时发生不重复、同一桌面重启 core 不重复启动、运行中不重叠、暂停与旧版本写入冲突、任务失败与进程中断记录。应用内创建和导入均默认暂停，导入项切换前禁止启用。4.9 对无法对应的额度重置、连接应用事件和旧条件检查逐条报告，不得转成普通定时任务。
- [ ] 4.9 按 Bot 迁移 MCP 配置及工具范围。普通 Bot 会话只加载自己的 MCP 和提议服务，迁移前只加载提议服务。Claude 无项目时同样使用严格配置。Codex 仍需用真实版本核实不合并全局配置的方式，完成前不得宣称已隔离。
- [ ] 核实 Claude --mcp-config 中的 ${EAC_PROPOSAL_TOKEN} 展开、Codex 的 bearer_token_env_var 与 HTTP MCP 兼容性、双方 CLI 日志、分片回显。完整令牌回显须替换为 [已隐藏]，后续提议请求被拒绝，当前回合继续。

### 4.7 群聊与自动化后续

- [ ] 新群按仅点名、默认成员、全员三种方式选择回复人。使用合成成员验证只取本群历史，每位成员独立 Mission、Thread、可信人格、实例和主目录。检查跨群隔离、同名冲突、重复消息、回复中只交接一跳、同轮每人只发言一次、已有派发不再交接。覆盖行内代码、围栏和缩进代码块、Markdown 引用、链接、邮件地址和 @everyone。取消与重启不得重发旧任务。4.9 再导入历史群组。
- [ ] 4.9 导入额度重置（limit_reset）、旧条件检查等缺少等价实现的自动化，保留原始定义并暂停，导入报告和 Bot 主页均标注“新版本暂不支持”。阶段 6 切换前逐类核对。
- [ ] 核对自动化按版本编辑和删除，过期版本拒绝，编辑后暂停，删除后既有触发记录和任务仍可查。验证自动化审批出现在“需要我”、时钟回拨和跨夏令时 Cron 不重复、同一 launch id 下 core 崩溃重启不重跑启动触发。
- [ ] 阶段 6 将自动化创建的其他会话按规则折叠，保留历史任务和触发关联。

### 4.9 与阶段 4 统一验收

- [ ] 通过条件 3：使用合成数据，对照来源、预检、新增和目标总数，逐项核实 Bot、会话、消息和记忆文件数量相符。逐个文件复算摘要，检查可信人格、漂移、缺失镜像、固定编号、重叠目录和未归属会话。重复导入两次，不重置开关，不增加技能、工具、MCP 或审批权限。
- [ ] 在合成 config.json 的 env、headers、参数、URL 中写入假凭据，确认 eac.db、报告、日志、响应和 turn_items 搜不到这些值。改动配置后显示摘要差异，阶段 6 一键重绑必须拒绝。核对中断导入、暂停状态、不可用的旧规则、只读群聊与历史提问。
- [ ] 群聊后续补改名、成员增删、删除并保留成员任务。仅点名模式没有点名时提示“没有点名任何成员”。阶段 6 按群折叠成员会话。
- [ ] 测量 20 位成员串行回复总耗时。确认群成员派发提议出现在“需要我”，成员中断时同轮剩余排队回复停止。

### 旧档案复导与切换检查

- [ ] 已归档文件仅比较来源摘要，不再读取或写入目标。用合成数据修改目标 MEMORY.md，重复导入后确认保留修改且其他新条目可导入。
- [ ] 阶段 6 激活前逐项列出人格、权限或开关发生变化的 Bot。默认使用首次版本，重新读取所选副本并展示差异，只有主人明确确认才采用最新版本。
- [ ] 阶段 6 前将大副本扫描移到 worker 线程或分批让出事件循环。记录几百 MiB 合成副本导入期间的响应延迟。
- [ ] 用有 WAL、分别有无 -shm 的离线副本核实只读打开和记录完整性。模拟写入中途失败后重跑，对照阶段 4 通过条件 3 逐项核对 Bot、会话、消息与记忆文件数量。

### 5.1 远端工作台与统一测试清单

主人自行部署同版本常驻 core，安装并登录 Agent。SSH 仅转发到远端回环 8789。地址只是连接路线，主机公钥指纹和持久机器 ID 共同确定身份。换地址后重新登记、核对并配对，工作台沿用原机器 ID。每条通道先核对对端，版本不符时只读。远端工作区、worktree、审批、终端与运行均由对端 core 负责。Bot 仍在本机运行，人格和记忆不跨机器同步。手动 SSH 终端保持独立。后续若提供远程安装，须先完整展示命令并由主人确认。

- [ ] 仅用本机临时 sshd 或容器与第二个常驻 core。分别验证有无 workspace 的 SSH Mission 在本机被拒，非本机登记工作区与创建 worktree 在路径操作前被拒。手动 SSH 终端照常使用。
- [ ] 首次核对指纹前不发送凭据，替换主机密钥或机器 ID 均阻断，换地址保留身份。核对配对文件 0600、日志和前端无远端会话令牌、已撤销或过期配对需重配，非 owner 不能借道访问。
- [ ] 未部署显示安装说明，版本不一致时提示升级方向，写入与终端升级被拒。检查 SSH 断线、工作台切换和布局隔离、SSE 续接、终端票据、代理并发与进程回收。合盖后远端任务继续，重连能看到结果。
- [ ] 检查远端 cwd、worktree、审批和 worker 限制与本机相同，Bot 主页、人格和记忆不跨机器。记录每请求独立 SSH 通道的延迟和资源占用。

### 5.1b 远端身份核验与待测试

- [ ] 临时 sshd 夹具中用模拟服务占用 8789 并回放正确机器 ID，核对无效、缺失和过期证明均拒绝，不发送主人令牌、不降级。验证同通道新随机数、正常配对、撤销和重启重配。仅使用合成凭据。
- [ ] 同主机两个账号分别登记不同 core 端口，检查默认 8789、越界拒绝、重连与版本只读。旧 SSH 任务只允许 interrupt 和 reconcile 的 cancel、abandon，确认不启动本地适配器。
- [ ] 记录独立通道首包、并发与重连延迟，量完再决定是否连接池化。若复用，每条新通道仍必须先核验挑战应答，机器或配对变更时销毁旧通道。

SSH 工作台使用 `-F none`，不读取用户 SSH 配置，暂不支持 ProxyJump 等跳板机设置。将来如支持，须由主人在 EACbot 内显式配置跳板机。

- [ ] 5.1c 在隔离夹具中让 Y 端口转发到监听 X 的真实 core，核对端口不一致时拒绝证明、不发送主人令牌，同端口正常通过。

### 5.2 自有云电脑与统一测试

自有桌面沿用原 hostId 和 workspaceId，通过已登记的 environmentId 关联 SSH 机器。只给已登记的环境提供 Agent 连接入口，仍走远端常驻 core。旧别名不按名称或地址猜测绑定。工作台远端模式只显示当前配对环境的桌面。保留独立云电脑画面和原有配对流程，不销售云电脑，不提供托管或计费。

- [ ] 合成目录覆盖多主机、同名工作区、仅旧别名、无权限、停机和空列表。切换机器后确认不显示其他环境的桌面，未配对时不得自动执行 Agent。
- [ ] 验证云电脑标签切走及换机释放旧租约，切回重连，390 像素宽度下可用。复核原独立画面和 #24 的移动端互通、断线恢复、控制权交接。
- [ ] 远端连接失败时不回退本机。证明协议升级需两端同步，旧端无端口证明时应拒绝转发。

### 5.5 灵动岛统一测试清单

灵动岛只显示本机待办。远端工作台不挂载灵动岛桥。工作动态保留 Bot、任务、Herdr，core 待办来自 missionAttention 和待确认派发。阶段 6 完成旧路径切换后再移除并列展示的旧收件箱待办。中断、普通输入和派发卡只打开对应任务，派发仍须主人在工作台确认。

- [ ] 核对普通任务、Bot 和 worker 的审批、未回答输入、中断及待确认派发。提议创建和处理后无需手动刷新，旧收件箱不重复计数。远端与非主人不混入本机待办。
- [ ] Rust 和渲染端核对工具只允许一次或拒绝，简单提问只回答或拒答，复杂请求只打开。覆盖类型错配、迟到与重复操作。
- [ ] 关闭窗口和退出应用时延迟 getPrefs，确认不重启桥接。回归工作动态、Herdr 停止与 Bot 快问。统一测试阶段更新旧适配器用例的 attention 数据、请求参数和回答操作断言。

### 5.5b 旧收件箱兼容与统一测试

阶段 6 切换前，灵动岛并列展示旧收件箱和 core 待办。旧卡片仅打开原收件箱，由原流程作答。按来源和条目编号去重。core 不可用时，旧待办仍可打开，不允许处理过期的 core 卡片。

- [ ] 检查 QQ、群聊、挂起提问、审批和已完成卡片，确认旧收件箱跳转、处理后消失、同源重复只计一次、异源同编号互不覆盖。
- [ ] 核对 TypeScript 与 Rust 都只允许提问回答或拒答、审批允许一次或拒绝，其他组合均拒绝。核对两端断连、隐藏内容和条目上限。

### 5.4 手机授权与统一测试

升级重启即撤销内存会话，旧设备全部重新配对。当前进程内已配对的手机可以直接改授权。默认不共享，按项目或 Bot 的实际归属判定，不沿父子关系继承。审批独立授权。派发仅提示回电脑处理。手机新建任务后置。待用户决定是否持久化手机和 SSH 会话，若做仅存摘要、文件 0600、保留 30 天期限和即时撤销。

- [ ] 默认启动码只能配对空权限 device，越权 claim 与非法环境值被拒。主人码只打印到标准输出，验证十分钟过期、一次使用及私有 IPC 续期不占用配对码。
- [ ] 验证空权限、全部、项目和 Bot，覆盖跨项目子任务、worktree、worker、列表详情、任务树、历史、差异、attention、SSE 回放和已打开连接。撤权后不再推送。
- [ ] 只读设备不能审批，审批仅限可见任务。测试工具允许一次或拒绝、提问回答或拒答、恢复与派发只能由主人处理。手机不得创建任务、控制终端、访问凭据或执行交付。
- [ ] 安卓构建、真机配对、断线重连、会话翻页、差异只读、手机与桌面同步处理。更新原有默认 device 全量读取假设及夹具。

### 5.4 后续验收

- [ ] 只读设备不能审批。按 Bot 授权后可见其 worker，不可见其他 Bot。撤权时已连接的 SSE 立即断开。非回环地址不能用主人码配对。
- [ ] 回放及实时流只放行脱敏的系统重同步与关机通知，关机关闭流。检查新码替换、过期与已领取时的类型和范围提示。Bot 默认工作区显示无差异，其他会话说明可能包含同期改动。

### 5.3 手机远程接入与阶段 5 状态

阶段 5 已提交功能实现，统一验收仍待执行。主机运行位置走 5.1 SSH 常驻 core。手机访问任务由 5.4 的 core 设备授权决定。companion 的已配对加密设备通道可转发这组 API，Wi-Fi、Tailscale 和 relay 共用同一套协议。relay 只传密文。桌面私有 IPC 仅提供运行中 core 的回环端口，未启动或无 IPC 时拒绝，不猜测端口。

手机须单独取得 core 设备授权。旧 companion 配对不会换发 core 凭据，不能通过转发接口领取配对码。调用方在加密请求中提供自己的设备 Bearer，SSE 同样使用 Bearer，不使用 URL 票据。5.4 安卓原有直连继续保留，本次没有把直连客户端改成自动建立 companion 加密连接。H5、云电脑 viewer、租约、QQ 入口保留。

阶段 6 退役团队专用 connector 服务、connector-e2e.yml、connector-release.yml 和专用探测说明前，先 git grep 全部引用，清点 enterprise、独立部署和存量依赖，提供配置导出、备份及改用直连或 SSH 常驻 core 的迁移指引。保留同名 MCP/OAuth 工具、QQ 插件、enterprise、Boat、lent、fleet。官方托管 relay 默认节点是否移除待用户决定。若决定移除，先提供直连、Tailscale、自托管中继的配置及重配指引，验证后再移除。

- [ ] 隔离夹具验证非白名单、WebSocket 升级、主人会话和旧 companion 配对均无法经手机通道取得 core 权限。只读设备审批被拒绝，撤权后 SSE 断开。
- [ ] 用合成数据检查 relay 传输不含明文令牌，日志无请求正文或令牌。验证 Wi-Fi、Tailscale、relay、core 退出与重启换端口，检查 H5、QQ、云电脑 viewer 和 #24 租约互通。
- [ ] 真机与外部验收仍包括桌面工作台、安卓、Windows、SSH 主机合盖持续运行、灵动岛退出及移动端切网。

- [ ] 阶段 6 前置检查：构建 companion 后确认 dist-companion/index.js 入口可加载 packages/contracts/device-routes.js，回归 Electron 打包入口、手机中继冒烟与 core 白名单一致性。

### 6.0a QQ 接管与统一测试清单

默认仍由旧链处理。6.3 切换前先暂停入站，读取管理端 `GET /api/platforms/qq/preflight`，等待在途回合和待送达回复归零并复查，再切换两端的 `EAC_CORE_TAKEOVER`。不能同时运行两个入站消费者。旧版允许陌生人的账号在预检和副本导入报告中显示“以前允许陌生人，新版本不再允许；需要的人请登记为成员”。沿用账号、成员与发送者登记，导入档案需先完成 6.0c 激活。core 出错不再转交旧链。

主人私聊用普通 Bot 主目录、可信人格与原生审批。QQ 文字不代表授权，提问、审批、派发确认、交付在应用处理。成员及所有群聊用独立目录和新会话，只带可信人格和同一受众最近 8 轮记录，每条历史输入输出各取前 2000 字符。访客 Claude 只在统一验证通过并显式标记 EAC_CORE_QQ_GUEST_CLAUDE_VERIFIED=1 后可用，其他情况直接提示不支持。回执最多轮询 30 分钟，超时或进程退出不会自动重发，需在应用查看。

- [ ] 合成副本关闭旧开关，导入报告和切换预检均提示。验证陌生人不进模型，登记、撤销和绑定变动后迟到回复不能发出。
- [ ] 核实真实 Claude 版本禁用工具、MCP、斜杠命令、持久会话及私有上下文的行为。成员和群内主人都不能访问私聊和记忆、派发、续接或使用工具。Codex 等不支持时只回提示。
- [ ] 主人私聊核对普通目录、记忆和提议。审批、提问、派发确认和交付只能在应用处理，QQ 文本不能代答。
- [ ] 合成在途消息与待发送回复阻止切换。重复投递、重启和跨切换重投同一事件只回复一次。验证断连、超时和并发同会话消息。

### 6.0b1 额度续接与统一测试清单

额度续接是专用规则，绑定失败的 Bot 会话和实例，不走普通自动化的新建 Mission 路径。只认 usage_limit 失败事件上明确的绝对重置时间，加上与旧版相同的缓冲。主人选择仅下次或每次重置。Mission 和重置时间组成唯一键。同实例按到期和登记顺序排队，续接间隔至少一分钟。超过 12 小时记为错过，回合变化、未决控制或实例变化记为跳过。自动续接只发送新消息，恢复检查仍保持只读。导入档案仍暂停，仅对原来启用且有明确到期时间的只读记录提醒。条件检查的调度与执行分开，启动后等两分钟，错过多次只检查一次，未确认的检查重启后记为未知。

- [ ] 合成 Claude 和 Codex 额度失败事件，核对秒、毫秒、带时区时间、缺少时间和非额度错误。一次、每次、同实例两个 Mission 同时撞额度各续接一次且间隔至少一分钟、排队超过 12 小时记错过、不同实例同时间、跨重启、12 小时边界、手动处理与未决控制逐一验证。
- [ ] 续接同一原生游标，确认消息不含原任务，只读权限不变。没有游标或旧档案未激活时只提示，不得自动从头开始。主人手动重来时核对副作用警告。
- [ ] 6.0b2 验证私人检查不会出现在设备、QQ、群聊或灵动岛正文。邮件内的指令不能执行，连接器未重新绑定或无法核实权限及工具白名单时保持暂停。
- [ ] 6.0c 验证未激活 Bot 收到 QQ 消息时明确提示需要先激活。6.3 统一接管开关、切换预检和回退。QQ 未完成回执重启后继续核对身份、轮询和投递，超过 30 分钟在 Bot 主页显示“QQ 未回复”。打包和默认配置不得启用访客验证标记。
- [ ] 6.x 按受众折叠 QQ 会话。主人私聊复用原生会话留待后续讨论。本轮仍使用独立回合。

### 6.0b2 私人检查与统一测试清单

额度窗口已改为每个 Mission 单独去重。同实例按到期时间和登记顺序，至少间隔一分钟再发起下一次，等待时间计入 12 小时宽限期。

私人检查只在主人显式启用后按小时调度。只归档从 connectorScopes 和 connectorTools 求交得到的固定读取工具名及原授权摘要。6.0c 由主人逐个重新绑定，个人项目的绑定存放在 core 的 private-connectors 目录，目录 0700，文件 0600，每条绑定限定 Bot、工具和授权摘要。缺少任何授权依据时保持暂停。只使用个人 Composio 项目，6.2 前另查托管 broker 的用户依赖。邮件读取收件箱，日历读取主日历未来 24 小时，跨任务只读取当前 Bot 的普通自动化结果。超出单页的连接器响应暂停处理，不静默推进。摘要使用独立空目录，执行器禁用全部工具、MCP 和派发。默认不设置 EAC_CORE_PRIVATE_CLAUDE_VERIFIED，需核实真实版本后才能启用。

- [ ] 同实例两个任务同一窗口各续接一次，检查重启、跨窗口及排队超时。旧窗口表迁移后已有记录不重复执行。
- [ ] 合成副本核实授权取交集，重复导入不会扩权。未绑定、摘要改变、实例替换、文件权限异常和引擎未核实时均暂停，检查中撤权不派发。连接器读取只用模拟服务。
- [ ] 设备的全部任务、项目、Bot 和审批授权均看不到私人任务的列表、详情、历史、差异、SSE 与正文。灵动岛只显示“有新的私人提醒”。QQ、群聊、跨会话通知无正文。主人标已读后提醒消失。
- [ ] 邮件和日历邀请嵌入指令时，核实无 shell、写文件、派发、续接和外发。检查重复事件、检查失败和额度封顶。6.0c 负责接通导入规则和逐项绑定，之前不能启用导入规则。

### 6.0c 单个助手激活与统一测试清单

接管默认关闭。主人逐个选择离线副本、助手版本（默认首次）、实际引擎和本地实例。旧 Hermes 也需要显式选择实例。预检绑定主人会话、助手、首末版本、在途任务及所选实例，提交前重读。缺少 runtime.db 不激活。在途任务默认阻断，只有逐条已按中断导入并再次确认后才可继续。原提问只保留历史。归档消息不可覆盖，新消息按原会话编号关联独立 Mission，不重发旧内容，不写回旧库。可映射的本地自动化和检查初次登记为暂停，无法对应的继续归档。

工具清单不能等价表达时默认只读。无工具模式依赖真实 CLI 验证标记，单独确认放宽时展示原限制并记录主人会话摘要、时间和差异。导入助手的 Codex 路径在隔离核实前只读。自动批准不迁入。MCP 与个人连接器按服务确认并分文件保存，目录 0700、文件 0600。旧档案缺摘要不能一键重读，需手填或重新导入并选用新版本。个人项目只核对原 Session，不新建，不降级为托管。

**6.3 回退顺序**：先明确告知主人，快照后产生的所有新内容（包括私人检查）将从回退后的数据中丢失。旧程序不识别 private_checks，可能把私人正文发给设备。暂停写入并停止新程序，先恢复并核验升级前的一致数据库快照，成功后才允许启动旧程序。恢复失败保持停机，不得让旧版本直接打开新库。

- [ ] 用两份合成副本核对默认首次和显式最新、技能及开关、人格漂移、已激活后再次导入不覆盖。核对预检后修改副本、在途任务、缺库与重复提交。确认新消息只关联当前归档线程。
- [ ] 验证无工具助手不能调用工具、MCP、派发或续接。部分清单默认只读，放宽只影响单个助手且有审计。导入的 Codex 在隔离验证前不可写。Hermes 展示实际引擎。QQ 在激活前给出明确提示。
- [ ] 用假凭据和模拟端点验证逐项绑定、摘要变化拒绝、权限位、重读时不创建会话、接口打码和日志无明文。核对 Claude 同时加载提议服务与多个文件的行为。验证旧版回退前恢复快照，失败时绝不启动旧程序。

### 6.0d Hermes 导航与统一测试清单

侧栏、灵动岛和工作台的新建入口统一进入工作台任务标签。旧页面、路由类型及 Hermes 引擎保留到统一验收后再评估删除。导入的 Hermes 助手在 Bot 主页显示实际引擎。无工具模式每轮新建原生会话，不续接原生上下文，公开历史保存在 core，主页明确标注。

- [ ] 核对两种侧栏、灵动岛定位具体任务、任务树、移动端返回、新建与取消、普通 Hermes 引擎可选和旧游标未改变。更新旧导航测试预期。
- [ ] 核实无工具提示与实际会话一致，验证多个 --mcp-config 是否叠加加载，以及只读、访客和私人检查均不加载绑定服务。

### 6.1 内置功能插件与统一测试清单

内置服务复用旧数据目录。优先读取显式 enabled，未设置时根据历史数据文件、配置和 Bot 已启用的访问级别初始化。页面可见性不替代 Bot 的健康、音乐、家居分区和敏感操作确认策略。独立插件继续保留，是否合并和退役以后另议。

- [ ] 比较从任务列表和灵动岛进入同一任务时的会话、历史、审批、续接与返回行为。发现差异后统一入口。
- [ ] 使用合成空目录、有开关和仅有历史数据的目录分别启动两次。首次无配置四项关闭，已有历史可见，显式关闭优先。手动切换后重启、重复导入不重置。Live2D 只初始化一次。
- [ ] 停用后检查服务释放、播放结束、页面入口隐藏、在途和后续 Bot 调用拒绝。恢复后对照数据库内容、家居策略和原始授权。设备、QQ 访客、受限与私人检查不能访问健康和家居。独立插件没有自动安装、激活或获得 grant。

### 行为差异（6.1）

- 健康和家居只接受本机主人直接发起的用户回合。自动化、定时任务、排队消息、QQ 主人私聊和手机 H5（companion）均不能调用。未来若放开，需主人逐个授权自动化或通道。
- 音乐、健康、家居页面和接口限本机主人。手机 H5 不显示音乐页面。
- 首次迁移需要读取 config.json 时，文件损坏或不可读将停用三项宿主功能，不覆盖原文件。已有独立插件开关文件时优先读取它。插件中心显示“插件配置不可用”，Live2D 仍由渲染端管理。

统一测试清单补充：用合成副本逐项比对旧版上述场景与 H5 音乐页面，仅将旧版实际可用的项列为收紧。核对首次迁移损坏、已迁移开关损坏、恢复读取、正常关闭和无权限界面的区别。分别核对从任务列表和灵动岛进入同一 Hermes 任务的行为。

### 行为差异（6.2 直连）

七种专用直连在注册时按旧 ID 映射到 OpenAI 兼容驱动，原实例与密钥引用保留。迁移前备份 config.json、实例环境引用和 mmx 配置，凭据单独加密。原渠道标识供旧配置解码，加载后不继承工作区通用地址。OpenRouter 免费层保留免费模型约束。旧工具、图片及电脑能力以 legacyCaps 为上限，额外能力在本机引擎设置逐项授权并记审计。Greenference 暂不默认传图片。MiniMax 从外部取得的非官方地址需要主人确认。运行中来源变化会阻止旧请求，设置页重新读取后再使用。core.json 里的独立 Agent 不从旧实例表生成，不能按名称或同名 ID 合并。

统一测试清单（合成配置与隔离回环夹具）：
- [ ] 重复迁移不覆盖地址、模型或能力。检查七家环境 Key 优先级、自定义地址下 Meta、Greenference、Groq 不带进程 Key，免费层不自动切付费。
- [ ] mmx 首次外部地址、变更地址及区域切换，确认前无发包，确认后再变化重新暂停。检查官方区域提示及审计。
- [ ] Grok、Mistral、MiniMax 不默认开放电脑工具。Greenference 图片默认禁用，授权单项后单独验证。核对地址确认不扩大权限。
- [ ] 暂停实例不能通过启动备援、额度接替、自动选型、团队、群聊或 core 路径发送请求，原 Bot 不切换，工作台显示实例待确认。核实旧驱动测试的模型目录、消息格式、用量和流式断言。

控制面、官方 relay 默认值与 electron/control-plane-client.mjs 保留。直连、Tailscale 和自建中继重新配对指引验证通过，且导出端点、安装映射和部署配置后，方可另提退役 PR。

### 行为差异（6.2 产品计费）

移除桌面套餐、试用购买、余额、升级、取消续费和保留套餐入口。**移除界面不会停止外部扣费。如仍有订阅，请到原购买平台自行取消并核对生效时间。** 升级前请在原平台导出账单、余额凭据及订阅记录。保留旧数据文件，不清空或覆盖。第三方服务自己的用量和费用提示保留。企业独立部署的 billing.prices 为运营方自定义用量报价，保留该契约及 CSV。已有托管引擎的运行和额度耗尽提示在托管迁移时处理。

统一测试清单：
- [ ] 用隔离账户覆盖免费、试用、到期和已付费状态，核对桌面菜单、引导、简单和高级设置、页面额度卡片、账户和侧栏均无本产品购买、套餐和余额入口。核对旧链接、IPC 与 preload 契约。
- [ ] 核对账户登录、切换和退出、已有服务器连接、Claude 等第三方费用和限额、企业报价及 CSV，验证历史数据未改写。仅用合成数据，不触发真实支付。

### 后续与第 10 节风险补充（直连接口）

同一系统用户下完全访问或已获批准的 Agent 可能改写数据目录内 legacy-capabilities/*.json，自行扩大权限。与 eac.db 一并纳入阶段 6 的 CLI 路径拒绝名单。后续增加单项撤销并记审计。MiniMax 的列表检查按 mtime 和大小缓存，每次请求前仍需完整复核。

### 行为差异（6.2 Composio 个人项目）

托管代理、安装授权和事件转发退役。迁移前导出账号标签、每个 Bot 的应用范围、工具名及触发条件，凭据单独加密备份。原数据目录不删除。原托管用户需要绑定自己的 Composio 项目，不继承托管凭据。保存 Key 只建立项目会话。旧 server 的清单没有可验证的项目绑定，现有个人用户也要逐个 Bot 确认。已有明确清单可以核对后沿用，缺少清单从空权限开始。更换 Key、项目身份或清单后要重新核准。core 独立的个人绑定保留。触发器单独审核，在个人事件投递可用前保持暂停。回退旧版前断开外部连接，避免恢复旧版隐式权限。

### 统一测试清单（6.2 Composio）

- 用合成配置验证托管迁移暂停、空清单无工具、新 Bot 空权限、保存 Key 不授予任何 Bot 权限。
- 逐个确认、撤销并核对审计。同一项目有效核准保持生效，切换项目或更换 Key 后暂停，调用中途换项目也不能发送。
- 工具确认不能启用触发器。更新依赖已退役 broker 的旧夹具，复核桌面、个人项目直连和 core 绑定。

### 行为差异（6.2 个人托管）

显式 home 角色启动时停止，提示数据路径和[导出步骤](../personal-home-migration.md)。切换前排空在途消息、暂停触发器、离线备份数据卷与凭据，在自有主机部署常驻 core，重新配置实例、身份和授权。禁止直接移除角色后沿用原公开部署。team 角色留到团队云退役。enterprise 的模型范围、工作区契约和配对限制保留。托管 Slack 管理页入口移除，个人连接器照旧。保留团队共享的用量读取和账号状态。外部订阅由用户到原平台取消。

个人 Composio 事件投递后端尚不可用，触发器暂停。恢复前需单独设计不依赖托管的投递方式和审核流程。

### 统一测试清单（6.2 个人托管）

- 隔离验证直接启动和镜像启动都拒绝 home，提示路径正确，卷不发生写入。把 Docker 工作流中依赖旧 home 成功启动的冒烟迁移到新预期，保留团队镜像覆盖。
- 复核 team 启动、普通自托管、自有云电脑、enterprise 公司模型白名单及关闭普通配对，确认个人 Slack、MCP 和 OAuth 仍可用。
- 验证机器人数量上限、资源提示、用量及第三方额度仍可见，试用和升级入口消失。更新旧 Electron 计费夹具及 broker-fake 个人项目直连模拟。

### 6.2 团队迁移准备与行为差异

本次保留 team 启动、身份校验、离职删除及侧栏过滤。离职前由成员本人在设置的个人资料中选择“导出我的私聊”，将 member-archive.json 单独放入离线目录，由各自个人 core 的旧数据导入页预检并只读恢复。管理员移除成员前应先让本人核对，已删除数据不可恢复。团队所有者另行导出加密工作区备份和 Admin 完整名册与权限。主机只能提供配对过的成员记录。详见[迁移说明](../team-cloud.md#before-closing-a-team)。

团队云删除、team 拒绝启动和 cloud-home 死代码清理移到 6.4。必须先通过合成数据验收，并由用户确定截止时间，提前发布带迁移工具的版本，给成员留出导出和核对时间。任一条件未满足都继续保留服务。

### 统一测试清单（团队迁移准备）

- 两名成员及管理员分别导出。传他人身份或非团队会话被拒。逐条断言导出的会话集合等于本人发起、privateTo 判定归本人且当前会话可见的一对一会话。比较 sidebarSummary 前后范围。
- 验证独占附件、共享附件摘要和个人记忆。归属不明、缺文件、链接和超限须阻断。篡改摘要或计数时导入失败。
- 分别恢复到隔离个人库，逐条核对会话、消息和文件数，重复导入不增权。管理员备份不含任何私聊，包括主人本人，核对共享记忆、成员和权限映射。
- 离职回调仍删除独有资料。成功、断开和异常后服务端没有个人导出副本或正文日志。

### 行为差异与统一测试清单（6.2 connector）

团队部署 connector、镜像发布和专用探测退役。先按[导出清单](../connector-migration.md)保存安装参数、profiles、挂载、版本、域名和证书配置，凭据单独加密，迁往直连或 SSH 常驻 core。已部署实例不会自动卸载。团队云服务仍运行，等待迁移窗口。Boat、个人连接器和 enterprise 保留。

- 验证 host doctor 不再调用 connector，普通主机检查保留，发布分发不再引用退役工作流。验证 Boat、QQ、X、MCP 和 OAuth。
- 新团队缺少 thread-starters.json 时按空表处理，损坏或权限异常仍拒绝。成员 About you 随个人包导出，只读展示，不覆盖当前资料，核对旧包兼容和摘要异常。

### 6.3 第一批与统一测试清单

共用入口先取得独立 SQLite 写锁，再打开业务库。离线快照与恢复按[操作指引](../core-config.md)执行。自动迁移和试用期由第二批接入。

- 在临时目录让两个进程争用，验证第二个退避后拒绝，且没有改动运行中任务。验证桌面和网关等待退出、超时强制终止及强杀后锁释放。
- 用合成双库和 WAL 核对同代恢复、文件权限、缺库及损坏摘要拒绝。恢复中途强杀，重启应停机保留日志。

### 6.3 第二批与统一测试清单

接管和降级按[操作指引](../core-config.md)执行。默认关闭，开启时显式确认目标路径并重新预检。试用成功后开放服务。每代快照保留两个数据库的备份，最多五代。服务端的 QQ 投递记录只存路由、身份摘要、状态和关联编号，正文由 core 保存。租约 60 秒，终态记录保留 30 天，满 5 万条拒绝新增，不提前淘汰未决项。

- 用合成双库验证迁移前快照、旧空目录清理、试用期无调度、派发、设备转发和 QQ 入站。模拟迁移失败、自检失败及恢复中途退出，核对双库隔离、恢复、只读停机提示和禁止自动重试。低版本遇到更高 min_reader_version 时应拒绝。安装前快照失败不影响安装。
- 关闭、开启、再关闭接管，核对路径确认、旧账号提醒、在途任务和旧发件箱阻断、旧链可用和新库保留。
- 模拟 QQ 插件与 OneBot，重启后只续查回执，30 分钟未完成提示，缺路由不得猜收件人。并发领取只有一个成功，撤销、改绑或目标变更后不投递。领取后崩溃、迟到 ack 及发送结果未知均不得自动重发。主人重发须重新核对，标记处理后不再发送。核对 24 小时过期、30 天去重、容量上限与文件权限。
- 旧桥拿不到新正文并提示升级，升级后继续。关闭接管后旧链不变，未决新回执不能绕过领取。仅主人可读异常正文和处理，核对手机与团队身份被拒。

### 6.x 第一批统一测试清单

- 用合成数据库分别模拟普通组合错误、自检失败和升级失败，核对只读标记、快照和退出步骤。验证兼容补丁不抬高读取门槛，旧索引读取器不得打开已归档的库。
- 比较归档前后事件分页与游标，确认未决效果不删、重复命令不重放。测试活跃目录、非空目录、链接、已导入 Bot 不动，孤儿空骨架只隔离。浏览器验证每个机器前缀保留最近 64 个布局，首次升级无访问时间的旧记录按存储枚举顺序保留，当前项优先。
- 模拟 OneBot。排队后移除群或私聊，v2 撤销并关闭，撤销前崩溃则结果未知，重发再次核对。旧队列拒绝后不确认，主动发送也拒绝。验证 v1 提示升级、队列保留，明确拒绝与未知分开，核对重发、关闭、旧陌生人设置和 5 万条容量提示。

### 6.x 第二批与统一测试入口

按[统一测试计划](../verification/restructure-acceptance.md)执行。核实折叠、任务跳转、扫描线程与绑定并发、额外能力授予和撤销、缓存刷新与请求前复核。EAC_CORE_NATIVE_PERSONA=1 仅试验普通 Claude 和 Codex 会话的系统通道，Claude 参数可能出现在本机进程列表，只用合成人格验证。EAC_CORE_CLAUDE_PATH_DENY=1 只给 Claude 的 Read/Edit 加拒绝规则，覆盖显式 EAC_CORE_DATA_DIR 和同级 legacy-capabilities、personal-connector-approvals.json。两个开关默认关闭。Shell、同用户完全访问和其他 CLI 不能依赖这些规则隔离。逐版本实测前不得默认开启。
