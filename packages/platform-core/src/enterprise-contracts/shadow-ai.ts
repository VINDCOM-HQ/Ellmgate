import type { ShadowAi } from "../schemas/shadow-ai"
import type { ShadowAiAssessment } from "../schemas/shadow-ai-assessment"
import type { ShadowAiAlerts } from "../schemas/shadow-ai-alerts"
import type { ShadowAiTrends } from "../schemas/shadow-ai-trends"
import type { ShadowAiAgent } from "../schemas/shadow-ai-agent"
import type { MailSettings } from "../schemas/mail-settings"
import type { ShadowAiCatalogue } from "../schemas/shadow-ai-catalogue"
import type { AgentConfigSectionProvider } from "./agent-config-sections"

export type ShadowAiFleetReport = {
  readonly agents: ShadowAiAssessment.AssessedAgent[]
  readonly summary: ShadowAiAssessment.AssessedSummary
  readonly discoveryEnabled: boolean
}

export type ShadowAiReportInput = {
  readonly tenantId: string
  readonly userId: string
  readonly enrollmentId: string | null
  readonly report: ShadowAi.Report
  readonly origin?: "engine" | "device_agent"
}

export type ShadowAiSbom = {
  readonly filename: string
  readonly componentCount: number
  readonly document: Readonly<Record<string, unknown>>
}

export type ShadowAiCatalogueEntryRecord = {
  readonly id: string
  readonly entry: ShadowAiCatalogue.Entry
  readonly createdAt: string
  readonly updatedAt: string
}

export type ShadowAiCatalogueEntryWrite = {
  readonly tenantId: string
  readonly userId: string | null
  readonly entry: ShadowAiCatalogue.Entry
}

export type ShadowAiCatalogueEntryUpdate = ShadowAiCatalogueEntryWrite & { readonly id: string }

export type ShadowAiVerdictWrite = {
  readonly tenantId: string
  readonly userId: string | null
  readonly catalogueId: string
  readonly decision: ShadowAiAssessment.Decision
  readonly reason?: string
}

export type ShadowAiFindingStateWrite = {
  readonly tenantId: string
  readonly userId: string | null
  readonly findingId: string
  readonly componentId: string
  readonly status: ShadowAiAssessment.SettableStatus
  readonly reason?: string
  readonly expiresAt?: string
}

export type ShadowAiExportScope = "all" | "needs_action"

export type ShadowAiFindingRow = {
  readonly hostname: string
  readonly platform: string
  readonly userEmail: string
  readonly userName: string
  readonly componentId: string
  readonly catalogueId: string
  readonly name: string
  readonly vendor: string
  readonly source: string
  readonly version: string
  readonly verdict: ShadowAiAssessment.Verdict
  readonly enforcement: ShadowAiAssessment.Enforcement
  readonly gaps: readonly ShadowAiAssessment.Gap[]
  readonly routes: readonly ShadowAiAssessment.Route[]
  readonly status: ShadowAiAssessment.Status
  readonly statusReason: string
  readonly statusExpiresAt: string
  readonly needsAction: boolean
  readonly firstSeenAt: string
  readonly lastSeenAt: string
  readonly lastScannedAt: string
}

export type ShadowAiAlertFinding = {
  readonly componentId: string
  readonly catalogueId: string
  readonly name: string
  readonly source: ShadowAi.Source
  readonly verdict: ShadowAiAssessment.Verdict
}

export type ShadowAiAlertNotice = {
  readonly tenantId: string
  readonly deviceId: string
  readonly userId: string
  readonly hostname: string
  readonly userEmail: string
  readonly findings: readonly ShadowAiAlertFinding[]
}

export type ShadowAiMailMessage = {
  readonly to: readonly string[]
  readonly subject: string
  readonly text: string
}

export type ShadowAiMailHost = {
  readonly recipients: (tenantId: string, userIds: readonly string[]) => Promise<readonly string[]>
  readonly send: (tenantId: string, message: ShadowAiMailMessage) => Promise<MailSettings.SendOutcome>
  readonly claim: (key: string, ttlMs: number) => Promise<boolean>
  readonly release: (key: string) => Promise<void>
  readonly pageUrl: () => string | null
}

export type ShadowAiNotifyHost = {
  readonly mail: ShadowAiMailHost
  readonly reportFailure: (message: string, error: unknown) => void
}

export type ShadowAiAlertSettingsChange = {
  readonly before: ShadowAiAlerts.Settings
  readonly after: ShadowAiAlerts.Settings
}

export type ShadowAiAgentHeartbeatInput = {
  readonly tenantId: string
  readonly deviceId: string
  readonly heartbeat: ShadowAiAgent.Heartbeat
  readonly receivedAt: Date
}

export type ShadowAiMachineInventoryInput = {
  readonly tenantId: string
  readonly deviceId: string
  readonly inventory: ShadowAiAgent.Inventory
  readonly receivedAt: Date
}

export type ShadowAiMachineInventoryOutcome = {
  readonly notices: readonly ShadowAiAlertNotice[]
  readonly failedPeople: number
  readonly linkedAccounts: number
  readonly unlinkedAccounts: number
  readonly complete: boolean
}

export type ShadowAiAgentPolicy = {
  readonly rawBody: string
  readonly version: string
}

export type ShadowAiAgentPolicyContext = {
  readonly gatewayUrl: string | null
}

export type ShadowAiConsoleModule = {
  readonly fleetReport: (tenantId: string) => Promise<ShadowAiFleetReport>
  readonly discoveryEnabled: (tenantId: string) => Promise<boolean>
  readonly recordReport: (input: ShadowAiReportInput) => Promise<ShadowAiAlertNotice | null>
  readonly deviceSbom: (tenantId: string, findingId: string) => Promise<ShadowAiSbom | null>
  readonly fleetSbom: (tenantId: string) => Promise<ShadowAiSbom>
  readonly agentConfig: AgentConfigSectionProvider
  readonly listCatalogueEntries: (tenantId: string) => Promise<readonly ShadowAiCatalogueEntryRecord[]>
  readonly createCatalogueEntry: (input: ShadowAiCatalogueEntryWrite) => Promise<ShadowAiCatalogueEntryRecord>
  readonly updateCatalogueEntry: (input: ShadowAiCatalogueEntryUpdate) => Promise<ShadowAiCatalogueEntryRecord | null>
  readonly deleteCatalogueEntry: (tenantId: string, id: string) => Promise<boolean>
  readonly listVerdicts: (tenantId: string) => Promise<readonly ShadowAiAssessment.VerdictRecord[]>
  readonly setVerdict: (input: ShadowAiVerdictWrite) => Promise<ShadowAiAssessment.VerdictRecord>
  readonly clearVerdict: (tenantId: string, catalogueId: string) => Promise<boolean>
  readonly setFindingState: (input: ShadowAiFindingStateWrite) => Promise<ShadowAiAssessment.Lifecycle>
  readonly findingRows: (tenantId: string, scope: ShadowAiExportScope) => Promise<readonly ShadowAiFindingRow[]>
  readonly alertSettings: (tenantId: string) => Promise<ShadowAiAlerts.Settings>
  readonly updateAlertSettings: (
    tenantId: string,
    update: ShadowAiAlerts.Update,
    actorUserId: string | null,
  ) => Promise<ShadowAiAlertSettingsChange>
  readonly notifyNewFindings: (notice: ShadowAiAlertNotice, host: ShadowAiNotifyHost) => Promise<void>
  readonly trends: (tenantId: string) => Promise<ShadowAiTrends.Trends>
  readonly recordAgentHeartbeat: (
    input: ShadowAiAgentHeartbeatInput,
    context: ShadowAiAgentPolicyContext,
  ) => Promise<{ readonly policyVersion: string | null }>
  readonly deviceAgents: (
    tenantId: string,
    context: ShadowAiAgentPolicyContext,
  ) => Promise<readonly ShadowAiAgent.Status[]>
  readonly agentPolicy: (tenantId: string, context: ShadowAiAgentPolicyContext) => Promise<ShadowAiAgentPolicy | null>
  readonly recordMachineInventory: (input: ShadowAiMachineInventoryInput) => Promise<ShadowAiMachineInventoryOutcome>
}
