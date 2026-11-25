# 云电脑页面布局

用户确认采用 Muse 方向：左侧服务器与工作区，右侧主内容，白底与细分隔线，文件和终端保留标签切换，管理操作收起。

选择沿用现有组件重排，而非新增路由或替换连接协议；现有权限、revision、连接租约及取消流程保持原样。不增加 SSH 请求或依赖。性能和数据规模沿用现有目录，维护归属仍为现有 settings 组件。

本次实现为上述方向的布局调整，不声明与 Muse 原始截图像素一致。已检查 Electron 浅色整页空状态及真实工作区文件、终端、桌面截图。


## 验证记录

- TypeScript 检查、前端构建与 git diff --check 通过；构建保留现有 chunk 大小提示。
- 相关四个测试文件 26 项通过，随后新增状态同步测试，所在测试文件 4 项通过。
- 真实 Instabox 隔离工作区：命令、目录、720 KB 中文文件上传、编辑保存与回读、PTY 终端、实时桌面连接及退出通过。
- 验收进程退出码 0，日志确认 REAL_WORKSPACE_CLEANED。
- 验收中一次 HMR 中断命令，状态恢复后重新提交同一隔离命令，后续步骤通过；不将被中断请求记为成功。
- 截图：.omb-scratch/verify-evidence/owned-cloud/workspace-files.png、workspace-terminal.png、workspace-live-desktop.png；Electron 浅色整页截图 /tmp/eac-muse-desktop.png。
- 保持现有鉴权、revision、控制租约与操作拒绝条件。左侧状态复用右侧观察结果，无新增 SSH 请求。
