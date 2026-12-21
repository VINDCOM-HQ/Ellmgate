import type { Host } from "@/context/host/host-bridge"
import { openLinkWithWindowOpener } from "@/utils/open-link"

export const DEFAULT_SERVER_URL_KEY = "ellmgate.settings.dat:defaultServerUrl"

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function readStoredServerUrl(storage: KeyValueStore | undefined): string | null {
  if (!storage) return null
  try {
    return storage.getItem(DEFAULT_SERVER_URL_KEY)
  } catch {
    return null
  }
}

export function writeStoredServerUrl(storage: KeyValueStore | undefined, url: string | null): void {
  if (!storage) return
  try {
    if (url) storage.setItem(DEFAULT_SERVER_URL_KEY, url)
    else storage.removeItem(DEFAULT_SERVER_URL_KEY)
  } catch {
    return
  }
}

const browserStorage = () => (typeof localStorage === "undefined" ? undefined : localStorage)

declare global {
  interface Window {
    ellmgateSettingsTest?: Partial<Host>
  }
}

export function createBrowserTestHost(version: string): Host {
  return {
    platform: "web",
    version,
    openLink: (url) => openLinkWithWindowOpener((href, target) => window.open(href, target), url),
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    restart: async () => window.location.reload(),
    notify: async () => undefined,
    getDefaultServerUrl: () => readStoredServerUrl(browserStorage()),
    setDefaultServerUrl: (url) => writeStoredServerUrl(browserStorage(), url),
    ...window.ellmgateSettingsTest,
  }
}
