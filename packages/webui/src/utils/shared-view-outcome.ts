import type { SharedView } from "@vindcom/platform-core/gateway-api/schemas.gen"

export type SharedViewOutcome =
  | { kind: "ready"; view: SharedView }
  | { kind: "unavailable" }
  | { kind: "error"; status: number | null }

export function sharedViewOutcome(input: { view: SharedView } | { status: number | null }): SharedViewOutcome {
  if ("view" in input) return { kind: "ready", view: input.view }
  if (input.status === 404) return { kind: "unavailable" }
  return { kind: "error", status: input.status }
}
