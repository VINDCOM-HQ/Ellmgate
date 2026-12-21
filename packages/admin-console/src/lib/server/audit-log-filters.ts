import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { and, eq, gte, ilike, inArray, like, lte, not, sql, type SQL } from "drizzle-orm"
import { auditTrailTable } from "#schema"
import {
  AUDIT_SOURCES,
  DEVICE_AUDIT_RESOURCE,
  GATEWAY_AUDIT_ACTION_PREFIX,
  GATEWAY_AUDIT_RESOURCE_PREFIX,
  type AuditSource,
} from "#lib/audit-source.ts"
import { HARNESS_AUDIT_ACTIVITIES, harnessAuditActions, type HarnessAuditActivity } from "#lib/harness-audit-actions.ts"

const ACTION_PREFIX = /^[A-Za-z0-9_.:-]{1,128}$/
const MAX_ACTOR_LENGTH = 320

export namespace AuditLogFilters {
  export const shape = {
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    actor: z.string().trim().min(1).max(MAX_ACTOR_LENGTH).optional(),
    action: z.string().regex(ACTION_PREFIX).optional(),
    source: z.enum(AUDIT_SOURCES).optional(),
    activity: z.enum(HARNESS_AUDIT_ACTIVITIES).optional(),
    fingerprint: AuditFingerprint.Value.optional(),
  }

  export type Filters = {
    readonly from?: string
    readonly to?: string
    readonly actor?: string
    readonly action?: string
    readonly source?: AuditSource
    readonly activity?: HarnessAuditActivity
    readonly fingerprint?: string
  }

  function windowOrdered(filters: Filters): boolean {
    if (filters.from === undefined || filters.to === undefined) return true
    return Date.parse(filters.from) <= Date.parse(filters.to)
  }

  const WINDOW_ORDER = { message: "The end of the time window is before its start", path: ["to"] }

  export const Query = z.strictObject(shape).refine(windowOrdered, WINDOW_ORDER)

  export const ListQuery = z
    .strictObject({ ...Page.queryShape({ defaultLimit: 200, maxLimit: 1000 }), ...shape })
    .refine(windowOrdered, WINDOW_ORDER)
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

const isUuid = (value: string): boolean => z.uuid().safeParse(value).success

function either(left: SQL, right: SQL): SQL {
  return sql`(${left} or ${right})`
}

function gatewayEvent(): SQL {
  return either(
    like(auditTrailTable.action, `${escapeLike(GATEWAY_AUDIT_ACTION_PREFIX)}%`),
    like(auditTrailTable.resource, `${escapeLike(GATEWAY_AUDIT_RESOURCE_PREFIX)}%`),
  )
}

function deviceEvent(): SQL {
  return eq(auditTrailTable.resource, DEVICE_AUDIT_RESOURCE)
}

function sourceCondition(source: AuditSource): SQL {
  if (source === "device") return deviceEvent()
  if (source === "gateway") return gatewayEvent()
  return not(either(deviceEvent(), gatewayEvent()))
}

function activityCondition(activity: HarnessAuditActivity): SQL {
  return and(inArray(auditTrailTable.action, [...harnessAuditActions(activity)]), deviceEvent()) ?? deviceEvent()
}

function actorCondition(actor: string): SQL {
  if (isUuid(actor)) return eq(auditTrailTable.actorId, actor)
  return ilike(auditTrailTable.actorEmail, `%${escapeLike(actor)}%`)
}

function fingerprintCondition(fingerprint: string): SQL {
  return either(
    sql`${auditTrailTable.details} -> 'eventDetails' ->> 'pattern' = ${fingerprint}`,
    sql`${auditTrailTable.details} ->> 'usernameHash' = ${fingerprint}`,
  )
}

export function auditLogConditions(filters: AuditLogFilters.Filters): SQL[] {
  return [
    filters.from === undefined ? undefined : gte(auditTrailTable.createdAt, new Date(filters.from)),
    filters.to === undefined ? undefined : lte(auditTrailTable.createdAt, new Date(filters.to)),
    filters.actor === undefined ? undefined : actorCondition(filters.actor),
    filters.action === undefined ? undefined : like(auditTrailTable.action, `${escapeLike(filters.action)}%`),
    filters.source === undefined ? undefined : sourceCondition(filters.source),
    filters.activity === undefined ? undefined : activityCondition(filters.activity),
    filters.fingerprint === undefined ? undefined : fingerprintCondition(filters.fingerprint),
  ].filter((condition): condition is SQL => condition !== undefined)
}

export type AuditLogFilterSummary = {
  readonly filters: readonly string[]
  readonly source?: AuditSource
  readonly action?: string
  readonly activity?: HarnessAuditActivity
}

export function auditLogFilterSummary(filters: AuditLogFilters.Filters): AuditLogFilterSummary {
  const used = (["from", "to", "actor", "action", "source", "activity", "fingerprint"] as const).filter((key) => filters[key] !== undefined)
  return {
    filters: [...used].sort(),
    ...(filters.source === undefined ? {} : { source: filters.source }),
    ...(filters.action === undefined ? {} : { action: filters.action }),
    ...(filters.activity === undefined ? {} : { activity: filters.activity }),
  }
}
