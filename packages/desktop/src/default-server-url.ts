import { invokeChecked } from "./ipc-error"

export type DefaultServerUrlCommands = {
  readSavedServerUrl: () => Promise<string | null>
  saveServerUrl: (url: string | null) => Promise<null>
}

export type DefaultServerUrlHooks = {
  getDefaultServerUrl?: () => Promise<string | null>
  setDefaultServerUrl?: (url: string | null) => Promise<void>
}

export function defaultServerUrlHooks(development: boolean, commands: DefaultServerUrlCommands): DefaultServerUrlHooks {
  if (!development) return {}
  return {
    getDefaultServerUrl: async () => commands.readSavedServerUrl().catch(() => null),
    setDefaultServerUrl: async (url) => {
      await invokeChecked(() => commands.saveServerUrl(url))
    },
  }
}
