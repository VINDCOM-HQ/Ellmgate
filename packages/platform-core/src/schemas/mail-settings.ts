import { z } from "zod"

export namespace MailSettings {
  export const LIMITS = {
    hostMax: 253,
    labelMax: 63,
    addressMax: 254,
    usernameMax: 256,
    passwordMax: 1024,
    subjectMax: 200,
    textMax: 20_000,
    recipientsMax: 20,
  } as const

  export const SECURITY_MODES = ["starttls", "tls"] as const
  export const Security = z.enum(SECURITY_MODES)
  export type Security = z.infer<typeof Security>

  export const DEFAULT_PORTS: Readonly<Record<Security, number>> = { starttls: 587, tls: 465 }

  const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
  const BODY_CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
  const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
  const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
  const ADDRESS_FORBIDDEN = /[\s<>"(),;:[\]\\]/

  export function hasControlCharacter(value: string): boolean {
    return CONTROL_CHARACTER.test(value)
  }

  export function isHost(value: string): boolean {
    if (value.length === 0 || value.length > LIMITS.hostMax) return false
    if (IPV4.test(value)) return true
    return value.split(".").every((label) => label.length <= LIMITS.labelMax && HOST_LABEL.test(label))
  }

  const NoControl = (max: number) =>
    z
      .string()
      .min(1)
      .max(max)
      .refine((value) => !hasControlCharacter(value), "Must not contain line breaks or control characters")

  export const Host = z
    .string()
    .refine((value) => !hasControlCharacter(value), "Must not contain line breaks or control characters")
    .transform((value) => value.trim().toLowerCase())
    .refine(isHost, "Enter a mail server host name or IPv4 address without a scheme or port")

  export const Port = z.number().int().min(1).max(65_535)

  export const Address = z
    .string()
    .max(LIMITS.addressMax)
    .refine((value) => !hasControlCharacter(value), "Must not contain line breaks or control characters")
    .refine((value) => !ADDRESS_FORBIDDEN.test(value), "Enter a bare email address without a name, list or quotes")
    .pipe(z.email())

  export const Username = NoControl(LIMITS.usernameMax)
  export const Password = NoControl(LIMITS.passwordMax)

  export const Settings = z
    .strictObject({
      enabled: z.boolean(),
      host: Host.nullable(),
      port: Port,
      security: Security,
      username: Username.nullable(),
      passwordConfigured: z.boolean(),
      fromAddress: Address.nullable(),
      replyTo: Address.nullable(),
      configured: z.boolean(),
      updatedAt: z.string().datetime().nullable(),
    })
    .meta({ ref: "MailSettings" })
  export type Settings = z.infer<typeof Settings>

  export const UNCONFIGURED: Settings = {
    enabled: false,
    host: null,
    port: DEFAULT_PORTS.starttls,
    security: "starttls",
    username: null,
    passwordConfigured: false,
    fromAddress: null,
    replyTo: null,
    configured: false,
    updatedAt: null,
  }

  export const Update = z
    .strictObject({
      enabled: z.boolean(),
      host: Host,
      port: Port,
      security: Security,
      username: Username.nullable(),
      password: Password.nullable().optional(),
      fromAddress: Address,
      replyTo: Address.nullable().optional(),
    })
    .meta({ ref: "MailSettingsUpdate" })
  export type Update = z.infer<typeof Update>

  export type StoredCredentials = {
    readonly host: string | null
    readonly port: number
    readonly username: string | null
    readonly passwordConfigured: boolean
  }

  export type Problem = "mail_password_required" | "mail_username_required" | "mail_password_reenter"

  export const PROBLEM_MESSAGES: Readonly<Record<Problem, string>> = {
    mail_password_required: "Enter the password for this user name, or clear the user name.",
    mail_username_required: "Enter the user name that goes with this password.",
    mail_password_reenter: "Enter the password again when you change the mail server, port or user name.",
  }

  export function credentialProblem(update: Update, stored: StoredCredentials): Problem | null {
    const keepsPassword = update.password === undefined && stored.passwordConfigured
    const moved = stored.host !== update.host || stored.port !== update.port || stored.username !== update.username
    if (keepsPassword && moved) return "mail_password_reenter"
    const hasPassword = typeof update.password === "string" || keepsPassword
    if (update.username === null && typeof update.password === "string") return "mail_username_required"
    if (update.username !== null && !hasPassword) return "mail_password_required"
    return null
  }

  export function isConfigured(settings: Pick<Settings, "enabled" | "host" | "fromAddress">): boolean {
    return settings.enabled && settings.host !== null && settings.fromAddress !== null
  }

  export const Message = z.strictObject({
    to: z.array(Address).min(1).max(LIMITS.recipientsMax),
    subject: NoControl(LIMITS.subjectMax),
    text: z
      .string()
      .min(1)
      .max(LIMITS.textMax)
      .refine((value) => !BODY_CONTROL_CHARACTER.test(value), "Must not contain control characters"),
  })
  export type Message = z.infer<typeof Message>

  export const FAILURE_KINDS = [
    "connection_failed",
    "tls_failed",
    "auth_failed",
    "rejected",
    "deferred",
    "timeout",
    "protocol_error",
  ] as const
  export const FailureKind = z.enum(FAILURE_KINDS)
  export type FailureKind = z.infer<typeof FailureKind>

  export const FAILURE_MESSAGES: Readonly<Record<FailureKind, string>> = {
    connection_failed: "The console could not connect to the mail server. Check the host and port.",
    tls_failed:
      "The mail server did not offer a trusted TLS 1.2 or later connection. Check the security mode and the server certificate.",
    auth_failed: "The mail server refused the user name or password.",
    rejected: "The mail server refused the message. Check the from address and the relay permissions.",
    deferred: "The mail server asked the console to try again later.",
    timeout: "The mail server did not answer in time.",
    protocol_error: "The mail server answered in a way the console does not accept.",
  }

  export const TRANSIENT_FAILURES: ReadonlySet<FailureKind> = new Set(["connection_failed", "deferred", "timeout"])

  export type SendOutcome =
    | { readonly status: "sent"; readonly recipients: number }
    | { readonly status: "not_configured" }
    | { readonly status: "rate_limited"; readonly retryAfterSeconds: number }
    | { readonly status: "invalid" }
    | { readonly status: "failed"; readonly failure: FailureKind; readonly transient: boolean }

  export const TestResult = z.strictObject({ outcome: z.literal("sent"), recipients: z.literal(1) })
  export type TestResult = z.infer<typeof TestResult>
}
