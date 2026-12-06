import { CommunitySignIn } from "./community-sign-in"

export const AUTH_PROVIDER_ID = "ellmgate-enterprise"
export const AUTH_PROVIDER_MANIFEST_LABEL = "Ellmgate"

export function authProviderLabel(idpType: string | undefined): string {
  return CommunitySignIn.isCommunity(idpType) ? "Ellmgate Community" : "Ellmgate Enterprise"
}
