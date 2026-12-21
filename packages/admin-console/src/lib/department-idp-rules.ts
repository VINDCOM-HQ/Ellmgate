import { z } from "zod"
import { Department } from "@vindcom/platform-core/schemas/department"

export const IDP_RULES_LOCKED_TEXT =
  "IdP group rules need the Enterprise identity provider licence. Without it, rules are not shown and not applied at sign-in."

export namespace DepartmentIdpRules {
  export const MAX_PRIORITY = 1_000_000

  export const Priority = z.number().int().min(0).max(MAX_PRIORITY)

  export const Create = Department.IdpRuleCreate.extend({ priority: Priority.default(0) }).strict()
  export type Create = z.infer<typeof Create>

  export const Update = z
    .strictObject({
      priority: Priority,
      enabled: z.boolean(),
    })
    .partial()
    .refine((change) => change.priority !== undefined || change.enabled !== undefined, {
      error: "Change enabled, priority or both",
    })
  export type Update = z.infer<typeof Update>

  export function priorityFromInput(text: string): number | null {
    const trimmed = text.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const parsed = Priority.safeParse(Number(trimmed))
    return parsed.success ? parsed.data : null
  }

  function compareGroupIds(left: string, right: string): number {
    if (left === right) return 0
    return left < right ? -1 : 1
  }

  export function ordered<T extends { readonly priority: number; readonly idpGroupId: string }>(
    rules: readonly T[],
  ): T[] {
    return [...rules].sort(
      (left, right) => left.priority - right.priority || compareGroupIds(left.idpGroupId, right.idpGroupId),
    )
  }
}
