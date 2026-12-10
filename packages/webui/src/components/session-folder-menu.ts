import { z } from "zod"
import type { GatewayFolder } from "@/api/gateway-client"

export const FOLDER_MENU_VISIBLE_ROWS = 8
export const FOLDER_MENU_ROW_REM = 2

export const FolderName = z.string().trim().min(1)

export function folderNameFrom(draft: string): string | null {
  const parsed = FolderName.safeParse(draft)
  return parsed.success ? parsed.data : null
}

export function folderMenuOptions(folders: readonly GatewayFolder[], currentFolderId: string | null): GatewayFolder[] {
  return folders
    .filter((folder) => folder.id !== currentFolderId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

export function folderMenuMaxHeight(): string {
  return `${FOLDER_MENU_VISIBLE_ROWS * FOLDER_MENU_ROW_REM}rem`
}
