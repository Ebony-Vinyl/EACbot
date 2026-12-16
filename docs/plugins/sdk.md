# SDK 与运行协议

本页先说明候选宿主实际支持的协议。第 2–8 节记录完整 SDK 的设计目标。工作区的 SDK 和 testkit 是两个 private 包；开发者可以直接运行仓库内的隔离验收。[Manifest](manifest-v1.md) 和[权限规范](permissions.md)给出安装与授权合同。

## 1. 已实现的 stdio 协议

启用进程运行时后，宿主使用换行分隔的 JSON-RPC 2.0。stdout 传协议消息，日志写 stderr。宿主发送 `initialize`，附带 API 版本、插件 ID、安装 ID 和 Manifest 版本；插件返回 `{ "ok": true }`。活跃插件的工具由宿主挂载到 Bot 回合的 `eac-plugins` MCP 服务。回合能否执行某个工具取决于实际调用时的授权。

### 1.1 已实现的工具调用

进程插件在 `initialize` 成功后，宿主可发送：

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"toolId":"send-message","arguments":{},"context":{"installationId":"...","grantId":"...","permissionId":"send-message","botId":"...","principalId":"...","audienceId":"...","epoch":1}}}
```

插件必须回答 `ActionResult`（`succeeded/failed/cancelled/indeterminate`）。宿主先检查安装为 active、`contributes.tools[].permission` 与 effect 匹配、grant 覆盖 Bot/principal/audience/账户等资源，并先持久化 `uses` 再调用插件；返回不符合 schema 时记为 `failed`，不把未知答案当成功。stdio 调用有超时，进程退出会拒绝所有未完成调用。

### 1.2 本地 SDK、服务查询和 testkit

`@eacbot/plugin-sdk` 导出 `servePlugin(handler)`。处理函数接收 `(params, host)`，返回该工具的 `ActionResult`。在处理函数内调用 `await host.service(params.context.permissionId)` 可查询当前工具获准的服务描述，成功值为 `{ permissionId, protocolVersion: 1 }`。

插件通过本进程的 stdio 发送 `host/services/get`，查询的字符串 ID 用来匹配应答，`params.callId` 引用宿主发出的数字工具调用 ID。宿主按待处理调用查找授权，再检查安装状态、权限、有效期和 grant。查询元数据不会重复消耗次数。在途持久授权撤销、回合授权失效、调用结束或超时后，后续查询均失效。协议 v1 只提供这一个查询。文件、网络、密钥、设备等能力代理以及远程传输仍在设计中。

| 情形 | SDK 或宿主返回 |
| --- | --- |
| JSON 无法解析、请求格式错误、方法未知、参数格式错误 | JSON-RPC `-32700`、`-32600`、`-32601`、`-32602` |
| 查询调用外的权限或失效的授权 | `-32003` |
| 查询默认 5 秒未收到应答 | `-32001`，随后抵达的应答丢弃 |
| 收到无效的服务描述或应答 | `-32603` |
| 工具处理函数抛出普通异常 | `-32000`；宿主将该工具调用报告为失败 |

宿主的整次工具调用默认限时 30 秒。输入关闭或工具返回时，SDK 会结束仍在等待的查询。请在处理函数内等待服务查询并处理失败。`tools/call` 的 `arguments` 必须是对象，具体工具负责校验自己的业务字段。

`@eacbot/plugin-testkit` 导出 `verifyHostContext(params, host)`，断言服务描述、额外权限被拒和空权限参数被拒。以下命令分别验证内置健康工具和装有 SDK/testkit 的临时插件，每次都会使用隔离账号、全新数据目录和 fake-engine。

```sh
node --experimental-strip-types scripts/verify-plugin-turn.mjs
node --experimental-strip-types scripts/verify-plugin-turn.mjs --host-context
```

## 2. 完整调用合同设计

```ts
export type Effect =
  | "read" | "draft" | "control" | "write"
  | "send" | "delete" | "financial" | "security";

export interface CapabilityCall {
  requestId: string;
  traceId: string;
  capability: string;
  version: string;
  arguments: unknown;
  context: {
    workspaceId: string;
    installationId: string;
    botId?: string;
    accountId?: string;
    taskId?: string;
    deviceId?: string;
    principalRef: string;
    audienceRef: string;
    grantRef: string;
    authorizationEpoch: number;
  };
  deadline: string;
  idempotencyKey?: string;
}

export type ActionResult =
  | { status: "succeeded"; value: unknown; receiptId?: string }
  | { status: "failed"; code: string; message: string; retryable: boolean }
  | { status: "cancelled"; reason: string }
  | { status: "indeterminate"; operationId: string; verification: "pending" | "unavailable" };

export interface AcceptedOperation {
  operationId: string;
  state: "accepted";
}
```

`context` 是宿主根据已验证的调用链注入的只读对象，不是模型工具参数。插件返还的 `succeeded` 要经过适配器验证；涉及外部效果的工具需回执或可观察状态。`AcceptedOperation` 是开始异步工作的协议回包，不能当作最终 ActionResult。

参数在批准时冻结并计算摘要；执行前重新验证身份、epoch、账户和摘要。批准“发 A”不能用于发 B。`requestId` 匹配单次调用；业务幂等键对应同一效果，不随网络重试随机生成。

取消是独立 `requests.cancel` 消息，按 requestId 关联；取消未派发动作可确定终止，已派发外发若无回执则为 indeterminate，不能伪造 cancelled。流式音频需携带 generation，取消后丢弃旧 generation 的帧。

## 3. 生命周期

| 状态 | 允许动作与退出条件 |
| --- | --- |
| discovered | 查看来源、版本、权限；未下载不执行包代码 |
| downloaded | 制品仅在独立暂存目录；未校验不能解包激活 |
| verified | 签名、摘要、结构与兼容校验完成，尚未授权 |
| installed-disabled | 已安装但不激活、不自动运行任务 |
| starting | 建立隔离、握手、依赖和配置检查；超时转 failed |
| active | 接收获授权调用；定时执行仍须规则授权 |
| stopping | 停止新调用，取消/排空任务，撤销订阅和令牌 |
| disabled | 无可调用能力；保留配置与数据 |
| blocked | 依赖、权限或隔离不足；显示恢复条件 |
| failed | 启动/运行错误，记录原因并限次恢复 |
| revoked | 渠道或用户撤回；拒绝启动/更新与外发，保留数据 |

更新可用是 installed/active 之外的元数据，不打断现有生命周期。宿主退出先停止接单再调用 dispose；进程不响应时按截止时间终止，仅终止该安装拥有的进程树。

注册服务、工具、UI、事件和任务入口均返回 disposer。部分激活失败要撤销已完成的注册；旧版本未成功停用时不能同时启用新版本消费同一事件。

## 4. HostContext 面

设计 API 分组：`services`、`capabilities`、`events`、`storage`、`secrets`、`tasks`、`models`、`ui`、`log`。不存在“拿到整个 server/store”接口。

- `services`：发现已授权服务版本，不暴露 live 对象。
- `capabilities`：经 broker 调用，不能绕过 effect/账户/受众检查。
- `storage`：只访问自身 installation 命名空间，写入支持 revision/CAS 和配额。
- `secrets`：获取值无关状态或凭据引用；默认 broker 注入鉴权，不返明文。
- `tasks`：创建已授权的任务模板实例，受调度配额与取消语义约束。
- `models`：调用已选模型，携带数据用途、trace 与成本预算，不自建未经记录的模型请求。
- `ui`：注册 manifest 已申报的贡献，无任意宿主 DOM/路由注册。
- `log`：结构化级别、错误码和关联 ID，禁止秘密与完整私信。

当前原型位于 `packages/plugin-sdk/` 和 `packages/plugin-testkit/`。现阶段可以调用的方法见第 1.2 节。

## 5. 事件协议

```ts
export interface DomainEvent {
  eventId: string;
  schemaVersion: number;
  type: string;
  occurredAt: string;
  producerInstallationId: string;
  workspaceId: string;
  botId?: string;
  accountId?: string;
  deviceId?: string;
  taskId?: string;
  traceId: string;
  causationId?: string;
  streamId: string;
  sequence: number;
  payloadRef: string;
}
```

payloadRef 对应受授权存储，不通过广播发秘密。事件来源验证证明生产者身份，不证明内容是真实事实或可信指令。所有外部文本进入模型均保留不可信来源标记。

交付默认 at-least-once、有界重放，消费者以 eventId 去重；同 stream 内按 sequence 排序，跨 stream 不承诺全局顺序。超出重放窗口请求状态快照；慢消费者触发背压或断开，不能无限缓存。

状态通知可以合并为最新快照；交易/外发结果等不可丢事件进入持久 outbox。死信保留 ID、错误码和可控数据引用，人工重放仍需重新授权。用户撤销授权后不因重放获得旧权限。

## 6. 默认预算

以下是 EAC v1 的设计默认值，不是实测性能或上游限制。调整需同步合同测试与审核。

| 项 | 默认 |
| --- | --- |
| 控制消息 | 单帧 1 MiB；音频不走 JSON base64 控制帧 |
| 握手/健康探测 | 10 秒 / 5 秒 |
| 普通能力调用 | 30 秒默认；显式长任务最多 15 分钟并可取消 |
| 停止宽限 | 5 秒后终止所属进程树 |
| 事件队列 | 每订阅 256 项或 4 MiB，先达到者触发背压 |
| 重放 | 24 小时且每安装最多 10,000 条，受数据保留策略进一步限制 |
| 自动重启 | 10 分钟内最多 3 次，指数退避后熔断 |
| 外发重试 | 仅确定未执行或平台保证幂等时自动重试；不明结果暂停 |
| UI 查询 | 每 frame 10 秒最多 10 次；轮询最短 5 秒，优先事件订阅 |

资源预算不能只在 manifest 写数字；运行平台无法强制 CPU/内存/网络限额时必须报告未强制，并依所需隔离策略决定能否启动。

## 7. 存储、迁移与异常

沿用 `writeFileAtomic` 等已有可靠原语，业务配置、安装状态、秘密、缓存、审计分离。迁移先备份快照并校验，再在工作副本上执行，成功后原子切换。新代码不得直接覆盖旧状态后再声称可回滚。

标准错误码：`INVALID_ARGUMENT`、`VERSION_UNSUPPORTED`、`DEPENDENCY_UNAVAILABLE`、`PERMISSION_DENIED`、`AUTH_EXPIRED`、`SANDBOX_UNAVAILABLE`、`CONFLICT`、`RATE_LIMITED`、`DEADLINE_EXCEEDED`、`DEVICE_OFFLINE`、`UPSTREAM_UNAVAILABLE`。错误信息使用脱敏说明与用户恢复动作；详细堆栈不自动发给模型或前端。

`RATE_LIMITED` 可附 retryAfter；只有可重试且幂等语义明确的调用才自动重试。`indeterminate` 不改写成普通失败来触发重试。

## 8. 合同测试要求

testkit 必须提供假的宿主、模型、事件、存储、时钟、审批、设备和音频焦点。插件开发者无需真实账号即可测试：生命周期逆序清理、取消、幂等、权限撤销、版本不兼容、缺依赖、队列超限、进程崩溃、数据迁移失败及 UI 越权。

具体测试 ID 与发布证据见[平台验收](../verification/plugin-platform.md)和[集成验收](../verification/plugin-integrations.md)。

## 宿主内置功能插件

音乐、健康和家居通过 `packages/plugin-sdk/builtin.ts` 在宿主进程内按需启动。关闭时先拒绝新调用，再释放宿主资源。开关保存在数据目录的 `builtin-features.json`。已有的音乐库、健康记录、家居配置及按助手设置的访问策略保留原位。开启页面不会创建插件授权。健康和家居需要本机主人直接发起的回合，来源无法确认时拒绝。Live2D 是渲染端插件，首次读取 `eac-live2d-enabled`，后续使用 `eac.plugins.live2d.enabled`。

独立的 EAC Health、Muse、EAC Home Assistant 使用各自的安装目录和授权，与内置功能不共享数据。切换内置功能不会安装、激活或授权这些独立插件。
