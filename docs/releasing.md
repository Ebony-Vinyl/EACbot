# Releasing

For a normal release, run **Actions → Prepare next release → Run workflow** and
choose a patch, minor, or custom version. It opens a tiny version-bump PR;
merging that PR automatically starts **Release** and assembles a draft from the
exact merge commit. Review and publish the draft when it is ready.

Run **Actions → Release → Run workflow** to build any pinned candidate.
Select **verify_only** to run CI, the platform builds, and feed verification
without creating a draft or tag. When the version PR lands on main, the same
jobs assemble a draft in [Ebony-Vinyl/EACbot releases](https://github.com/Ebony-Vinyl/EACbot/releases).
Open the draft and record each platform's installation, upgrade, and rollback
evidence before publishing. **publish** leaves the release visible as latest
immediately after the automated gates and is intended for an already accepted
candidate.

发布提交需要通过三项关键检查：静态检查、构建和 Linux 测试。
**CI passed on the release commit** 在各平台构建期间等待这些检查及 `CI`
汇总全部成功，失败则在生成草稿前停止发布。可以复用相同 Git tree 的通过记录；
只改顶层版本号的提交还可复用父提交的通过记录。已有运行时等待其完成，缺少可用运行时
在临时 `release-ci/v<version>` 分支启动相同 CI，结束后删除该分支。
发布仍保留 macOS、Windows 和 Linux 构建；Linux CI 的绿色状态不代表三个平台的测试都通过。
修复失败后可重新运行相应 CI，等待中的发布会读取新的 attempt；已经停止的发布需重新运行失败任务。
`ship_without_ci` 仅用于紧急跳过等待。见 [发布门禁](ci.md#main-and-releases)。

The workflow refuses to overwrite an already-published version. Manual Release
runs still require `package.json`'s version to be bumped on the selected ref.
A release is rejected if any installer, stable download
name, updater feed, blockmap, size, or digest is absent or inconsistent.
The release includes `SHA256SUMS.txt` for the installers.

A version-specific release body in `docs/releases/v<version>.md` takes priority
when creating a draft. Other versions use GitHub's generated notes. Reruns keep
edits to the existing draft. Published stable releases appear in the docs
changelog after its cache refreshes.

## Updater and registry targets

Every desktop build in this repository embeds the public GitHub feed for
`Ebony-Vinyl/EACbot` in `app-update.yml`. Package checks compare the generated
feed with the repository in `package.json`. Stable downloads, feed files,
blockmaps, and installers are staged together and checked by digest after
upload. Installations built with an upstream feed need a manual installation
from this project's download page to move to this feed. Follow the matching
data backup and upgrade procedure before changing distributions.

The release uses its scoped `GITHUB_TOKEN`. The separate npm workflow packs and
tests the tarball and attaches it to this release. To also publish to the public
npm registry, the package owner must authorize the
`Ebony-Vinyl/EACbot` workflow `npm-package.yml` as a trusted publisher and set
the repository variable `NPM_PUBLISH_ENABLED=true`. Without that registry
authorization, install the tarball from the GitHub release.

## Bundled browser gates

Desktop builds also stage a pinned engine and Chromium Headless Shell before
packaging. The packager validates the complete resources and upstream hashes.
Native browser smoke tests start from the packaged output.
See [browser packaging](browser-packaging.md) for update ownership,
license provenance and Linux sandbox constraints. Missing browser resources
must fail the build, not ship an installer that downloads them on first use.

## Manual desktop installation

Run `pnpm package:mac` on macOS or `pnpm package:win` on Windows x64.
The macOS app uses an ad-hoc signature and the disk image is unsigned.
The Windows job produces the installer without an Authenticode certificate.
Keep the build's original DMG, ZIP, EXE, blockmaps, and updater metadata together.
Distribute the installer checksums and the [manual installation guide](manual-install.md)
with the packages. Use a fresh manual install or replace the old app when updating
these packages.

Upload the complete artifact set to the draft in `Ebony-Vinyl/EACbot`, then
download it to compare bytes against the feeds before publication.

The **Prepare next release** workflow requires
**Settings → Actions → General → Workflow permissions → Allow GitHub Actions
to create and approve pull requests**. It opens the version PR for review.
