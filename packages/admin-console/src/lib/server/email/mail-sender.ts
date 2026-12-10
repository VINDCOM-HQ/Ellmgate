import { randomUUID } from "node:crypto"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { now } from "@vindcom/admin-console-core/clock"
import { logger } from "#lib/server/server-logger.ts"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { mailLimits, type MailLimits } from "./mail-limits"
import { loadMailTransport, type MailTransportConfig } from "./mail-settings-store"
import { MailHeaderRefused, buildMessage } from "./smtp-message"
import { SmtpFailure, sendSmtp, type SmtpDelivery, type SmtpEnvelope, type SmtpTarget } from "./smtp-client"

export type MailPurpose = "test" | "canary" | "shadow_ai"

export type MailLog = {
  readonly info: (message: string, fields: Record<string, unknown>) => void
  readonly warn: (message: string, fields: Record<string, unknown>) => void
}

export type MailSenderDeps = {
  readonly transport: (tenantId: string) => Promise<MailTransportConfig | null>
  readonly limits: () => Promise<MailLimits>
  readonly deliver: (target: SmtpTarget, envelope: SmtpEnvelope) => Promise<SmtpDelivery>
  readonly clientName: () => string
  readonly now: () => Date
  readonly messageId: () => string
  readonly log: MailLog
}

const FALLBACK_CLIENT_NAME = "localhost"

function consoleHostName(): string {
  const url = canonicalConsoleUrl()
  if (url === null) return FALLBACK_CLIENT_NAME
  const hostname = new URL(url).hostname
  return MailSettings.isHost(hostname) ? hostname : FALLBACK_CLIENT_NAME
}

export const DEFAULT_MAIL_SENDER_DEPS: MailSenderDeps = {
  transport: loadMailTransport,
  limits: mailLimits,
  deliver: sendSmtp,
  clientName: consoleHostName,
  now,
  messageId: () => randomUUID(),
  log: {
    info: (message, fields) => logger.info(message, fields),
    warn: (message, fields) => logger.warn(message, fields),
  },
}

function outcomeName(outcome: MailSettings.SendOutcome): string {
  return outcome.status === "failed" ? outcome.failure : outcome.status
}

function report(
  deps: MailSenderDeps,
  purpose: MailPurpose,
  recipients: number,
  outcome: MailSettings.SendOutcome,
): MailSettings.SendOutcome {
  if (outcome.status === "sent") deps.log.info("outbound mail sent", { purpose, recipients })
  else deps.log.warn("outbound mail not sent", { purpose, recipients, outcome: outcomeName(outcome) })
  return outcome
}

function failureOf(error: unknown): MailSettings.SendOutcome {
  if (error instanceof SmtpFailure) return { status: "failed", failure: error.kind, transient: error.transient }
  if (error instanceof MailHeaderRefused) return { status: "invalid" }
  return { status: "failed", failure: "protocol_error", transient: false }
}

function recipientCount(message: unknown): number {
  const to = typeof message === "object" && message !== null ? (message as { to?: unknown }).to : undefined
  return Array.isArray(to) ? to.length : 0
}

async function attempt(
  tenantId: string,
  purpose: MailPurpose,
  message: MailSettings.Message,
  deps: MailSenderDeps,
): Promise<MailSettings.SendOutcome> {
  const transport = await deps.transport(tenantId)
  if (!transport) return { status: "not_configured" }
  const limit = await (await deps.limits()).consumeSend(tenantId, purpose === "shadow_ai" ? "shadow_ai" : "shared")
  if (!limit.allowed) return { status: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds }
  try {
    const data = buildMessage(
      { from: transport.fromAddress, replyTo: transport.replyTo, ...message },
      { now: deps.now(), messageId: deps.messageId() },
    )
    const delivery = await deps.deliver(
      {
        host: transport.host,
        port: transport.port,
        security: transport.security,
        username: transport.username,
        password: transport.password,
        clientName: deps.clientName(),
      },
      { from: transport.fromAddress, recipients: message.to, data },
    )
    return { status: "sent", recipients: delivery.accepted }
  } catch (error) {
    return failureOf(error)
  }
}

export async function sendMail(
  tenantId: string,
  purpose: MailPurpose,
  message: unknown,
  deps: MailSenderDeps = DEFAULT_MAIL_SENDER_DEPS,
): Promise<MailSettings.SendOutcome> {
  const parsed = MailSettings.Message.safeParse(message)
  if (!parsed.success) return report(deps, purpose, recipientCount(message), { status: "invalid" })
  return report(deps, purpose, parsed.data.to.length, await attempt(tenantId, purpose, parsed.data, deps))
}
