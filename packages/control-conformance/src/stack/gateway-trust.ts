import { z } from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"

export const TRUST_ANCHOR_ENV = "GATEWAY_CONFIG_TRUST_ANCHOR"
export const UNSIGNED_TRUST_ENV = "GATEWAY_ALLOW_UNSIGNED_TRUST"
export const DEPLOYMENT_IDENTITY_PATH = "/api/v1/enrollment-deployment"

export const PinnedKey = EnrollmentToken.DeploymentIdentity.shape.pinnedKey

export const DeploymentIdentity = z.object({ data: EnrollmentToken.DeploymentIdentity })
export type DeploymentIdentity = z.infer<typeof DeploymentIdentity>["data"]

export type IdentityReader = {
  readonly call: (method: "GET", path: string) => Promise<{ readonly status: number; readonly body: unknown }>
}

export async function readDeploymentIdentity(client: IdentityReader): Promise<DeploymentIdentity> {
  const read = await client.call("GET", DEPLOYMENT_IDENTITY_PATH)
  const parsed = DeploymentIdentity.safeParse(read.body)
  if (read.status !== 200 || !parsed.success)
    throw new Error(`reading the console deployment identity answered ${read.status}`)
  return parsed.data.data
}

export function wantsUnsignedTrust(caseEnv: Readonly<Record<string, string>>): boolean {
  return caseEnv[UNSIGNED_TRUST_ENV] === "true"
}

export function gatewayTrustEnv(
  anchor: string | null,
  caseEnv: Readonly<Record<string, string>>,
): Record<string, string> {
  if (wantsUnsignedTrust(caseEnv)) return { [UNSIGNED_TRUST_ENV]: "true" }
  if (anchor === null)
    throw new Error(
      "the gateway is pinned to the conformance console's config signing key, but the stack has not read it yet",
    )
  return { [TRUST_ANCHOR_ENV]: PinnedKey.parse(anchor) }
}
