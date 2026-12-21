import { mock } from "bun:test"
import * as actualState from "#lib/server/edition-limit-state.ts"
import * as actualGuard from "#lib/server/edition-limit-guard.ts"

const NONE: ReadonlySet<string> = new Set()

export function useUnlimitedEdition(): void {
  mock.module("#lib/server/edition-limit-state.ts", () => ({
    ...actualState,
    EditionLimitState: {
      ...actualState.EditionLimitState,
      editionFor: async () => "enterprise",
      pausedModelIds: async () => NONE,
      pausedPersonaIds: async () => NONE,
      withoutPausedModels: async <T>(_tenantId: string, rows: readonly T[]) => [...rows],
      effectiveModelRows: async <T>(_tenantId: string, rows: readonly T[]) => [...rows],
      unpausedPersonaRows: async <T>(_tenantId: string, rows: readonly T[]) => [...rows],
      effectivePersonaRows: async <T>(_tenantId: string, rows: readonly T[]) => [...rows],
    },
  }))
  mock.module("#lib/server/edition-limit-guard.ts", () => ({
    ...actualGuard,
    EditionLimitGuard: {
      ...actualGuard.EditionLimitGuard,
      assertCanAdd: async () => undefined,
      importRefusal: async () => null,
    },
  }))
}
