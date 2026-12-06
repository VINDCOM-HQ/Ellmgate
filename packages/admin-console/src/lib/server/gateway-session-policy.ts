import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { AgentSessionAssurance } from "#lib/server/agent-session-assurance.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import { IdentityProviderIssuer } from "#lib/server/identity-provider-issuer.ts"
import type { GatewayIdentityProvider } from "#lib/server/identity-provider-types.ts"

export interface DeploymentSessionPolicy {
  absoluteTimeoutHours: number | null
  idpSuppliesAuthTime: boolean
}

async function readDeploymentAbsoluteTimeoutHours(): Promise<number | null> {
  const [tenant] = await db()
    .select({ absoluteTimeoutHours: tenantTable.agentAbsoluteTimeoutHours })
    .from(tenantTable)
    .where(eq(tenantTable.isDeploymentTenant, true))
    .limit(1)
  return tenant ? SessionTimeoutPolicy.agentAbsoluteHours(tenant.absoluteTimeoutHours) : null
}

export async function readDeploymentSessionPolicy(
  identityProvider: GatewayIdentityProvider | null,
): Promise<DeploymentSessionPolicy> {
  const [absoluteTimeoutHours, assurance] = await Promise.all([
    readDeploymentAbsoluteTimeoutHours(),
    AgentSessionAssurance.readDeployment(IdentityProviderIssuer.of(identityProvider)),
  ])
  return { absoluteTimeoutHours, idpSuppliesAuthTime: assurance.requireAuthTime }
}
