import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import type { DecidingLayer } from "./effective"

export type SurfaceId = PolicyCapabilities.SurfaceId

export type SurfaceOption = { readonly id: SurfaceId; readonly label: string; readonly description: string }

export const SURFACE_OPTIONS: readonly SurfaceOption[] = PolicyCapabilities.SURFACES.map((surface) => ({
  id: surface.id,
  label: surface.label,
  description: surface.description,
}))

const ENGINE: SurfaceId = "engine"
const GATEWAY: SurfaceId = "gateway"

function surfaceLabel(id: SurfaceId): string {
  return SURFACE_OPTIONS.find((option) => option.id === id)?.label ?? id
}

export const ENGINE_ONLY_NOTE =
  "Shell, file, script, interpreter, package, container, system-admin, elevation, sandbox and background-process controls apply only in Desktop, TUI and VS Code, so they are not listed here. Web search and fetch always go through Ellmgate's web search and the web access policy."

export const GATEWAY_VIEW_NOTE =
  "Each row is a call that no narrower rule names; a rule for one URL, query, sub-agent or MCP tool decides those calls. Integrations cannot stop and ask a person, so an Ask there is refused."

export function controlScopeLabel(id: string): string | null {
  if (!PolicyCapabilities.isControl(id)) return null
  return PolicyCapabilities.surfaceScopeLabel(PolicyCapabilities.controlSurfaces(id))
}

export function controlOptionTitle(option: { readonly id: string; readonly description: string }): string {
  const scope = controlScopeLabel(option.id)
  return scope === null ? option.description : `${option.description} ${scope}`
}

function joinedLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("")
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`
}

export function gatewayControlsNote(): string {
  const everywhere = PolicyCapabilities.CONTROLS.filter((control) =>
    PolicyCapabilities.appliesOn(PolicyCapabilities.controlSurfaces(control.id), GATEWAY),
  ).map((control) => control.label)
  return `${joinedLabels(everywhere)} also apply in ${surfaceLabel(GATEWAY)}. Every other control applies in ${surfaceLabel(ENGINE)} only.`
}

export function ruleScopeLabel(rule: { readonly permission: string; readonly intent?: string | null }): string | null {
  if (rule.permission.trim().length === 0) return null
  return PolicyCapabilities.surfaceScopeLabel(PolicyCapabilities.ruleSurfaces(rule))
}

export function layerText(layer: DecidingLayer, surface: SurfaceId): string {
  if (layer.kind === "control") return `${layer.control} control · ${layer.policy}`
  if (layer.kind === "rule") return `Custom rule · ${layer.policy}`
  return surface === GATEWAY ? "No policy decides (gateway default)" : "No policy decides (engine default)"
}

export function decidingRuleId(layer: DecidingLayer): string | undefined {
  return layer.kind === "rule" ? layer.ruleId : undefined
}
