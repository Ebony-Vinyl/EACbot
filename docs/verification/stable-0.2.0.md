# EACbot 0.2.0 候选发布说明与验收

`0.2.0` 是本工作区候选版本。截至 2026-12-01，目标仓库仅发布了源码预览版 `v0.2.0-preview.1`，其 Release 没有安装包；首个正式版尚待发布。[预览版](https://github.com/Ebony-Vinyl/EACbot/releases/tag/v0.2.0-preview.1) · [发布跟踪 #25](https://github.com/Ebony-Vinyl/EACbot/issues/25)

独立的用户发布正文由 Release 工作流随候选提交读取。[v0.2.0 Release Notes](../releases/v0.2.0.md)

## 相对于预览版的变化

- 从预览版升级后，侧栏的云电脑图标直接打开已部署工作区的远程屏幕。没有正在运行的工作区时会打开连接设置。已连接的桌面遇到网络中断时会尝试恢复，以后也可用窗口顶部的「配置云电脑」。SSH、桌面部署与节点在线状态可分别检查。[云电脑指南](../owned-cloud-computers.md)
- 自有 Linux 云电脑支持独立工作区、Bot 绑定、持久卷以及旧工作区迁移与恢复。新卷保留 `/home/cua/workspace` 内的文件。旧容器升级前请先保留副本。手机跨网、Windows 管理端及远端镜像降级的真机验收按单独矩阵记录。[云电脑验收](owned-cloud-computers.md)
- 九个内置插件适配当前宿主。私有开发用 SDK 和 testkit 支持在工具执行中查询已授权服务。写工具撤权后，Bot 下一回合会收到 `NO_GRANT`。读取真实设备数据、第三方发帖和 Muse 实际播放需要相应外部服务。[插件验收](plugin-platform.md)
- 自预览标签以来还合入了模型目录设置、Android 界面与 Herdr 工作区更新。发布草稿可从预览标签至最终候选 SHA 生成完整 PR 列表，补充本工作区经审查合入的改动。[版本比较](https://github.com/Ebony-Vinyl/EACbot/compare/v0.2.0-preview.1...main)

## 版本与本机门禁

根 `package.json` 是 Electron、Vite 的 `__APP_VERSION__`、独立服务与生成的 npm 包的版本来源。`pnpm build:server` 将版本写入 `dist-server/package.json`，打包冒烟会比对实际运行服务报告的版本。安装包和标签使用同一版本 `0.2.0` / `v0.2.0`。两个 private 插件工具包、插件自身版本、Android、Tauri、文档站及 companion 独立编号。Manifest 的 `hostVersion` 表示兼容范围。九个内置包的候选范围为 `^0.1.0 || >=0.2.0-preview.0 <0.3.0`。

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm build:server
node scripts/smoke-packaged-server.mjs
pnpm exec vitest run server/plugins/bundled.test.ts scripts/release-ci.test.ts
node --experimental-strip-types scripts/verify-plugin-turn.mjs
node --experimental-strip-types scripts/verify-plugin-turn.mjs --host-context
```

保留三个版本读数（仓库、打包服务、npm 包）、完整命令、退出码和产物 SHA-256。独立服务应在无项目依赖可解析的目录启动，能响应 MCP/CLI、导出加密备份并正常退出。另在工作副本按 `scripts/build-npm-package.mjs` 组装，进入产物目录运行 `npm pack`，解包后检查 `node cli.js --help`，再以解包的 `dist-server` 运行同一个冒烟脚本。

## 升级与回滚

1. 记录原程序版本/来源、操作系统架构、数据目录及远端卷或快照 ID。在一台隔离的旧版实例建立测试 Bot、会话和含唯一标记的附件，记录文件摘要、已有授权和 SSH 身份方式。预览标签仅有源码；进行旧安装器到新安装器演练时需取得有来源可核对的旧安装包。
2. Bot 空闲后释放控制会话。点击侧栏「设置 → 备份」导出加密全备份并保存密码；简洁模式先在「常规」开启「高级模式」。停止旧服务，另存完整原数据目录和外置私钥。云电脑文件位于远端，需独立备份卷。保留注册表、Bot 绑定、SSH 配置和节点记录的同一时间点副本。[备份范围与恢复入口](workspace-backups.md)
3. 安装与系统、架构相符的候选程序。验证版本、原 Bot/会话和附件摘要，发送一条合成消息；验证插件 grant、SSH 指纹、节点心跳、云电脑文件权限与桌面输入。需要测试应用内导入时，预览加密备份、确认替换并重启，检查目标凭据保留与旧数据安全副本。
4. 演练回退时先停止候选版，另存新产生的数据，再安装原版并恢复升级前同一时点的完整数据目录。按需恢复对应的远端镜像和卷快照；先核对文件、权限和绑定，再启用 Bot。恢复后重新核实曾撤销或轮换的身份。记录回退后的版本、会话、附件读回和可交互桌面。

## 上线前须留证的门槛

| 项目 | 放行条件与证据 |
| --- | --- |
| 候选提交 | 锁定审查完成的 SHA，确认 `package.json`、标签和产物版本。该提交具备静态检查、构建、Linux 测试及 CI 汇总的通过记录。合入版本号改动前核对 `release.yml` 的 main 分支触发条件。 |
| 更新源 | 根包、桌面更新配置、各平台校验和下载页统一使用 `Ebony-Vinyl/EACbot`。从上游更新源迁移时手动安装本项目发布包，保留源程序和升级前备份。归档候选 `app-update.yml` 和下载摘要。 |
| macOS arm64 / x64 | 在各自干净系统检查 DMG、ZIP、blockmap 和 `latest-mac.yml`。校验 Developer ID 和嵌套组件签名、公证、stapling 与最终分发包摘要，再做干净安装和完整升级/回退。 |
| Windows x64 | 正式版 NSIS 安装器与应用 EXE 必须使用同一份带可信时间戳的 Authenticode 签名，`app-update.yml` 必须校验相同的发布者。在干净系统核对 EXE、blockmap 和 `latest.yml`，记录安装、升级和回退结果。 |
| Ubuntu x64 | 在干净系统实际安装 DEB、启动 AppImage，核对架构、依赖、SHA256SUMS 与更新元数据。GitHub 托管 Ubuntu runner 用 `pnpm smoke:deb-command <候选.deb> --runner-vm` 实际执行剪贴板安装命令并校验 dpkg 状态，AppArmor 保持启用。发布前用候选包和本地更新源复现覆盖安装，正式发布后另验公开源。完整升级和回退保留同一数据集的前后对照。 |
| 草稿及正式发布 | 使用 Release 的 `verify_only` 先校验候选 SHA 的完整产物。再以草稿比对安装包、摘要、feed 和 blockmap。npm 的版本化 tarball 独立校验。发布后从用户入口读回 `releases/latest`、下载文件和实际更新结果。 |

各平台保存干净安装、升级、回退三次的版本、截图、日志以及同一份合成数据的前后对照。流程与资产清单见[发布指南](../releasing.md)。云电脑的五项外部设备验收按[真机操作手册](owned-cloud-computers.md)逐项回填。
