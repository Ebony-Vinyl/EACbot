# Daozai verification scaffolding

This recipe implements static prerequisite checks, synthetic NDJSON transport
checks and one bounded real-native process check. It does not record a full
Electron renderer, server business, packaged application, or visual acceptance
run. Follow [the verification rules](README.md) and the
[integration acceptance matrix](../plans/2026-12-11-daozai-integration/03-verification-delivery.md).
The wire contract is [protocol v1](../plans/2026-12-11-daozai-integration/CONTRACT.md).

## Commands and exit codes

Run from the repository root using Node 24 or newer. No dependency installation,
network access, build, or desktop application is needed for these commands:

```powershell
node --test scripts/verify-daozai.test.mjs
node scripts/verify-daozai.mjs --dry-run
node scripts/verify-daozai-native.mjs --dry-run
```

The host and native scripts default to `--dry-run`. They inspect paths, declarations
and existing hashes, print missing prerequisites, and retain evidence. They never
import the server launcher or start a native binary in this mode. A successful
helper test suite proves only the tested helpers and synthetic child behavior.

Exit codes are `0` for the completed declared verification scope, `1` for a failed
assertion, execution, integrity check or invalid command, and `2` for
**未实现/缺证据** (unsupported, blocked, skipped, or not executed). Dry runs use
`2`, including when all static prerequisites exist, because no run was performed.
A missing binary, build-info implementation, manifest, license or resource also
uses `2`. An existing resource with an incorrect hash uses `1` in package inspection.

These commands are reserved for a later explicitly selected isolated verification
session after all gates below exist. They were not run to deliver this scaffold:

```powershell
node --experimental-strip-types scripts/verify-daozai.mjs --run --binary D:\fixture-package\daozai.exe --manifest D:\fixture-package\daozai-manifest.json
node scripts/verify-daozai-native.mjs --run --fixture --binary D:\fixture-package\daozai.exe --manifest D:\fixture-package\daozai-manifest.json
node scripts/verify-daozai-package.mjs --resources D:\fixture-package
```

Paths supplied through `--binary`, `--manifest` and `--resources` must be absolute.
Unknown and duplicate arguments, mixed `--dry-run`/`--run`, discovery URLs, shell
arguments and a native `--run` without `--fixture` are rejected. No script runs
an installer, writes the registry, installs dependencies, or searches by process name.

## Missing integration gates

The host orchestrator requires these repository-owned entries:

- `scripts/testing/daozai-preview.tsx`, a renderer entry mounted through
  `mountPreview` from `scripts/testing/preview-fixture.ts`.
- `scripts/testing/daozai-verification-entry.mjs`, exporting
  `runDaozaiVerification(context)` with a nonempty `results` array. Each result
  must identify its scenario, status, authority observation and evidence. This
  entry must own and clean any children it creates.
- An existing native binary, build-info sidecar and matching SHA256 manifest.
- Existing Vite dependencies for a later fixture preview.

The orchestrator reuses `launchVerificationServer` from `scripts/control-omb.ts`
under `node --experimental-strip-types`. That launcher allocates a temporary
home/data directory, a free harness/webhook port pair and a persistent server log.
The orchestrator supplies the exact returned `fixtureUrl` and `previewUrl` to
the verification entry; it accepts no caller-provided server URL. The task core
and Electron owner bridge still need their own isolated entry and authority
evidence. The generic Bot fixture does not imply they have been exercised.

Native candidates are existing `daozai[.exe]` files in
`.omb-scratch/daozai-build/target/debug`,
`.omb-scratch/daozai-build/target/release`,
`.omb-scratch/daozai-build/target/x86_64-pc-windows-msvc/debug`,
`native/daozai/target/debug`, `native/daozai/target/release`, or the Windows
MSVC directories beneath that target. Missing candidates are reported without
building one.

## 2026-12-11 local evidence

The controlled base build and one real native process check ran on this machine.
They are not a packaged or visual acceptance record.

| Check | Result |
| --- | --- |
| `pnpm typecheck` | passed |
| `pnpm lint` | passed |
| `cargo check --locked --offline --no-default-features --bin daozai` | `CARGO_EXIT=0` |
| debug build with debug info and incremental disabled | `CARGO_EXIT=0`; `daozai.exe` 62,811,648 bytes, SHA256 `0117a0f0174eed663af4f106138f2d154b84fc0d3fd52331a188d7a8db0af69e` |
| `cargo test --lib eacbot::` | 27 passed, 0 failed, 1,865 filtered |
| `verify-daozai-native.mjs --run --fixture` | V04 passed: owned native hello/ready, ping/pong, shutdown, exact child exit |
| `verify-daozai.mjs --dry-run` | exit 2, no process started |
| `verify-daozai-native.mjs --dry-run` | exit 2, no process started |

The real native run used a disposable data directory and profile ID and removed
its runtime after both owned PIDs exited. It proves the real binary's build-info,
hosted flags, bidirectional handshake and shutdown boundary only. It does not
prove the island's visual layout, IME, DPI, screen reader, SMTC, real Bot turn,
real desktop grant, or packaged installation.

## Native build declaration and isolation

Before even querying `--build-info-json`, the native verifier requires
`daozai-build-info.json` beside the exact binary:

```json
{
  "protocol": 1,
  "name": "eacbot-daozai",
  "version": "0.0.0",
  "revision": "synthetic-fixture",
  "target": "x86_64-pc-windows-msvc",
  "features": [],
  "hosted": true,
  "fixturePolicy": {
    "network": false,
    "credentials": false,
    "systemScan": false,
    "pluginNotice": false,
    "mcp": false,
    "updates": false,
    "selfRestart": false
  },
  "identity": {
    "profilePrefix": "eacbot-daozai-verify-",
    "singleInstance": "eacbot-daozai-verify-mutex",
    "trayClass": "eacbot-daozai-verify-tray"
  }
}
```

This example is a declaration format, not evidence of an implemented safe
runtime. The release/build owner must generate it for the matching binary.
Never hand-author a declaration to bypass an unsupported upstream binary.
An upstream binary may treat an unknown CLI flag as ordinary startup, so an
absent or unsafe sidecar is `unsupported`; the verifier does not probe it.
The native `--run` additionally requires matching package hashes, queries
`--build-info-json`, and compares its complete result with the sidecar before
launching `--eacbot-hosted --eacbot-fixture`. Those fixture flags must be implemented
and reviewed before using this entry.

The verifier supplies temporary HOME/USERPROFILE, APPDATA/LOCALAPPDATA, XDG
directories, TEMP/TMP/TMPDIR, `DAOZAI_DATA_DIR` and a unique
`EACBOT_DAOZAI_PROFILE_ID` beneath its owned runtime. The environment inherits
only required OS/locale fields; it does not inherit credentials, NODE_OPTIONS,
engine variables or the caller's data paths. It sets
`EACBOT_DAOZAI_FIXTURE=1` and `EACBOT_DAOZAI_FIXTURE_POLICY` to the seven false
policy fields above. Proxies point at a closed loopback port, but proxy variables
are not an OS network sandbox. The hosted native fixture implementation must
enforce its own deny-network and deny-collection policy. Use an isolated VM if
external OS network enforcement is needed.

Native scope is only hello/ready, ping/pong, shutdown and observed exit. No
workspace snapshot or action is sent to the real binary. It does not connect a
Bot/account, take screenshots, read a real player's SMTC session, or control the
independently installed Daozai. Clipboard, keyboard hooks, account scans,
notification content, real media controls, location, plugins, updates and market
access require proof of being disabled in the hosted fixture implementation.

## Package manifest

Read-only package inspection expects `daozai-manifest.json` in `--resources`:

```json
{
  "protocol": 1,
  "build": {
    "name": "eacbot-daozai",
    "version": "0.0.0",
    "revision": "synthetic-fixture",
    "target": "x86_64-pc-windows-msvc"
  },
  "features": [],
  "binary": { "path": "daozai.exe", "sha256": "<64 lowercase hex characters>" },
  "resources": [
    { "path": "daozai-build-info.json", "sha256": "<64 lowercase hex characters>" }
  ],
  "licenses": [
    { "path": "licenses/daozai-LICENSE.txt", "sha256": "<64 lowercase hex characters>" }
  ]
}
```

Every path is a relative slash-separated path inside this exact resources
directory. Absolute paths, traversal, duplicate paths, links and junctions are
rejected. Binary, resource and license hashes are checked against actual files.
The sidecar must also be hash-covered and agree with the manifest's build,
features and protocol. This verifies declared file integrity and license file
presence; it does not establish legal sufficiency, executable startup,
installation, upgrades or rollback. No package binary is executed by this script.

## Synthetic child

`scripts/testing/fake-daozai-child.mjs` uses only stdin/stdout/stderr. Normal
traffic is protocol-1 NDJSON; the two malformed-output modes deliberately
violate framing. It opens no GUI, listener, account or filesystem service.
The accepted modes are `normal`, `silent`, `crash-once`, `hang-handshake`,
`oversized-frame`, `invalid-json`, `slow` and `exit-after-ready`.

`crash-once` fails when `--attempt 1` (default) is supplied; a supervisor must
supply `--attempt 2` on its next owned launch. No persistent marker is written.
`slow` accepts `--delay-ms` in 1–10000. `silent` and `hang-handshake` still obey
shutdown. `--request-open` emits one synthetic open request after reset/snapshot.
Action requests sent to the fake return a refusal; a transport receipt cannot
be mistaken for business completion. The fake does not implement the full TS
schema and cannot replace the shared protocol tests or Rust fixture tests.

## Evidence and cleanup

Each invocation keeps a unique
`.omb-scratch/daozai-verify/<timestamp>-<kind>-<suffix>/` directory containing
`manifest.json`, `commands.json`, `result.json` and `cleanup.md`. A host run also
records `fixture.json` with the exact URL, owned PID, dataDir and persistent
logPath. A native inspection adds `native.json` with the absolute binary path,
SHA256, declaration and missing implementation evidence. Missing prerequisites
leave `fixture: null`; they never produce a synthetic success record.

Keep scenario ID, evidence level, build identity, inputs, command sequence,
authoritative result, island observation, status, evidence paths and limitations
together. Use 未执行、通过、失败、阻断、跳过 with a reason. A successful send,
accepted receipt, HTTP 200, screenshot or fake ack does not establish a business
loop. Pair an authority observation with the resulting island state.

Foreground SIGINT/SIGTERM cancels the owned run. Normal shutdown is bounded to
three seconds; escalation targets only the exact child handle. Runtime cleanup
checks resolved absolute paths and removes only that evidence directory's
`runtime` child, after owned processes have exited. The server closes through
its own fixture handle. Persistent logs and evidence remain. If cleanup fails,
the script exits `1` and preserves the exact runtime path for inspection; do not
kill by executable name or recursively remove a shared temp root.

Multi-monitor geometry, mixed DPI, Chinese IME, keyboard accessibility, screen
readers, reduced motion, real SMTC/audio focus, external mail/calendar accounts,
Bluetooth/sensors/Halo/USB, Windows 10/11 hardware, performance budgets, long
soak runs, installation, upgrade and rollback remain **未验证**. This recipe is
intentionally absent from the verification README index until its real entry is
implemented and executable.
