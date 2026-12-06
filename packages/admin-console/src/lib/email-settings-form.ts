import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { errorMessageOf } from "@vindcom/platform-core/http/error-body"

export type EmailForm = {
  readonly enabled: boolean
  readonly host: string
  readonly port: string
  readonly security: MailSettings.Security
  readonly username: string
  readonly password: string
  readonly fromAddress: string
  readonly replyTo: string
}

export type EmailUpdateResult =
  | { readonly ok: true; readonly body: MailSettings.Update }
  | { readonly ok: false; readonly message: string }

export type EmailTestResult = { readonly ok: boolean; readonly message: string }

export const EMAIL_SETTINGS_HELP =
  "The console sends email, such as canary token alerts, through this mail server. It always uses TLS 1.2 or later with a verified server certificate: STARTTLS on the submission port (587) or TLS from the first byte (465). The password is encrypted at rest and never shown again."

export const EMAIL_TEST_HELP =
  "Sends one short test email to your own console address, so you can check the settings without typing an address."

const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  host: "Enter the mail server host name or IPv4 address, without a scheme or port.",
  port: "Enter a port from 1 to 65535.",
  security: "Choose STARTTLS or TLS.",
  username: "The user name must not contain line breaks.",
  password: "The password must not contain line breaks or control characters.",
  fromAddress: "Enter a bare from address, such as console@example.com.",
  replyTo: "Enter a bare reply-to address, or leave it empty.",
}

const DEFAULT_MESSAGE = "Check the mail settings."
const TEST_SENT = "Test email sent to your console address. Check your inbox."
const TEST_FORBIDDEN = "Only platform administrators can send a test email."
const TEST_FAILED = "The test email could not be sent."

export function emailFormFromSettings(settings: MailSettings.Settings): EmailForm {
  return {
    enabled: settings.enabled,
    host: settings.host ?? "",
    port: String(settings.port),
    security: settings.security,
    username: settings.username ?? "",
    password: "",
    fromAddress: settings.fromAddress ?? "",
    replyTo: settings.replyTo ?? "",
  }
}

export function portForSecurity(security: MailSettings.Security, port: string): string {
  const other = security === "tls" ? MailSettings.DEFAULT_PORTS.starttls : MailSettings.DEFAULT_PORTS.tls
  return port.trim() === String(other) ? String(MailSettings.DEFAULT_PORTS[security]) : port
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

function passwordField(form: EmailForm, username: string | null): string | null | undefined {
  if (username === null) return null
  return form.password === "" ? undefined : form.password
}

function candidate(form: EmailForm): Record<string, unknown> {
  const username = blankToNull(form.username)
  const password = passwordField(form, username)
  return {
    enabled: form.enabled,
    host: form.host,
    port: /^\d{1,5}$/.test(form.port.trim()) ? Number(form.port.trim()) : Number.NaN,
    security: form.security,
    username,
    ...(password === undefined ? {} : { password }),
    fromAddress: form.fromAddress.trim(),
    replyTo: form.replyTo.includes("\n") || form.replyTo.includes("\r") ? form.replyTo : blankToNull(form.replyTo),
  }
}

export function buildEmailUpdate(form: EmailForm, settings: MailSettings.Settings): EmailUpdateResult {
  const parsed = MailSettings.Update.safeParse(candidate(form))
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "")
    return { ok: false, message: FIELD_MESSAGES[field] ?? DEFAULT_MESSAGE }
  }
  const problem = MailSettings.credentialProblem(parsed.data, settings)
  if (problem) return { ok: false, message: MailSettings.PROBLEM_MESSAGES[problem] }
  return { ok: true, body: parsed.data }
}

export function needsPasswordAgain(form: EmailForm, settings: MailSettings.Settings): boolean {
  if (!settings.passwordConfigured || form.password !== "") return false
  const username = blankToNull(form.username)
  if (username === null) return false
  return (
    form.host.trim().toLowerCase() !== (settings.host ?? "") ||
    form.port.trim() !== String(settings.port) ||
    username !== settings.username
  )
}

export function emailTestResultMessage(status: number, body: unknown): EmailTestResult {
  if (status >= 200 && status < 300) return { ok: true, message: TEST_SENT }
  if (status === 401 || status === 403) return { ok: false, message: TEST_FORBIDDEN }
  return { ok: false, message: errorMessageOf(body, TEST_FAILED) }
}
