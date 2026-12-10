import type { ShadowAiMailHost } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { mailLimits } from "#lib/server/email/mail-limits.ts"
import { sendMail } from "#lib/server/email/mail-sender.ts"
import { securityRecipientAddresses } from "#lib/server/email/security-recipients.ts"

export const SHADOW_AI_PAGE_PATH = "/shadow-ai"

export function shadowAiPageUrl(consoleUrl: string | null): string | null {
  return consoleUrl === null ? null : `${consoleUrl}${SHADOW_AI_PAGE_PATH}`
}

export function createShadowAiMailHost(): ShadowAiMailHost {
  return {
    recipients: (tenantId, userIds) => securityRecipientAddresses(tenantId, userIds),
    send: (tenantId, message) => sendMail(tenantId, "shadow_ai", message),
    claim: async (key, ttlMs) => (await mailLimits()).claim(key, ttlMs),
    release: async (key) => (await mailLimits()).release(key),
    pageUrl: () => shadowAiPageUrl(canonicalConsoleUrl()),
  }
}
