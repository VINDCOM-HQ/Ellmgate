# Desktop Chromium browser

The Desktop browser can host CEF in a separate sandboxed process. The visible pane renders frames from that process and sends it bounded input events. Screenshot and page diagnostics go to the current chat draft for review. DevTools targets the same Chromium page the user is viewing. The helper uses a private pipe with a fixed command set and has no debugger listener.

The helper uses a temporary profile and an in-memory request context. External extensions, background component updates, downloads, and popup windows are disabled. Public browsing uses the local netproxy in internet-only mode. For a localhost preview, the proxy connects only to the approved loopback host and port. Chromium separately validates requests and blocks the Desktop and engine origins.

## Windows development

Run the standalone render probe from the repository root with Rust, Visual C++ build tools, CMake, and Ninja available. The first build downloads the pinned CEF distribution into the specified output directory.

```powershell
./packages/desktop/chromium-probe/run-probe.ps1 -TargetDirectory 'D:/cargo-targets/ellmgate-chromium'
```

Start the normal Desktop development app with `ELLMGATE_CHROMIUM_HELPER` set to the absolute path of `debug/ellmgate_chromium.exe` under that target directory. Use the current build of `ellmgate-netproxy` beside the Desktop host. The proxy must support `--preview-loopback`. Set `ELLMGATE_ENV=development` in a Desktop debug build to preview a local HTTP site. Other Chromium sites use HTTPS.

`test-preview.ts` runs synthetic localhost pages against the real helper and proxy. Pass the absolute paths to the Chromium launcher and `ellmgate-netproxy`, followed by an existing absolute scratch directory. The test verifies rendering, input, request destination isolation, resizing, capture, diagnostics, and shutdown. Set `ELLMGATE_CHROMIUM_TEST_DEVTOOLS=1` on a graphical session to include opening the inspector.

## Linux development

Build with the Desktop Linux toolchain and place libcef.so next to ellmgate-chromium-probe. The Desktop launcher and the native regression load the bundled libcef.so first inside the helper process. This is required by CEF's Linux file-descriptor interposer. [CEF loader issue](https://github.com/chromiumembedded/cef/issues/4066)

## macOS development

The macOS helper registers a dedicated AppKit application before it starts Chromium. Build the helper inside a CEF application bundle to supply the framework and sandboxed subprocesses. The helper's Rust source can be cross-checked with `cargo check --locked --target aarch64-apple-darwin --features cef/dox`. This check skips the native framework build and link. [CEF Rust bundler](https://github.com/tauri-apps/cef-rs#macos)

## Packaging

The release host can resolve a bundled helper from the `desktop-browser` resource directory. The signed release bundles currently use the system WebView. Runtime packaging and installed-app verification are still needed on each platform.

The helper needs the CEF sandbox bootstrap and application DLL on Windows, a signed nested framework and helper applications on macOS, and the CEF libraries alongside the helper on Linux. This Chromium runtime requires macOS 13 or later. The Desktop host keeps the system WebView on macOS 12. [CEF sandbox setup](https://github.com/chromiumembedded/cef/blob/master/docs/sandbox_setup.md) · [CEF platform requirements](https://github.com/chromiumembedded/cef/blob/master/docs/branches_and_building.md)
