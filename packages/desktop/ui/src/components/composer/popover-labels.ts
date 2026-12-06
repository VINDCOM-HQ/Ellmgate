import { parentDirOf, fileNameOf } from "@ellmgate-ai/util/file-path"

type SlashSource = "command" | "mcp" | "skill" | "plugin"

export type SlashBadgeKey =
  | "compose.badge.skill"
  | "compose.badge.mcp"
  | "compose.badge.plugin"
  | "compose.badge.custom"

const BADGE_BY_SOURCE: Partial<Record<SlashSource, SlashBadgeKey>> = {
  skill: "compose.badge.skill",
  mcp: "compose.badge.mcp",
  plugin: "compose.badge.plugin",
}

export function slashBadgeKey(command: {
  type: "builtin" | "custom"
  source?: SlashSource
}): SlashBadgeKey | undefined {
  if (command.type !== "custom" || command.source === "command") return undefined
  return (command.source && BADGE_BY_SOURCE[command.source]) || "compose.badge.custom"
}

export function splitMentionPath(path: string): { folder: string; leaf?: string } {
  if (path.endsWith("/")) return { folder: path }
  return { folder: parentDirOf(path), leaf: fileNameOf(path) }
}

export function lineSuffix(selection: { startLine: number; endLine: number } | undefined): string {
  if (!selection) return ""
  if (selection.startLine === selection.endLine) return `:${selection.startLine}`
  return `:${selection.startLine}-${selection.endLine}`
}
