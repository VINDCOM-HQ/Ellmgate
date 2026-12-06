import { z } from "zod"
import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { mailSettingsTable } from "#schema"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { ApiError } from "#lib/server/api-utils.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof mailSettingsTable.$inferSelect

export type PasswordChange = "kept" | "replaced" | "cleared"

export type SavedMailSettings = {
  readonly before: MailSettings.Settings
  readonly after: MailSettings.Settings
  readonly password: PasswordChange
}

export type MailTransportConfig = {
  readonly host: string
  readonly port: number
  readonly security: MailSettings.Security
  readonly username: string | null
  readonly password: string | null
  readonly fromAddress: string
  readonly replyTo: string | null
}

const SealedPassword = z.strictObject({ smtpPassword: MailSettings.Password })

function parsedOrNull<T>(schema: z.ZodType<T>, value: unknown): T | null {
  if (value === null || value === undefined) return null
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function settingsFromRow(row: SettingsRow | undefined): MailSettings.Settings {
  if (!row) return MailSettings.UNCONFIGURED
  const host = parsedOrNull(MailSettings.Host, row.host)
  const fromAddress = parsedOrNull(MailSettings.Address, row.fromAddress)
  const security = MailSettings.Security.safeParse(row.security)
  const port = MailSettings.Port.safeParse(row.port)
  const enabled = row.enabled && host !== null && fromAddress !== null && security.success && port.success
  return {
    enabled,
    host,
    port: port.success ? port.data : MailSettings.DEFAULT_PORTS.starttls,
    security: security.success ? security.data : "starttls",
    username: parsedOrNull(MailSettings.Username, row.username),
    passwordConfigured: row.passwordEnc !== null,
    fromAddress,
    replyTo: parsedOrNull(MailSettings.Address, row.replyTo),
    configured: MailSettings.isConfigured({ enabled, host, fromAddress }),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function selectRow(tx: TenantExecutor, tenantId: string, lock: boolean): Promise<SettingsRow | undefined> {
  const query = tx.select().from(mailSettingsTable).where(eq(mailSettingsTable.tenantId, tenantId)).limit(1)
  const [row] = await (lock ? query.for("update") : query)
  return row
}

async function readRow(tenantId: string): Promise<SettingsRow | undefined> {
  return withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId, false))
}

export async function loadMailSettings(tenantId: string): Promise<MailSettings.Settings> {
  return settingsFromRow(await readRow(tenantId))
}

export async function mailConfigured(tenantId: string): Promise<boolean> {
  return (await loadMailSettings(tenantId)).configured
}

function passwordChange(update: MailSettings.Update): PasswordChange {
  if (update.password === undefined) return "kept"
  return update.password === null ? "cleared" : "replaced"
}

function refusal(problem: MailSettings.Problem): ApiError {
  return new ApiError(400, MailSettings.PROBLEM_MESSAGES[problem], problem)
}

export async function saveMailSettings(
  tenantId: string,
  update: MailSettings.Update,
  updatedBy: string | null,
): Promise<SavedMailSettings> {
  const change = passwordChange(update)
  const sealed =
    typeof update.password === "string"
      ? await encryptTenantField(
          SealedPassword.parse({ smtpPassword: update.password }),
          tenantId,
          "mail_settings.password",
        )
      : null
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId, true)
    const before = settingsFromRow(existing)
    const problem = MailSettings.credentialProblem(update, before)
    if (problem) throw refusal(problem)
    const values = {
      enabled: update.enabled,
      host: update.host,
      port: update.port,
      security: update.security,
      username: update.username,
      passwordEnc: change === "kept" ? (existing?.passwordEnc ?? null) : sealed,
      fromAddress: update.fromAddress,
      replyTo: update.replyTo === undefined ? (existing?.replyTo ?? null) : update.replyTo,
      updatedBy,
    }
    await tx
      .insert(mailSettingsTable)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({ target: mailSettingsTable.tenantId, set: { ...values, updatedAt: new Date() } })
    const saved = await selectRow(tx, tenantId, false)
    if (!saved) throw new Error("Mail settings were not saved")
    return { before, after: settingsFromRow(saved), password: change }
  })
}

async function openPassword(row: SettingsRow, tenantId: string): Promise<string | null | undefined> {
  if (row.passwordEnc === null) return null
  try {
    const opened = SealedPassword.safeParse(
      await readTenantField<unknown>(row.passwordEnc, tenantId, null, "mail_settings.password"),
    )
    return opened.success ? opened.data.smtpPassword : undefined
  } catch {
    return undefined
  }
}

export async function loadMailTransport(tenantId: string): Promise<MailTransportConfig | null> {
  const row = await readRow(tenantId)
  const settings = settingsFromRow(row)
  if (!row || !settings.configured || settings.host === null || settings.fromAddress === null) return null
  const password = await openPassword(row, tenantId)
  if (password === undefined) {
    logger.error("mail server password could not be opened; mail is not sent", {
      event: "mail_password_unreadable",
      tenantId,
    })
    return null
  }
  return {
    host: settings.host,
    port: settings.port,
    security: settings.security,
    username: password === null ? null : settings.username,
    password,
    fromAddress: settings.fromAddress,
    replyTo: settings.replyTo,
  }
}
