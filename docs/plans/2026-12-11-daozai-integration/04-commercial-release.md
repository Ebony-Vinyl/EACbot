# 商用、源码维护与发行计划

状态：主许可证已核查；**完整商业分发清单、服务授权、构建与制品验收尚未执行**。

## 1. 已确认的许可依据

上游固定提交：`b3df39ee4a176d1000a89a543469a4443e7f17fd`，调查时 `Cargo.toml` 标记版本 `0.6.76`。

[LICENSE 原文](https://github.com/Renly1994/xiaotang-daozai/blob/b3df39ee4a176d1000a89a543469a4443e7f17fd/LICENSE) 为 MIT：

> Copyright (c) 2026 小唐的Token and Daozai contributors
>
> … use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software …
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

据此，项目主代码可以商业使用、修改和收费分发。MIT 本身不要求公开二改源码，也不要求另向作者付费；必须在分发中保留适用版权及许可文本。

EACbot 的 Apache-2.0 代码和导入的 MIT 代码分别保留归属，不能把上游原版权替换成只有 EACbot，也不能将保留 MIT 误述为整套 EACbot 都改用 MIT。

这项结论适用于主许可证。第三方组件、品牌标识、插件、在线数据和服务权限按实际使用另行核查，MIT 不授予第三方商标权或服务调用额度。

## 2. 商用核查矩阵

T01/T24 为每个实际纳入项目记录：来源、固定版本、许可证/条款 URL 与日期、版权方、分发义务、修改点、发行档、处理结果。状态必须为已核实、需替换、未纳入或阻断，不能笼统写“全部 MIT”。

| 对象 | 调查所得事实 | 实施与发行处理 |
| --- | --- | --- |
| 岛仔主代码 | MIT | 保留 LICENSE、版权和来源；记录本地修改范围 |
| patched egui/eframe/网络等 vendor | 上游有本地补丁和多个依赖许可 | 保留各自许可证、补丁来源和 Cargo.lock；生成与 feature 相符的依赖清单 |
| 品牌图标 | 上游 THIRD_PARTY_NOTICES 有 Google、豆包、QQ、日历服务等素材声明 | 保留识别用途与适用声明；不把第三方标识作为 EACbot 自有品牌，不假称获得背书 |
| 字体、图标、着色器与素材 | 主 LICENSE 不能替代素材自身条款 | 逐文件盘点，验证嵌入/分发条件，不能确认则替换或不纳入 |
| 小组件/插件 SDK 与市场 | 插件有各自来源；市场与统计服务归上游运营 | 审核拟分发插件，不默认抓取或镜像整个市场；商业候选包中未批准来源关闭 |
| Xmas / Halo helper | feature/构建脚本可额外产生 exe 或嵌入 exe | 将源、运行时、依赖、许可证与制品摘要一起纳入；不忽略嵌入程序 |
| 天气与定位 | 上游使用 Open-Meteo、定位服务或用户配置的 QWeather | 核查商用 endpoint、配额、署名和隐私条件；“免费/无 Key”不作为商用授权依据，必要时付费或自备 Key |
| 音乐与歌词 | 来自系统媒体或特定在线适配/来源 | 区分媒体控制、内容获取和再分发；不因代码 MIT 就声称歌曲/歌词版权已授权 |
| 邮件与日历 | 使用用户账号或正式授权协议 | 保留服务权限边界，凭据与正文不外传；支持声明与真实验证一致 |
| AI 账号额度 | 上游可读现有账号缓存或独立连接 | 按用户主动授权、服务条款和实际可用字段实现；不默认读取登录缓存，不借额度展示传播凭据 |

参考上游 [THIRD_PARTY_NOTICES](https://github.com/Renly1994/xiaotang-daozai/blob/b3df39ee4a176d1000a89a543469a4443e7f17fd/THIRD_PARTY_NOTICES.txt)、[依赖说明](https://github.com/Renly1994/xiaotang-daozai/blob/b3df39ee4a176d1000a89a543469a4443e7f17fd/docs/DEPENDENCIES.md)、[隐私说明](https://github.com/Renly1994/xiaotang-daozai/blob/b3df39ee4a176d1000a89a543469a4443e7f17fd/docs/PRIVACY.md)。

发布门槛按具体依赖阻断，不因为某一可选在线功能未获授权而假装它可用。若将其从完整交付范围移出，须记录为范围变更，不静默删去需求。

## 3. 源码导入和维护策略

1. 将固定提交快照纳入 `native/daozai/`，来源和导入清单写入 `third_party/daozai/`；不在运行时下载源或最新二进制。
2. 保留生产必需的 `spike/`。它虽名为 spike，却被 `src/lib.rs` 在部分 feature 中直接引用，不能当作可删实验目录。
3. 保留八个本地 crate patch：`imap`、`imap-proto`、`eframe`、`egui`、`egui-wgpu`、`egui-winit`、`wgpu-hal`、`ureq`。先验证再考虑缩减，不直接改成 registry 同名版本。
4. 原生本地改动尽量集中在 EACbot host/protocol/page/service/identity 模块；必要的上游改动列出文件及原因，便于比较和升级。
5. 上游新版本只进入人工选定的升级流程：差异与许可证扫描 → 构建 → 合同 → 关键场景 → 原生 → 制品；不让上游发布自动进入用户安装。
6. 不导入上游开发者专用的绝对目录、Git 流程和测试机交付指令作为本仓库规范。上游许可证、贡献归属和协议事实保留。
7. 上游独立插件仓不因 MIT 主仓许可被自动纳入；每个选定插件单独固定版本和许可。

## 4. 构建档与依赖

### 4.1 档位定义

| 拟议档 | 内容 | 用途与边界 |
| --- | --- | --- |
| `fixture` | EACbot 协议与测试注入，唯一测试身份，禁止真实采集和外网 | 隔离验证；不能只靠运行时设置上游 test-build 环境变量 |
| `base` | 原生窗口、核心页面与 EACbot 集成，不默认启用第三方插件 host | 诊断与底座回归；不能宣称等价上游发行功能 |
| `integrated` | EACbot 集成 + 经核查的 `sdk-js,sdk-material` 与所需资源 | 本计划完整候选档；与上游正式包主要 feature 对齐并单独验证 |
| 可选扩展 | `sdk-wasm`、Halo 设备组件等 | 明确纳入时才构建与验证，未纳入时 UI 如实报告 |

上游 `Cargo.toml` 无默认 feature 组合；普通 `cargo build` 不等价于上游 `scripts/package.ps1` 使用的 `sdk-js,sdk-material`。EACbot 不用“能编译”代替“保留完整能力”。

### 4.2 工具链与构建陷阱

- 锁定可用 Rust/MSVC/Windows SDK 版本，保留 Cargo.lock；更新工具链与源升级分开验证。
- Cargo 工作目录设为 native crate，确保 `.cargo/config.toml` 的静态 CRT 设置生效；仅从仓库根传 `--manifest-path` 不足以保证加载嵌套配置。
- `sdk-js` 的 `build.rs` 会构建 Xmas helper，需要 Windows .NET Framework C# 编译器。核查其必要性、禁用行为、资源与许可。
- 上游 Halo 打包依赖 64 位 Python 3.12、锁定 wheel 与 PyInstaller；没有该组件时不要静默下载随机 exe，明确报告设备覆盖边界。
- `sdk-material` 使用 patched eframe / DirectComposition / DX12 / capture；需要图形回归，VM 无 GPU 的跳过不能视作实机通过。
- `app.rc` 中图标和版本资源与 Cargo 版本分开存在，需要统一生成/校验，制品显示的版本必须能对应 manifest。
- 编译产物必须有 `--version`/协议 hello 等可机器核验的身份，不依赖文件名判断版本。
- release `panic = abort` 等配置对应崩溃行为由主进程监督器处理，不能因进程退出丢失已持久化/未核实状态的区分。

## 5. 宿主身份与数据升级

### 5.1 必须改为受管身份的对象

| 对象 | 上游调查中的身份 | EACbot 计划 |
| --- | --- | --- |
| 文件数据 | `DAOZAI_DATA_DIR` 或 `%APPDATA%/Daozai` | EACbot userData 下专用目录；fixture 单独临时目录 |
| 单实例 | `Local\\Daozai.SingleInstance` | 按 EACbot product/profile 派生，不抢独立实例 |
| 托盘与唤起 | `DaozaiTray` 与岛仔窗口名 | 专属 class/消息与父进程，避免激活独立岛仔 |
| 凭据 | `Daozai.Mail`、`Daozai.Calendar` 等服务名 | 专属凭据 namespace；fixture 只用替身，不读真实 vault |
| 自启/卸载注册表 | `Daozai` Run value 和卸载 key | 托管模式不写上游身份，EACbot 安装器统一负责 |
| 更新/诊断/helper | 上游路径、feeds、临时 exe | 产品/profile 范围内，独立二进制和数据位置可追踪 |

测试不修改实际全局身份来“暂时避开”冲突。无法注入唯一身份的集成测试进入隔离 VM，不能直接在用户桌面执行。

### 5.2 已发现需要设计迁移的本地模型

- `TodoItem` 没有稳定 item ID；新增 list/complete 能力前必须加入向后兼容的持久 ID，不能按 UI 下标修改。
- 当前 MCP 日程输出截断到 100 条且没有 UID/source；新引用合同补齐来源与标识，不能按标题/时间猜同一个事件。
- `Shelf::save` 会吞掉写入错误；桥接成功回执需要可失败持久化，失败不报告保存成功。
- 当前 focus timer 不跨进程重启持久化；T16 需要明确时间基准、暂停/恢复、睡眠和单次完成事件的落盘设计。
- 本地设置、待办、日历、剪贴板和插件数据各有版本与备份策略；凭据不经普通 JSON 导出。

升级前创建明确恢复点；只迁移 EACbot 自己的数据副本。用户独立岛仔的数据若要导入，必须通过显式操作，不能默默改写。

## 6. 更新与外网治理

- EACbot 负责自己的安装与更新，Rust 托管进程不运行上游安装器，不注册第二套自启/更新权威。
- 上游 `auto_update = false` 不能保证停止启动时元数据检查；必须在托管模式切断启动检查、下载、备用链接和退出安装路径。
- `DAOZAI_TEST_BUILD` 在上游由 `option_env!` 编译时读取，运行时设置不足以隔离；上游 package 脚本还会清除此变量，不能直接照搬。
- 市场、下载统计、感谢墙、定位、天气、歌词和账号请求单列服务清单；未授权模块不开网络，不通过 UI 隐藏掩盖后台请求。
- 允许的可选在线功能显示来源、授权说明、请求目的与退出方法。诊断不收集 cookie、Key、邮件正文、验证码、剪贴板、文件内容或完整路径。

## 7. Windows 构建与 CI

未来修改 `package:win` 和 Windows artifact 流程，使同一源码身份完成：

1. 安装锁定 Node/pnpm、Rust、MSVC/SDK，以及确实纳入的可选工具。
2. 校验来源 manifest、Cargo.lock、vendor 补丁和许可证；以源/lock/feature/toolchain 为缓存键。
3. 构建 integrated native 程序及 helper，记录版本、协议、feature 与 hash。
4. 构建 EACbot UI、服务与 Electron；原生资源暂存至 `dist-native/daozai/win32-x64/` 等明确目录。
5. 在 `electron-builder.yml` 的 Windows `extraResources` 中复制 native executable、必要资源与许可，放在 ASAR 外。
6. 跑 unpacked packaged smoke，必须真正启动包内程序并完成握手/退出，不只判断文件存在。
7. 做安装与升级回退验证，生成 NSIS 和便携 ZIP，记录摘要与制品清单。
8. 产出供审阅的 artifacts；只有另行授权后才上传公开 release 或更新源。

不使用上游 NSIS installer 安装岛仔再作为 EACbot 前置；这会带来路径、更新、卸载和版本一致性问题。macOS/Linux 打包分支不应被 Windows Rust 构建无条件阻塞。

代码签名证书和时间戳策略按 EACbot 正式发行安排处理；没有签名时在交付中如实说明，不能把未签名测试包描述成已完成商业签名。

## 8. 升级、回退与退役

- 制品 manifest 包含 EACbot 版本、commit/工作区标识、上游 commit、native build ID、协议范围、feature、toolchain、所有 exe/hash。
- 协议不兼容时停止业务动作并显示可恢复的版本错误，不降级到无校验消息或下载上游最新包。
- 数据向前迁移必须可重复运行或带完成标记，失败保持原备份；向后不兼容时提供恢复到旧副本的明确流程。
- 回退整个 EACbot 与 native 配套版本，不只替换 exe 留下不兼容协议。
- 退出与卸载先停当前拥有的所有 native/helper；保留/删除 EACbot 岛数据遵循用户选择，不影响独立岛仔或其他工作树。
- 旧岛当前只在独立工作树，不需要在主线做“虚构删除”。若实施基线发生变化，先列可达入口、迁移映射与用户设置，再退役。
- 桌面歌词、语音浮层和其他桌面能力只有在新岛完整承担其用户场景并通过回归后，才考虑合并入口；不能因名字含浮层就移除。

## 9. 发行前检查项

- [ ] R01–R20 和 T01–T24 的实现/验收状态准确，缺项未伪装完成。
- [ ] 实际商业分发的源、组件、素材、插件、数据服务逐项完成许可处理。
- [ ] 声明 feature 与真实二进制、helper、许可和体积一致。
- [ ] 正常退出、崩溃、更新、卸载和回退均无受管进程残留。
- [ ] 未授权采集默认关闭，上游更新/市场/统计未从托管模式偷偷运行。
- [ ] 安装、升级、回退证据均来自真实包内产物与隔离数据。
- [ ] 交付包有 SHA256、构建身份、许可、使用/诊断说明和已知限制。
- [ ] 用户已另外授权公开发布、更新源变更或商业上线。

此清单用于后续候选发行验收；本次只编写计划，不触发任何发行、账号连接或商业服务操作。
