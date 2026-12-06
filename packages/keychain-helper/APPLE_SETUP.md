# Apple code signing for the keychain helper

Release signing identity: the release Developer ID Application certificate for the Apple team pinned as `RELEASE_TEAM_ID` (`5KNVDF7A39`). The release workflow signs the packaged helper with it once the release signing identity is configured ([Release builds](#release-builds)); a build without the identity still succeeds and produces an unsigned helper.

## What the helper is

`ellmgate-keychain-helper` (`main.swift`) is a small, separate binary that reads and writes every Ellmgate item in the macOS **login keychain** (the file-based keychain, not the Data Protection Keychain; that one needs the restricted `keychain-access-groups` entitlement, which AMFI honours only inside an `.app` bundle with a provisioning profile and which kills a bare command-line tool at launch). The clients patch or rebuild their own binaries, so none of them can hold a stable code identity; the helper does instead.

## What signing changes

macOS records a keychain grant against the requesting binary's designated requirement. A helper signed with a stable identity and the stable identifier `com.vindcom.ellmgate.keychain-helper` keeps the same requirement across rebuilds, so a user grants access once and is not asked again. An unsigned or ad-hoc signed helper is pinned to its code hash and prompts again after each rebuild.

There is no file fallback in either case. Both signed and unsigned helpers use the same login keychain path.

## Which helpers are trusted

Every client checks the helper before it pipes a secret to it:

- **Every host:** the helper must be a regular executable file, not group or world writable, and owned by root or the current user.
- **Release builds** (every install is managed; there is no marker and no environment switch): the helper must also be owned by root, pass `/usr/bin/codesign --verify --strict --deep` and satisfy this designated requirement:

  ```text
  identifier "com.vindcom.ellmgate.keychain-helper" and anchor apple generic
  and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */
  and certificate leaf[subject.OU] = "<RELEASE_TEAM_ID>"
  ```

  That accepts only a Developer ID Application certificate issued to the release team. A helper signed by any other Apple developer, an ad-hoc signed helper and an unsigned helper are all rejected. The team is built into the Rust verifier (`rust/src/trust.rs`, `RELEASE_TEAM_ID`) and the TypeScript client (`packages/platform-core/src/security/keychain-helper-client.ts`, `RELEASE_TEAM_ID`), and both are checked against `packages/platform-core/test/fixtures/keychain-helper/designated-requirement.json`. No environment variable can change it. A fork that signs with its own team changes those two constants and the fixture.

In a release build a rejected helper fails closed: there is no fallback, so the engine has no device integrity key and does not apply the managed configuration. The engine logs the reason once as `event=device_key` with `reason=keychain_helper_signature_rejected` (or `keychain_helper_not_found`, `keychain_helper_writable` and so on), and the managed configuration refusal (`event=managed_config`) carries the same reason. An unsigned helper in a release build is reported as a rejected signature, which tells it apart from a missing helper.

To test a release build, sign the helper with the release Developer ID: run `build.sh` with `APPLE_SIGNING_IDENTITY` set to the release Developer ID Application identity (see [The signing certificate](#the-signing-certificate)). Until release signing is set up, macOS release builds refuse the unsigned helper; release builds will be signed once release signing is configured, and no signed release is available yet. A release build uses only `/Library/Application Support/ellmgate/bin/ellmgate-keychain-helper`, which the Ellmgate macOS package installs as `root:wheel 0755` (`packaging/macos/build-pkg.sh --keychain-helper`); it never uses a helper in the app bundle, because a stock `/Applications` is `root:admin 0775`. There is no environment bypass in a release build: it does not read `ELLMGATE_KEYCHAIN_HELPER` at all. Debug builds accept an unsigned helper and the `ELLMGATE_KEYCHAIN_HELPER` path override.

## The caller check inside the helper

`main.swift` can also check who is calling it. Enforcement is off until a capability-token file is provisioned or `ELLMGATE_KEYCHAIN_ENFORCE=1` is set; nothing provisions either yet. The token file is `.keychain-helper-token` in the per-user managed folder, `~/Library/Application Support/ellmgate/managed`, with the home folder taken from the password database. Only a helper compiled with `-D DEBUG` (as `test-authz.sh` does) reads the test overrides `ELLMGATE_KEYCHAIN_CAP_TOKEN_FILE` and `ELLMGATE_MANAGED_CONFIG_DIR`; `build.sh` builds without it, so a release helper ignores both. When it is on, the helper accepts a parent signed under the release team with one of the identifiers the clients are signed with (`ALLOWED_CALLER_IDS`):

| Caller                         | Identifier               | Where it is set                                                                                        |
| ------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------ |
| Engine (TUI, Desktop, VS Code) | `au.com.ellmgate.engine` | `packages/ellmgate-tui/crates/ellmgate-tui/build.rs`, `packages/desktop/scripts/stage-dev-sidecars.ts` |
| TUI                            | `au.com.ellmgate.tui`    | `packages/ellmgate-tui/scripts/sign-dev-binary.sh`                                                     |
| Desktop application            | `au.com.ellmgate.agent`  | `packages/desktop/src-tauri/tauri.prod.conf.json`                                                      |

Only identifiers a shipped build is signed with are allowed. The development Desktop identifier `au.com.ellmgate.agent.dev` (`packages/desktop/src-tauri/tauri.conf.json`) is not: the release workflow (`.github/workflows/desktop.yml`) builds with `tauri.prod.conf.json`, so to test the caller check with Desktop, build with `--config src-tauri/tauri.prod.conf.json` and sign with the release Developer ID. The team and identifiers are compiled in; the caller's environment cannot change them. `test-authz.sh` checks that list against the files above on any operating system, reads the release team from the shared fixture, refuses the development identifier, and runs the behaviour tests on macOS.

## The signing certificate

Check that the identity is usable:

```bash
security find-identity -v -p codesigning
# → "Developer ID Application: <name> (<team id>)"
```

If it shows `CSSMERR_TP_NOT_TRUSTED`, install the **Developer ID Certification Authority (G2)** intermediate from <https://www.apple.com/certificateauthority/> and check again.

Nothing else needs registering: no App ID, App Group, Keychain Sharing capability or provisioning profile.

## Building the helper

```bash
bun run keychain-helper:build
```

`build.sh [OUTPUT_PATH]` compiles `main.swift` (default output `dist/ellmgate-keychain-helper`, minimum macOS `MACOSX_DEPLOYMENT_TARGET`, default 12.0; `ELLMGATE_HELPER_ARCH` selects `arm64` or `x86_64`). If `APPLE_SIGNING_IDENTITY` is unset it looks for a `Developer ID Application` identity in your keychain. With an identity it signs with the hardened runtime and `--identifier com.vindcom.ellmgate.keychain-helper`, then prints the designated requirement. It deliberately passes no entitlements. Without an identity it produces an unsigned helper and says so; the build does not fail.

`bun run dev` finds `packages/keychain-helper/dist/ellmgate-keychain-helper` automatically.

Quick local check:

```bash
H=packages/keychain-helper/dist/ellmgate-keychain-helper
printf 'test-cek' | "$H" store ellmgate-selftest probe && "$H" load ellmgate-selftest probe
"$H" delete ellmgate-selftest probe
```

The helper takes `<store|load|delete> <service> <account>`. The secret goes over stdin on `store` and comes back on stdout on `load`, byte for byte, with no newline added or removed; `load` exits `4` when the item does not exist and `3` when the caller check denies the caller.

You need a Swift toolchain. If `xcrun swiftc` complains about the licence, run `sudo xcodebuild -license accept` once.

## Release builds

The desktop workflow (`.github/workflows/desktop.yml`) builds the helper for both architectures with `build.sh` in the `macos-build` job, without a signing identity, and merges it with `lipo`. The `macos-pkg` job, in the private repository's `macos-signing` environment, then signs it once the release signing identity is configured: `packaging/macos/release-signing.sh` signs it with the hardened runtime, a secure timestamp and `--identifier com.vindcom.ellmgate.keychain-helper`, and no entitlements, checks the identifier, the team and the designated requirement above, and the pkg that installs it into `/Library/Application Support/ellmgate/bin` is notarised and stapled. Without the identity the packaged helper is unsigned and release builds refuse it. The secrets, the flow and how to verify a pkg are on the internal Release artefacts page (Signing and notarisation), which the Community tree does not carry. Standalone Rust TUI downloads are not published yet.

## Who calls the helper

| Caller                                                                                        | Client library                                                            |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| TypeScript callers (`credential-keystore.ts`)                                                 | `packages/platform-core/src/security/keychain-helper-client.ts`           |
| Rust callers: local storage keys, TUI managed-configuration lookups, desktop credential store | `packages/keychain-helper/rust` (crate `ellmgate-keychain-helper-client`) |

The desktop application ships the helper as `src-tauri/sidecars/ellmgate-keychain-helper-<triple>`, declared in `tauri.macos.conf.json`. The VS Code extension ships it at `sdks/vscode/bin/ellmgate-keychain-helper`. The Rust TUI bundles it beside the engine in its `target/` directory from `packages/ellmgate-tui/crates/ellmgate-tui/build.rs`. Each client spawns the engine directly, so the engine finds the helper beside itself.

Never sign the helper under another identifier. Existing keychain grants are tied to the designated requirement built from `com.vindcom.ellmgate.keychain-helper` and the signing team, so a new identifier would make every earlier grant unusable. See [Local session storage security](https://docs.ellmgate.ai) for the full model.
