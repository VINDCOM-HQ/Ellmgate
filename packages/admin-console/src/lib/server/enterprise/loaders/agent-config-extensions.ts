import type { AgentConfigExtensionsModule } from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const agentConfigExtensionsLoader = createCachedEnterpriseLoader<AgentConfigExtensionsModule>(
  "agent-config-extensions",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/agent-config-extensions")
    return mod.agentConfigExtensions
  },
)

export async function loadAgentConfigExtensions(): Promise<AgentConfigExtensionsModule> {
  return agentConfigExtensionsLoader.load()
}

export async function loadOptionalAgentConfigExtensions(): Promise<AgentConfigExtensionsModule | null> {
  try {
    return await loadAgentConfigExtensions()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}
