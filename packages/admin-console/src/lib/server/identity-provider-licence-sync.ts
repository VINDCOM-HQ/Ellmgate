import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { logger } from "#lib/server/server-logger.ts"

export const IDENTITY_PROVIDER_LICENCE_REFRESH_MS = 30_000

type RefreshState = { intervalId: ReturnType<typeof setInterval> | null }

const REFRESH_STATE_SLOT = Symbol.for("ellmgate.identityProviderLicenceRefresh")

function processRefreshState(): RefreshState {
  const slots = globalThis as typeof globalThis & { [REFRESH_STATE_SLOT]?: RefreshState }
  const existing = slots[REFRESH_STATE_SLOT]
  if (existing) return existing
  const created: RefreshState = { intervalId: null }
  slots[REFRESH_STATE_SLOT] = created
  return created
}

const refreshState = processRefreshState()

export async function syncIdentityProviderWithLicence(): Promise<void> {
  try {
    await IdentityProviderStore.refresh()
  } catch (error) {
    logger.error("identity provider refresh after licence change failed", { error })
  }
  await ConfigPublisher.publishIdentityProviderChanged()
}

export async function loadIdentityProviderAtStartup(): Promise<void> {
  await IdentityProviderStore.refresh()
  if (IdentityProviderStore.isSavedActive() && !IdentityProviderStore.isLicensed()) {
    logger.warn(
      "an enabled identity provider is saved but the licence does not include single sign-on; the console is using local sign-in",
    )
  }
}

function refreshQuietly(): void {
  IdentityProviderStore.refresh().catch((error) => logger.error("identity provider periodic refresh failed", { error }))
}

let startedHere = false

export function startIdentityProviderLicenceRefresh(intervalMs: number = IDENTITY_PROVIDER_LICENCE_REFRESH_MS): void {
  if (startedHere && refreshState.intervalId) return
  if (refreshState.intervalId) clearInterval(refreshState.intervalId)
  refreshState.intervalId = setInterval(refreshQuietly, intervalMs)
  startedHere = true
}

export function stopIdentityProviderLicenceRefresh(): void {
  if (!refreshState.intervalId) return
  clearInterval(refreshState.intervalId)
  refreshState.intervalId = null
  startedHere = false
}
