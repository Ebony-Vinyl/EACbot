# EACbot 工作区验收

桌面默认显示 52px 图标功能轨、280px 可调整会话栏和聊天区。搜索和新建位于会话栏，Inbox 等业务从功能轨或「更多」打开。助手头像和名称位于聊天顶栏中央。设置在工作区内打开，关闭后回到原活动页。移动端使用有可访问名称的会话头像条，并可打开完整列表或导航抽屉。

从当前 checkout 构建前端，再用该产物启动隔离验证。所有修改通过 fixture 执行。启动方式与清理规则见 [验证总规范](README.md)。

```powershell
pnpm build
$env:EAC_CDP_CHROME = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
node --experimental-strip-types scripts/verify-workspace-ui.ts .omb-scratch/verify-evidence/workspace-ui --static-dir dist --visuals --regressions --chinese
```

验证脚本记录构建入口哈希、fixture URL、PID、临时目录、日志、消息结果与截图。浏览器通过真实控件完成发送、设置开关、会话切换和会话栏调整。复验必须使用当前代码产物及脚本启动的临时实例。

2026-11-21 左侧功能轨与聊天顶栏复验：隔离 Edge 使用构建 `28060f6bb205d9679a2112cfd2214a7c8b1be7ea628715a6420409f121d5fd69`，运行 `--visuals --regressions`，记录目录 `workspace-ui-left-rail-28060f6-keyboard`。1440 × 900 明暗主题下量得功能轨 52px、会话栏 280px、聊天画布从 y=37 起、顶栏 38px；助手标题与聊天区中心对齐，模型选择在同一顶栏内。消息发送和刷新、设置返回、会话栏折叠和拖动宽度均通过。390px 的群聊切回与刷新、看板 Enter 切换再按 Escape 关闭、从会话抽屉进入 Inbox 均通过；另测了 767、768、1024、1600px 的横向溢出和手机抽屉的减少动效。隔离进程和数据目录已清理。该记录限于这些场景，未覆盖原生 Electron 窗口、全部功能页或逐像素对照。

## 工程检查记录

| 检查 | 本轮结果 |
| --- | --- |
| 基础控件 | 32 项行为测试通过。 |
| 导航、移动会话与抽屉 | 32 项通过，包含现有路由、Inbox 和用量入口、手机会话切换及键盘焦点。 |
| 会话行与群聊标题 | 62 项通过。 |
| 聊天控件 | 59 项通过，包含手机模型选择。 |
| 回合、输入法、队列和草稿 | 116 项通过。 |
| 动效 | 7 项专项通过，覆盖动画替换、退场隔离与减少动效。 |
| 设置 | 改造工作树 98 项通过、24 项失败。原工作区 95 项通过、25 项失败。两边有同样的 23 项 SSR 快照错误和 1 项 Simple 设置分区断言失败。 |
| 侧栏 | 接手时侧栏套件有 5 项失败。对侧栏头部的专项检查仍报告 3 项已有的 Automations 脚部断言失败。 |
| 文件大小 | 旧 `electron/main.mjs` 与 `src/state/store.tsx` 超限；侧栏和聊天文件在项目限制内。 |
| 对比度 | 仓库检查通过，保留 Midnight 填充强调色和错误色的既有对比度缺口记录。 |

## 隔离环境

真实浏览器步骤使用合成 bot、群聊、空会话与假引擎。证据路径记录在脚本输出中。原生 Electron 标题栏、全局快捷键、真实设备、通话和外部集成需要相应平台的专用验证。

早期 Vite 诊断的进程已退出。自动审批拒绝递归删除隔离目录 `D:/tmp/eacbot-verify-data-LZNStB`，理由为 `blocked by policy`，该临时目录保留。
