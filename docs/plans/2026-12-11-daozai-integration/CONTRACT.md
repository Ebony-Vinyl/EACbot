# EACbot 本地岛协议 v1

这是 EACbot 本地二改合同，不是上游 MCP 合同。权威 TypeScript schema 为 `shared/daozai.ts`；Rust 必须读取同一组 `shared/daozai-fixtures/` 样本，逐字段实现相同的严格校验。协议内所有对象拒绝未知字段，整数为非负 JavaScript 安全整数，时间为带时区的 ISO 8601 字符串。`executionToken` 是源分配的防过期不透明标识，不是身份凭据。

## 帧与会话

- UTF-8 NDJSON，每帧最多 262144 字节；先检查字节数，再解码、JSON parse、schema 校验。编码 helper 返回不含 CR/LF 的 JSON，写端追加一个 LF。物理换行分帧由传输层负责，EOF 的残帧不得执行。严格 UTF-8，不接受 BOM。
- 公共信封为 `protocol: 1`、`type`、`id`。工作区帧另有 `workspaceId`、`generation`、`sequence`；hello/ready、ping/pong、shutdown 属于进程连接，不携带工作区身份。
- hello/ready 均携带 `build: {name, version, revision, target?}` 与能力白名单；ready 的 `replyTo` 引用 hello。双方仅使用能力交集，版本不兼容以 `unknown_protocol` 关闭连接，不能尝试执行兼容猜测。握手期限 5 秒。
- 宿主分配身份并推进 generation。更换工作区、登出、断开或重新绑定先增加 generation，取消未分发动作，再发 `workspace.reset`，其 sequence 必为 0。接收端立即清掉旧摘要、动作入口及待决请求；先接受 reset，才接受该代次首个快照。
- 同一代次完整快照从 sequence 1 严格递增；重复或倒序快照丢弃，不合并。快照信封和 `snapshot.connection` 的身份与序号必须一致。其他工作区帧回显最近已接受快照的 sequence，不消耗快照序号。旧 sequence 的动作只有在精确前置条件仍成立时才可受理；未来 sequence 拒绝。旧代次帧一律丢弃并拒绝旧动作，不能因后来重回同一 workspaceId 恢复。
- 完整快照最多每秒 4 次。待写字节最多 1 MiB，且最多 128 帧；达到任一上限即停止堆积，未写出的旧快照可由新快照替代，reset、动作结果及回执不能静默丢弃。传输层必须将预算用于实际 UTF-8 字节而非 JS 字符串长度。
- 心跳每 5 秒一次，15 秒无响应显示离线；正常关闭等待最多 3 秒。非主动退出最多重启 3 次，退避 1、3、10 秒；连续稳定 5 分钟后重置计数。主动退出、禁用和版本不兼容不重启。

## 摘要与目标

目标为严格的 `kind` 判别联合：`bot-thread {botId,threadId}`、`group-thread {groupId,threadId,speakerBotId?}`、`mission {missionId,runId?}`、`herdr {sessionId,executionId?}`、`routine {routineId,runId?}`、`task {boardId,taskId}`、`inbox {rowId,botId?,threadId?}`。不得将 ID 压成一个字符串或将群聊转换为 Bot 私聊；群聊导航保留 group/thread，停止保留来源给出的 speaker 及执行身份。所有可操作目标必须出现在当前摘要投影；空闲但可选的线程可以作为 `displayStatus: idle` 的 work 项保留。

快照字段固定为 connection、capabilities、counts、work、needsYou、routines、tasks、music、files、usage、notifications、focus。各领域为 `{state, items}`，state 明确区分 ready/loading/empty/forbidden/unsupported/error/stale。ready 至少一项；loading/empty/forbidden/unsupported/error 的 items 必须为空；error 必有显式错误；stale 可以保留摘要但不能支持写操作。ready/stale 含 truncated 与可选 totalCount，提供 totalCount 时必须与截断标记一致。每领域最多 100 项；music 最多两项且来源唯一，focus 最多一项。每个来源另有状态，来源状态也不能以空列表冒充权限。

标题上限 160、摘要预览 600、快捷输入 8000 个 Unicode scalar value；emoji 不按 UTF-16 两单元切割，组合字素可包含多个 scalar。总帧预算优先于单字段预算；生产方必须按来源优先级裁剪并保留 truncated，不得发送 schema 合法但整体超限的帧。rootWorkCount、runningExecutionCount、needsDecisionCount、unreadResultCount 分开计数，可以超过有界列表长度，禁止互相代用。

快照只含有界摘要、状态和不透明引用；不传 transcript、工具输入、附件 URL、绝对文件路径、身份凭据、secret 值或已填写的回答。`needsYou.answer` 仅是答案格式/选项/长度元数据。标识符或引用不提供授权，生产方必须按当前访问者权限清洗标题和摘要，schema 无法识别被人为塞进摘要文本的秘密。

## 动作及结果

`action.request` 使用顶层 operation 判别，公共字段为 actionId、目标、工作区信封和 `preconditions {expectedExecution?, expectedRevision?, requestId?}`。expectedExecution 为 turnId/runId/executionToken 中至少一项，可附 revision；提供的所有项必须完全匹配。stop/cancel 必须有 expectedExecution；continue 必须有执行或 revision 前置条件；quick-ask 的 continue 模式同样如此。quick-ask 的 new/continue/queue 明确区分创建、续写与排队，target 为当前投影中的上下文目标，实际新建结果用 resultRef/receipt 返回。附件仅为已授权、未过期的不透明引用。

- resolve 必须有 approvalId、expectedRevision 和 decision allow-once/deny/answer；仅 answer 携带 answer 文本。allow-once/deny 对应 approval，answer 对应 question。submit-input 带 requestId、text 与 expectedRevision。
- 审批和提问必须由权威 pending store 枚举，`request.state: pending` 与 `authoritative: true` 是适配器对来源的声明，不构成客户端授权。审批 ID 数组、已加载历史或 transcript 不能作为完整 pending。受理时再次原子核验 pending、revision、执行令牌、权限和有效期；请求携带 executionToken 时动作必须钉住该 token。sign-in、secret、complex-review 只开放 open。
- Herdr 缺 executionToken 时只允许 open；不能宣称已获得结构化审批或精确停止能力。即便 Herdr 已有 turnId，写动作仍必须提供相同 executionToken。
- music-control 使用 source eacbot/system、`control {operation, value?}` 和 `preconditions.expectedRevision`；play/pause/toggle/next/previous 无 value，seek 是非负秒数，volume 为 0–1。revision 必须对应所选音乐来源，不能借用任务 revision；播放完成由真实音频回执确认。
- focus 使用 command start/pause/reset/status，写操作必须有 expectedRevision；start 带 durationSeconds，pause/reset 带 sessionId。空 focus 的初始 revision 为 0。
- todo 使用 command add/complete/list；add 带 text，complete 带稳定 itemId 与 expectedRevision。任务摘要中的本地 todo 通过 `source: todo`、itemId 和 task target 关联，不使用 UI 下标。
- file-handoff 仅传 refs。宿主解引用时再次检查工作区、目标权限及有效期；不接受路径、下载 URL 或客户端自报授权。

结果状态为 accepted、queued、completed、failed、unknown、rejected。accepted 只证明业务已受理；queued 只证明进入队列，不能显示为任务完成；completed 证明本次操作的权威完成，可带 resultRef 或 `receipt {receiptId,itemId,revision,at}`。failed/rejected/unknown 必有显式 error。2 秒无受理回执显示处理中，15 秒未收敛显示 unknown；unknown 必须为 `error.code: result_unknown`、`retryable: false`，先查权威状态，绝不自动重发。收到 accepted/queued 后也要等待权威最终结果或主动对账，不能用传输写入成功替代。

相同 actionId 只可对应同一业务意图、工作区和 generation；重试可以改变帧 id 与观察到的 sequence，其余字段须完全一致。完全相同只读取缓存结果，不重新分发；不同意图或跨工作区/代次复用返回 duplicate_action。幂等记录的保留期及业务持久幂等由宿主实现；helper 对调用方提供的历史做确定性比对，不自建无界缓存，不承诺进程崩溃后的 exactly-once。

`actionPreconditionMatches` 是投影预检，拒绝旧代次、未来序号、错误目标、旧执行、旧 revision、失效请求、未协商能力及不可写领域状态；不能替代源服务的原子权限和前置条件检查。入口必须先 parse，按当前连接检查 reset/sequence 顺序，再去重、预检、分发。

## 本地能力与原生事件

`local.request` 的白名单为 todo.list/add/complete、calendar.list、focus.status/start/pause/reset、device.summary、shelf.list-shared。每条都有 requestId；已有对象的写操作必须 expectedRevision，todo.add 创建新 ID，无已有 revision；focus.start 改写当前 focus 对象，空对象期望 revision 0。calendar.list 明确 from/to，返回稳定 UID/source；shelf 只列已共享不透明引用。local 请求与 action 的桥接不得绕过能力交集或当前工作区绑定。

`local.result` 带 requestId、operation、`outcome`。outcome 为 completed/failed/rejected/unknown 判别联合，completed.data 按 operation 校验。读操作返回显式领域状态；写操作返回 `{item, receipt}`，回执必须含 receiptId、稳定 itemId 和 revision，并与 item 一致。写入失败不能回报 completed；unknown 同样仅对账，不自动重发。宿主必须按 requestId 及相同意图去重本地写入。

`native.event` 只接受 focus.completed、todo.completed；事件为 `{kind,eventId,at,sessionId,itemId,target?}`。稳定 eventId 用于去重，完成事件不能由任意 UI、工具名或外部 JSON 扩展成执行入口。事件及回执只能在当前工作区 generation 内使用。

## 共享样本与错误码

| 样本 | 校验阶段与预期 |
| --- | --- |
| valid-snapshot.json | 完整帧接受；包括七种目标、Unicode、待决、音乐、文件、用量 |
| valid-actions.json | 数组元素逐帧接受；全部 action operation 均通过样本快照预检 |
| invalid-unknown-version.json | parse 拒绝 unknown_protocol |
| invalid-stale-generation.json | 帧结构有效；对 valid-snapshot 预检拒绝 stale_generation |
| invalid-duplicate-action.json | 两帧结构有效；先登记第一帧，第二帧去重拒绝 duplicate_action |
| invalid-revision-conflict.json | 帧结构有效；对 valid-snapshot 预检拒绝 precondition_mismatch |
| oversized-frame.txt | 262145 个 ASCII x；JSON parse 前拒绝 frame_too_large |

其余固定错误码：invalid_json、invalid_schema、unknown_type、unsupported_capability、desktop_unavailable、result_unknown。错误只返回有界通用说明，不回显入站载荷。样本的执行令牌、ID、文件引用均为不可用于真实系统的合成值。

定向校验：`pnpm vitest run shared/daozai.test.ts`。本合同单元验证不启动服务或原生程序；Rust 同样本解码、实际管道预算/时间状态机、来源业务原子检查、Electron 身份约束及真实业务回执属于后续集成验收，不能由 schema 测试替代。
