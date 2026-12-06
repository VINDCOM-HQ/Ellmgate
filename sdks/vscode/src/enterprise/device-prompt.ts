import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"

export type DevicePromptText = {
  readonly message: string
  readonly offer: string
  readonly action: string
  readonly openUrl: string
}

export function remainingLabel(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = String(totalSeconds % 60).padStart(2, "0")
  return `${minutes}:${seconds}`
}

export function devicePromptText(prompt: AgentOidc.DevicePrompt, nowMs: number): DevicePromptText {
  const remaining = prompt.expiresAtMs - nowMs
  const countdown = remaining > 0 ? `expires in ${remainingLabel(remaining)}` : "the code has expired"
  const warning = "Only enter it if you started this sign-in in VS Code; never enter a code someone else sent you."
  return {
    message: `Enter code ${prompt.userCode} at ${prompt.idpHost} (${countdown}). ${warning}`,
    offer: `${prompt.reason} Sign in at ${prompt.idpHost} with code ${prompt.userCode}. ${warning}`,
    action: `Copy code and open ${prompt.idpHost}`,
    openUrl: prompt.verificationUriComplete ?? prompt.verificationUri,
  }
}
