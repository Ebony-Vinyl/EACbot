# 阶段 0 复测基线

2026-12-16。基于 `origin/main@d16bfa4` 的 `17a248b`。测试主机为 Apple M1 Pro（8 核、16 GiB），macOS 27.3 arm64、Node.js 24.8.0、pnpm 10.33.0、Chrome 159.0.8154.59。安装包来自已发布版本，性能来自本地源码，二者分开比较。

## 启动与首屏

在仓库根目录运行。替换 Chrome 路径即可在另一台机器复测。脚本自建临时 HOME、数据目录、假引擎和浏览器配置，使用生产前端构建及简单界面。脚本临时打包服务端时与正式构建共用 Matter.js 的 Node 运行时选择，避免解析仅适用于 Bun 的 SQLite 适配器。

```sh
corepack pnpm install --frozen-lockfile
node --experimental-strip-types scripts/bench-desktop.ts --only server,start \
  --chrome '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  --out "${TMPDIR:-/tmp}/eacbot-bench.json"
```

| 计时范围 | 首次 | 第二次 | 第三次 |
| --- | ---: | ---: | ---: |
| 源码服务启动到健康检查（每次空目录） | 2488 ms | 1844 ms | 1791 ms |
| 打包服务启动到健康检查（冷、热、热） | 1094 ms | 479 ms | 525 ms |
| 浏览器首个内容绘制（FCP） | 272 ms | 144 ms | 68 ms |
| 侧栏和对话区均已绘制 | 443 ms | 118 ms | 74 ms |

- 服务启动从创建子进程计到本地 `/api/health` 返回正确应用标识。源码每次用新目录。打包服务首次创建目录和编译缓存，后两次在同一目录重启。检查 `server.bundleError` 为空，即使脚本返回 0 也要核实三次数据齐全。
- 首屏从浏览器开始导航计时。FCP 取 `firstContentfulPaint`，可用首屏取侧栏和会话内容两者中较晚一帧（`usefulMs`）。后两次是同一页面重载，三次 `shown` 都须为真。这里没有测从点击 Dock 图标到 Electron 原生窗口就绪的总时间，不能将两个计时序列相加。
- 这些数字是比较样本。对比时记录同一主机环境、提交号、应用模式、冷启动和缓存重启，不能仅凭一次变化判定回归。

## 安装包

[公开的 v0.2.0](https://github.com/Ebony-Vinyl/EACbot/releases/tag/v0.2.0) 于记录日的版本名资产大小来自 GitHub Release 元数据。下表按每种安装包计一次，固定名副本不重复计。该版本未上传 Ubuntu 桌面包，后续应以首个实际上传的 DEB、AppImage 各自建基线。

| 平台 | 安装包 | 字节 | MiB |
| --- | --- | ---: | ---: |
| macOS arm64 | `EACbot-0.2.0-arm64.dmg` | 332369965 | 316.97 |
| macOS x64 | `EACbot-0.2.0-x64.dmg` | 349763959 | 333.56 |
| Windows x64 | `EACbot-0.2.0-setup.exe` | 280626015 | 267.63 |

```sh
gh release view v0.2.0 --repo Ebony-Vinyl/EACbot --json assets --jq '.assets[] | [.name, .size] | @tsv'
```

## 依赖边界与行数

`core/` 的源码、测试和 Vitest 初始化都不能引用旧服务。共用的消息链接解析、文件读取和私密目录检查放在 `packages/message-files/`。两个服务各自引用这一份实现。以 TypeScript 语法树检查直接导入、导出、类型引用、动态导入的静态前缀、CommonJS 加载和测试初始化路径。运行时拼出的任意路径和完整传递依赖仍需审查。

| 路径 | 计入文件数 | 源码行数 | 最大单文件行数 |
| --- | ---: | ---: | ---: |
| `server/` | 1307 | 250090 | 15740 |
| `core/` | 128 | 22562 | 729 |
| `packages/` | 18 | 1820 | 578 |

以 [统计脚本](../../scripts/source-files.mjs) 的 Git 跟踪文件为准。统计 JS、TS 及其模块与 JSX 变体，排除 `.test.`、`/testing/`、goldens 和 Electron 的 vendor 目录。空文件为零，末尾无换行的最后一行也计数。计划书的粗略体量含不同的测试辅助文件，不能直接作为上限。

`server/` 总上限为 **250090** 行。单文件检查覆盖新增的两个目录。既有文件沿用原有限制，`electron/main.mjs` 的菜单移出后为 3226 行，原限额 3232 行不变。`node scripts/tighten-ratchets.mjs` 会修改测试文件，只在准备收紧上限时运行。

```sh
corepack pnpm exec vitest run scripts/pre-push-check.test.ts scripts/testing/core-boundary.test.ts \
  scripts/testing/file-size-ratchet.test.ts scripts/testing/index-route-ratchet.test.ts \
  scripts/testing/tighten-ratchets.test.ts scripts/ci-workflow.test.ts
```

在已安装依赖且启用钩子的隔离 Git 仓库中，用本地空裸仓库接收推送。实测 `core/probe.ts` 加入 `import "../server/message-file.ts";` 后，即使在工作区撤掉这行，推送仍返回 1 并定位到第 1 行第 8 列。改为仅给 `server/` 新增一行也返回 1（250091 > 250090）。撤掉超限文件、改从共用包导出后返回 0，接收端只有合规分支。第一个反例已写入自动化测试。

边界钩子读取推送的提交内容，行数和词表检查读取当前检出。无依赖或显式跳过钩子时不执行本地检查，审查前可独立运行上面的命令。

如果钩子无法读取推送内容，会报错并阻止推送。先检查报错、提交对象和本地依赖，手动复核变更并运行上述检查，确有必要时只对该次推送使用 `EAC_SKIP_HOOKS=1 git push`，并在 PR 中说明原因。
