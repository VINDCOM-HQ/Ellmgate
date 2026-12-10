import { modeBadge, modeLabel, type BadgeVariant, type Mode } from "./elevated-execution-view"

export const ELEVATED_EFFECTIVE_LABEL = "Run commands and use files while Ellmgate runs elevated"
export const ELEVATED_EFFECTIVE_DESCRIPTION =
  "Set on the Elevated execution page, not in this policy. Applies in Desktop, TUI and VS Code when the app runs with administrator or root rights."
export const ELEVATED_EFFECTIVE_FAILED = "The elevated execution result could not be checked."

const PAGE_TEXT = "Elevated execution page"

export type ElevatedEffectiveState =
  | { readonly kind: "choose" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "result"; readonly mode: Mode; readonly decidedBy: string | null }

export type ElevatedEffectiveRow = {
  readonly badge: { readonly label: string; readonly variant: BadgeVariant } | null
  readonly result: string
  readonly decidedBy: string
}

export type DecidingEntry = { readonly id: string; readonly note: string }

export function canReadElevatedExecution(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_security === true || flags?.view_configuration === true
}

function decidedText(decidedBy: string | null, entries: readonly DecidingEntry[]): string {
  if (decidedBy === null) return "Default: no entry matches"
  const entry = entries.find((candidate) => candidate.id === decidedBy)
  const name = entry?.note ? `"${entry.note}"` : decidedBy.slice(0, 8)
  return `Elevated execution entry ${name}`
}

export function elevatedEffectiveRow(
  state: ElevatedEffectiveState,
  entries: readonly DecidingEntry[],
): ElevatedEffectiveRow {
  switch (state.kind) {
    case "choose":
      return { badge: null, result: "Choose a person and a device", decidedBy: PAGE_TEXT }
    case "loading":
      return { badge: null, result: "Checking…", decidedBy: PAGE_TEXT }
    case "failed":
      return { badge: null, result: state.message, decidedBy: PAGE_TEXT }
    case "result": {
      const label = modeLabel(state.mode)
      return {
        badge: { label, variant: modeBadge(state.mode) },
        result: label,
        decidedBy: decidedText(state.decidedBy, entries),
      }
    }
  }
}
