# Core configuration: `core.json`

请将 core 数据目录（EAC_CORE_DATA_DIR）放在所有用户工作区之外。工作区不能设为数据目录或其上级目录。


`core/bootstrap/main.ts` starts the new server with an isolated
`EAC_CORE_DATA_DIR`. This document describes the configuration file that the
production composition reads from that directory, and what it does and does not
do.

```sh
EAC_CORE_DATA_DIR=.zcode/core-data node --experimental-strip-types core/bootstrap/main.ts
```

The file is `$EAC_CORE_DATA_DIR/core.json`. It is read once, at composition
time. A missing file or a missing directory is an empty configuration: no agent
is invented, no computer is assumed, and `/api/v1/agents` answers an empty list.
A file that exists but does not parse, or that does not match the schema below,
is an error that names the field; a corrupt file is never treated as absent.

The file holds which agent instances this core may run and which of the
person's own computers it knows. It never holds a session token, a pairing code
or a license key, and the server never writes one into it.

## Shape

```json
{
  "version": 1,
  "agents": [
    {
      "id": "hermes-main",
      "agentId": "hermes",
      "home": "/home/person/.eacbot/hermes",
      "authMode": "subscription",
      "baseUrl": "http://127.0.0.1:8642",
      "token": { "env": "HERMES_API_SERVER_KEY" }
    },
    {
      "id": "pi-work",
      "agentId": "pi",
      "home": "/home/person/.eacbot/pi-work",
      "authMode": "apiKey",
      "apiKey": { "name": "OPENAI_API_KEY", "value": { "env": "PI_WORK_KEY" } },
      "model": "openai/gpt-5",
      "env": { "LANG": "en_US.UTF-8" }
    }
  ],
  "environments": [
    {
      "id": "office-box",
      "label": "Office box",
      "kind": "ssh",
      "host": "box.example",
      "user": "person",
      "authMode": "subscription"
    }
  ]
}
```

Every field is checked, and an unknown field anywhere is refused. A mistyped
`"tokens"` that was silently dropped would leave a person believing their
credential reached the engine.

## Agent instances

One entry is one instance: one engine, one home, one auth mode, one model list.
Two entries of the same `agentId` are separate in all of those.

| Field | Meaning |
| --- | --- |
| `id` | Unique instance id. Task commands cannot name it; see below. |
| `agentId` | `hermes`, `claudeCode`, `codex`, `openCode`, `pi`, `ohMyPi` or `custom`. |
| `home` | Absolute path this instance's own home lives at. Two instances never share one. |
| `authMode` | `subscription`, `apiKey`, `compatibleEndpoint` or `local`. |
| `enabled` | Defaults to `true`. `false` keeps the entry in the file but neither serves tasks nor appears in `/api/v1/agents`. |
| `cli` | The executable, when it differs from the engine's own. Required for `custom`. |
| `baseUrl` | HTTP agents only (`hermes`, `openCode`). Required for them. |
| `token` | HTTP agents only. `hermes` requires it; its server refuses every run without one. |
| `apiKey` | `{ "name": <provider credential>, "value": <secret> }`, for `authMode: "apiKey"`. |
| `provider` | `{ "baseUrl": …, "apiKeyName"?: …, "apiKey"?: … }`, for `compatibleEndpoint` and `local`. |
| `env` | Extra names for the child process, from the agent environment allowlist only. |
| `model` | `"provider/model"` or `{ "providerId", "modelId", "variant"? }`. |
| `args` | A custom ACP agent's argv after `cli`. |

A credential belongs to exactly one auth mode. A `subscription` instance carries
no `apiKey` and no `provider`; an `apiKey` instance carries no `provider`; a
`local` endpoint carries no credential at all. Each of those is refused rather
than dropped, because the person asked for billing that cannot happen.

### Where a secret lives

`token`, `apiKey.value` and `provider.apiKey` accept either a literal string or
`{ "env": "NAME" }`. The named variable is read from the host environment at
composition time, so a file copied between machines need not carry a key. A name
that resolves to nothing is reported as `token is not set: environment variable
NAME is empty or missing`, and that instance is skipped; the rest of the
composition still builds.

A secret value never reaches a log line, an HTTP response or the missions
database. It is held by one instance's adapter, which uses it as a bearer on its
own HTTP requests — including the catalog probe — or as one allowlisted variable
in a child process.

### What crosses into a child process

Only the names in `ALLOWED_ENV_NAMES` (`core/agents/env.ts`): locale, terminal,
proxy, certificate and home locations. `env` may add names from that same list
and nothing else. Provider credentials are refused there — use `apiKey` or
`provider` — and control-plane secrets (`EACBOT_*`, `EAC_*`, `MAUSBOT_*`,
`OPENMAUSBOT_*`) are refused under every casing. `HOME` and the engine's own
home variable are set from `home`, so they cannot be overridden.

### Several instances of one agent

Several instances of one `agentId` are allowed, but a mission command names only
an agent kind (`"agent": "pi"`), so it cannot say which instance. The first
`enabled` entry of a kind serves every task of that kind, and its models are the
ones that kind reports. A second enabled entry is validated but not registered:
it is listed in `skipped` with that reason, and `onError` receives it. Reordering
the file is how a person changes which instance serves.

## Model catalogs

`GET /api/v1/agents/:kind/models` answers with the engine's own catalog, read by
`core/agents/catalog.ts`:

- `pi`, `ohMyPi` and `codex` are asked over their own RPC surface;
- `openCode` and `hermes` are asked over HTTP, with the instance's bearer;
- `claudeCode` and `custom` have no catalog surface and are reported as
  unknown rather than as an empty list.

A failed probe is an `unknown` reading carrying the reason (`the engine refused
get_available_models`, `spawn pi ENOENT`, `GET /api/model answered 401`), and
the route answers `reported: false` with no models. A fake model is never
substituted.

Readings are cached for five minutes. Concurrent readers share one in-flight
probe, so two browser tabs never launch two engines. `refreshCatalogs()` on the
composition re-reads every configured kind; a launcher calls it once after
building, before or alongside starting the server.

## Environments

`environments` is read into the environment port. An entry is a connection
fact: a label, a host, a user, and a credential handle (`credentialRef`), never
key material. A configured computer is not trusted on the strength of the file:
it starts with no connectivity test recorded, and `check` reports what a
transport actually observed. With no transport configured it answers
`reachable: false` with `no transport is configured for this environment`.

An `ssh` entry needs `host` and `user`; a `local` entry needs `baseUrl`; an
`apiKey` entry needs `credentialRef`. Cloud providers are not part of this file
or this composition.

## Permissions

`core.json` is written 0600 inside a 0700 directory. `saveCoreConfig` writes
through a temporary file and renames it into place, and it validates the
document before writing, so a file the loader would refuse is never produced. A
hand-written file that other users can read is narrowed to 0600 before its
contents are used, rather than refused: the credential in it is still the one
the person meant to use.

## What this composition does not do

`buildProductionComposition` is a factory. It reads the configuration, builds
one adapter per enabled instance, seeds the environment list and opens the
mission database. It opens no socket, spawns no engine and reads no real home
unless the caller passes those in: `spawn`, `fetch` and `hostEnv` are options,
so a test composes the same graph against a temporary directory and scripted
children. Starting the HTTP server is a separate call (`startServer`), and the
terminal ports stay inert until a terminal transport is composed.

### SSH 工作台的远端部署

在自己的主机上安装同一版本的 EACbot 及依赖，自行安装和登录 Agent。先在独立数据目录中准备有效的 `core.json`。在 EACbot 根目录运行以下命令，替换数据目录示例，并用自己的服务管理器保持进程常驻。不要把端口暴露到公网。

```sh
EAC_CORE_DATA_DIR=/path/to/core-data EAC_CORE_HOST=127.0.0.1 EAC_CORE_PORT=8789 EAC_CORE_PAIR_SCOPE=owner node --experimental-strip-types core/bootstrap/main.ts
```

在电脑设置中添加 SSH 主机，通过独立渠道核对主机指纹后再保存。在工作台点“本机 · 切换机器”，核对机器 ID，输入远端控制台显示的配对码。SSH 需要允许到 127.0.0.1:8789 的转发。远端 core 重启或会话失效后重新配对。地址变化时重新登记同一主机并配对。主机密钥或机器 ID 有变化时停止连接，先确认原因。返回本机不会终止远端任务。

远端 core 端口默认为 8789。多人共用主机时，分别登记各自的 SSH 账号并在工作台填写各自的 EAC_CORE_PORT，配对后按机器保存。旧配对缺少会话编号时须重新配对。

默认启动生成没有任务授权的 device 配对码。仅当明确设置 `EAC_CORE_PAIR_SCOPE=owner` 时，独立 core 才在标准输出打印主人配对码，仅限回环领取，10 分钟内一次有效。不要将标准输出重定向到共享日志。只接受 owner 和 device 两种配置值。桌面主人通过私有 IPC 连接。

在工作台的“设备授权”中选择配对新手机或已配对设备。范围可以是不共享、全部任务、项目或 Bot。审批需单独勾选。“我的手机”预设会同时选中全部任务和审批，保存或生成配对码后生效。读取包括任务历史和回合期间工作区其他人产生的变化。撤销授权会关闭对应事件流，无法收回已经读取的内容。会话只存在内存，重启后手机和 SSH 均需重新配对。

## 单进程与离线双库恢复

从源码或预览构建升级，先手动停掉命令行启动的 core。使用本地磁盘。桌面、网关和独立进程不能同时使用同一数据目录。看到占用提示，请退出正在使用该目录的进程，切勿删除锁文件。

先退出桌面和所有服务。以下源码命令只在指定的 core 目录上操作，脚本退出后才重新启动服务。用真实的绝对路径替换示例。快照仅覆盖 missions.db 和 eac.db，配置、工作区和文件另行备份。

```sh
EAC_CORE_DATA_DIR=/absolute/core-dir node --experimental-strip-types core/bootstrap/main.ts --snapshot-core
```

记录输出编号。core-snapshots 下保留最近五代。恢复前单独保留当前目录副本。**恢复后会丢弃快照之后的数据库变更**，包括新任务和私人检查。确认版本与快照对应后才执行以下命令。

```sh
EAC_CORE_DATA_DIR=/absolute/core-dir node --experimental-strip-types core/bootstrap/main.ts --restore-core SNAPSHOT_ID --discard-newer-data
```

旧文件留在 quarantine 目录。若出现 restore.pending，停止所有操作，保留整个目录和日志，核对清单中的代次、摘要及隔离目录，在独立目录恢复完整同代副本。不要直接删除日志或混用不同代数据库。

## 接管试用和降级

默认关闭接管。先暂停 QQ 入站并升级 QQ 插件。以主人身份查看 `GET /api/platforms/qq/preflight`，处理所有等待中的任务、审批、提问和队列，确认 ready。不要同时运行两个入站消费者。停止服务并备份原目录。用同一个旧数据目录下的 `task-core` 作为目标，确认真实路径后才在启动环境中同时设置 `EAC_CORE_TAKEOVER=1` 和 `EAC_CORE_CONFIRM_DIRECTORY=<目标 task-core 的绝对真实路径>`。**切换后的新内容不会写回旧库。恢复快照会丢弃之后的数据，包括私人检查。** 首次启用前应再次核对这些影响。启动会检查父目录的 runtime.db 和平台发件箱。旧任务未结束时，关掉开关，在旧版里处理完再试。旧版允许陌生人的 QQ 账号须先登记成员。

关掉开关并重启即可回到旧链，core 数据仍保留。已登记的新回执继续用升级后的桥领取，不把它们倒入旧发件箱。旧桥无法安全重放这些记录，需先升级。超过 24 小时的回执和发送结果未知的回执，请在“需要我”核对实际 QQ 记录，选择重发或标记已处理。重发可能重复。旧记录缺少安全路由时请手动处理。

迁移开始前锁定双库并建立同代快照。核心表、SQLite 完整性和设备读取隔离检查通过后才启动调度和开放接口。若自动恢复成功，trial.readonly 将阻止再次启动服务，保留离线只读核查条件。若有 trial.pending 或 restore.pending，先停机并保存整个目录，核查日志、隔离目录和两库，不要删除标记后盲目重试。按上节恢复匹配的快照，确认两库一致后将 trial.readonly 或 trial.pending 移到备份目录，再手动启动匹配版本。不要从数据目录运行程序。旧构建不能识别 min_reader_version，降级前必须先恢复相应旧快照，绝不能让旧程序打开新库。

### 安全只读的退出条件和保留策略

普通启动的组合或环境发现错误不会写入 trial.readonly，排除原因后可直接重启。只有带升级快照的试用失败，或 SQLite、关键表、设备隔离自检失败才会锁定。停止所有 core，备份整个目录，确认没有 restore.pending 或 trial.pending。检查 trial.readonly 的 previous 和 id。若记录了快照编号，核对 core-snapshots 下该代的 manifest 和两库，必要时按上节恢复该代。没有编号时先离线检查两库和故障原因，不能随意选另一代。确认完整、版本匹配且已排除原因后，只移走数据目录下的 trial.readonly，再启动。恢复将丢弃快照之后的数据。

最低读取版本由结构兼容性决定。core.4 开始历史直接读取 mission_events，旧程序只查 turn_items 会漏掉已归档历史，降级前须恢复原快照。每次启动最多回收 30 天前的 10000 条重复事件索引、5000 条已完成命令的发件箱记录，保留事件、命令和未决状态。只删除超过 30 天且对应已结束任务的空目录。未登记的空 Bot 骨架移至同级数据根下 orphan- 开头的隔离目录，保留供核查。

扫描离线副本时，父线程在 core 数据目录的 import-scratch 下为每次扫描创建独立的 0700 目录，线程退出后回收。扫描超过 10 分钟会请求停止。强杀后的残留由下次持锁启动清理。未发布的旧构建可能在系统临时目录留下 eac-import-*。停止所有扫描后，请逐个核对创建时间、归属和内容，只手动移除确认属于此次导入的残留目录，不要按前缀批量删除。
