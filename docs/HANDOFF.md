# EACbot 交接

2026-12-16 · 阶段 0。先读[重整计划](plans/2026-12-16-ade-bot-restructure.md)和[决定表](plans/2026-12-16-ade-bot-restructure.md#11-决定与待确认项)。体量盘点基于 `7410e14`，QQ 保护开关已随 [#44](https://github.com/Ebony-Vinyl/EACbot/pull/44) 合入。动手前重新核对 `origin/main`，不要把这里的提交号当成最新版本。

## 从哪里接手

1. 新工作从最新 `origin/main` 新建独立分支。保留 `work/stage1-acceptance` 和用户现有检出，不清理本地文件或分支。
2. 本地推送已检查 `core/` 引用和源码行数。复测口径见[阶段 0 基线](verification/restructure-baseline.md)。超限时抽取职责，保留原有上限。
3. 核对 QQ 成员管理和编排审批测试，再准备 0.2.1 草稿。发布前检查的完整范围见[提前发版](plans/2026-12-16-ade-bot-restructure.md#021-提前发版)。不发布 npm，不移动或删除 tag，不做正式签名和公证，草稿转正式版另行确认。
4. 阶段 1 先让现有服务代理 `core`，统一来源、身份、订阅和重连。阶段 2 跑通两个 Agent 在同仓库独立工作区并行改动、审批、恢复、审查与 PR。两种真实 Agent 通过后再推进新外壳和 Bot 迁移。

## 当前运行路径

| 边界 | 当前事实 | 接手位置 |
| --- | --- | --- |
| 界面 | `index.html` 加载 `src/main.tsx`。现有应用壳通过 `activeView` 和 `CommandPageView` 承载工作台功能 | `src/App.tsx`、`src/state/store.tsx`、`src/next/pages/CommandPageView.tsx` |
| 现有服务 | Bot、记忆、外部平台、审批、电脑等仍走原有 `/api`，旧服务约 26 万行非测试代码 | `server/index.ts`、`server/host/`、`server/routes/`、`server/plugins/` |
| 任务服务 | `core` 已有 Mission、Agent 适配器、Herdr 会话和终端。桌面经独立子进程、随机本地端口和 IPC 取得连接，仍有自己的鉴权与 `/api/v1` | `electron/core-service.mjs`、`core/bootstrap/main.ts`、`core/http/routes.ts` |
| 协议 | 目前使用 `packages/agent-protocol/` 与 `src/next/foundation/`。计划中的 contracts、client-runtime、统一 Thread 和发件箱尚待落地 | `core/ARCHITECTURE.md`、`core/missions/`、`core/orchestration/`、`core/terminal/stream.ts` |

保留一个 HTML 入口。阶段 3 通过应用内开关逐步切换布局，现有皮肤、背景、语义颜色和减弱动效设置继续生效。勿为新工作台再建一套根页面。引入新组件前按 [AGENTS.md](../AGENTS.md) 及用户的组件规则核实并确认。

`core/` 逐步接管执行，旧服务只做维护和迁移。每迁移一个能力，都要对照旧行为验收、验证回退，再移除对应实现和失效测试。更新、数据目录切换与崩溃恢复完成交接后，阶段 6 才能清空旧服务。

## 用户已经确定的边界

- 在 EACbot 内演进。借鉴 T3 Code 和 Orca 的结构及小模块，不 fork。不同 Agent 按实例和实际能力工作，缺少能力时明确显示不支持。
- **不销售云电脑，不做收费。** 不提供套餐、付费升级、广告、供应商推荐或营销埋点。清退团队云、托管、计费和 `cloudflare/` 等付费控制面。保留“连接我的云电脑”、SSH 和自有主机桌面。Boat、lent、fleet 分别待确认，先不动。独立许可的 `enterprise/` 保持原状。
- **Agent 由用户自己安装和登录。** EACbot 负责启动、观察、编排与记录，不代理登录或销售 Agent。专用直连 API 驱动计划删除，只留自定义渠道。地址、Key、模型及 OpenAI 兼容格式仍是待确认提案，不擅自迁移凭据。
- 音乐、健康、家居、Live2D 转为可选插件，新装默认关闭，迁移保留原有启用状态。扩展目录过期继续搁置。灵动岛冻结到阶段 5，再统一读取 `attention`。
- 阶段 4 在应用内验证 Bot 派工和回报。4.8 全部后移，保留现有 QQ 行为和登记保护，不扩展外部渠道。

## QQ 入站与普通成员

QQ 桥先按 `allow` 筛选会话，宿主再按账户和发言人的平台 ID 查登记。旧账户也默认只回应登记者。未登记者得到 `ignored/unregistered-sender`，不创建会话或启动模型。已登记成员仍以访客权限运行。不要用“保存主人”给普通成员授权。

开关位于「设置 → 资源与连接 → 平台 → 连接账户」。同一卡片下输入 QQ 号和名称添加普通成员，点击成员行末的删除按钮即可移除。见[QQ 登记说明](../plugins/eac/qq/README.md)和[隔离验收](verification/plugin-platform.md)。旧版读取器不接受新增的身份名称字段，降级前保留完整副本并使用旧版备份恢复。

## 隔离开发与验证

使用 Node.js 24 或更高版本，包管理器版本见根目录 `package.json`。用独立检出和测试数据，遵循[验收总则](verification/README.md)。**禁止让验证请求落到正在使用的应用、浏览器配置或数据目录。**

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm exec vitest run --config core/vitest.config.ts
corepack pnpm exec vitest run server/qq-inbound.e2e.test.ts server/host/platform-inbound.test.ts
git diff --check
```

验证旧服务时，在单独终端前台运行以下命令。

```sh
node --experimental-strip-types scripts/control-omb.ts launch
```

从输出取得本次 URL 和日志路径，新终端把下面的 PORT 替换为该端口。结束时在启动终端用 Ctrl+C 关闭该实例。

```sh
corepack pnpm control:omb doctor --url http://127.0.0.1:PORT
```

只测任务服务时，使用空的临时目录、假 Agent 和自动分配的回环端口。使用输出中的 URL，配对码不进日志附件或截图。

```sh
fixture_home="$(mktemp -d)"
HOME="$fixture_home" EAC_CORE_DATA_DIR="$fixture_home/core" EAC_CORE_FAKE_AGENTS=1 \
  EAC_CORE_HOST=127.0.0.1 EAC_CORE_PORT=0 node --experimental-strip-types core/bootstrap/main.ts
```

记录实际命令、退出码、代表性状态和隔离日志路径。界面变更带截图。不要把假引擎结果写成真机结论。云电脑硬件和跨网验收按[自有云电脑清单](verification/owned-cloud-computers.md) 单独取证。

**审批测试的已知基线**（`7410e14` 和 `cbab142`）。`core/orchestration/tools.test.ts` 与 `idempotency.test.ts` 各有一个成功审批用例在模拟运行结束后才发答复。复测时检查模拟请求是否仍活跃、适配器是否确认送达，保留生产代码拒绝过期回复的约束。

## 数据、许可与长期约束

- 数据导入先在合成数据或用户主动提供的副本上预检。旧文件只读，新库按旧编号去重，校验消息数、记忆文件摘要和插件状态。自动化导入后默认暂停。回退到旧目录时，新库产生的内容不会自动写回。
- 密钥只进服务端密钥存储或隔离测试配置。不得提交凭据、日志、真实用户数据或打包输出，不改动无关服务。可部署的默认配置随源码维护。
- 保留 [LICENSE](../LICENSE)、[NOTICE](../NOTICE) 和 [herdr-core 归属](../third_party/herdr-core/LICENSE)。遵循[壁纸署名与非商业使用限制](../public/backgrounds/CREDITS.md)及[角色素材的独立许可](../public/characters/CREDITS.md)。[旧交互研究](design/grokbot-ui-notes.md)仅作参考，不复制其代码、素材或文案。移植模块要记录来源、版本和许可证。
- 不把旧产品命令当作正式入口。按仓库约定写注释，不能靠关闭正确性检查解决报错。每项工作在 PR 中说明本地结果、未验证边界和恢复办法。
