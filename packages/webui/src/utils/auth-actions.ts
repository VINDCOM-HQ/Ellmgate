import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import { clearPkceParams } from "@/utils/oidc"
import { clearTokens, loadTokens } from "@/utils/enterprise-tokens"
import { resolveLoginPlan } from "@/config/enterprise-auth-config"
import { COMMUNITY_CLIENT_ID, communityEndpoints } from "@/utils/community-auth"

export const LOGOUT_REVOKE_BUDGET_MS = 3_000
const SIGNED_OUT_URL = "/login?reason=logout"

export type LogoutDeps = {
  readonly refreshToken: () => string | null
  readonly revoke: (refreshToken: string) => Promise<unknown>
  readonly clear: () => void
  readonly navigate: (url: string) => void
  readonly budgetMs: number
}

function settledWithin(work: () => Promise<unknown>, budgetMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, budgetMs)
    const finish = () => {
      clearTimeout(timer)
      resolve()
    }
    Promise.resolve()
      .then(work)
      .then(finish, finish)
  })
}

export async function logoutWith(deps: LogoutDeps): Promise<void> {
  const refreshToken = deps.refreshToken()
  try {
    if (refreshToken) await settledWithin(() => deps.revoke(refreshToken), deps.budgetMs)
  } finally {
    deps.clear()
    deps.navigate(SIGNED_OUT_URL)
  }
}

async function revokeAtConsole(refreshToken: string): Promise<boolean> {
  const plan = await resolveLoginPlan()
  if (plan.mode !== "community") return false
  const endpoints = await communityEndpoints(plan.signal)
  return CommunityToken.revokeRefreshToken({
    endpoint: endpoints.revocationEndpoint,
    clientId: COMMUNITY_CLIENT_ID,
    refreshToken,
  })
}

export function logout(): Promise<void> {
  return logoutWith({
    refreshToken: () => loadTokens()?.refreshToken || null,
    revoke: revokeAtConsole,
    clear: () => {
      clearTokens()
      clearPkceParams()
    },
    navigate: (url) => window.location.replace(url),
    budgetMs: LOGOUT_REVOKE_BUDGET_MS,
  })
}
