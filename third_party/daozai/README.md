# Daozai source snapshot

EACbot vendors the fixed `Renly1994/xiaotang-daozai` snapshot at
`b3df39ee4a176d1000a89a543469a4443e7f17fd` (upstream version `0.6.76`).
The upstream project is MIT licensed; its license and third-party notices are
copied beside this file.

The snapshot was downloaded as a tarball from
`https://codeload.github.com/Renly1994/xiaotang-daozai/tar.gz/b3df39ee4a176d1000a89a543469a4443e7f17fd`
and imported into `native/daozai/` without running upstream build, install, or
update scripts.

The reference directory was itself not a Git checkout, so the commit identity
comes from the published tarball URL and the upstream `Cargo.toml` version.
Package verification must compare the bundled source and build manifest with
the recorded tarball hash instead of assuming a local `.git` directory exists.

## Import scope

Imported: `src/`, `spike/`, `assets/`, the eight path-patched `vendor/` crates,
`tests/`, `examples/`, `Cargo.toml`, `Cargo.lock`, `.cargo/config.toml`,
`build.rs`, `app.rc`, the upstream license and third-party notices, the
compile-time inputs `scripts/claude-statusline.ps1`,
`installer/update.ps1`, `docs/plugins/examples/`,
`docs/quota-templates/`, and `docs/next-release-notes.txt`.

Excluded: upstream `AGENTS.md`, `.github/`, release helper scripts, installers
other than `update.ps1`, `tools/`, `integrations/`, human-facing documentation,
and demo images not included by Rust source.

The upstream `AGENTS.md` was not imported. Repository instructions come only
from EACbot's own `AGENTS.md` files and the applicable task brief.

## Build and runtime policy

- Build from `native/daozai/` so `.cargo/config.toml` applies.
- Use `--locked` and a fixed toolchain; do not use upstream PowerShell
  packaging or installer scripts.
- Do not enable `sdk-js`, `sdk-material`, `sdk-wasm`, or `record` in the first
  hosted profile. `sdk-js` runs `vendor/xiaotang-xmas/build.ps1` from `build.rs`
  with `-ExecutionPolicy Bypass`.
- `DAOZAI_BUNDLED_HALO` must not be taken from the ambient environment.
- Hosted mode must hard-disable upstream update checks, downloads, installers,
  self-restart, plugin notice TCP service, MCP TCP service, account scanning,
  autostart registration, and shared single-instance/tray identities.
- `DAOZAI_DATA_DIR` isolates files, not Windows Credential Manager, the
  registry, named mutexes, tray classes, or external client data. Test fixtures
  need separate product identities and must not run upstream integration or
  full library test suites on a person's desktop.
