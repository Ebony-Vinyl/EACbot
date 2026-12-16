# EACbot 安装与手动放行

在 [EACbot Releases](https://github.com/Ebony-Vinyl/EACbot/releases) 的同一版本下载安装包和 `SHA256SUMS.txt`。以下以 0.2.1 为例。如果使用 0.2.0，请将文件名中的版本号换成 0.2.0。仅下载已公开的附件，草稿不提供公开更新。

| 你的电脑 | 固定下载名 | 本版文件名 |
| --- | --- | --- |
| Apple 芯片 Mac | `EACbot.dmg` | `EACbot-0.2.1-arm64.dmg` |
| Intel 芯片 Mac | `EACbot-intel.dmg` | `EACbot-0.2.1-x64.dmg` |
| Windows x64 | `EACbot-setup.exe` | `EACbot-0.2.1-setup.exe` |
| Ubuntu 24.04 x64 | `EACbot-amd64.deb` | `EACbot-0.2.1-amd64.deb` |
| Ubuntu 24.04 x64 便携版 | `EACbot.AppImage` | `EACbot-0.2.1-x86_64.AppImage` |

同一行两个文件的内容和 SHA-256 一致。0.2.0 没有 Ubuntu 桌面安装包。Linux 自托管可使用 [GHCR 镜像](https://github.com/Ebony-Vinyl/EACbot/pkgs/container/eacbot)或 [EACbot CLI 安装包](https://github.com/Ebony-Vinyl/EACbot/releases/download/v0.2.0/eacbot-0.2.0.tgz)。

在 Mac 上可以从「 → 关于本机」查看芯片类型。只有下载的文件摘要与清单中同名文件一致时，才继续安装。

## macOS

1. 在终端进入下载目录，运行 `openssl dgst -sha256 EACbot-0.2.1-arm64.dmg`。Intel Mac 将命令中的文件名替换为 `EACbot-0.2.1-x64.dmg`。下载固定名字的文件时，请使用表中对应的文件名。
2. 打开 DMG，把 `EACbot.app` 拖到「应用程序」，从该目录双击 EACbot。
3. 如果 macOS 提示无法验证开发者，关闭提示，打开「系统设置 → 隐私与安全性」。在「安全性」区域点「仍要打开」，在确认窗口点「打开」，并按系统要求认证。

应用使用临时签名，首次启动可能需要为当前这份应用确认例外。**Mac 请手动更新**，退出旧版后用新 DMG 中的应用替换「应用程序」里的旧版。[Apple 支持](https://support.apple.com/zh-cn/102445)

## Windows

1. 在 PowerShell 中切到下载目录，运行 `Get-FileHash .\EACbot-0.2.1-setup.exe -Algorithm SHA256`。下载固定名字的文件时，将命令里的文件名换成 `EACbot-setup.exe`。
2. 双击安装程序。如果 Microsoft Defender SmartScreen 提示「Windows 已保护你的电脑」，展开「更多信息」，确认显示的文件名，再点「仍要运行」。
3. 等待安装完成，从「开始」菜单打开 EACbot。受管理的设备可能由管理员决定能否为当前文件放行。[Microsoft SmartScreen 文档](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

## Ubuntu

在下载目录运行 `sha256sum EACbot-0.2.1-amd64.deb`，或换成实际下载的 AppImage 文件名。核对后使用系统安装器打开 DEB。便携版在文件属性中允许作为程序运行，再打开 AppImage。升级时沿用原安装方式。

## 更新前

若安装包损坏或检测到恶意软件，请停止安装，向发包方核对下载。更新前先备份并完全退出旧版，再下载对应平台的新包覆盖安装。从 0.2.0 升级时，请单独保留数据目录中的 `platforms/accounts.json`。添加 QQ 成员后降级所需的恢复步骤见[升级与回退](releases/v0.2.1.md#升级与回退)。
