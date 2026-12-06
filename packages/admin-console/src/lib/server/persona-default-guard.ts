import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  chooseDefaultPersona,
  defaultPersonaCandidates,
  loadDefaultPersonaInputs,
  type DefaultPersonaRow,
  type DefaultPersonaTenant,
} from "#lib/server/default-persona.ts"

export namespace PersonaDefaultGuard {
  export type Fields = Partial<Pick<DefaultPersonaRow, "name" | "mode" | "enabled" | "hidden">>

  export type Change =
    | { readonly kind: "delete"; readonly id: string }
    | { readonly kind: "update"; readonly id: string; readonly fields: Fields }

  type Scope = AppDefaultAgents.App | undefined

  const SCOPES: readonly Scope[] = [...AppDefaultAgents.APPS, undefined]

  function scopeLabel(scope: Scope): string {
    return scope ? AppDefaultAgents.LABELS[scope] : "the organisation"
  }

  function applied<T extends DefaultPersonaRow>(rows: readonly T[], change: Change): T[] {
    if (change.kind === "delete") return rows.filter((row) => row.id !== change.id)
    return rows.map((row) => (row.id === change.id ? { ...row, ...change.fields } : row))
  }

  function scopeRefusal<T extends DefaultPersonaRow>(
    tenant: DefaultPersonaTenant,
    rows: { readonly before: readonly T[]; readonly after: readonly T[] },
    change: Change,
    scope: Scope,
  ): string | null {
    const before = chooseDefaultPersona(tenant, rows.before, scope)
    const after = chooseDefaultPersona(tenant, rows.after, scope)
    if (!before) return null
    if (!after) {
      return `This change would leave ${scopeLabel(scope)} with no usable agent. Enable or add another primary persona first.`
    }
    const candidates = defaultPersonaCandidates(tenant, scope)
    const keptByName = after.id === change.id && candidates.includes(after.name)
    if (candidates.includes(before.name) && before.id === change.id && !keptByName) {
      return `${before.name} is the default agent for ${scopeLabel(scope)}. Choose another default first.`
    }
    return null
  }

  export function refusal<T extends DefaultPersonaRow>(
    tenant: DefaultPersonaTenant,
    rows: readonly T[],
    change: Change,
  ): string | null {
    const states = { before: rows, after: applied(rows, change) }
    return SCOPES.map((scope) => scopeRefusal(tenant, states, change, scope)).find((reason) => reason !== null) ?? null
  }

  export async function assertAllowed(tenantId: string, change: Change): Promise<void> {
    const inputs = await loadDefaultPersonaInputs(tenantId)
    if (!inputs) return
    const reason = refusal(inputs.tenant, inputs.rows, change)
    if (reason) throw new ApiError(409, reason)
  }
}
