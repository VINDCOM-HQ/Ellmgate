export const COMPOSER_ADD_MENU_LABELS = {
  files: "Add files or photos",
  project: "Add to project",
  style: "Use style",
} as const

export type SubmenuKey = "project" | "style"

export const COMPOSER_ADD_MENU_HINT_TITLE = "Add to this chat"

export const COMPOSER_ADD_MENU_HINT_ITEMS = [
  "Attach files or photos",
  "Add to a persona project",
  "Choose reply style",
] as const
