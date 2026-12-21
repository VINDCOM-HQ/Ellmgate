import type { BuiltInHarnessView } from "#lib/built-in-harness-view.ts"
import type { AudienceTargets } from "./availability-form"

export type PersonaEditorOptions = {
  readonly audience: AudienceTargets
  readonly knownTools: readonly string[]
  readonly skills: readonly string[]
  readonly agentNames: readonly string[]
  readonly builtInHarnesses: readonly BuiltInHarnessView.Summary[]
}
