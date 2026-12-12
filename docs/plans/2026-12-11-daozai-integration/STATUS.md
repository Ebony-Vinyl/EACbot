# 执行状态（2026-12-11）

本文件记录本轮执行后的真实状态；计划正文仍保留原始设计。未在本文件写“完成”的能力，不能按已交付宣称。

## 已落地

| 范围 | 状态与证据 |
| --- | --- |
| 上游导入 T01/T02 | `native/daozai/` 固定 `b3df39ee...` 快照；`third_party/daozai/` 记录来源、MIT 许可、tarball SHA256；base profile 不启用 sdk-js/material/wasm |
| 协议 T03 | `shared/daozai.ts` + 7 个共享样本 + `shared/daozai.schema.json`；TS 53 项、Rust `eacbot::protocol` 与状态机测试通过 |
| 宿主 T04/T05 | `electron/daozai-{process,authority,prefs,main,wire}.mjs`；双 generation/owner/main-frame 校验、严格 Ajv schema、双向 hello/ready、心跳/背压/退避/关闭；Electron 66 项通过 |
| 设置 T06 | `DaozaiSettings` 独立设置页、隐私/显示/停靠/皮肤/本地工具 Bot 列表；`getPrefs/setPrefs` 与主进程权威 prefs |
| 普通 Bot T07 | `DaozaiBridge` + bot/group work 投影；显式 turnId 停止；群聊停止因后端无 turnId 原子 guard 暂只开放导航 |
| mission T08 | 共享 mission store、精确导航、owner-only 生产授权、pending approvals 权威读取、native resolve/input dispatch；core 51 项相关测试通过 |
| Herdr T09 | executionId 本进程序号、send/interrupt/end 新合同、拒绝旧执行、UI 升级；原生结构化审批仍 unsupported，岛只 open |
| 收件箱/快捷 T10/T11 | 收件箱 pending open-only（无权威 revision）；mission pending 可处理；快捷提问只支持 `mode:new`，不伪造 continue/queue |
| 任务/自动化 T12 | 看板/routine 投影与导航；Kanban 无 live 事件，只初读/恢复可见/窗口 focus 刷新 |
| 音乐 T13/T14 | 读取同一 musicStore、来源/revision/confirmed 投影、控制返回 accepted/unknown；真实播放 receipt 未验证 |
| 文件 T15 | 无稳定共享 ref 时不广告 file-handoff/附件；不发送路径/URL |
| 本地能力 T16 | Rust `InMemoryLocalService` + todo/focus/device/shelf 协议；非 upstream 持久模型，focus 无真实计时推进 |
| 提醒/用量/设备 T17-T19 | notifications/usage/tasks 投影与隐私开关；邮件/日历真实账号未接 |
| 视觉 T20 | 原生 EACbot 页、12 页注册、设置 tab 19、IME/Shift+Enter 输入与 reset 清稿；未做真实屏幕/DPI/读屏验收 |
| Bot 本地工具 T21 | `server/host/island-tools.ts` + `SharedComputers` island transport + 9 个工具；fake engine 真实挂载链路 59 项通过；生产 `person`/desktop grant 仍 fail-closed |
| 验证 T23 | 真实 debug `daozai.exe` 构建成功；真实 native V04 hello/ready、ping/pong、shutdown、exit 通过；dry-run 均 exit 2 |

## 未完成/未验收

- T22 自有 Cloud/已配对服务器的受限工作区桥未实现。
- T24 Windows 打包、安装、升级/回退、证书与发布未执行。
- 真实 GUI 视觉、多屏混合 DPI、中文 IME、读屏、锁屏、真实 SMTC/音频焦点未验收。
- 真实 desktop `person` 身份、island grant UI 保存路径未闭环；当前生产 Bot 本地工具会显示 unavailable。
- native 本地 todo/focus 未接 upstream 持久模型，focus 完成事件不是真实计时事件。
- Herdr 原生 execution token/结构化审批未实现；mission device/readonly 默认拒绝。
- 完整 `cargo test` 未运行：它会触发 tray/HKCU、keyring、GPU 等真实系统副作用；本轮只跑 `cargo test --lib eacbot::`（27/27）和真实 native fixture。

## 本轮验证汇总

- `pnpm typecheck`：通过
- `pnpm lint`：通过
- `shared/daozai.test.ts`：53/53
- 前端桥/适配/设置：112/112（20 files）
- Electron 四组：66/66
- mission/Herdr/core：51/51
- island 工具/SharedComputers：59/59
- build/verify 脚手架：29/29
- 真实 Rust crate `eacbot::`：27/27（1,865 filtered）
- `cargo check --bin daozai`：exit 0
- debug binary：62,811,648 bytes，SHA256 `0117a0f0174eed663af4f106138f2d154b84fc0d3fd52331a188d7a8db0af69e`
- 真实 native fixture：V04 通过，owned PIDs 经句柄清理，runtime 删除

验证只使用 D 盘 `.omb-scratch`，未读取用户 AppData/密钥，未执行上游 installer/scripts，未按进程名杀进程。未提交、未推送。
