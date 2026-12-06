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
  checkUpdate?: () => Promise<{ updateAvailable: boolean; version?: string; managed?: boolean }>
  update?: () => Promise<void>
  fetch?: typeof fetch
  getDefaultServerUrl?: () => MaybePromise<string | null>
  setDefaultServerUrl?: (url: string | null) => MaybePromise<void>
  parseMarkdown?: (markdown: string) => Promise<string>
}

type HostWindow = {
  webviewZoom?: Accessor<number>
  checkAppExists?: (appName: string) => Promise<boolean>
  setAutostart?: (enabled: boolean) => Promise<void>
  isAutostartEnabled?: () => Promise<boolean>
  setAlwaysOnTop?: (enabled: boolean) => Promise<void>
  deviceEnrollment?: { readonly title: () => string; readonly Panel: Component }
}

export type Host = HostIdentity & HostNavigation & HostPickers & HostServices & HostWindow

export const { use: useHost, Provider: HostProvider } = defineScopedContext({
  label: "Host",
  build: (props: { value: Host }) => props.value,
})
