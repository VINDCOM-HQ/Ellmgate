import type { ConsoleChangeHistory } from "./console-change-history"

export namespace ConsoleChangeRestore {
  export type Values = ConsoleChangeHistory.Values

  export type Source = object

  export type Actor = { readonly tenantId: string }

  export type Applied = {
    readonly before: Source | null
    readonly after: Source
    readonly details?: Readonly<Record<string, unknown>>
  }

  export type Input<A extends Actor> = {
    readonly actor: A
    readonly request: Request
    readonly resourceKey: string
    readonly values: Values
    readonly current: Source | null
  }

  export type Target<A extends Actor> = {
    readonly resource: string
    readonly authorize: (request: Request, resourceKey: string) => Promise<A>
    readonly fields: readonly string[]
    readonly secretFields: readonly string[]
    readonly recreate: boolean
    readonly current: (tenantId: string, resourceKey: string) => Promise<Source | null>
    readonly apply: (input: Input<A>) => Promise<Applied>
    readonly publish: (tenantId: string) => Promise<void>
  }

  export type RecordedRestore = {
    readonly resource: string
    readonly resourceKey: string
    readonly action: "restore"
    readonly before: Source | null
    readonly after: Source
    readonly restoreOf: string
    readonly details: Record<string, unknown>
  }

  export type Host<A extends Actor> = {
    readonly history: ConsoleChangeHistory.Host
    readonly restoreTarget: (resource: string) => Target<A> | null
    readonly requireRestorePermission: (request: Request) => Promise<void>
    readonly withTenantTransaction: <T>(tenantId: string, run: () => Promise<T>) => Promise<T>
    readonly advisoryXactLock: (key: string) => Promise<void>
    readonly recordRestore: (actor: A, request: Request, change: RecordedRestore) => Promise<void>
  }

  export type RestoreRequest = {
    readonly tenantId: string
    readonly request: Request
    readonly auditId: string
    readonly expectedHeadId: string
  }

  export type Restored = {
    readonly restoredFrom: string
    readonly fields: readonly string[]
    readonly kept: readonly string[]
  }

  export type TargetShape = { readonly recreate: boolean }

  export type VersionStatus = {
    readonly restorable: boolean
    readonly restoreReason: string | null
  }

  export type Module = {
    readonly restoreVersion: <A extends Actor>(host: Host<A>, request: RestoreRequest) => Promise<Restored>
    readonly versionStatus: (version: ConsoleChangeHistory.Version, target: TargetShape | null) => VersionStatus
    readonly notRestorableResources: () => Readonly<Record<string, string>>
  }
}
