# CI

日常 CI 固定为三个检查和一个结果汇总，不按文件、PR 标签、平台或历史运行结果动态分配任务。

| 任务 | 内容 |
| --- | --- |
| `static checks` | locale 生成检查、lint、CI 与发布门禁回归测试 |
| `build` | TypeScript、Electron 语法检查、生产 UI 构建 |
| `Linux tests` | 全部 core 测试、根配置的应用测试、broker 测试、Electron Node 测试 |
| `CI` | 前三个任务必须全部成功；失败、跳过或缺失都不能通过 |

PR、main 的 push、merge queue 和手动运行使用相同的四个任务。静态检查成功后，构建和 Linux 测试并行运行。没有 nightly、自动跨平台矩阵或 Boat 调度。Linux 测试在一个 runner 上执行，应用测试使用四个 worker，任务上限 60 分钟。

普通 CI 只读仓库，不部署、不请求写入权限，也不使用日常应用数据。core 测试包含所有子目录，并通过公共测试 setup 使用临时 HOME。

## Linux tests

使用 Node 24 和仓库指定的 pnpm 版本：

```sh
pnpm install --frozen-lockfile
pnpm i18n:check
pnpm lint
pnpm exec vitest run scripts/ci-workflow.test.ts scripts/release-ci.test.ts
pnpm typecheck
pnpm check:electron
pnpm exec vite build
node --input-type=commonjs -e "require('electron')"
pnpm exec vitest run --config core/vitest.config.ts
EAC_VITEST_WORKERS=4 pnpm exec vitest run
pnpm broker:test
pnpm test:electron
```

本地默认串行运行应用测试；只有确认机器资源足够时才设置四个 worker。应用测试仍使用根 Vite 配置的完整 include 列表。打包服务器冒烟不属于日常 CI，可用 `pnpm test:packaged-server` 单独运行。测试失败仍然使 CI 失败，没有增加跳过列表或放宽断言。

## Optional workflows

以下工作流从 Actions 手动运行，不再随普通 PR 或 main push 启动：

- `Docs`：文档站类型、lint 和构建。
- `Connector e2e`：安装、启动、更新及回滚。
- `Windows browser vendor build`：浏览器构建与冒烟。
- `Windows Defender check`、`shared-terminal-smoke`：Windows 专项验证。
- `Deploy Composio broker`：仅允许 main 分支，先检查和测试，再使用现有 Cloudflare secret 部署；没有 token 时提示并跳过。

Docker 和 npm 工作流保留手动运行及 `v*` tag 触发，移除普通 PR 和 main push 的额外构建。Connector 发布同样保留 tag 和手动触发。各平台手动打包入口、版本发布和 enterprise CLA 流程保留。桌面发布只上传至当前仓库。

FOSS、relay、control-plane、浏览器身份、UI 和打包等独立旁路任务不再由日常 CI 自动调度。修改这些边界时，仍需按对应目录的验证规范单独执行相关命令；日常 Linux 通过不代表 Windows、macOS 或完整打包验收通过。

## Main and releases

`CI` 保持统一汇总名称。发布门禁同时核对 `static checks`、`build`、`Linux tests` 都实际成功，不能仅凭汇总的绿色状态发版。旧的分片任务或缺少任一检查的运行不能作为发布凭据。

发布可使用发布提交自身的通过记录、同一 Git tree 的通过记录，或仅修改 package.json 顶层版本号时父提交的通过记录。PR 的合并引用运行不作为发布提交的凭据。

若提交已有可用的 push、merge-group 或手动运行，发布等待它完成；只有没有可用运行时，才在 `release-ci/v<version>` 分支发起相同的四项 CI。发布分支使用独立并发组，结束后清理。真实测试失败直接阻止发布，仅发布专属运行中从未取得 runner 的失败允许重试一次。发布自身的三个平台构建及组装依赖保留。

## Concurrency

新 PR push 取消该 PR 的旧运行；关闭 PR 的清理工作流只加入 `ci-pr-<number>` 组，不影响 main。main 保留一个进行中和一个最新等待中的运行，新的合并不取消进行中的任务。merge queue 与手动发布分支分别使用独立组。
