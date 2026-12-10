import type { ConsoleExtensionDirectoryUser as AccessDirectoryEntry } from "@vindcom/platform-core/enterprise-contracts/console-extensions"

const LOCAL_AUTH_SOURCE = "local"

export type DirectoryUserRow = Omit<AccessDirectoryEntry, "identitySource"> & { readonly authSource: string }

export function directoryEntry(row: DirectoryUserRow): AccessDirectoryEntry {
  const { authSource, ...entry } = row
  return { ...entry, identitySource: authSource === LOCAL_AUTH_SOURCE ? "local" : "idp" }
}
