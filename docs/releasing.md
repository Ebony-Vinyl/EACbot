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

## Why the gates exist

Each verification step in `release.yml` maps to a real incident from the
hand-cut releases (0.1.15–0.1.25): stale build output breaking the code
signature, a bare import killing the packaged server on launch while every
check stayed green, helper paths resolving outside the app after bundling,
stapling silently invalidating every published hash, and a finished release
sitting invisible as a draft. Don't remove a gate without reading the comment
above it.

## Bundled browser gates

Desktop builds also stage a pinned engine and Chromium Headless Shell before
packaging. Pre-signing checks validate complete resources and upstream hashes;
native browser smoke tests and macOS signature checks run on the packaged
output. See [browser packaging](browser-packaging.md) for update ownership,
license provenance and Linux sandbox constraints. Missing browser resources
must fail the build, not ship an installer that downloads them on first use.

## One-time setup: release secrets

Set these in **EACbot → Settings → Secrets and variables → Actions**.

The **Prepare next release** workflow also needs
**Settings → Actions → General → Workflow permissions → Allow GitHub Actions
to create and approve pull requests** enabled. The workflow only creates the
version PR; it never approves or merges it.

### 1. `MAC_CERT_P12_BASE64` + `MAC_CERT_PASSWORD`

Export the project’s Developer ID Application certificate from its signing Mac.

```sh
# Keychain Access → My Certificates → Developer ID Application → Export as .p12
base64 -i DeveloperID.p12 | pbcopy   # → MAC_CERT_P12_BASE64
# the export password             → MAC_CERT_PASSWORD
```

### 2. `APPLE_API_KEY_P8_BASE64` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER_ID`

An App Store Connect API key for notarization (better than an app-specific
password for CI — revocable, scoped, no 2FA dance):

1. [App Store Connect → Users and Access → Integrations → App Store Connect API](https://appstoreconnect.apple.com/access/integrations/api)
2. Generate a **Team Key** with the **Developer** role
3. Download the `.p8` (one chance only), note the Key ID and Issuer ID

```sh
base64 -i AuthKey_XXXXXXXX.p8 | pbcopy   # → APPLE_API_KEY_P8_BASE64
```

### 3. `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`

Provide the publisher's Authenticode certificate in the PKCS#12 format supported by
electron-builder. Store the base64-encoded file in `WIN_CSC_LINK` and its export
password in `WIN_CSC_KEY_PASSWORD`. The Release workflow checks that both the
installed executable and the NSIS setup file carry a valid timestamped signature
from the same certificate. The updater configuration must use the certificate's
common name. Preserve that name when renewing the certificate.
[electron-builder v26 signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)

### Local fallback

The hand-cut path still works when Actions is down or a release needs
surgery: `pnpm package:mac`, gate with `codesign --verify --deep --strict`,
notarize with the local keychain profile (`xcrun notarytool submit …
--keychain-profile AC_PASSWORD`), staple, re-zip, regenerate blockmaps and
`node scripts/regenerate-mac-feed.mjs`. Verify the whole artifact set from one SHA.
Upload it to the draft in `Ebony-Vinyl/EACbot`, then download it to compare bytes
against the feeds before publication.
