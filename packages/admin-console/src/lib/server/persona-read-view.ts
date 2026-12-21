import type { AuthContext } from "#lib/server/auth.ts"
import { configurationReaders } from "#lib/access-permissions.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { PersonaAvailability } from "#lib/server/agent-config/persona-availability.ts"
import { resolveAudienceCaller } from "#lib/server/agent-config/audience-caller.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"

type StoredPersona = { readonly name: string; readonly enabled: boolean; readonly harness?: unknown }

export namespace PersonaReadView {
  export const READERS = configurationReaders("ai")

  export async function readsConfiguration(auth: AuthContext): Promise<boolean> {
    if (auth.delegation) return false
    const flags = await getMergedPermissionFlags(auth)
    return READERS.some((permission) => flags[permission] === true)
  }

  const WITHHELD = new Set(["harness", "availability"])

  function withoutConfiguration(row: StoredPersona): Record<string, unknown> {
    return Object.fromEntries(Object.entries(row).filter(([key]) => !WITHHELD.has(key)))
  }

  async function forConfigurationReader<T extends StoredPersona>(tenantId: string, rows: readonly T[]) {
    const availability = await PersonaAvailabilityStore.byName(tenantId)
    return rows.map((row) => ({ ...row, availability: availability.get(row.name) }))
  }

  async function forPersonUsingThem<T extends StoredPersona>(auth: AuthContext, rows: readonly T[]) {
    const [availability, caller] = await Promise.all([
      PersonaAvailability.load(auth.tenantId),
      resolveAudienceCaller(auth),
    ])
    const allowed = PersonaAvailability.allowedFor(availability, caller)
    return rows.filter((row) => row.enabled && allowed.allows(row.name)).map(withoutConfiguration)
  }

  export async function present<T extends StoredPersona>(
    auth: AuthContext,
    rows: readonly T[],
  ): Promise<readonly Record<string, unknown>[]> {
    return (await readsConfiguration(auth))
      ? forConfigurationReader(auth.tenantId, rows)
      : forPersonUsingThem(auth, rows)
  }
}
