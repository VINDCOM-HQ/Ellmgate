import { z } from "zod"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { ApiError } from "#lib/server/api-utils.ts"

export const MAIL_NO_STORE = { "Cache-Control": "no-store" } as const

export const MAIL_TEST_SUBJECT = "Ellmgate test email"

export const MAIL_TEST_TEXT = [
  "This is a test email from the Ellmgate admin console.",
  "",
  "The outgoing mail settings work: the console reached the mail server over TLS and the server accepted the message.",
  "You received it because you sent the test while signed in to the console.",
].join("\n")

export const MailTestRequest = z.strictObject({})

const AUDITED_FIELDS = [
  "enabled",
  "host",
  "port",
  "security",
  "username",
  "passwordConfigured",
  "fromAddress",
  "replyTo",
] as const

export function mailSettingsAuditView(settings: MailSettings.Settings) {
  return {
    enabled: settings.enabled,
    host: settings.host,
    port: settings.port,
    security: settings.security,
    usernameConfigured: settings.username !== null,
    passwordConfigured: settings.passwordConfigured,
    fromAddressConfigured: settings.fromAddress !== null,
    replyToConfigured: settings.replyTo !== null,
  }
}

export function changedMailFields(before: MailSettings.Settings, after: MailSettings.Settings): string[] {
  return AUDITED_FIELDS.filter((field) => before[field] !== after[field])
}

export function mailOutcomeName(outcome: MailSettings.SendOutcome): string {
  return outcome.status === "failed" ? outcome.failure : outcome.status
}

export function mailTestRecipient(email: string | undefined): string {
  const parsed = MailSettings.Address.safeParse(email ?? "")
  if (!parsed.success) {
    throw new ApiError(
      400,
      "Your console account has no usable email address, so the test email has nowhere to go.",
      "mail_test_recipient_invalid",
    )
  }
  return parsed.data
}

export function mailRateLimited(retryAfterSeconds: number): ApiError {
  return new ApiError(429, "Too many emails were sent recently. Try again later.", "mail_rate_limited", {
    retryAfterSeconds,
  })
}

export function mailSendRefusal(outcome: Exclude<MailSettings.SendOutcome, { status: "sent" }>): ApiError {
  switch (outcome.status) {
    case "not_configured":
      return new ApiError(409, "Outgoing mail is not configured or is switched off.", "mail_not_configured")
    case "rate_limited":
      return mailRateLimited(outcome.retryAfterSeconds)
    case "invalid":
      return new ApiError(400, "The message or a mail setting holds a value the console will not send.", "mail_invalid")
    case "failed":
      return new ApiError(502, MailSettings.FAILURE_MESSAGES[outcome.failure], `mail_${outcome.failure}`)
  }
}
