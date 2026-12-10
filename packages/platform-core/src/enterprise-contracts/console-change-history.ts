import type { ConsoleLogger } from "./console-host"

export namespace ConsoleChangeHistory {
  export type Values = { readonly [key: string]: unknown }

  export type Capture = {
    readonly tenantId: string
    readonly resource: string
    readonly resourceKey: string
    readonly action: string
    readonly fields: readonly string[]
    readonly masked: readonly string[]
    readonly before: Values | null
    readonly after: Values | null
    readonly complete: boolean
    readonly restoreOf: string | null
  }

  export type Recorded = Capture & {
    readonly auditId: string
    readonly valuesDigest: string
  }

  export type AuditRowView = {
    readonly id: string
    readonly actorId: string
    readonly actorEmail: string | null
    readonly action: string
    readonly resource: string
    readonly details: { readonly [key: string]: unknown } | null
    readonly createdAt: string
    readonly authentic: boolean
  }

  export type Integrity = "verified" | "mismatch" | "unverifiable"

  export type Version = {
    readonly auditId: string
    readonly resource: string
    readonly resourceKey: string
    readonly action: string
    readonly actorEmail: string | null
    readonly createdAt: string
    readonly fields: readonly string[]
    readonly masked: readonly string[]
    readonly before: Values | null
    readonly after: Values | null
    readonly complete: boolean
    readonly restoreOf: string | null
    readonly integrity: Integrity
  }

  export type HistoryQuery = {
    readonly tenantId: string
    readonly resource: string
    readonly resourceKey: string
    readonly limit: number
  }

  export type HistoryPage = {
    readonly versions: readonly Version[]
    readonly headId: string | null
  }

  export type RestorePlanRequest = {
    readonly tenantId: string
    readonly auditId: string
    readonly expectedHeadId: string
    readonly restorableFields: readonly string[]
    readonly secretFields: readonly string[]
    readonly allowRecreate: boolean
  }

  export type RestorePlan = {
    readonly resource: string
    readonly resourceKey: string
    readonly values: Values
    readonly expected: Values | null
    readonly kept: readonly string[]
    readonly recreate: boolean
  }

  export type StoredValues = {
    readonly auditId: string
    readonly before: Values | null
    readonly after: Values | null
    readonly complete: boolean
    readonly valuesDigest: string
  }

  export type Host = {
    readonly logger: ConsoleLogger
    readonly auditRow: (tenantId: string, auditId: string) => Promise<AuditRowView | null>
  }

  export type Module = {
    readonly digest: (capture: Capture) => Promise<string>
    readonly record: (recorded: Recorded) => Promise<void>
    readonly history: (host: Host, query: HistoryQuery) => Promise<HistoryPage>
    readonly version: (host: Host, tenantId: string, auditId: string) => Promise<Version | null>
    readonly headId: (tenantId: string, resource: string, resourceKey: string) => Promise<string | null>
    readonly planRestore: (host: Host, request: RestorePlanRequest) => Promise<RestorePlan>
    readonly valuesFor: (tenantId: string, auditIds: readonly string[]) => Promise<ReadonlyMap<string, StoredValues>>
  }
}
