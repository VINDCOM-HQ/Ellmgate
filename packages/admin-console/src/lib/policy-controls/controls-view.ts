import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import type { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { storedControls, type StoredControl } from "./resolve"
import type { Verdict } from "./effective"

export type ControlOption = { readonly id: string; readonly label: string; readonly description: string }
export type ControlOptionGroup = { readonly id: string; readonly label: string; readonly options: readonly ControlOption[] }
export type ControlChip = { readonly id: string; readonly label: string; readonly version: number }

export function addableControls(chosen: readonly StoredControl[]): ControlOptionGroup[] {
  const present = new Set(chosen.map((control) => control.id))
  return PolicyCapabilities.CONTROL_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    options: PolicyCapabilities.controlsInGroup(group.id)
      .filter((control) => !present.has(control.id))
      .map((control) => ({ id: control.id, label: control.label, description: control.description })),
  })).filter((group) => group.options.length > 0)
}

export function withControl(chosen: readonly StoredControl[], id: string): StoredControl[] {
  if (chosen.some((control) => control.id === id) || !PolicyCapabilities.isControl(id)) return [...chosen]
  return [...chosen, PolicyCapabilities.newControl(id)]
}

export function withoutControl(chosen: readonly StoredControl[], id: string): StoredControl[] {
  return chosen.filter((control) => control.id !== id)
}

export function withParam(chosen: readonly StoredControl[], id: string, name: string, value: unknown): StoredControl[] {
  return chosen.map((control) => {
    if (control.id !== id) return control
    const emptyList = Array.isArray(value) && value.length === 0
    const { [name]: _dropped, ...rest } = control.params
    return { ...control, params: value === undefined || emptyList ? rest : { ...rest, [name]: value } }
  })
}

export function controlLabel(id: string): string {
  return PolicyCapabilities.controlOf(id)?.label ?? id
}

export function redundancyNotices(chosen: readonly StoredControl[]): string[] {
  return PolicyCapabilities.redundancies(chosen.map((control) => control.id)).map(
    (entry) => `${controlLabel(entry.id)} is already covered by ${controlLabel(entry.coveredBy)}. You can remove it.`,
  )
}

export function controlChips(raw: unknown): ControlChip[] {
  return storedControls(raw).map((control) => ({
    id: control.id,
    label: controlLabel(control.id),
    version: control.version,
  }))
}

export function paramDefinition(name: string): PolicyCapabilities.ControlParamDefinition | undefined {
  return PolicyCapabilities.CONTROL_PARAMS.find((param) => param.id === name)
}

export function bundleMembers(id: string): string[] {
  const control = PolicyCapabilities.controlOf(id)
  return control?.kind === "bundle" ? control.includes.map(controlLabel) : []
}

export function needsGroups(control: StoredControl): boolean {
  const entry = PolicyCapabilities.controlOf(control.id)
  const groups = control.params.groups
  return entry?.kind === "path_deny" && !(Array.isArray(groups) && groups.length > 0)
}

export function paramProblem(control: StoredControl): string | null {
  if (needsGroups(control)) return "Choose at least one file group."
  try {
    PolicyCapabilities.parseControl(control)
    return null
  } catch {
    return "Check this control's settings."
  }
}

export const ON_BLOCK_OPTIONS: readonly { value: PolicyBlock.OnBlock; label: string; description: string }[] = [
  { value: "inherit", label: "Use the default", description: "Follow the deployment setting on the Policy settings page" },
  { value: "end_turn", label: "End the turn", description: "The agent stops so the person can review what was blocked" },
  { value: "continue", label: "Let it continue", description: "The agent is told what was blocked and carries on, up to the per-turn limit" },
]

export const BLOCK_MODE_LABELS: Readonly<Record<PolicyBlock.Mode, string>> = {
  end_turn: "End the turn",
  continue: "Let it continue",
}

export const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  allow: "Allow",
  conditional: "Clean tree only",
  ask: "Ask",
  deny: "Deny",
}

export const VERDICT_BADGES: Readonly<Record<Verdict, string>> = {
  allow: "badge-green",
  conditional: "badge-amber",
  ask: "badge-amber",
  deny: "badge-red",
}
