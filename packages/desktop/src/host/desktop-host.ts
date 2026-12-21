import { getCurrentWindow } from "@tauri-apps/api/window"
import { openLinkWithShellOpener, type Host } from "@ellmgate-ai/desktop-ui"
import { ask } from "@tauri-apps/plugin-dialog"
import { fetch as tauriFetch } from "@tauri-apps/plugin-http"
import { type as ostype } from "@tauri-apps/plugin-os"
import { open as shellOpen } from "@tauri-apps/plugin-shell"
import { check } from "@tauri-apps/plugin-updater"
import type { Accessor } from "solid-js"
import pkg from "../../package.json"
import { commands, projectTerminalChannel } from "../bindings"
import { defaultServerUrlHooks } from "../default-server-url"
import { EnrollmentSettings } from "../enrollment/enrollment-settings"
import { relaunchDesktop } from "../enrollment/service"
import { t } from "../l10n"
import { createWorkspacePathOpener } from "../open-workspace-path"
import { SELF_UPDATE_ENABLED } from "../shell/managed-updates"
import type { SidecarEndpoint } from "../shell/server-gate"
import { zoomLevel } from "../shell/zoom-level"
import { notifyWhenUnfocused } from "./background-notify"
import { nativeDialogs } from "./native-dialogs"
import { withSidecarAuth } from "./sidecar-auth"
import { stagedUpdateFlow } from "./staged-update"
import { tauriStorage } from "./tauri-storage"
import { invokeChecked } from "../ipc-error"

const SUPPORTED_OS = ["macos", "windows", "linux"] as const
type SupportedOs = (typeof SUPPORTED_OS)[number]

function detectOs(): SupportedOs | undefined {
  const reported = ostype()
  return SUPPORTED_OS.find((name) => name === reported)
}

const workspacePathOpener = createWorkspacePathOpener({
  confirm: (prompt, title) => ask(prompt, { title, kind: "warning" }),
  open: (path, workspace) => invokeChecked(() => commands.openWorkspacePath(path, workspace)),
  text: {
    title: () => t("desktop.openPath.confirm.title"),
    message: (file) => t("desktop.openPath.confirm.message", { file }),
    outsideWorkspace: () => t("desktop.openPath.outsideWorkspace"),
  },
})

const updates = stagedUpdateFlow({
  enabled: SELF_UPDATE_ENABLED,
  find: () => check(),
  beforeInstall: async () => {
    if (ostype() === "windows") await commands.shutDownEngine().catch(() => undefined)
  },
})

const windowControls = {
  webviewZoom: zoomLevel,
  checkAppExists: (appName: string) => commands.checkAppExists(appName),
  setAutostart: async (enabled: boolean) => {
    await invokeChecked(() => (enabled ? commands.autostartEnable() : commands.autostartDisable()))
  },
  isAutostartEnabled: () => invokeChecked(() => commands.autostartIsEnabled()),
  isAlwaysOnTop: () => getCurrentWindow().isAlwaysOnTop(),
  setAlwaysOnTop: async (enabled: boolean) => {
    await invokeChecked(() => commands.setAlwaysOnTop(enabled))
  },
}

let previewOperation: Promise<void> = Promise.resolve()

function runPreviewOperation<T>(operation: () => Promise<T>): Promise<T> {
  const next = previewOperation.then(operation)
  previewOperation = next.then(() => {}, () => {})
  return next
}

export function desktopHost(sidecar: Accessor<SidecarEndpoint | null>): Host {
  return {
    platform: "desktop",
    os: detectOs(),
    version: pkg.version,
    ...nativeDialogs,
    openLink: (url) => openLinkWithShellOpener((href) => shellOpen(href), url),
    openPath: workspacePathOpener,
    projectTerminal: {
      open: (directory, onEvent, command) => {
        const channel = projectTerminalChannel(onEvent)
        return invokeChecked(() => commands.openProjectTerminal(directory, channel, command ?? null))
      },
      async write(id, input) {
        await invokeChecked(() => commands.writeProjectTerminal(id, input))
      },
      async resize(id, rows, cols) {
        await invokeChecked(() => commands.resizeProjectTerminal(id, rows, cols))
      },
      async close(id) {
        await invokeChecked(() => commands.closeProjectTerminal(id))
      },
    },
    projectPreview: {
      chromium: {
        frame: (sessionId, since) => runPreviewOperation(() => invokeChecked(() => commands.readChromiumPreviewFrame(sessionId, since))),
        input: (sessionId, input) => runPreviewOperation(() => invokeChecked(() => commands.writeChromiumPreviewInput(sessionId, JSON.stringify(input)))).then(() => {}),
        devTools: (sessionId) => runPreviewOperation(() => invokeChecked(() => commands.openChromiumPreviewDevtools(sessionId))).then(() => {}),
      },
      open: (url, sessionId, bounds) => runPreviewOperation(() => invokeChecked(() => commands.openProjectPreview(url, sessionId, bounds))),
      resize: (sessionId, bounds) => runPreviewOperation(() => invokeChecked(() => commands.resizeProjectPreview(sessionId, bounds))).then(() => {}),
      close: (sessionId) => runPreviewOperation(() => invokeChecked(() => commands.closeProjectPreview(sessionId))).then(() => {}),
      capture: (sessionId) => previewOperation.then(() => invokeChecked(() => commands.captureProjectPreview(sessionId))),
      inspect: (sessionId) => previewOperation.then(() => invokeChecked(() => commands.inspectProjectPreview(sessionId))),
    },
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    storage: tauriStorage(),
    checksUpdatesAutomatically: SELF_UPDATE_ENABLED,
    ...updates,
    restart: relaunchDesktop,
    notify: (title, description) => notifyWhenUnfocused(title, description),
    fetch: withSidecarAuth(
      tauriFetch,
      sidecar,
      import.meta.env.DEV && import.meta.env.VITE_ELLMGATE_ENV === "development",
    ),
    ...defaultServerUrlHooks(import.meta.env.DEV, commands),
    parseMarkdown: (markdown) => commands.renderMarkdownHtml(markdown),
    ...windowControls,
    deviceEnrollment: { title: () => t("desktop.settings.enrollment.tab"), Panel: EnrollmentSettings },
  }
}
