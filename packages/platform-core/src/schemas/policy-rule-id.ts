import z from "zod"

export namespace PolicyRuleId {
  export const MAX_LENGTH = 128
  export const PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

  export const Schema = z.string().regex(PATTERN, "a rule id is 1 to 128 letters, digits, '.', '_', ':' or '-'")
  export type PolicyRuleId = z.infer<typeof Schema>

  export function isRuleId(value: unknown): value is string {
    return typeof value === "string" && PATTERN.test(value)
  }

  export function of(rule: unknown): string | undefined {
    if (typeof rule !== "object" || rule === null || Array.isArray(rule)) return undefined
    const value: unknown = (rule as { readonly ruleId?: unknown }).ruleId
    return isRuleId(value) ? value : undefined
  }
}
