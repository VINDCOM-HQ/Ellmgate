import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"

export type CommunityGrant = "authorization_code" | "refresh_token"

const GRANTS: readonly CommunityGrant[] = ["authorization_code", "refresh_token"]

export function isCommunityClient(clientId: string): boolean {
  return CommunityClient.isValid(clientId)
}

export function allowsCommunityGrant(clientId: string, grant: string): boolean {
  return isCommunityClient(clientId) && GRANTS.some((allowed) => allowed === grant)
}
