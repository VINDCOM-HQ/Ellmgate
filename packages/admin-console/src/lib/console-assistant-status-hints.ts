import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

export type ConsoleAssistantSetupGuide = {
  title: string
  summary: string
  steps: string[]
  ctaLabel: string | null
  ctaHref: string | null
  secondaryCtaLabel: string | null
  secondaryCtaHref: string | null
}

const BASE_STEPS = [
  "Create or edit a persona on Personas (fixed or routed model, permissions JSON).",
  "Ensure the model exists and is enabled on Models.",
  "Assign that persona under System → Console Assistant.",
]

function licenseRequired(isAdmin: boolean): ConsoleAssistantSetupGuide {
  return {
    title: "Console assistant requires a licence",
    summary: "Console assistant requires a Community or Enterprise license.",
    steps: isAdmin ? ["Check the licence on the License page."] : ["Contact an administrator."],
    ctaLabel: null,
    ctaHref: null,
    secondaryCtaLabel: null,
    secondaryCtaHref: null,
  }
}

function notConfigured(isAdmin: boolean): ConsoleAssistantSetupGuide {
  return {
    title: "Console assistant is not configured",
    summary: isAdmin
      ? "An admin must assign a persona in Console Assistant settings."
      : "An administrator must assign a persona before the assistant can be used.",
    steps: isAdmin ? BASE_STEPS : ["Ask an administrator to complete the steps below."],
    ctaLabel: isAdmin ? "Open Console Assistant settings" : null,
    ctaHref: isAdmin ? "/console-assistant" : null,
    secondaryCtaLabel: isAdmin ? "Create persona" : null,
    secondaryCtaHref: isAdmin ? "/personas" : null,
  }
}

function misconfigured(isAdmin: boolean): ConsoleAssistantSetupGuide {
  return {
    title: "Console assistant is misconfigured",
    summary: "The assigned persona is missing, disabled, or invalid. Choose another persona or fix it on Personas.",
    steps: isAdmin
      ? [
          "Open Console Assistant settings and pick an eligible persona.",
          "Or edit the persona on Personas — it must be enabled with fixed or routed model strategy.",
        ]
      : ["Ask an administrator to fix the assigned persona."],
    ctaLabel: isAdmin ? "Open Console Assistant settings" : null,
    ctaHref: isAdmin ? "/console-assistant" : null,
    secondaryCtaLabel: isAdmin ? "Edit personas" : null,
    secondaryCtaHref: isAdmin ? "/personas" : null,
  }
}

function noPermission(isAdmin: boolean): ConsoleAssistantSetupGuide {
  return {
    title: "No access to console assistant",
    summary: "Your role is not allowed to use the assigned persona.",
    steps: isAdmin
      ? ["Update persona permissions on Personas, or assign a persona your role can use."]
      : ["Ask an administrator to grant access via the assigned persona permissions."],
    ctaLabel: isAdmin ? "Edit personas" : null,
    ctaHref: isAdmin ? "/personas" : null,
    secondaryCtaLabel: isAdmin ? "Console Assistant settings" : null,
    secondaryCtaHref: isAdmin ? "/console-assistant" : null,
  }
}

function noModel(isAdmin: boolean): ConsoleAssistantSetupGuide {
  return {
    title: "Console assistant model unavailable",
    summary: "The persona model is unavailable for your role.",
    steps: isAdmin
      ? ["Check Models for an enabled provider, then verify the persona model strategy."]
      : ["Ask an administrator to verify Models and persona model configuration."],
    ctaLabel: isAdmin ? "Open Models" : null,
    ctaHref: isAdmin ? "/models" : null,
    secondaryCtaLabel: isAdmin ? "Console Assistant settings" : null,
    secondaryCtaHref: isAdmin ? "/console-assistant" : null,
  }
}

const GUIDES: Record<AssistantApi.BlockReason, (isAdmin: boolean) => ConsoleAssistantSetupGuide> = {
  license_required: licenseRequired,
  not_configured: notConfigured,
  misconfigured,
  no_permission: noPermission,
  no_model: noModel,
}

export function buildConsoleAssistantSetupGuide(
  reason: AssistantApi.BlockReason,
  isAdmin: boolean,
): ConsoleAssistantSetupGuide {
  return GUIDES[reason](isAdmin)
}
