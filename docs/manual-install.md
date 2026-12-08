# EACbot 安装与手动放行

从发包方提供的渠道取得安装包和 `SHA256SUMS.txt`。先对照文件名和 SHA-256 摘要，再打开安装包。

| 你的电脑 | 固定下载名 | 本版文件名 |
| --- | --- | --- |
| Apple 芯片 Mac | `EACbot.dmg` | `EACbot-0.2.0-arm64.dmg` |
| Intel 芯片 Mac | `EACbot-intel.dmg` | `EACbot-0.2.0-x64.dmg` |
| Windows x64 | `EACbot-setup.exe` | `EACbot-0.2.0-setup.exe` |

同一行两个文件的内容和 SHA-256 一致。Ubuntu 桌面安装包尚未发布。Linux 自托管可使用 [GHCR 镜像](https://github.com/Ebony-Vinyl/EACbot/pkgs/container/eacbot)或 [EACbot CLI 安装包](https://github.com/Ebony-Vinyl/EACbot/releases/download/v0.2.0/eacbot-0.2.0.tgz)。

在 Mac 上可以从「 → 关于本机」查看芯片类型。只有下载的文件摘要与清单中同名文件一致时，才继续安装。

## macOS

1. 在终端进入下载目录，运行 `openssl dgst -sha256 EACbot-0.2.0-arm64.dmg`。Intel Mac 将命令中的文件名替换为 `EACbot-0.2.0-x64.dmg`。下载固定名字的文件时，请使用表中对应的文件名。
2. 打开 DMG，把 `EACbot.app` 拖到「应用程序」，从该目录双击 EACbot。
3. 如果 macOS 提示无法验证开发者，关闭提示，打开「系统设置 → 隐私与安全性」。在「安全性」区域点「仍要打开」，在确认窗口点「打开」，并按系统要求认证。

应用带有 macOS 执行所需的临时签名。首次启动仍可能需要为当前这份应用确认例外。[Apple 支持](https://support.apple.com/zh-cn/102445)

## Windows

1. 在 PowerShell 中切到下载目录，运行 `Get-FileHash .\EACbot-0.2.0-setup.exe -Algorithm SHA256`。下载固定名字的文件时，将命令里的文件名换成 `EACbot-setup.exe`。
2. 双击安装程序。如果 Microsoft Defender SmartScreen 提示「Windows 已保护你的电脑」，展开「更多信息」，确认显示的文件名，再点「仍要运行」。
3. 等待安装完成，从「开始」菜单打开 EACbot。受管理的设备可能由管理员决定能否为当前文件放行。[Microsoft SmartScreen 文档](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

遇到文件损坏或检测到恶意软件的明确提示时，请停止安装，向发包方核对下载。0.2.x 采用手动下载更新。更新前退出旧版并备份数据，再从 GitHub Releases 下载对应平台的新包覆盖安装。
