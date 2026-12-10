import type { CanarySettings } from "@vindcom/platform-core/schemas/canary-settings"
import { ApiError } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { PermissionGate } from "#lib/server/permission-gate.ts"
import { mailConfigured } from "#lib/server/email/mail-settings-store.ts"
import { loadSecurityRecipients, type SecurityRecipient } from "#lib/server/email/security-recipients.ts"
import { isVisibleInDirectory, resolveUserDirectoryUserIds } from "#lib/server/user-directory-scope.ts"

export const CANARY_EMAIL_RECIPIENT_REFUSED = "canary_email_recipient_refused"

export const CANARY_RECIPIENT_READ_PERMISSION = "manage_security"

export type RecipientListing = {
  readonly mailConfigured: boolean
  readonly candidateCount: number
  readonly candidates: readonly SecurityRecipient[]
}

export async function canSeeCanaryRecipients(auth: AuthContext): Promise<boolean> {
  const flags = await getMergedPermissionFlags(auth)
  return PermissionGate.verdict(flags, [CANARY_RECIPIENT_READ_PERMISSION]) === "allowed"
}

export function recipientListing(
  mailConfigured: boolean,
  candidates: readonly SecurityRecipient[],
  canSee: boolean,
): RecipientListing {
  return { mailConfigured, candidateCount: candidates.length, candidates: canSee ? candidates : [] }
}

export async function visibleSecurityRecipients(auth: AuthContext): Promise<SecurityRecipient[]> {
  const [recipients, scope] = await Promise.all([
    loadSecurityRecipients(auth.tenantId),
    resolveUserDirectoryUserIds(auth),
  ])
  return recipients.filter((recipient) => isVisibleInDirectory(scope, recipient.id))
}

export type SecurityEmailChoice = {
  readonly enabled?: boolean
  readonly recipientUserIds?: readonly string[]
}

export type SecurityEmailFeature = {
  readonly label: string
  readonly refusedCode: string
}

async function assertRecipients(
  auth: AuthContext,
  userIds: readonly string[],
  feature: SecurityEmailFeature,
): Promise<void> {
  if (userIds.length === 0) return
  const allowed = new Set((await visibleSecurityRecipients(auth)).map((recipient) => recipient.id))
  if (userIds.every((id) => allowed.has(id))) return
  throw new ApiError(
    400,
    `Choose ${feature.label} recipients from the console users who hold the manage security permission.`,
    feature.refusedCode,
  )
}

export async function assertSecurityEmailChoice(
  auth: AuthContext,
  email: SecurityEmailChoice | undefined,
  feature: SecurityEmailFeature,
): Promise<void> {
  if (!email) return
  if (email.recipientUserIds) await assertRecipients(auth, email.recipientUserIds, feature)
  if (email.enabled === true && !(await mailConfigured(auth.tenantId))) {
    throw new ApiError(
      409,
      `Set up outgoing email on the Settings page, Email tab, before switching ${feature.label} alerts on.`,
      "mail_not_configured",
    )
  }
}

export async function assertCanaryEmailUpdate(auth: AuthContext, update: CanarySettings.Update): Promise<void> {
  await assertSecurityEmailChoice(auth, update.email, {
    label: "canary email",
    refusedCode: CANARY_EMAIL_RECIPIENT_REFUSED,
  })
}
