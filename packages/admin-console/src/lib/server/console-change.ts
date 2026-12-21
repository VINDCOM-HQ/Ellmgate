import { randomUUID } from "node:crypto"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import { runWithRlsScope } from "@vindcom/admin-console-core/rls-scope-storage"
import { auditLog } from "./audit"
import { deriveAuditTarget } from "./audit-target"
import type { AuthContext } from "./auth"
import { ConsoleChangeFields } from "./console-change-fields"
import { auditPathname } from "./request-path"
import { logger } from "./server-logger"

export type ConsoleChange = {
  readonly resource?: string
  readonly resourceId?: string | null
  readonly resourceKey?: string
  readonly action?: string
  readonly before?: ConsoleChangeFields.Source | null
  readonly after?: ConsoleChangeFields.Source | null
  readonly keys?: readonly string[]
  readonly fields?: readonly string[]
  readonly details?: Record<string, unknown>
  readonly route?: string | null
  readonly restoreOf?: string
}

export type ConsoleAuditEntry = {
  readonly details?: Record<string, unknown>
  readonly resource?: string
  readonly resourceId?: string
  readonly action?: string
  readonly route?: string | null
  readonly forceLog?: boolean
}

type ConsoleChangeDetail = ConsoleChangeFields.Detail

const RESOURCE_KEY_MAX = 256
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const LEGACY_VALUE_KEYS = new Set(["before", "after", "changed"])
const METHOD_ACTIONS: ReadonlyMap<string, string> = new Map([
  ["POST", "create"],
  ["PUT", "update"],
  ["PATCH", "update"],
  ["DELETE", "delete"],
])

type Target = {
  readonly resource: string
  readonly resourceId: string | undefined
  readonly resourceKey: string
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function changeTarget(request: Request, change: ConsoleChange): Target {
  const derived = deriveAuditTarget(auditPathname(new URL(request.url).pathname), change.route)
  const resource = (change.resource ?? derived.resource).slice(0, 128)
  const resourceId = change.resourceId ?? derived.resourceId ?? undefined
  const resourceKey = (change.resourceKey ?? resourceId ?? "").slice(0, RESOURCE_KEY_MAX)
  return { resource, resourceId, resourceKey }
}

function changeAction(request: Request, change: ConsoleChange): string {
  return change.action ?? METHOD_ACTIONS.get(request.method) ?? request.method.toLowerCase()
}

function withoutLegacyValues(details: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details ?? {}).filter(([key]) => !LEGACY_VALUE_KEYS.has(key) && key !== "change"),
  )
}

async function valueRecorder(tenantId: string): Promise<ConsoleChangeHistory.Module | null> {
  try {
    const licence = await import("#lib/server/license-features.ts")
    if (!licence.hasLicenseFeature(await licence.getEffectiveLicenseContext(tenantId), "auditTrail")) return null
    const loader = await import("#lib/server/enterprise/loaders/console-change-history.ts")
    return await loader.loadOptionalConsoleChangeHistory()
  } catch (error) {
    logger.warn("console change values unavailable", {
      security: true,
      event: "console_change_values_unavailable",
      tenantId,
      errorName: errorNameOf(error),
    })
    return null
  }
}

function captureOf(
  tenantId: string,
  target: Target,
  action: string,
  detail: ConsoleChangeDetail,
  change: ConsoleChange,
): ConsoleChangeHistory.Capture {
  const before = ConsoleChangeFields.snapshot(target.resource, change.before, change.keys)
  const after = ConsoleChangeFields.snapshot(target.resource, change.after, change.keys)
  return {
    tenantId,
    resource: target.resource,
    resourceKey: target.resourceKey,
    action,
    fields: detail.fields,
    masked: detail.masked,
    before: before.values,
    after: after.values,
    complete: before.complete && after.complete,
    restoreOf: change.restoreOf ?? null,
  }
}

async function storeValues(
  history: ConsoleChangeHistory.Module,
  recorded: ConsoleChangeHistory.Recorded,
): Promise<void> {
  try {
    await history.record(recorded)
  } catch (error) {
    logger.error("console change values could not be stored", {
      security: true,
      event: "console_change_values_unrecorded",
      tenantId: recorded.tenantId,
      resource: recorded.resource,
      auditId: recorded.auditId,
      errorName: errorNameOf(error),
    })
  }
}

async function withoutResealing(tenantId: string, resource: string, change: ConsoleChange): Promise<ConsoleChange> {
  if (!change.before || !change.after) return change
  try {
    const secrets = await import("./console-change-secrets")
    return { ...change, after: await secrets.withoutResealedSecrets(resource, tenantId, change.before, change.after) }
  } catch (error) {
    logger.warn("console change reseal check unavailable", {
      event: "console_change_reseal_check_unavailable",
      tenantId,
      resource,
      errorName: errorNameOf(error),
    })
    return change
  }
}

type ValueStorage = "best_effort" | "required" | "omit"

async function storeRequiredValues(
  history: ConsoleChangeHistory.Module,
  recorded: ConsoleChangeHistory.Recorded,
): Promise<void> {
  try {
    await history.record(recorded)
  } catch (error) {
    logger.error("console change values could not be stored; the change is rolled back", {
      security: true,
      event: "console_change_values_unrecorded",
      tenantId: recorded.tenantId,
      resource: recorded.resource,
      auditId: recorded.auditId,
      errorName: errorNameOf(error),
    })
    throw error
  }
}

export async function recordConsoleChange(
  auth: AuthContext,
  request: Request,
  status: number,
  recorded: ConsoleChange,
): Promise<void> {
  await writeConsoleChange(auth, request, status, recorded, "best_effort")
}

export async function recordConsoleChangeAtomically(
  auth: AuthContext,
  request: Request,
  status: number,
  recorded: ConsoleChange,
): Promise<void> {
  const { withTenantDbTransaction } = await import("#db")
  await withTenantDbTransaction(auth.tenantId, () => writeConsoleChange(auth, request, status, recorded, "required"))
}

export async function recordCredentialChange(
  auth: AuthContext,
  request: Request,
  status: number,
  recorded: ConsoleChange,
): Promise<void> {
  const { withTenantDbTransaction } = await import("#db")
  await withTenantDbTransaction(auth.tenantId, async (tx) => {
    try {
      await tx.transaction((savepoint) =>
        runWithRlsScope({ tx: savepoint, mode: "tenant", tenantId: auth.tenantId }, () =>
          writeConsoleChange(auth, request, status, recorded, "required"),
        ),
      )
    } catch (error) {
      logger.warn("credential change audit retried without history values", {
        security: true,
        event: "credential_change_history_unavailable",
        tenantId: auth.tenantId,
        errorName: errorNameOf(error),
      })
      await writeConsoleChange(auth, request, status, recorded, "omit")
    }
  })
}

async function writeConsoleChange(
  auth: AuthContext,
  request: Request,
  status: number,
  recorded: ConsoleChange,
  storage: ValueStorage,
): Promise<void> {
  const target = changeTarget(request, recorded)
  const change = await withoutResealing(auth.tenantId, target.resource, recorded)
  const action = changeAction(request, change)
  const detail = ConsoleChangeFields.changeDetail(target.resource, change)
  const base = {
    resource: target.resource,
    resourceId: target.resourceId,
    action,
    route: change.route,
    forceLog: true,
  }
  const details = withoutLegacyValues(change.details)
  const history = storage === "omit" ? null : await valueRecorder(auth.tenantId)
  if (!history) {
    await auditLog(auth, request, status, { ...base, details: { ...details, change: detail } })
    return
  }
  const capture = captureOf(auth.tenantId, target, action, detail, change)
  const valuesDigest = await history.digest(capture)
  const auditId = randomUUID()
  await auditLog(auth, request, status, {
    ...base,
    id: auditId,
    details: { ...details, change: { ...detail, valuesDigest } },
  })
  const values = { ...capture, auditId, valuesDigest }
  if (storage === "required") await storeRequiredValues(history, values)
  else await storeValues(history, values)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string")
}

export async function recordAuditEntryChange(
  auth: AuthContext,
  request: Request,
  status: number,
  entry?: ConsoleAuditEntry,
): Promise<void> {
  if (READ_METHODS.has(request.method)) {
    await auditLog(
      auth,
      request,
      status,
      entry?.details ? { ...entry, details: withoutLegacyValues(entry.details) } : entry,
    )
    return
  }
  const details = entry?.details
  const before = isRecord(details?.before) ? details.before : null
  const after = isRecord(details?.after) ? details.after : null
  const listed = stringList(details?.changed) ?? stringList(details?.fields)
  await recordConsoleChange(auth, request, status, {
    resource: entry?.resource,
    resourceId: entry?.resourceId,
    action: entry?.action,
    route: entry?.route,
    before,
    after,
    fields: listed,
    details: withoutLegacyValues(details),
  })
}

export function consoleChangeSink(
  auth: AuthContext,
  request: Request,
): (status: number, entry?: ConsoleAuditEntry) => Promise<void> {
  return (status, entry) => recordAuditEntryChange(auth, request, status, entry)
}
