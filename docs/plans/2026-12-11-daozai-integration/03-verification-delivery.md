# 验证、证据与交付计划

状态：验证设计，**以下场景均未因本计划编写而被执行或通过**。

执行约束以 [仓库验证规范](../../verification/README.md) 为准。单元测试、fake transport、真实 Rust 原生窗口、真实账号/设备和打包程序是不同证据层级，报告不得相互替代。

## 1. 五层证据

| 层级 | 验证对象 | 能证明什么 | 不能替代什么 |
| --- | --- | --- | --- |
| L1：合同与单元 | TS/Rust schema、投影、去重、前置条件、持久化 | 数据与状态机规则正确，非法输入被拒绝 | IPC、桌面交互或真实业务完成 |
| L2：宿主集成 | 真实 Electron + fake native child/transport + 临时 profile | owner 检查、进程监督、设置、导航 reset、失败清理 | Rust 窗口、系统媒体、DPI 与硬件 |
| L3：业务闭环 | 真实 renderer/服务/任务核心 + 假引擎 + 真实 Rust 测试模式 | 从岛操作到原业务受理、执行和回流，隔离权限与恢复 | 外部账号、驱动、真实歌曲可播放及平台服务条款 |
| L4：原生人工 | 隔离候选程序、Windows 原生窗口、指定测试账号/文件/设备 | 停靠、多屏、输入、拖放、全屏避让、读屏、系统媒体 | 安装升级与公开发行流程 |
| L5：制品 | 同源安装/便携包、空白测试用户或 VM、升级副本 | 实际包内资源、版本、安装、升级回退、退出与许可 | 未具备的硬件/账号兼容性 |

## 2. 隔离环境必须包含的条件

EACbot 的 fixture 已隔离自身 home/data，但不能由此假设新增 Rust 程序自动隔离：

1. 使用临时 HOME/USERPROFILE/APPDATA/LOCALAPPDATA、Electron userData 与 Rust data dir。
2. 使用测试专属 native product/profile identity；mutex、tray/window class、凭据服务名、诊断、helper、注册表路径和自启身份均须隔离。
3. 启动前关闭剪贴板、全局键盘、通知正文、现有账号扫描、真实系统媒体控制、天气自动定位、更新与市场访问。上游默认值不能作为 fixture 默认值。
4. 账号、文件、邮件、日程、音乐和设备由合成端点或测试数据提供；测试文件不得引用用户目录。
5. 禁止 fixture 对上游更新、Gitee 市场、统计服务或真实账号发请求。Electron 请求过滤不能保护 Rust HTTP，Rust 端也要有 fixture-only 注入/阻断；独立 VM 可再做网络限制。
6. 所有 mutation 指定启动器打印的精确 URL/身份；task-core 有自己的 base URL 和认证，不能误用普通 Bot 的端口。
7. 不按程序名结束进程，不递归删除未经绝对路径校验的目录；清理只作用于启动器拥有的 child、handle 和临时根。
8. 留存日志与证据，清理运行数据。真实账号和原生硬件测试在用户明确允许的测试环境中单独进行。

## 3. 完整验收矩阵

编号是固定追踪键。任务与需求引用此表；增加或调整场景时保持引用一致。

| 编号 | 层级 | 操作与条件 | 必须观察到的结果 |
| --- | --- | --- | --- |
| V01 | L1/L5 | 从固定源码、锁文件和声明 feature 构建；核对来源与许可 | 构建身份、vendor 补丁、feature 和实际产物一致；许可齐备 |
| V02 | L2/L4 | 切胶囊/刘海、主题、四边停靠、缩放、页面顺序并重启 | UI 与配置一致，原生动画和配置保留，关闭模块停止对应服务 |
| V03 | L1/L2 | 共享协议样本、超限/分片帧、非法 JSON、未知字段/版本、乱序/重复 | 双语言校验一致；拒绝非法输入，解析内存有界，无命令执行副作用 |
| V04 | L2/L3 | 开启/关闭、握手超时、连续点击启动、重复应用关闭 | 单个受管子进程，状态正确，正常退出及强制清理均完成 |
| V05 | L2/L3 | 注入 child 崩溃、无响应、stdout 阻塞和持续重启失败 | 退避次数有界、可见错误、无变更重放，其他 Bot 功能继续可用 |
| V06 | L2/L4 | 睡眠恢复、断开显示器、父进程异常退出和更新退出 | 旧连接失效、重新握手后恢复；原生及辅助进程无残留 |
| V07 | L2/L3 | 工作区 A 有私有摘要与待处理动作，切换 B 后让 A 回包 | 先清 A 内容，旧动作拒绝，A 已受理结果不被错贴到 B |
| V08 | L2/L3 | rail、viewer、同源 iframe、未认证页面、锁屏和内容隐藏 | 不能发布/控制；锁屏不泄露工作、邮件、验证码和文件正文 |
| V09 | L3 | 两个 Bot、同一 Bot 两线程和群聊并发；离开聊天页/最小化 | 各项独立更新，工具活动真实，等待/排队/自动化不丢失 |
| V10 | L1/L3 | 在执行 A 的按钮上停止；随后 A 结束且 B 开始；重复点击 | 只停止被显示的执行；旧按钮不停止 B，群聊不会停止其他成员 |
| V11 | L3 | mission 创建、子任务、等待输入/子任务、失败、恢复和中断 | 状态来自权威数据；中断/取消/完成不同；页面未打开仍更新 |
| V12 | L1/L3 | mission 旧 revision、同 commandId 重试、待审批读取与回答 | 冲突不覆盖、重试不重复；审批进入真实 Agent，执行真实继续，原记录回流 |
| V13 | L3 | Herdr 多会话、后台更新、工具活动与本轮中断 | 显示真实能力和状态；旧执行令牌被拒；终端可用不冒充任务成功 |
| V14 | L3/L4 | 从岛打开指定 Herdr 会话/mission；停止本轮后再继续；单独结束 | 精确目标与视图被选中，草稿保留；停止不结束会话，结束另行确认 |
| V15 | L3 | 背景线程单选、多选、文字问题与团队收件箱复制请求 | 来源线程正确，格式正确，原问题结案、对应执行继续、徽标收敛 |
| V16 | L1/L3 | 审批已在主界面回答、撤销或过期；重复操作；需审核/密钥卡 | 旧操作被拒并刷新；复杂审核走完整 UI；不泄露秘密或绕过审核摘要 |
| V17 | L3/L4 | 快捷目标 A 切 B、中文输入法、失败重试、新线程与队列 | 消息发往明确目标；草稿不丢；排队、拒绝和失败回执真实且可追踪 |
| V18 | L3 | 打开隐藏窗口、未 hydration 页面、已删除/无权限的目标 | 等待就绪后精确定位；无效目标报告原因，不跳到首个或同名会话 |
| V19 | L3 | 看板任务与 mission 同名；routine 运行/等待/失败/暂停 | 分来源展示与显式关联；报告打开原记录，没有标题匹配误合并 |
| V20 | L3 | 手动运行与调度同时发生，重复点击取消/运行，打开简报 | 原并发/调度规则生效；不执行两遍；简报是实际 widget 或报告 |
| V21 | L3/L4 | 岛、主界面、Bot 轮流控制同一音乐队列，注入旧 revision | 队列/音量/进度一致，旧操作拒绝；音频 receipt 才确认实际播放 |
| V22 | L3/L4 | 切系统播放器来源、EACbot 自身 SMTC、换歌/拖动/暂停/无歌词 | 来源正确、控制不串、EACbot 不重复；旧歌词不串歌，无词状态真实 |
| V23 | L3/L4 | 音乐时朗读/通话、语音期间人手动暂停、音频失败 | 焦点按原规则切换，手动暂停不被自动恢复；不产生第二音频主人 |
| V24 | L3/L4 | 临时文件拖入→选 Bot 分析→结果回岛→交另一个 Bot | 附件、消息、产物和接力引用可追溯；一次意图只生成一次有效请求 |
| V25 | L1/L3 | grant 过期/换工作区、未共享产物、路径重解析、原文件被删 | 权限不扩张，失效可恢复草稿；移除置物记录不删除原文件 |
| V26 | L1/L3 | 任务绑定专注，暂停/重启/睡眠；喝水撤销；完成事件重投 | 状态按定义恢复，事件只处理一次；默认不自动触发 AI 或医疗同步 |
| V27 | L3/L4 | 本地/远程/邮件日程重叠；交 Bot 提取待办；创建显式关联 | 只读源不被写，UID/来源保留，提醒有唯一责任方，不重复建 routine |
| V28 | L3/L4 | 选邮件总结/草稿，验证码、锁屏、读通知、断线后重连 | 仅分享选择内容；敏感值不进模型与日志；操作/通知去重，已读持久化 |
| V29 | L1/L3/L4 | 无传感器/断网/额度过期、0 余额、不同电脑状态和账本 | 不可用、陈旧和 0 区分，设备/医疗/额度/用量分域，停止模块停止采集 |
| V30 | L3 | 假引擎 Bot 真正调用 todo/focus/calendar/device 工具并回读，随后撤销 | 原生 UI 和 Bot 结果一致；工具有作用域/幂等；离线或撤销立即拒绝 |
| V31 | L4 | 中文长名称、空/错误页、键盘、IME、200% 缩放、读屏与降动效 | 关键操作可达、不误发送、不截断不可恢复；伙伴动画不遮挡审批 |
| V32 | L4 | Windows 10/11、混合 DPI 多屏、四边任务栏、全屏/顶置/避让 | 不丢岛、不拦透明区域点击；显示器移除后回到可见位置 |
| V33 | L3/L4 | 多项提醒同时发生、免打扰/全屏、同事件多来源出现 | 审批等高优先级可找回，普通信息不抢焦点，同一事件只提醒一次 |
| V34 | L2/L3 | 固定负载下做关闭/启用基线、并发压力、8 小时运行 | 达到预算或记录偏差，队列有界，无持续内存增长和重复订阅 |
| V35 | L5 | 同一源码构建安装包/便携包；在空白测试用户安装运行 | 包内 executable 真正运行，版本/feature/hash 一致，资源与许可齐全 |
| V36 | L5 | 旧 EACbot 数据副本升级、设置迁移、失败安装与回退 | 原数据有恢复点，配置向前/向后规则明确，独立岛仔数据不变 |
| V37 | L3/L5 | 主程序/岛/服务分别崩溃，网络抖动，重复连接，强退后恢复 | 状态能核实、没有变更重放/双发送/多音频，未完成操作明确标示 |
| V38 | L2/L3 | 本地、自己的 Cloud、配对服务器切换；匿名页、撤权和伪造来源 | 只有受信主工作区有最小桥；远端拿不到本地进程/文件/偏好权限 |
| V39 | L1/L3 | EACbot 与岛仔测试插件分别请求展示/工具、伪造批准与越权调用 | 插件能力求交，无法互相继承权限或伪造用户动作；撤销可观察 |
| V40 | L4/L5 | 对照 R01–R20、旧入口、开关、退出、诊断和交付清单 | 全部有结果；旧岛未误导入，无额外自启/更新权威，制品与文档一致 |

## 4. 现有命令与未来命令

### 4.1 现有验证入口

以下已存在，但本次只写计划，没有运行这些测试或 launcher。实施时先执行受影响模块，再执行所需广泛检查。

```powershell
pnpm exec vitest run src/state/turn-status.test.ts src/state/stop-turn-store.test.ts src/state/thread-navigation.test.ts src/components/SidebarBotActivity.test.ts
pnpm exec vitest run server/place-inbox.e2e.test.ts src/components/inbox/InboxReading.dom.test.ts src/components/inbox/InboxEverywhere.dom.test.ts
pnpm exec vitest run src/next/foundation/api.test.ts src/next/personal/actions.test.ts src/next/personal/MissionCenter.test.ts
pnpm exec vitest run server/music.e2e.test.ts server/routes/music.test.ts src/components/ComputerFilesPane.test.ts server/message-file.test.ts
pnpm exec vitest run server/proactive-routines.e2e.test.ts
node --test electron/preload.node-test.mjs electron/preload-contract.node-test.mjs electron/desktop-notifications.node-test.mjs
pnpm exec vitest run --config core/missions/vitest.config.ts
pnpm exec vitest run --config core/terminal/vitest.config.ts
pnpm exec vitest run --config core/vitest.config.ts
```

根 Vite 的 include 不包含全部 `core/` 套件，任务核心的变化必须选择自己的配置。不能只跑根 Vitest 就宣称任务核心通过。

普通 Bot/聊天 fixture 在终端 A 启动：

```powershell
node --experimental-strip-types scripts/control-omb.ts launch
```

终端 B 使用启动器输出的 URL，替换下列 `PORT`：

```powershell
pnpm control:omb doctor --url http://127.0.0.1:PORT
```

UI、任务核心和 Rust 原生测试由 T23 的统一 fixture 编排其各自精确 URL/身份；不假设上面的单个 launcher 已包含新增 task-core 和原生程序。完成后中断拥有这些 child 的启动器，保留日志。

### 4.2 需要新增后才可运行的入口

拟新增入口，当前均不存在：

| 拟议入口 | 责任 |
| --- | --- |
| `node scripts/build-daozai.mjs --profile integrated` | 在 native crate 的工作目录中构建、验证并暂存声明特性档 |
| `node scripts/verify-daozai.mjs` | 编排隔离 EACbot、task-core、renderer 和 fake/native transport |
| `node scripts/verify-daozai-native.mjs --fixture` | 真实二进制、唯一测试身份、禁止真实采集与外网，验证管道和 UI 状态 |
| `node scripts/verify-daozai-package.mjs --resources <绝对目录>` | 真实包内产物、依赖、协议、许可、启动与退出 |

拟新增测试包括协议、supervisor、authority、各来源 adapter、native local service 和桌面 UI fixture；T03/T23 实施后补齐实际测试名与帮助。

Rust 定向合同测试与完整 feature 测试应在 `native/daozai/` 作为工作目录运行，使嵌套 `.cargo/config.toml` 生效。拟议命令：

```powershell
cargo test --locked --lib eacbot:: -- --test-threads=1
cargo test --locked --all-targets --features record,sdk-js,sdk-material --target x86_64-pc-windows-msvc -- --test-threads=1
```

完整上游测试中的系统集成部分必须先改为测试身份/注入式依赖或在隔离 VM 执行；不能因为测试来自上游就直接允许其接触真实凭据、注册表、剪贴板或独立应用。

### 4.3 里程碑与候选包检查

实现后按变更运行既有检查：

```powershell
pnpm typecheck
pnpm lint
pnpm i18n:check
pnpm check:contrast
pnpm build
```

M5/M6 再执行所需完整测试、Rust feature 档测试、packaged smoke 和原生矩阵。`pnpm test` 额外包含 broker、Electron、打包服务检查，不等同于一次 `vitest run`；核心和 native 套件还须单独记录。

## 5. 性能与可靠性目标

以下是拟议验收目标，不是已经测得的数据。T02 记录硬件、OS、显示器、构建档与 EACbot 关闭岛时的基线；T23 以相同条件复测。若上游底座已超预算，先分析并调整设计或提请调整目标，不能删掉指标冒充通过。

| 指标 | 初始目标与测法 |
| --- | --- |
| 启动 | 从启用到 native ready，本机暖启动 P95 ≤ 3 秒；首次冷启动单列，不混入网络鉴权 |
| 状态回流 | 本地权威事件已产生后到岛可见 P95 ≤ 500 ms；审批优先。轮询来源按其真实预算单列，不能冒充事件延迟 |
| 动作受理 | 无外网依赖的 fixture 操作 P95 ≤ 1 秒；超时显示处理中/未知，不虚构完成 |
| 空闲 CPU | 稳定 5 分钟后，增量总 CPU 占整机逻辑核能力的平均值 ≤ 1%；明确计算口径并计入子 helper |
| 内存 | Rust + helper + renderer 增量 RSS 目标 ≤ 250 MiB；基础/材质/插件档分别记录，不能只报主 exe |
| 原生动效 | 参考 60Hz 屏幕上交互期 P95 帧间隔 ≤ 25 ms；高刷新率、兼容渲染与低端硬件分别报告 |
| 稳定性 | 8 小时合成运行、100 次开关、100 次换工作区；无残留进程、订阅增长或超预算队列；内存无持续单向增长 |
| 断连/恢复 | 心跳、退出和重启符合接口预算；不重放 mutation；恢复后完整刷新快照 |
| 缓存/队列 | 所有集合有数量/字节上限；大列表截断可见，缓慢接收者不能无限消耗内存 |

上述指标需同时记录样本数、P50/P95、最大值、构建档和原始数据。不同机器的结果不混为一个“通过率”。

## 6. 原生与外部条件矩阵

- Windows 10 和 Windows 11 各至少一个实际环境；没有相应环境不能把支持范围写成已实测。
- 单屏 100%/150%/200%，混合 DPI 双屏；顶部/底部/左右任务栏及自动隐藏；屏幕拔插和休眠恢复。
- OpenGL 与 DX12 兼容回退；软件/虚拟 GPU 跳过不能替代实机材质与内存验收。
- EACbot 合成音乐与至少一个指定外部播放器；无媒体会话、不支持 seek、权限缺失分别验证。
- 邮件/日历至少一组隔离合成协议源与一个指定测试服务商；其他服务商保持“待真实验证”。
- 无设备、指定蓝牙设备、支持与不支持上报电量、传感器缺失。USB/可选 Halo 只按真正打包的组件验收。
- 使用当前实际安装的独立岛仔时只验证并存且不修改其数据；需交互或配置改动时改用隔离测试实例。

## 7. 交付目录与证据格式

每批拟输出到明确的 artifact 根；运行数据和凭据不进入仓库。长期报告可放在未来的 `docs/verification/evidence/daozai/`，大二进制存构建制品，不提交到 Git。

```text
delivery/
  manifest.json             EACbot/native 来源、版本、协议、feature、SHA256
  acceptance.md             R/T/V 对照、环境、逐项结果与未验证项
  known-issues.md           已知问题、影响和处理方法
  install-and-rollback.md   安装、配置、升级、回退、数据恢复
  licenses/                适用许可证、来源、品牌与服务说明
  evidence/                脱敏操作、权威状态、日志、截图、录屏与性能数据
  packages/                安装包、便携包与 SHA256SUMS.txt
```

每条 V 用例记录 `scenarioId`、EACbot/native 构建身份、环境、输入、真实操作、原系统结果、岛显示结果、状态、证据路径与限制。状态只用：未执行、通过、失败、阻断、跳过（明确原因）。

不得将请求已发出、回包 200、页面截图或 fake transport ack 单独作为工作闭环通过证据。需要同时看到原业务结果与岛上的收敛状态。

## 8. 交付门槛

- **内部开发预览**：可以只覆盖一个里程碑，但名称与报告必须说明边界，不能称为完整替换完成。
- **完整候选交付**：R01–R20 全部有实现与对应验收结果；平台/账号条件限制逐项列出。出现必交功能缺失时标未完成。
- **可发行**：无阻断缺陷、实际商业依赖已核查、L5 通过、升级回退和许可齐全；用户另外授权发布。
- **本次计划交付**：只验证文档完整性、引用、依赖和覆盖；不运行上述产品测试，不生成候选包。
