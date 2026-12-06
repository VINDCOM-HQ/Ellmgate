import type { Settings } from "@/context/workspace/store/types"

export function sessionExportsEnabled(settings: Settings): boolean {
  return settings?.sessionExports?.enabled === true
}
