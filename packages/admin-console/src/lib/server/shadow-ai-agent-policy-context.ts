import type { ShadowAiAgentPolicyContext } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"
import { env } from "#runtime-env"

export function shadowAiAgentPolicyContext(): ShadowAiAgentPolicyContext {
  return { gatewayUrl: env().GATEWAY_URL }
}
