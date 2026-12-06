export type ConsoleAssistantEligibility = "eligible" | "subagent" | "disabled" | "inherit" | "user_choice"

export type ConsoleAssistantPersonaInput = {
  name: string
  mode: string
  enabled: boolean
  modelStrategy: string
}

export function assessPersonaForConsoleAssistant(persona: ConsoleAssistantPersonaInput): ConsoleAssistantEligibility {
  if (persona.mode === "subagent") return "subagent"
  if (!persona.enabled) return "disabled"
  if (persona.modelStrategy === "inherit") return "inherit"
  if (persona.modelStrategy === "user_choice") return "user_choice"
  return "eligible"
}

export function eligibilityLabel(eligibility: ConsoleAssistantEligibility): string {
  switch (eligibility) {
    case "eligible":
      return "Eligible"
    case "subagent":
      return "Sub-agent (not assignable)"
    case "disabled":
      return "Disabled"
    case "inherit":
      return "Inherit model (use Fixed or Routed)"
    case "user_choice":
      return "User choice (use Fixed or Routed)"
  }
}

export function isPersonaEligibleForConsoleAssistant(persona: ConsoleAssistantPersonaInput): boolean {
  return assessPersonaForConsoleAssistant(persona) === "eligible"
}
