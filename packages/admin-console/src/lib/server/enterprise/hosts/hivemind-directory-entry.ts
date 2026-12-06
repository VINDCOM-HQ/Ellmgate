import type { AccessDirectoryEntry } from "@vindcom/platform-core/enterprise-contracts/hivemind-knowledge"

const LOCAL_AUTH_SOURCE = "local"

export type DirectoryUserRow = Omit<AccessDirectoryEntry, "identitySource"> & { readonly authSource: string }

export function directoryEntry(row: DirectoryUserRow): AccessDirectoryEntry {
  const { authSource, ...entry } = row
  return { ...entry, identitySource: authSource === LOCAL_AUTH_SOURCE ? "local" : "idp" }
}
