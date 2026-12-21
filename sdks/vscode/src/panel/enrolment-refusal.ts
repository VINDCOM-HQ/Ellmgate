import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import { engineErrorOf } from "@ellmgate-ai/sdk/engine-http"

const REASONS: Readonly<Record<string, EngineProvision.BlockReason>> = {
  deployment_mismatch: "other_deployment",
  device_not_recognised: "device_not_recognised",
  enrollment_revoked: "revoked",
}

export type EnrolmentRefusal = { readonly reason: EngineProvision.BlockReason; readonly consoleHost?: string }

export function enrolmentRefusalOf(status: number, text: string): EnrolmentRefusal | null {
  const refusal = engineErrorOf(status, parseJson(text))
  const reason = refusal ? REASONS[refusal.code] : undefined
  if (!refusal || !reason) return null
  const consoleHost = EngineProvision.consoleHostOf(refusal.details)
  return consoleHost ? { reason, consoleHost } : { reason }
}

export function enrolmentRefusalText(refusal: EnrolmentRefusal): string {
  return EngineProvision.messageFor(refusal.reason, refusal.consoleHost)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
