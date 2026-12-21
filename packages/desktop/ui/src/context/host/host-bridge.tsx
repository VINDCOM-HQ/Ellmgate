import type { TerminalCommand } from "@ellmgate-ai/ui/chat/turn"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { AsyncStorage, SyncStorage } from "@solid-primitives/storage"
import type { Accessor, Component } from "solid-js"
import type { LinkOpenOutcome } from "../../utils/open-link"

type PickerOptions = { title?: string; multiple?: boolean }
type PickedPaths = Promise<string | string[] | null>
type MaybePromise<T> = Promise<T> | T

type HostIdentity = {
  platform: "web" | "desktop"
  os?: "macos" | "windows" | "linux"
  version?: string
}

type HostNavigation = {
  openLink: (url: string) => Promise<LinkOpenOutcome>
  openPath?: (path: string, workspace?: string) => Promise<void>
  restart: () => Promise<void>
  back: () => void
  forward: () => void
  notify: (title: string, description?: string, href?: string) => Promise<void>
}

type HostPickers = {
  openDirectoryPickerDialog?: (options?: PickerOptions) => PickedPaths
  openFilePickerDialog?: (options?: PickerOptions) => PickedPaths
  saveFilePickerDialog?: (options?: { title?: string; defaultPath?: string }) => Promise<string | null>
}

type HostServices = {
  storage?: (name?: string) => SyncStorage | AsyncStorage
  checksUpdatesAutomatically?: boolean
  checkUpdate?: () => Promise<{ updateAvailable: boolean; version?: string; managed?: boolean }>
  update?: (approvedVersion: string) => Promise<boolean>
  fetch?: typeof fetch
  getDefaultServerUrl?: () => MaybePromise<string | null>
  setDefaultServerUrl?: (url: string | null) => MaybePromise<void>
  parseMarkdown?: (markdown: string) => Promise<string>
}

export type ProjectPreviewBounds = { x: number; y: number; width: number; height: number }
export type ProjectPreviewDetails = {
  origin: string
  title: string
  readyState: string
  status: number | null
  elapsedMs: number | null
  resourceCount: number
  failedResources: number
  text: string
}

export type ProjectTerminalEvent =
  | { type: "data"; bytes: number[] }
  | { type: "exit"; code: number }
  | { type: "closed" }
  | { type: "restricted" }

export type ProjectTerminalHost = {
  open(directory: string, onEvent: (event: ProjectTerminalEvent) => void, command?: TerminalCommand): Promise<string>
  write(id: string, input: string): Promise<void>
  resize(id: string, rows: number, cols: number): Promise<void>
  close(id: string): Promise<void>
}

export type ChromiumPreviewInput =
  | { kind: "move"; x: number; y: number; modifiers: number }
  | { kind: "leave" }
  | { kind: "button"; x: number; y: number; button: number; down: boolean; clicks: number; modifiers: number }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number; modifiers: number }
  | { kind: "focus"; focused: boolean }
  | { kind: "key"; code: number; down: boolean; modifiers: number }
  | { kind: "text"; text: string }

export type ChromiumPreviewHost = {
  frame(sessionId: string, since: number): Promise<{ sequence: number; image: string } | null>
  input(sessionId: string, input: ChromiumPreviewInput): Promise<void>
  devTools(sessionId: string): Promise<void>
}

type HostWindow = {
  projectTerminal?: ProjectTerminalHost
  projectPreview?: {
    open(url: string, sessionId: string, bounds: ProjectPreviewBounds): Promise<"native" | "chromium" | void>
    chromium?: ChromiumPreviewHost
    resize(sessionId: string, bounds: ProjectPreviewBounds): Promise<void>
    close(sessionId: string): Promise<void>
    capture?(sessionId: string): Promise<string>
    inspect?(sessionId: string): Promise<ProjectPreviewDetails>
  }
  webviewZoom?: Accessor<number>
  checkAppExists?: (appName: string) => Promise<boolean>
  setAutostart?: (enabled: boolean) => Promise<void>
  isAutostartEnabled?: () => Promise<boolean>
  isAlwaysOnTop?: () => Promise<boolean>
  setAlwaysOnTop?: (enabled: boolean) => Promise<void>
  deviceEnrollment?: { readonly title: () => string; readonly Panel: Component }
}

export type Host = HostIdentity & HostNavigation & HostPickers & HostServices & HostWindow

export const { use: useHost, Provider: HostProvider } = defineScopedContext({
  label: "Host",
  build: (props: { value: Host }) => props.value,
})
