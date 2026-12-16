# Claude 与 Codex 会话契约

## 隔离回放

运行 `corepack pnpm exec vitest run --config core/vitest.config.ts core/agents/adapter-contract.test.ts core/agents/adapters/claude core/agents/adapters/codex core/missions/response-delivery.test.ts`。该组测试只使用模拟子进程和临时数据库。两种适配器共用同一组单轮、同原生会话续接、打断、审批、普通失败、额度耗尽、进程退出、握手超时场景。原生线程分叉和回滚不在首版范围。

用户回复只对应仍在等待的原生请求。普通工具只显示允许一次与拒绝。仅明确带有 `canDecline` 的单字段提问接受拒绝。无法表达的复杂表单显示不支持。Claude 的增量文本和同一段最终正文只能计入一次。回放里用固定的测试值替换会话编号、模型输出和请求内容。

## 2026-12-16 本地记录

在新建的临时 Git 仓库中，分别用 Claude Code 2.1.332 和 codex-cli 0.178.0-alpha.3 调用实际适配器。首轮要求只输出 `EAC24`，第二轮传首轮原生游标，要求复述上次答复，不调用工具。两轮合计的外部测试时限不等于单次握手时限。

- Codex 两轮均返回 5 个字符，第二轮同一原生会话，收到 session.resumed。
- Claude 初测两轮均收到重复正文。修复后首次复验首轮通过，第二轮达到测试进程 65 秒总时限。将外部测试进程总时限调至 180 秒重跑，两轮均只输出一次，第二轮收到 session.resumed。产品握手超时仍为 30 秒。
- Claude 的独立协议探针使用临时 stdio MCP，仅一次性允许无外部操作的 fixture 提问。收到 can_use_tool 后的 permission_suggestions 包含 addRules 和 localSettings。收到 elicitation 的 requested_schema 后回传 `{"action":"decline"}`，夹具返回值确认收到 decline。未写入任何持久授权。[官方宿主答复说明](https://code.claude.com/docs/en/agent-sdk/user-input)将持久化规则放在 updatedPermissions 中。应用未开放此选项。

不在默认测试中访问真实模型。复验真实流程需另建临时仓库，使用测试账号并限制开销。故障注入、打断和 Codex 审批本轮仅做隔离回放。双 Agent 并行改文件和提交 PR、后端崩溃恢复、Windows、安卓应用编译及设备交互仍需阶段验收。
