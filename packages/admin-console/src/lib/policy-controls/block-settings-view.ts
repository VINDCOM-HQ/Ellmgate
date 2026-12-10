import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"

export const POLICY_BLOCK_SETTINGS_PATH = "/api/v1/settings/policy-block"

export const EDIT_PERMISSION = "manage_security"

export const READ_ONLY_NOTICE = "Read only. Saving needs the Manage security permission."

export const BLOCK_SETTINGS_SCOPE =
  "These settings apply in Desktop, TUI and VS Code, and to the tools the gateway runs in web chat (WebUI). Integrations cannot stop and ask a person."

export function settingsFromApi(body: unknown): PolicyBlock.Settings {
  const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined
  if (typeof data !== "object" || data === null) return PolicyBlock.DEFAULTS
  const { updatedAt: _updatedAt, ...settings } = data as Record<string, unknown>
  const parsed = PolicyBlock.Settings.safeParse(settings)
  return parsed.success ? parsed.data : PolicyBlock.DEFAULTS
}

export function canEditBlockSettings(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.[EDIT_PERMISSION] === true
}

export function changedSettings(saved: PolicyBlock.Settings, draft: PolicyBlock.Settings): Partial<PolicyBlock.Settings> {
  return Object.fromEntries(
    PolicyBlock.changedFields(saved, draft).map((field) => [field, draft[field]]),
  ) as Partial<PolicyBlock.Settings>
}

export function limitProblem(value: number, limit: typeof PolicyBlock.TURN_LIMIT): string | null {
  return Number.isInteger(value) && value >= limit.min && value <= limit.max
    ? null
    : `Choose a whole number from ${limit.min} to ${limit.max}.`
}

export function draftProblem(draft: PolicyBlock.Settings): string | null {
  return limitProblem(draft.perTurnLimit, PolicyBlock.TURN_LIMIT) ?? limitProblem(draft.perSessionLimit, PolicyBlock.SESSION_LIMIT)
}
