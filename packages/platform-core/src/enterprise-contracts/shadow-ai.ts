import type { ShadowAi } from "../schemas/shadow-ai"

export type ShadowAiFleetReport = {
  readonly agents: ShadowAi.AgentFindings[]
  readonly summary: ShadowAi.FleetSummary
  readonly discoveryEnabled: boolean
}

export type ShadowAiReportInput = {
  readonly tenantId: string
  readonly userId: string
  readonly enrollmentId: string | null
  readonly report: ShadowAi.Report
}

export type ShadowAiSbom = {
  readonly filename: string
  readonly componentCount: number
  readonly document: Readonly<Record<string, unknown>>
}

export type ShadowAiConsoleModule = {
  readonly fleetReport: (tenantId: string) => Promise<ShadowAiFleetReport>
  readonly discoveryEnabled: (tenantId: string) => Promise<boolean>
  readonly recordReport: (input: ShadowAiReportInput) => Promise<void>
  readonly deviceSbom: (tenantId: string, findingId: string) => Promise<ShadowAiSbom | null>
  readonly fleetSbom: (tenantId: string) => Promise<ShadowAiSbom>
}
