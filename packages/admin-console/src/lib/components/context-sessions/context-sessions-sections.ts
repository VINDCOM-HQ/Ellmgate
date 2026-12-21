import type { ContextSessionsForm, FormErrors } from "./context-sessions-form.ts"
import type { WorkspaceMemoryForm } from "./workspace-memory-form.ts"

export type ContextSectionId = "compaction" | "lifecycle" | "workspace-memory"

export type SaveGroup = "context" | "workspace-memory"

export type ContextSection = {
  readonly id: ContextSectionId
  readonly label: string
  readonly description: string
  readonly saveGroup: SaveGroup
}

export const CONTEXT_SECTIONS: readonly ContextSection[] = [
  {
    id: "compaction",
    label: "Compaction",
    description: "What happens when a conversation gets close to the model's context window.",
    saveGroup: "context",
  },
  {
    id: "lifecycle",
    label: "Session lifecycle",
    description: "How long finished conversations are kept. Both are off until you enter a number of days.",
    saveGroup: "context",
  },
  {
    id: "workspace-memory",
    label: "Workspace memory",
    description: "Short facts the agent may keep about a project between conversations, in the desktop app, terminal and VS Code.",
    saveGroup: "workspace-memory",
  },
]

export const SAVE_GROUP_NOTE: Record<SaveGroup, string> = {
  context: "Saves compaction and session lifecycle together.",
  "workspace-memory": "Saves workspace memory only.",
}

const COMPACTION_FIELDS = ["autoCompaction", "thresholdInput", "modelKey", "outputPruning"] as const
const LIFECYCLE_FIELDS = ["localRetentionInput", "gatewayRetentionInput"] as const

function fieldsDiffer<T>(saved: T, current: T, fields: readonly (keyof T)[]): boolean {
  return fields.some((field) => saved[field] !== current[field])
}

export function workspaceMemoryChanged(saved: WorkspaceMemoryForm, current: WorkspaceMemoryForm): boolean {
  return fieldsDiffer(saved, current, ["enabled", "retentionInput", "capInput", "hallsInput", "digestInput"])
}

export type UnsavedSections = Readonly<Record<ContextSectionId, boolean>>

export function unsavedSections(
  context: { readonly saved: ContextSessionsForm; readonly current: ContextSessionsForm },
  workspaceMemoryDirty: boolean,
): UnsavedSections {
  return {
    compaction: fieldsDiffer(context.saved, context.current, COMPACTION_FIELDS),
    lifecycle: fieldsDiffer(context.saved, context.current, LIFECYCLE_FIELDS),
    "workspace-memory": workspaceMemoryDirty,
  }
}

export function isSaveGroupDirty(unsaved: UnsavedSections, group: SaveGroup): boolean {
  return CONTEXT_SECTIONS.some((section) => section.saveGroup === group && unsaved[section.id])
}

export function sectionById(id: ContextSectionId): ContextSection {
  return CONTEXT_SECTIONS.find((section) => section.id === id) ?? CONTEXT_SECTIONS[0]
}

export function invalidContextSections(errors: FormErrors): ContextSectionId[] {
  return [
    ...(errors.threshold === null ? [] : (["compaction"] as const)),
    ...(errors.localRetention === null && errors.gatewayRetention === null ? [] : (["lifecycle"] as const)),
  ]
}

export function saveBlockedMessage(invalid: readonly ContextSectionId[]): string | null {
  if (invalid.length === 0) return null
  const names = invalid.map((id) => sectionById(id).label).join(" and ")
  return `Fix the setting marked in ${names} before saving.`
}
