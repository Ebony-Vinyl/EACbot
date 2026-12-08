# 自有云电脑验收

## 五项真机验收操作手册

[Issue #24](https://github.com/Ebony-Vinyl/EACbot/issues/24) 的五格都需要独立实测。使用专用管理账号、一次性测试工作区和合成文件。记录候选 SHA、应用与系统版本、UTC 时间、测试设备/主机别名、预期与实际结果、截图和脱敏日志。会话 ID 可以用前后一致的短摘要替代，配对码、令牌、私钥和备份密码留在测试环境。连接表单、备份和迁移入口见[使用指南](../owned-cloud-computers.md)。

### 1. 手机 Wi-Fi、5G 和断网恢复

1. 在隔离 EACbot 上部署一个测试工作区，准备可从 Wi-Fi 和 5G 访问的 HTTPS 地址。在电脑的远程访问设置生成有管理权限的一次性配对码，手机浏览器用该地址完成配对。电脑管理端记录节点最近心跳。手机从工作区导航打开「云电脑」，用屏幕上的键盘按钮在远程文档输入 `wifi-1`，保存成功的 `join`、`renew` 状态和时间。
2. 手机保持桌面页面在前台，关闭 Wi-Fi，只用 5G。桌面恢复后输入 `5g-2`，记录是否自动恢复、从网络可达至收到首帧的耗时。再短开飞行模式 10 秒后恢复。预期该页留在桌面，画面与输入恢复，无需重新配置主机。
3. 开飞行模式超过 90 秒并观察独立节点心跳。恢复 5G 后，预期通过新会话重连并继续编辑原文档。用同一已配对浏览器正常检查旧会话的 `POST /api/computers/desktop-sessions/<id>/renew`，使用原来的 `hostId`、`workspaceId`，预期 HTTP 409。验证新会话返回 200。彻底失去网络后服务端租约默认 60 秒过期，并在定期回收或下一次桌面接入时清理。
4. 将手机切到后台并回到页面。预期后台停止续租，前台重新接入并可输入。再离开云电脑，使用另一个已配对管理员接管并输入第四行。旧会话失效且另一台设备可以接管即通过。普通聊天权限应继续看到权限提示。
5. 在 390×844 尺寸参考的手机屏幕检查键盘面板、连接表单和保存按钮。验证无横向滚动、输入框聚焦后仍可访问提交按钮。附录屏、首帧耗时、旧/新会话状态、交接和节点心跳时间线。真机记录填写系统、机型和浏览器版本。

### 2. Windows 管理端首次连接

1. 从干净的 Windows x64 测试用户或虚拟机快照启动候选版，保存 `winver`、应用版本和工作区初始状态。使用该账号的 OpenSSH 或 ssh-agent 准备专用测试密钥。在 Linux 测试主机控制台用 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 核实指纹。
2. 点击侧栏云电脑图标。无可用桌面应自动打开连接表单；关闭后点窗口顶部「配置云电脑」可再次进入。填写名称、主机地址、端口、非 root 用户和已核实的指纹，点「保存并连接」。记录成功或具体出错环节。
3. 展开「管理云桌面」，创建并部署测试工作区，待就绪后回到侧栏云电脑。通过远程桌面输入日期标记并保存文件；离开页面、再次进入、读回原文件，再输入第二次标记。另一个测试客户端应能在 Windows 退出控制后接管。
4. 附首次表单、桌面前后标记、脱敏连接/释放记录。Windows 的 SSH 身份映射文件 ACL 是独立兼容项；记录本次实际采用的身份方式。

### 3. 全新 Debian/Ubuntu 安装与配对

1. 在可还原的新测试主机记录 `cat /etc/os-release`、`uname -m`、`command -v docker` 的结果和退出码。入场条件是找不到 Docker；已有 Docker 的机器请另列记录。准备可通过 SSH 登录且具备无密码 sudo 的专用非 root 账号，以及可从主机访问的 EACbot HTTPS 地址。
2. 在服务器详情运行「检查环境」，保留缺少 Docker 的结果。查看安装计划，勾选确认后仅提交一次。重新建立 SSH 会话，再运行环境检查，并用目标账号执行 `id -nG`、`docker info --format '{{.ServerVersion}}'`。预期该账号能访问 Docker，且复检通过。
3. 从页面下载节点程序，生成一次性码。按页面命令在目标机上用标准输入配对，配置文件权限用 `stat -c '%a %U' ~/.local/share/eacbot-node/config.json` 检查。保持节点运行，观察管理端至少两次 `lastSeen` 更新以及 Docker 可访问状态。
4. 用另一个空的测试配置目录、未过期的同一配对码再兑换一次，应被拒绝且原节点仍在线。演练结束时撤销节点，确认旧配置的心跳被拒，再恢复主机快照。附安装前后检查、两次兑换结果与时间线。

### 4. 重启后无人登录时节点常驻

1. 接续一台已配对的专用主机。以节点用户运行 `python3 node.py install-service`，检查 `systemctl --user is-enabled eacbot-node.service` 和 `systemctl --user is-active eacbot-node.service`。管理员为该测试用户运行 `loginctl enable-linger <节点用户>`，用 `loginctl show-user <节点用户> -p Linger` 确认 `yes`。
2. 在管理端保存最后一次心跳。在主机控制台记录 `cat /proc/sys/kernel/random/boot_id`；退出节点用户所有会话，由测试平台控制台重启主机。保持该用户未登录，观察管理端的心跳时间至少刷新两次，记录首次恢复耗时。观察窗口结束仍无更新则记录失败及网络状态。
3. 取得管理端证据后再登录，读回新的 boot ID、`journalctl --user -b -u eacbot-node.service --no-pager` 及服务状态，核对启动时间早于首次登录。完成后在测试机撤销节点；如需回收，运行 `python3 node.py uninstall-service`，将该用户的 linger 设置恢复至测试前状态。

### 5. 专用 VPS 镜像升级、故障恢复与完整降级

1. 选择能部署旧版和候选版的专用管理端与 VPS，先确认二者的确切应用版本及不可变镜像 ID，并能从快照还原。记录工作区 ID、revision、容器 ID、镜像及挂载：`docker inspect --format '{{.Id}} {{.Image}} {{range .Mounts}}{{.Name}} {{.Destination}} {{end}}' <测试容器>`。在该工作区终端写入唯一标记文件，然后记录摘要及权限：
   ```sh
   marker=$(mktemp /home/cua/workspace/eac-upgrade-XXXXXX)
   printf 'owned-cloud upgrade check\n' > "$marker"
   chmod 600 "$marker"
   sha256sum "$marker"
   stat -c '%a %u:%g %s %n' "$marker"
   ```
2. 等待 Bot 空闲，释放桌面与终端，停止写入。备份旧应用**完整数据目录**，同时给 VPS 磁盘及其承载 Docker 卷的磁盘做一致性快照；用独立还原副本读回标记。单独记录 SSH 身份引用与节点关联。应用备份与远端卷是两份不同的恢复材料。
3. 在测试端安装候选版，按其部署方式以候选镜像重建同一工作区。保留原卷和迁移副本。核对镜像和容器 ID 的变化、卷挂载位置、文件摘要/权限，实际登录并输入标记，再检查 Bot 仍绑定该工作区。旧无卷工作区先在管理详情按名称确认迁移；等状态为「迁移已完成」或通过「继续切换」完成。
4. 从升级前快照另起演练副本，在可回退的步骤制造一次可恢复失败，例如在工作区迁移已停机时由测试平台暂断管理端到测试 VPS 的网络，再恢复网络、刷新详情。记录实际阶段；「文件已核验」可继续切换，提供「恢复原工作区」时按提示恢复。若故障发生在应用切换或镜像启动阶段，则从应用及 VPS 双份快照恢复。记录失败原因、恢复条目和标记文件读回；需要观察到一次实际失败及恢复。
5. 完整降级先停止候选端，另存升级后新增的文件，再恢复旧程序、升级前同一时点的应用数据和 VPS 快照。核对旧镜像 ID、卷、私钥引用、工作区和 Bot 绑定，重新登录并验证输入，重复第 1 步的只读校验。核对节点身份并重新撤销曾撤销的配置。附三个阶段（升级前、升级后、降级后）的镜像、摘要、数字 UID/GID、权限和截图，并单列故障恢复记录。

回填 Issue 时每项记录“环境 / 步骤 / 预期 / 实际 / 证据 / 结论”。模拟响应、手机尺寸窗口和已安装 Docker 的主机各自保留其验证范围。下面是隔离脚本和历史实测记录。

## 隔离验证

从仓库根目录运行。浏览器脚本读取 `pnpm build` 的产物。在 macOS 可在这些命令的进程环境中设置 `TMPDIR=/tmp`、`AGENT_BROWSER_EXECUTABLE_PATH` 指向已安装的 Chrome、`EAC_UI_EVIDENCE_DIR` 指向独立截图目录。

```sh
pnpm build
node --experimental-strip-types scripts/verify-owned-node.ts
node --experimental-strip-types scripts/verify-workspace-backup.ts
node --experimental-strip-types scripts/verify-host-setup-ui.ts
node --experimental-strip-types scripts/verify-workspace-migration-ui.ts
node --experimental-strip-types scripts/verify-desktop-viewer.ts
```

节点脚本用真实 Python 客户端注册、发送模拟观察值、撤销并确认旧身份被拒。备份脚本在两个临时应用实例间恢复加密备份并续发会话。安装和迁移页面各自驱动真实组件、提交合成接口并截图；Viewer 使用回环 RFB 和替身 Docker/SSH 验证像素与输入。Viewer 脚本还在 390×844 模拟触屏上用实际配对 Cookie 打开完整应用，模拟断网、恢复网络和服务端 RFB 断开。它检查新的租约、旧续租 409、离开后另一管理员接管、键盘面板与连接表单。连接表单的任务服务响应由脚本模拟，桌面查看只使用正常的管理员配对。每个脚本最后一条 JSON 给出结果和相应服务日志位置。`verify-owned-cloud-ui.ts` 则需要显式提供专用 SSH/Docker 测试机的环境文件。

### SSH 凭据引用

VPS 配置生成和服务器安装检查现在可解析 `identityFileRef`。映射保存在应用数据目录的 `ssh/identity-files.json`，格式为 `{"version":1,"identities":{"credential:example":"/absolute/path/to/key"}}`。映射文件与私钥必须是当前用户所有的普通文件，禁止符号链接及组/其他用户访问；通常权限为 0600。应用只检查私钥元数据并把路径交给 SSH，不读取私钥内容。此映射需由管理员配置，尚未提供凭据管理页面；Windows ACL 和其他旧环境执行器的引用路径未验收。

共享解析器已接入旧环境连接检查和终端组合。`core/bootstrap/environments.test.ts` 的 20 项测试通过，其中验证连接检查调用引用解析器且不把解析路径放入返回摘要；`electron/core-service.node-test.mjs` 验证私有映射路径传入子进程，并在路径变更后重新启动。core 类型检查通过；这些仍不等于真实 SSH 私钥认证验收。

遵守 `README.md`，所有服务端和浏览器验证运行在独立 fixture。

```sh
pnpm exec vitest run server/remote-hosts server/remote-workspaces server/routes/computers.test.ts
pnpm build
TMPDIR=/tmp AGENT_BROWSER_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node --experimental-strip-types scripts/verify-desktop-viewer.ts
```

macOS 的长系统临时目录可能超过 agent-browser 的 Unix socket 路径限制；该命令仅为本次进程指定短临时目录。

隔离桌面脚本使用模拟 Docker/SSH 和 RFB 服务，验证实际浏览器像素、输入、剪贴板、租约、Bot 和独立工作区会话。它不证明真实 Docker 安装、网络和手机连接。

该脚本现已通过真实绑定 API 将测试 Bot 绑定到独立工作区，核对 Bot 状态返回独立工作区容器名，并打开绑定后的 Viewer、验证连接及注销断开。服务日志：`/tmp/eacbot-verification-evidence/server-1795289142584-17620.log`。这覆盖服务路由和 Viewer 集成；未覆盖真实模型调用与真实 VPS。

增加绑定后更换电脑后端被拒绝的断言后再次通过，日志：`/tmp/eacbot-verification-evidence/server-1795289299667-20126.log`。

同一隔离脚本已验证删除绑定 Bot 后接口返回工作区保留提示、绑定变为 null，独立工作区状态仍返回原容器名称；进程退出码 0。日志：`/tmp/eacbot-verification-evidence/server-1795289437491-22503.log`。容器为替身，不能据此宣称真实服务器文件删除/保留全流程已验收。

人工接管互斥也已通过隔离验收：Bot 的接管租约阻止独立工作区解绑和停止，错误租约不能释放控制，正确释放后绑定仍保持。日志：`/tmp/eacbot-verification-evidence/server-1795289518134-24023.log`。

发送一次真实服务调度到测试模型 CLI 后，读取该回合的 MCP 启动配置，已确认电脑工具参数含绑定主机 alias 和独立工作区的唯一容器 ID；脚本退出码 0。日志：`/tmp/eacbot-verification-evidence/server-1795289623400-26202.log`。这证明适配器调度配置，不证明真实模型已执行电脑工具。

绑定主机不可用的 Auto 负向验收已通过：状态接口和对话返回绑定服务器不可用，目标 Bot 回到空闲，测试模型的启动记录不变。系统的另一位故障处理助手仍在处理报告时，配置保护正确拒绝更改；逐任务等待其结束后，配置恢复与清理通过。日志：`/tmp/eacbot-verification-evidence/server-1795292384001-70252.log`。没有通过放宽占用检查来使测试通过。

`scripts/verify-workspace-migration-ui.ts` 使用隔离 fixture 和明确的模拟迁移响应，驱动实际组件验证名称确认、单次提交、完成后刷新及 390×844 布局无横向溢出。截图 `migration-confirm.png`、`migration-phone.png`、`migration-complete-phone.png` 已生成并检查手机确认页。它不证明实际服务器迁移或真机跨网。

`scripts/verify-host-setup-ui.ts` 已验证实际安装/配对组件的只读检查、勾选确认后单次安装请求、状态刷新、生成及撤销配对码、390×844 无横向溢出。响应为模拟安装结果；截图 `host-setup-desktop.png`、`host-setup-phone.png` 已生成，手机截图已检查。它没有安装任何远端软件。

扩大到主机、工作区、VPS、相关路由及组件的回归：41 个测试文件通过，190 项通过、1 项跳过。happy-dom 的 iframe 页面加载被测试环境禁用而打印提示；实际 Viewer 的页面加载、像素和连接由隔离浏览器脚本覆盖。

## 2026-11-22 真实测试

节点客户端隔离联调：`TMPDIR=/tmp node --experimental-strip-types scripts/verify-owned-node.ts` 已通过。真实 Python 客户端通过标准输入兑换一次性码、保存私有配置，通过 HTTP 上报测试 Linux 观察值；服务端显示在线，撤销后同一令牌的请求被拒绝，持久化文件不含明文令牌。日志：`/tmp/eacbot-verification-evidence/server-1795291051097-48076.log`。这是回环网络与合成主机观察值，不是远端 Linux 常驻服务验收。

配对页面组件已验证非 HTTPS 地址禁用配对、确认撤销后清除显示的配对码。节点、安装和工作区新增模块的 `oxlint --deny-warnings` 检查通过。真实服务器的短期 SSH 凭据已失效，浏览器测试空间已结束；恢复访问需要重新建立获授权的浏览器任务空间。

用户指定的 Instabox 测试机器：Debian 13 x86_64，Docker 29.8.2，4 vCPU / 8 GiB。使用短期 SSH 凭据、临时应用数据目录、独立测试容器；没有连接用户的日常 EACbot 数据。

已实际通过：

- 使用 `vpsComputerAction` 拉取固定基础镜像并构建工作区镜像。
- 容器桌面就绪、驱动版本匹配、私有网络、无宿主挂载。
- 实际执行上传/目录/下载脚本，中文文件内容往返一致。
- 使用 `vpsComputerScreenshot` 获取并人工查看正常 XFCE 桌面。
- 使用应用生命周期函数停止并重新启动容器，文件内容保留。
- 应用管理的 SSH 环境配置与默认 Docker runner 连接成功。
- 使用 `WorkspaceTerminals` 创建真实远端 PTY，输入输出、35×101 缩放和退出释放通过。
- 隔离服务挂载真实目录页面，通过创建独立工作区、部署、执行命令和文件目录查看；生成的中文文件出现在页面中。截图为 `workspace-files.png`。
- 新建独立工作区使用专用命名卷：写入中文文件、删除容器、重新部署后容器 ID 变化，文件内容完整读回。结果为 `real-volume-recreate.json`。此次验证不覆盖旧无卷容器迁移或镜像版本升级。
- 上述临时容器和数据卷清理完成。生产 `removeWorkspaceData` 对同一已删除卷再次调用成功，远端卷目录读回确认测试卷不存在，结果为 `real-volume-cleanup.json`。这不替代完整网页删除流程验收。

截图和结果位于 `.omb-scratch/verify-evidence/owned-cloud/`。不在仓库中保存 SSH 凭据或完整环境记录。

实际遇到的问题：SSH 网关一次调用需要数秒，45 秒截图总预算不够。预算调整为 90 秒后截图通过；独立的单命令超时和清理预算继续保留。VPS 回归结果为 53 通过、1 跳过。

旧无卷工作区迁移测试完成快照、复制和新容器创建后，独立 Node 进程因等待计时器 unref 提前退出，记录保留在 replaced 阶段。已移除就绪等待计时器的 unref；正在复用同一条记录检查新容器文件并执行恢复，不能将本次中断记录视为完整迁移成功。

后续读回已确认新容器中的中文文件与 0600 权限正确，并通过真实恢复函数将原容器还原到原名称、重新启动，迁移记录变为 rolled-back。原文件完整读回，临时的新旧容器、快照和数据卷均已清理，验证进程退出码为 0。证据为 `real-migration-recovery.json`。这证明中断后的恢复路径，不等于未中断迁移及网页操作全流程已通过。

## 尚未证明

安装资源打包检查已通过：`pnpm build:server` 成功，加载 `dist-server/server/remote-hosts/setup.js` 的计划函数，确认打包脚本与源码字节一致且主机绑定摘要一致。该检查没有执行 SSH 或安装软件；最新完整类型检查通过。

- 浏览器桌面接管、文件上传下载与编辑、浏览器 PTY 的完整真实服务器流程；已验证的页面范围仅为上列操作。
- 从无 Docker 的服务器自动安装、一次性节点配对。
- 手机 5G 跨网络、机器休眠恢复和账号撤销端到端。
- Bot 绑定独立工作区后的真实模型任务。
- 镜像升级/重建的数据卷迁移、故障回退、大文件流式下载。

新建独立工作区的 `/home/cua/workspace` 使用经归属核验的专用数据卷，真实容器重建后保留已验证；该目录外的文件仍在容器层。旧无卷容器保持原行为，stop/start 保留不等于重建保留。升级迁移、回退和用户界面重建流程尚未完成。

### 迁移副本收尾补充

终态工作区提供“清理迁移副本”，要求当前名称与 revision。完成迁移时保留新工作区和数据卷，清理旧容器与快照；回退后保留原容器，清理复制的数据卷及迁移副本。成功后移除迁移记录，允许回退后的工作区重新迁移。清理失败保留记录以供重试，当前容器身份不符时拒绝执行。

`verify-workspace-migration-ui.ts` 已在隔离服务中验证名称确认、迁移完成、清理后保留独立存储状态，以及 390×844 布局；迁移响应由 fixture 提供，不代表真实 VPS 清理验收。截图：`.omb-scratch/verify-evidence/owned-cloud/migration-finalized-phone.png`。

### 全仓验证补充（进行中）

- `pnpm exec vitest run --config core/vitest.config.ts`：16 个文件、213 项测试通过。
- `python3 -m unittest discover -s deploy/owned-host -p 'test_*.py'`：5 项通过；`bash -n deploy/owned-host/setup.sh` 通过。
- `pnpm exec vitest run` 已结束：146 个文件失败、2413 个文件通过、28 个文件跳过；405 项失败、32052 项通过、229 项跳过、3 项待办。`pnpm test:electron` 已结束：1778 项中 1713 通过、56 失败、9 跳过，退出码 1，不能记录为通过。运行日志分别为 `/tmp/eac-owned-full-vitest.log`、`/tmp/eac-owned-electron-tests.log`。
- Electron 日志发现缺失 `boat-offer` 模块的导入、托盘葡萄牙语断言等失败；前者在 HEAD 文件树中也不存在。单独运行 `node --test electron/startup-tray.node-test.mjs` 复现 12 通过、1 失败：期待葡萄牙语但得到英文。相关托盘文件未在本次改动中修改；其余失败尚待归因，不据此声称全仓回归通过。

### 生命周期版本及基线归因

工作区页面的 provision/start/stop API 现在要求观测到的 revision，取得生命周期锁后先持久化新 revision，再调用远端动作。未知远端结果不会恢复旧版本。页面发送观测版本，缺失和过期请求被拒绝；Bot 调度等其他入口的统一访问契约仍待审计。

Electron 备份测试使用当前测试文件与 `git show HEAD:electron/main.mjs` 在临时目录比较，39 项中 1 通过、38 失败，复现 `createCoreService is not defined`。这组失败在本次主程序改动之前已存在，日志 `/tmp/eac-owned-backup-baseline.log`；其余全套失败尚不能全部归为基线。

- Bot 手动 provision/sleep 入口也会在远端操作前更新绑定工作区版本。隔离 Viewer 验收已通过：Bot provision 后绑定版本增加，旧版本工作区 stop 请求被拒绝，随后 Bot 工具仍指向绑定容器；日志 `/tmp/eacbot-verification-evidence/server-1795293897454-1724.log`。此证据使用模拟 Docker 与 SSH，不代表真实 VPS 操作。
- 最新 `pnpm typecheck` 通过。全仓 Vitest 原进程现已结束，结果见上方全仓验证补充。

### 服务端产物复核

`pnpm build:server` 与 `node scripts/smoke-packaged-server.mjs` 均退出 0。使用实际编译模块 `dist-server/server/remote-hosts/assets.js` 读取 setup.sh/node.py，内容与源码逐字相等；初次探测误用了不存在的 dist-server/remote-hosts/assets.js 路径，随后已以正确产物路径验证。构建日志 `/tmp/eac-owned-build-server-latest.log`，打包冒烟日志 `/tmp/eac-owned-packaged-smoke.log`。这次构建在新增注册表版本上限检查之前结束，最终发布前仍须重建。

工作区注册表版本上限检查已加入，拒绝整数溢出且不写坏原文件，注册表 11 项测试通过。

### main 接续复核

- 重新运行主机、工作区与 owned-host-setup、owned-nodes、computers 路由专项：27 个测试文件、92 项全部通过。日志 `/tmp/eac-owned-resume-targeted.log`。
- 注册表版本上限检查加入后，重新运行 `pnpm build:server`，退出码 0。日志 `/tmp/eac-owned-resume-build.log`。
- 全仓失败尚未全部归因，不作为本功能验收通过的依据；真实服务器与手机跨网缺口保持未验收。
- 重建后执行 `node scripts/smoke-packaged-server.mjs`，隔离打包服务冒烟退出码 0；日志 `/tmp/eac-owned-resume-smoke.log`。`git diff --check` 通过。

### 恢复真实连接后的验收

2026-11-22 恢复用户指定 Instabox 测试机，SSH 实测 Linux 与 Docker 29.8.2。完整迁移脚本退出 0：快照、复制、切换到新容器后中文文件及 0600 权限读回一致，旧容器保留且停止；测试新旧容器、快照和卷已清理。证据 `.omb-scratch/verify-evidence/owned-cloud/real-migration-complete.json`，过程日志 `/tmp/eac-instabox-test/migration-resume.log`。这补足未中断迁移路径，不代表成功后回退或浏览器迁移已验收。

成功迁移后回退亦已真实通过：生产恢复函数把原容器重新命名并启动，中文内容及 0600 权限读回一致；脚本退出 0，测试新旧容器、快照和卷清理完成。证据 `completed-migration-rollback-result.json`，日志 `/tmp/eac-instabox-test/completed-migration-rollback.log`。安装脚本只读 `--check` 通过，证据 `real-setup-check.json`；服务器已有 Docker，不能算从无 Docker 安装验收。最新 `pnpm typecheck` 退出 0。

真实 UI 文件编辑往返通过，脚本退出 0：读取原文件、保存中文修改、重新打开并核对文本，清理完成；日志 `/tmp/eac-instabox-test/ui-edit-roundtrip.log`。随后扩展验证发现目录扫描与另一工作区删除并发时，Docker inspect 因容器消失导致整个目录失败。已加入一次有界重新扫描，`server/vps-inventory.test.ts` 10 项通过，真实组合复验仍在运行。

真实 Linux 节点公网联调通过，进程退出 0：临时 HTTPS 通道仅转发注册及心跳两个公开接口，远端实际 Python 客户端兑换一次性码，上报 x86_64 与 Docker 可访问状态；服务端撤销后客户端退出码 77。远端临时程序及配置、隧道与隔离服务均清理。证据 `real-node-result.json`，日志 `/tmp/eac-instabox-test/real-node.log`。未安装 systemd 常驻服务，不等于开机启动验收。

真实 systemd 用户服务验收通过：安装前确认无同名服务；执行客户端 install-service 后实际在线并上报 Docker，撤销后 systemd ExecMainStatus 为 77；执行 uninstall-service 后再次 SSH 确认 unit 文件不存在。脚本退出 0，临时配置及公网通道已清理。证据 `real-node-service-result.json`；不覆盖主机重启或未登录开机运行。

### 文件传输与真实桌面追加验收

720000 字节中文文件已通过真实浏览器上传，并用容器内 cua 用户读回大小和 SHA-256，与原始内容一致。证据 `real-upload-hash.json`。上传扩大为 256 KiB 分块；普通命令仍限制 64 KiB，内部文件传输脚本限制 512 KiB。相关 29 个文件、112 项测试通过。

真实终端输入返回 PTY_OK，截图 `workspace-terminal.png` 已检查。关闭终端后文件请求先遇到占用 409，再自动重试为 200；实时桌面建立成功并显示 XFCE，截图 `workspace-live-desktop.png` 已检查。退出桌面后测试工作区清理完成，脚本退出 0，日志 `/tmp/eac-instabox-test/ui-desktop-focused.log`。此轮尚未验证桌面键鼠输入，不能把看到画面等同于输入可用。

修复与验证边界：目录扫描遇到并发容器删除时有界重扫；上传取消清理等待在途写入释放；终端与桌面的建立请求允许 120 秒，后续短请求保持原预算；客户端断开后的迟到会话被释放。新增断开连接路由回归通过。早期编辑器超时已定位为验收脚本匹配到了上传进度中的文件名，实际编辑按钮仍禁用、没有发出读文件请求；等待条件已改为真实文件行和可用按钮。

真实 Viewer 输入通过：浏览器鼠标点击打开远端 XFCE 终端，逐键输入命令写入 desktop-input.txt，随后以远端 cua 用户读回 eac_desktop_input_ok。证据 `desktop-input-result.json` 与 `desktop-keyboard-input.png`。自动化的批量插入文本没有触发 VNC 按键，逐键事件可用；不能把前者算作键盘故障。交互验收退出码 0，测试工作区及数据卷清理完成，日志 `/tmp/eac-instabox-test/ui-desktop-input.log`。

新增客户端断开路径曾返回不符合 RouteHandler 的 true，服务端构建检测到类型错误；改为无返回值后 `pnpm build:server` 退出 0，日志 `/tmp/eac-instabox-test/current-build-server-fixed.log`。

### 真实模型绑定工作区

使用已配置的 DeepSeek V4.1 Flash 接口，在临时应用数据中新建提供方与 Bot，绑定独立工作区。真实回合调用 agents_select_computer、computer_list_apps、computer_launch_app、computer_run_steps；两次步骤参数失败后自行恢复。服务端独立执行 cat 读回随机标记，与请求一致。脚本退出 0，临时工作区与应用数据已清理。证据 `real-model-result.json`、`real-model-messages.json`，日志 `/tmp/eac-instabox-test/real-model-ssh-budget.log`。

真实握手耗时 8477 ms，超过此前 8000 ms：为内置 SSH 电脑标记 transport，启动预算使用 30 秒；普通命令服务器仍为 8 秒。111 项 MCP 测试通过。最新服务端构建与打包冒烟均退出 0，日志 `/tmp/eac-instabox-test/mcp-budget-build-fixed.log`、`/tmp/eac-instabox-test/mcp-budget-smoke.log`。

真实模型暴露旧 VPS 提示词把所有文件描述为重建即丢失；已改为区分托管持久卷、容器层和无卷旧工作区，禁止在未确认存储模式时断言持久性。提示词测试 46 通过、1 失败；失败为未改动的 cloudHomePrompt 品牌词断言，未声称全仓通过。

真实迁移终态收尾通过：执行 finalizeWorkspaceMigration 清理旧容器与快照后，当前工作区的 migration 记录移除，中文文件再次读回一致；测试当前容器及数据卷清理完成，退出码 0。证据 `migration-finalize-result.json`，日志 `/tmp/eac-instabox-test/migration-finalize.log`。

### 本轮最终构建与资源核对

最终 `pnpm build`、`pnpm build:server` 均退出 0，日志 `/tmp/eac-instabox-test/final-build.log` 与 `/tmp/eac-instabox-test/final-server-build.log`。前端存在大 chunk 警告，不等于构建失败。`git diff --check` 通过。远端读回仅剩原专用测试容器，临时容器与数据卷已清理；本轮临时 SSH 凭据在 Instabox 页面撤销并确认从列表消失，私有临时凭据副本已移除或脱敏。

真实手机 5G/休眠恢复、Windows 管理主机、全新无 Docker Linux 安装、原生文件保存选择器等仍缺少对应环境或人工参与。USB 设备列表为空；已向用户请求测试条件，尚未收到答复。其他计划中的统一访问模型、完整故障矩阵与最终发布验收仍保持未完成，不以本轮核心路径通过替代。

### P0 公共访问检查接入

用户确认兼容性边界后，将公共 access 模块的目标与 revision 判断接入独立工作区请求、终端及桌面会话的有效性检查，以及绑定工作区的模型执行校验。能力判断使用已有状态结果，覆盖命令/文件传输执行路径、终端、桌面连接、截图和模型电脑工具；管理员授权仍先于目标读取，控制租约、迁移保护与生命周期锁保持不变。未新增客户端字段、远端探测或 SSH 往返。

验证：扩展回归 20 个文件、139 项通过、1 项跳过；截图入口收拢后专项 88 项通过、1 项跳过。类型检查、目标 oxlint 和 git diff --check 通过。隔离服务 Viewer 验收退出 0，覆盖身份与绑定目标、旧版本拒绝、退出释放、重连、注销断开，以及绑定主机不可用时拒绝 Auto 且不回落本机；日志 `/tmp/eacbot-verification-evidence/server-1795334250773-83232.log`。此次采用模拟 Docker/SSH/RFB 的隔离 fixture，不冒充 P0 修改后的真实服务器复验。

用户已明确目前没有可用手机，5G 真机验收维持未完成，不以手机尺寸模拟代替。

P0 接入后的 `pnpm build:server` 与 `node scripts/smoke-packaged-server.mjs` 均退出 0，日志 `/tmp/eac-instabox-test/p0-server-build.log` 和 `/tmp/eac-instabox-test/p0-packaged-smoke.log`。改动保留在 main，尚未提交。

## 2026-11-26 提交前复核

本轮将现有实现按功能拆分提交，复核只使用临时应用数据、模拟 Docker/SSH/RFB 和隔离页面；没有重新使用历史真实服务器凭据。

- `pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm build:server` 通过。前端构建保留大 chunk 与第三方纯函数注释警告。
- 针对本次新增/修改测试及 VPS SSH 回归运行 Vitest：48 个文件，412 项通过、1 项跳过、2 项失败。失败分别是系统提示词品牌断言，以及 VPS 路由用例中定时计划 `runOn` 期望 `eacbot` 而实际为 `maus`。
- 对原始 `c4faa48` 的隔离源码快照运行上述两个失败用例，也均失败；VPS 用例在 PIDs 调整命令检查处更早失败，因此不能把两次运行描述为同一断言的复现。
- `pnpm exec vitest run --config core/vitest.config.ts`：16 个文件、213 项通过。
- `node --test electron/core-service.node-test.mjs`：1 项通过；`pnpm check:electron`：393 个模块语法检查通过。
- `python3 -m unittest discover -s deploy/owned-host -p 'test_*.py'`：5 项通过；`bash -n deploy/owned-host/setup.sh` 通过。
- `node --experimental-strip-types scripts/verify-owned-node.ts` 通过：真实 Python 客户端在回环 fixture 中完成配对、合成心跳和撤销。
- 使用 `TMPDIR=/tmp` 运行 `scripts/verify-desktop-viewer.ts`、`scripts/verify-host-setup-ui.ts`、`scripts/verify-workspace-migration-ui.ts`，均退出 0。覆盖独立工作区与 Bot 绑定、版本拒绝、桌面输入/重连/注销断开、远端不可用拒绝 Auto，以及安装确认、配对撤销和迁移清理页面。桌面服务为模拟 RFB，安装与迁移页面使用合成接口。
- `node scripts/smoke-packaged-server.mjs` 退出 0，覆盖无依赖目录启动、MCP、CLI、加密备份和桌面入口。
- 全仓 Vitest 使用 `pnpm exec vitest run --bail=1` 预检，在云端借用记忆用例等待转储超时后提前停止；未运行完全部套件。
- CI 范围清单、文件体积、入口路由数量及术语检查仍失败。本功能新增了入口与 VPS 模块体积，不能把所有体积失败都归为基线。完整回归没有通过。
- `pnpm exec vitest run scripts/testing/verification-docs.test.ts`：5 项通过、2 项失败，剩余失败为既有 Herdr 测试文件引用和其他验收文档缺少 README 入口；本功能文档的入口及引用已修正。
- 使用 ego-browser 挂载原始设置组件和当前设置组件，确认服务器列表、内联工作区及文件标签可见且没有页面错误。截图使用合成服务器和文件，见 [修改前](../pr-screenshots/owned-cloud/before.png)、[修改后目录](../pr-screenshots/owned-cloud/after-overview.png)、[工作区文件](../pr-screenshots/owned-cloud/after-files.png)。这些截图不作为真实服务器连接证据。

手机 5G、休眠恢复、Windows、全新 Linux 安装、镜像升级和完整发布/降级验收仍未完成。

## 2026-11-26 云电脑纯桌面入口验收

侧栏「云电脑」改为直接显示真实远程桌面，自动选择目录中正在运行的第一台电脑；连接成功后内容区没有工作区列表、管理按钮、工具标签或查看器控制栏。连接及生命周期管理保留在设置的资源面板中。页面复用现有权限、SSH 和控制租约，退出时释放会话，不触发创建、部署、启动或删除。

实际执行：

- `pnpm exec vitest run src/next/settings/CloudComputerScreen.test.ts src/next/settings/RemoteWorkspaceDesktop.test.ts src/next/pages/CommandPageView.test.ts src/next/pages/shell-wiring.test.ts src/components/ResourceSettings.test.ts src/next/settings/CloudComputerSettings.test.ts src/lib/desktop-connection.test.ts`：7 个文件、52 项通过。
- `pnpm exec vitest run src/next/settings/CloudComputerScreen.test.ts src/next/settings/RemoteWorkspaceDesktop.test.ts src/next/pages/CommandPageView.test.ts src/next/pages/shell-wiring.test.ts src/components/WindowPlaceTitle.test.ts src/components/WindowFrameBar.test.ts`：6 个文件、44 项通过，与首组包含重复回归。
- `pnpm typecheck`、`pnpm lint`、`pnpm i18n:check`、`pnpm exec vite build`、`git diff --check` 均通过。构建仍提示现有 CSS highlight 和包体积警告。
- 按本目录 README 启动独立数据目录后执行 `TMPDIR=/tmp AGENT_BROWSER_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node --experimental-strip-types scripts/verify-desktop-viewer.ts`：退出码 0，另用 `EAC_UI_EVIDENCE_DIR` 指定临时截图目录。新增断言覆盖纯桌面模式无控制栏、画面填满内容区、手机尺寸无溢出，以及会话关闭后仅显示重连入口。该脚本使用模拟 Docker/SSH 和 RFB 服务。
- 真实 Electron 窗口连接独立验证后端及既有 Instabox Linux 主机，显示 1280×900 的真实远端桌面；云电脑内容区及内嵌查看器的可见按钮数均为 0，窗口保持运行。验证使用专用数据目录和临时 SSH 身份，未使用日常聊天数据。截图见 `docs/pr-screenshots/owned-cloud/desktop-only.png`。

组件回归覆盖 StrictMode 下只创建一次桌面会话、停止的电脑保持停止、连接请求完成前离开页面时释放新会话、权限拒绝，以及拒绝站外查看器地址并释放会话。

本轮未重新运行全仓测试、Windows 打包或手机真机跨网验收；上文已有的基线失败与未验证项仍然适用。

### 侧栏独立图标

云电脑使用自绘的显示器与云组合 SVG，固定显示在桌面侧栏的文件入口上方；悬停提示为「云电脑」，选中当前页面时沿用侧栏高亮。完整导航和原有侧栏列表使用相同图标。

- `pnpm exec vitest run src/components/shell/NeutralWorkspace.test.ts src/next/pages/shell-wiring.test.ts`：2 个文件、35 项通过。
- `pnpm typecheck`、修改文件的 `pnpm exec oxlint --deny-warnings`、`pnpm exec vite build`、`git diff --check`：通过。
- 真实 Electron 中直接点击固定侧栏入口，确认进入云电脑、显示选中状态与「云电脑」提示，且未打开更多工具抽屉。独立验证后端恢复临时 SSH 连接后，实际远程桌面正常显示，已更新同目录截图。

### 聊天侧栏底部整理

桌面聊天侧栏移除底部头像、项目／聊天视图切换及静态底栏占位，列表区域直接延伸到底部。连接应用仍使用左侧固定插头入口。其他布局沿用原有分支，已有通话的状态入口按需显示。

- `pnpm exec vitest run src/components/SidebarFooterNav.test.ts src/components/SidebarConnectApps.test.ts src/components/SidebarConnectApps.dom.test.ts src/components/shell/NeutralWorkspace.test.ts`：4 个文件、53 项通过。
- `pnpm typecheck`、修改文件的 `pnpm exec oxlint --deny-warnings`、`pnpm exec vite build`、`git diff --check`：通过。
- 真实 Electron 连接独立验证后端：聊天侧栏内头像入口、视图切换、静态底栏及应用按钮数量均为 0，全局应用入口数量为 1。左侧应用面板可打开并关闭。截图已更新为 `docs/pr-screenshots/owned-cloud/sidebar-footer.png`，页面中不显示账号资料。

此前侧栏全量定向检查为 90 项通过、5 项失败；对改动前的 `5d5739a006242070254a496c94bd81057bdfbfe8` 使用临时只读 Vite 加载器读取对应组件，重跑失败的两个文件后同样 5 项失败，涉及旧自动化导航行、边框类和窄栏组件树断言。比较期间没有替换工作树源码，也未修改或跳过这些测试；最终移除底栏的增补使用上述 53 项相关回归，未宣称整仓测试全绿。

本 PR 使 `Sidebar.tsx` 净减少 7 行；它仍超过已有文件长度阈值，其他既有全仓守卫失败仍按前述记录披露。

## 2026-11-27 不可用桌面的连接设置跳转

云电脑目录读取失败或没有运行中的桌面时，自动进入「设置 → 资源与连接 → 云电脑」，展开「电脑连接设置」并将焦点移到其标题。关闭设置会重新检查目录，同一次页面访问不重复强制跳转；403 权限拒绝保持原提示。操作仅打开设置和读取状态，不创建、启动或修改远端电脑。

- `pnpm exec vitest run src/next/settings/CloudComputerScreen.test.ts src/next/settings/CloudComputerSettings.test.ts src/components/ResourceSettings.test.ts src/state/store.test.ts`：4 个文件、269 项通过，覆盖自动定位、普通设置默认状态、关闭后的重查、单次跳转、权限拒绝及离开后取消。happy-dom 仍打印 iframe 加载被禁用的提示。
- `pnpm typecheck`、`pnpm lint`、9 个变更源文件的 `pnpm exec oxlint --deny-warnings`、`pnpm exec vite build`、`git diff --check`：通过。构建保留 CSS highlight、第三方注解、动态导入和包体积警告。
- 设置页及命令页扩大回归的有效范围（原命令另含一个无匹配的过滤项）：`pnpm exec vitest run src/components/SettingsModal.simple.test.ts src/components/SettingsModal.search.test.ts src/components/SettingsModal.groups.test.ts src/next/pages/CommandPageView.test.ts`：实际匹配 4 个文件，45 项通过、15 项失败。通过临时只读 Vite 加载器读取 `65ad1f5e667f910e9551ec9d924eafd96b0a0fa1` 的 `SettingsModal.tsx`，原测试仍为相同 15 项失败、25 项通过；失败涉及 Live2d 缺少服务端快照，以及 announcements 分组的旧断言，未修改这些组件和断言。
- 上条记录中的无匹配项是 shell-wiring 的错误目录过滤项；正确文件为 `src/next/pages/shell-wiring.test.ts`。上条历史结果未包含该文件。
- `pnpm exec vitest run src/locales/vocabulary.test.ts scripts/testing/file-size-ratchet.test.ts`：6 项失败、1 项通过。既有品牌词汇和文件长度守卫未通过，本次使已超限的 `src/state/store.tsx` 增加 3 行；没有调整守卫或阈值。
- 真实 Electron、实际 App 和 preload，使用 `launchVerificationServer` 启动的独立数据目录及模拟模型：从固定云电脑图标进入，自动打开目标设置，选中 computers、展开连接区域、聚焦标题且添加按钮可见。关闭后实际发生目录重读，手动重连可用且未再次打开设置；切回聊天再进入云电脑后会再次自动定位。截图为 `docs/pr-screenshots/owned-cloud/connection-redirect.png`。

本轮没有连接真实 SSH 服务器、添加环境或修改用户日常数据；新的 SSH 配置提交、Windows 打包、手机真机和全仓回归未重跑。测试窗口及独立后端在验收后关闭。

界面对照：`docs/pr-screenshots/owned-cloud/connection-unavailable-before.png` 为用户提供的改动前截图，`connection-redirect.png` 为独立 Electron 验证自动跳转后的画面。

### 配置入口与直接填写

窗口顶部在云电脑页面显示常驻的「配置云电脑」按钮；不可用提示也保留同名操作。自动跳转和主动点击直接打开连接表单，聚焦名称输入框。设置页的配置按钮放在页首，本机记录不混入云电脑列表；桌面管理移至下方折叠区，仅在展开后读取目录。表单保持原有连接事实与指纹校验，认证沿用既有 SSH 身份，没有新增密码或私钥传输。

- `pnpm exec vitest run src/next/settings/CloudComputerScreen.test.ts src/next/settings/CloudComputerSettings.test.ts src/components/ResourceSettings.test.ts src/components/WindowFrameBar.test.ts`：4 个文件、48 项通过。包含直接进入表单、取消后重新配置、空表单与合法请求、常驻入口、仅有本机时的空状态，以及初次读取期间主动进入设置后的返回行为。
- `pnpm exec vitest run src/components/window-drag-regions.test.ts src/components/SettingsModal.search.test.ts src/components/SettingsModal.groups.test.ts src/state/store.test.ts`：4 个文件、269 项通过。
- `pnpm typecheck`、最终的 `pnpm exec tsc -b`、`pnpm lint`、`pnpm i18n:check`、`pnpm exec vite build`、`git diff --check`：通过。前端构建仍有既有 CSS、依赖注解、动态导入及包体积警告。
- 词汇和文件长度守卫复核仍为 6 项失败、1 项通过；没有修改守卫或阈值。前述 SettingsModal 的 15 项基线失败没有在此次补充中重新运行，完整全仓测试仍未通过验收。
- 使用已有的独立后端、实际 Electron App 和 preload：顶部入口取消后可重新打开表单，5 项输入和保存按钮均在 1040×760 首屏内，名称输入框获得焦点；表单不在折叠节点中，桌面管理区未挂载，也无横向溢出。空表单保存显示必填错误，没有注册请求；关闭设置后，通过不可用页的配置按钮可再次进入表单。最终截图为 `docs/pr-screenshots/owned-cloud/connection-configuration.png`。

没有向真实 SSH 服务器发送连接请求，没有更改日常用户数据。Windows、手机真机和真实服务器保存连接的端到端流程未在此次补充中重跑；预览窗口保留，供用户直接查看和操作。
