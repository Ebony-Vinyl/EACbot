# dev 分支交接（2026-11-22）

分支：`dev`，从 `origin/main@c4faa48` 出发。这份文档写给接手的人：现在代码是什么状态、哪些经过验证、哪些没有、下一步从哪下手，以及不要做什么。

## 一、这批改动是什么

两条互相独立的线，合在一个分支里：

1. **工作区界面**：桌面 52px 功能轨 + 280px 会话栏 + 圆角聊天画布 + 设置页进工作区，手机端会话头像条。前端的形状、几何和明暗取值按已保存的参考测量实现，组件、样式和业务接线全部是本仓库自己的代码。
2. **音乐**：完整的一等公民域（`server/music/`、`src/components/music/`、`src/lib/music/`、`electron/music-*.mjs`），含本地曲库、在线曲库、歌词、桌面歌词条、六套主题、迷你播放器和 Bot 工具。

另外删掉了 `plugins/eac/muse/`：音乐现在是核心域，不是插件包。理由写在 `docs/verification/music.md` 开头——打包后的桌面版不会启动进程插件，而账号令牌不能跨进程边界存放。

## 二、验证到哪一步了

以下都是本次跑出来的实际结果，不是推断。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过，退出码 0 |
| `pnpm lint` | 通过，0 warnings / 0 errors，6261 个文件 |
| `node scripts/generate-locale.mjs --check` | 通过，16 种语言、10577 条英文文案 |
| 新增模块测试 | **199 项全通过**，18 个文件：`server/music`、`src/components/shell`、`src/components/ui/primitives.test.ts`、`src/lib/use-spring.test.ts`、`src/lib/music`、`server/routes/music.test.ts` |
| 文件大小门禁 | **3 项失败，属既有**，见下 |
| 词汇守卫 | **失败，属既有**，见下 |

### 两个「既有失败」，不要当成这次引入的

`scripts/testing/file-size-ratchet.test.ts` 失败三项，且 `origin/main` 上这三个文件的**行数完全一样**：

| 文件 | 行数 | 门禁允许 |
| --- | --- | --- |
| `electron/main.mjs` | 3246 | 3232 |
| `src/components/Sidebar.tsx` | 1718 | 1693 |
| `src/state/store.tsx` | 3412 | 3383 |

`src/locales/vocabulary.test.ts` 失败，原因是 `EACbot Cloud`、以及 `omni`/`T3` 一类的旧名残留。`en.json` 里 `EACbot Cloud` 出现 50 次，`origin/main` 上也是 50 次；守卫文件本身这次没改。新增的音乐文案没有引入任何违规词（已逐键比对新增的 0 个、改动的 0 个英文键）。

**处理方式**：把这两个门禁当既有欠账，不要靠抬 cap、加 suppression 或删断言让它变绿。真正要修的是把这三个文件拆开、把旧名清理掉，那是独立的任务。

### 没验证的

- **没有在真实 Electron 窗口里跑过**。所有结论来自 typecheck、lint 和单测。
- **音乐没有解码过真实音频**。`server/music.e2e.test.ts` 用隔离 fixture 驱动真实 HTTP 路由，但不含 `<audio>` 元素；「放出来能听见」是手工检查，步骤在 `docs/verification/music.md`。
- **没有连过真实的在线音乐服务**。搜索、歌词、登录都可能返回 `risk_control` / `unreachable` / `not_found`，e2e 只断言响应封套。
- **整页视觉没有对照验收**。`docs/verification/workspace-ui.md` 记录了一次隔离 Edge 的复验（尺寸、发送、主题、会话栏拖动），但未覆盖原生窗口、全部功能页和逐像素对照。

## 三、从哪里开始读

1. 根 `AGENTS.md`，然后 `docs/verification/README.md`：所有变更必须在隔离 fixture 上验证，不许拿用户正在跑的应用或真实数据做实验。
2. `docs/verification/workspace-ui.md`：工作区几何、断点、验收记录与工程检查表。
3. `docs/verification/music.md`：音乐能证明什么、不能证明什么、真机手工检查清单、每个关注点对应哪个文件。
4. `docs/design/workspace-ui-sources.md`：界面每一部分的来源与许可。

## 四、地图

### 工作区壳

| 关注点 | 文件 |
| --- | --- |
| 壳与挂载 | `src/App.tsx` |
| 功能轨 / 导航 / 抽屉 | `src/components/shell/NeutralWorkspace.tsx` |
| 会话栏容器 | `src/components/shell/ConversationSidebar.tsx` |
| 手机会话头像条 | `src/components/shell/MobileConversationStrip.tsx` |
| 壳体样式 | `src/components/shell/workspace-shell.css` |
| 会话栏样式 | `src/components/shell/workspace-conversations.css` |
| 设置页容器样式 | `src/components/settings-workspace.css` |
| 弹簧动效 | `src/lib/use-spring.ts`（WAAPI，尊重 reduced-motion） |
| 隔离验收脚本 | `scripts/verify-workspace-ui.ts` |

界面没有第二套前端：新壳复用同一个 `App` 的既有业务状态、Action 和路由。

### 音乐

| 关注点 | 文件 |
| --- | --- |
| 线路契约 | `shared/music.ts` |
| 在线曲库协议（签名、传输、登录） | `server/music/kugou/*` |
| KRC / LRC 歌词 | `server/music/kugou/lyrics.ts` |
| 播放状态机 | `server/music/player.ts` |
| SQLite 曲库、歌单、偏好 | `server/music/store.ts` |
| 语音与音乐抢焦点 | `server/music/focus.ts` |
| 本地扫描与标签 | `server/music/local.ts` |
| Jellyfin、歌单导入、DSD 解码 | `server/music/{jellyfin,import,dsd}.ts` |
| 带 range 的流代理 | `server/music/stream.ts` |
| Bot 工具与逐回合策略 | `server/music/{tools,rpc}.ts` |
| HTTP 面 | `server/routes/music.ts` |
| 页面、迷你条、四套主题 | `src/components/music/*` |
| 音频图、EQ、淡入淡出 | `src/lib/music/engine.ts` |
| 桌面歌词条 | `electron/music-{lyrics,main}.mjs`，preload 为 `music-lyrics-preload.cjs` |
| 全局快捷键 | `electron/music-shortcuts.mjs` |
| 终端动词 | `server/headless/music.ts` |
| 端到端配方 | `server/music.e2e.test.ts` |

11 个页面在 `src/components/music/pages/`，4 套主题在 `src/components/music/nowplaying/themes/`。

### 音乐的几个硬性约定

- **控制是请求，不是事实**。`POST /api/music/control` 返回 `buffering` 且 `playbackConfirmed: false`；只有播放端回执 `POST /api/music/receipts` 带 `state: "playing"` 才把 `playbackConfirmed` 翻成 true。任何地方都不许在没收到回执时声称正在播放。
- **失败的曲目留在原位**，`failure.code` 记原因，不许偷偷跳到下一首掩盖。
- **Bot 访问分级**：`musicAccess` 是 `"off" | "read" | "control"`，存在 bot 上，缺省回落到 `config.music.botAccess` 再回落到 `"read"`。`read` 会隐藏改播放状态的工具（`server/music/rpc.ts`）。
- **流句柄**：`POST /api/music/stream` 签发句柄，带 `range` 请求返回 206 和文件真实字节，所以拖动进度可用。

### 配置

`config.json` 的 `music` 段由 `server/music/config-schema.ts` 校验，字段包括 `localFolders`（最多 64 条，每条 ≤2000 字符）、`jellyfin`、`desktopLyrics`、`botAccess` 等。改字段要同步 schema、默认值和文档三处。

## 五、明确不要做

1. **不要 reset / clean / 整仓 checkout**。这批改动是完整的，没有半成品占位。
2. **不要抬文件大小 cap 或加 lint suppression** 让上面两个既有失败变绿。
3. **不要为了「看起来更一致」把这些文件拆成半截**。要拆就一次拆干净，带测试。
4. **不要在没拿到回执时把播放写成成功**。这条是数据诚实性问题，不是风格问题。
5. **不要绕过隔离 fixture** 去对用户正在跑的应用或真实数据做验证。
6. **不要把参考截图、录音或第三方美术素材加进仓库**。

## 六、下一步建议顺序

1. 在真实 Electron 窗口里走一遍工作区：桌面明暗、390 宽手机、设置页开关往返、会话栏拖动。记录实际结果，别用单测代替。
2. 按 `docs/verification/music.md` 的真机清单跑一遍，重点是「语音压音乐后手动暂停不许自动恢复」和「切码率保持播放位置」。
3. 修既有欠账：拆 `electron/main.mjs`、`Sidebar.tsx`、`store.tsx`，清 `EACbot Cloud` 旧名。
4. 补齐原生窗口与全部功能页的视觉验收。

## 七、提交与推送状态

- 分支：`dev`，本次提交包含全部本地改动（204 个路径）。
- 主分支 `main` 未改动，未推送。
- `dev` 是开发分支，后续 PR 合到它，再从 `dev` 合 `main`。
