import { EngineContract } from "@vindcom/platform-core/config/engine-contract"
import { ProductVersion } from "@vindcom/platform-core/version/product-version"
import type { AgentUpdateStatus } from "#lib/agent-update-status.ts"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"

export const REQUIRED_ENGINE_CONTRACT: number = EngineContract.CURRENT
export const SUPPORTED_ENGINE_CONTRACT: number = EngineContract.CURRENT

const INTEGRATION_AGENT_TYPE = "integration"
const POLICY_ENFORCING_AGENT_TYPES: ReadonlySet<string> = new Set(["tui", "desktop", "vscode", "cli"])

export interface ConsoleBaseline {
  readonly version: string | null
  readonly requiredContract: number
  readonly supportedContract: number
}

export interface AgentConfigReport {
  readonly agentType: string
  readonly configStatus: string | null
  readonly configContract: number | null
  readonly engineVersion?: string | null
  readonly agentVersion?: string | null
  readonly consoleSignal?: boolean
}

export type GatewayUpdateStatus = Extract<
  AgentUpdateStatus,
  "console_update_required" | "update_available" | "up_to_date" | "unknown"
>

export function semverOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return ProductVersion.Version.safeParse(value).success ? value : null
}

export function consoleBaseline(rawVersion: string = resolveAdminConsoleVersion()): ConsoleBaseline {
  return {
    version: semverOrNull(rawVersion),
    requiredContract: REQUIRED_ENGINE_CONTRACT,
    supportedContract: SUPPORTED_ENGINE_CONTRACT,
  }
}

function versionOrder(version: string | null, baseline: ConsoleBaseline): number | null {
  if (version === null || baseline.version === null) return null
  return ProductVersion.compare(version, baseline.version)
}

export function reportedVersion(report: Pick<AgentConfigReport, "engineVersion" | "agentVersion">): string | null {
  return semverOrNull(report.engineVersion) ?? semverOrNull(report.agentVersion)
}

export function agentUpdateStatus(
  report: AgentConfigReport,
  baseline: ConsoleBaseline = consoleBaseline(),
): AgentUpdateStatus | null {
  if (report.agentType === INTEGRATION_AGENT_TYPE) return null
  const contract = report.configContract
  if (contract !== null && contract > baseline.supportedContract) return "console_update_required"
  if (report.configStatus !== null) return "update_required"
  if (report.consoleSignal === true) return "console_update_required"
  const version = reportedVersion(report)
  const order = versionOrder(version, baseline)
  if (order !== null && order > 0) return "console_update_required"
  if (contract !== null && contract < baseline.requiredContract) return "update_required"
  if (contract === null && order !== null && order < 0 && POLICY_ENFORCING_AGENT_TYPES.has(report.agentType)) {
    return "update_required"
  }
  if (order !== null && order < 0) return "update_available"
  if (contract === null && order === null) return "unknown"
  return "up_to_date"
}

export function gatewayUpdateStatus(
  gatewayVersion: string | null,
  baseline: ConsoleBaseline = consoleBaseline(),
): GatewayUpdateStatus {
  const order = versionOrder(semverOrNull(gatewayVersion), baseline)
  if (order === null) return "unknown"
  if (order > 0) return "console_update_required"
  if (order < 0) return "update_available"
  return "up_to_date"
}
