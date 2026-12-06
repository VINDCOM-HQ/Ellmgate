import type { CanaryMailHost } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { mailLimits } from "#lib/server/email/mail-limits.ts"
import { sendMail } from "#lib/server/email/mail-sender.ts"
import { securityRecipientAddresses } from "#lib/server/email/security-recipients.ts"

export const SECURITY_PAGE_PATH = "/security"

export function securityPageUrl(consoleUrl: string | null): string | null {
  return consoleUrl === null ? null : `${consoleUrl}${SECURITY_PAGE_PATH}`
}

export function createCanaryMailHost(): CanaryMailHost {
  return {
    recipients: (tenantId, userIds) => securityRecipientAddresses(tenantId, userIds),
    send: (tenantId, message) => sendMail(tenantId, "canary", message),
    claim: async (key, ttlMs) => (await mailLimits()).claim(key, ttlMs),
    securityPageUrl: () => securityPageUrl(canonicalConsoleUrl()),
  }
}
