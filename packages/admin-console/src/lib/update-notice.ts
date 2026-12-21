export const UPDATE_COMPONENTS = ["tui", "admin_console", "gateway", "web_ui"] as const

export type UpdateNotice = {
  readonly component: (typeof UPDATE_COMPONENTS)[number]
  readonly currentVersion: string | null
  readonly latestVersion: string
  readonly releaseUrl: string
}
