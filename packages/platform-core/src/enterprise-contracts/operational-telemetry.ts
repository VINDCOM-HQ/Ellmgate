import type { ObservabilityIngestBatch } from "../schemas/observability-log"

export type OtlpExportSpan = {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string | null
  readonly startTime: Date
  readonly endTime?: Date | null
  readonly durationMs?: number | null
  readonly status?: string
  readonly attributes?: Readonly<Record<string, unknown>> | null
}

export type OtlpExportHealth = {
  readonly configured: boolean
  readonly configurationFailures: number
  readonly queued?: number
  readonly inFlight?: boolean
  readonly failures?: number
  readonly dropped?: number
  readonly delivered?: number
  readonly lastSuccessAt?: string | null
}

export type OperationalLogSubjectSpace = "console" | "entra" | "idp"

export type OperationalLogCaller = {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace?: OperationalLogSubjectSpace
}

export type OperationalLogScope = {
  readonly tenantId: string | undefined
  readonly userId: string | undefined
}

export type OperationalLogCallerRecord = {
  readonly id: string
  readonly suspendedAt: Date | null
}

export type OperationalLogIngestHost = {
  readonly operationalLogExportAllowed: (tenantId: string) => Promise<boolean>
  readonly findCaller: (
    tenantId: string,
    subject: string,
    subjectSpace: OperationalLogSubjectSpace | undefined,
  ) => Promise<OperationalLogCallerRecord | undefined>
  readonly storeLogs: (batch: ObservabilityIngestBatch, scope: OperationalLogScope) => Promise<number>
}

export type OtlpExportModule = {
  readonly enqueueSpans: (spans: readonly OtlpExportSpan[]) => void
  readonly health: () => OtlpExportHealth
}

export type OperationalLogIngestModule = {
  readonly ingestAgentLogs: (
    host: OperationalLogIngestHost,
    caller: OperationalLogCaller,
    batch: ObservabilityIngestBatch,
  ) => Promise<number>
  readonly ingestGatewayLogs: (host: OperationalLogIngestHost, batch: ObservabilityIngestBatch) => Promise<number>
}

export type OperationalTelemetryConsoleModule = {
  readonly otlp: OtlpExportModule
  readonly logs: OperationalLogIngestModule
}
