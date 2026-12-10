import z from "zod"

export namespace PolicyHierarchy {
  export const ACTIONS = ["allow", "ask", "ask_every_time", "deny"] as const
  export const Action = z.enum(ACTIONS)
  export type Action = z.infer<typeof Action>

  const RuleAction = z.enum(["allow", "ask", "ask_every_time", "deny", "ask_allow_session"])

  export const Input = z.strictObject({
    contract: z.enum(["supported", "unsupported"]),
    elevated: z.enum(["refuse", "approve"]).nullable().optional(),
    builtIn: z.literal("deny").nullable().optional(),
    controls: z.enum(["deny", "ask_every_time"]).nullable().optional(),
    custom: z.strictObject({ action: RuleAction }).nullable().optional(),
    fallback: z.strictObject({ action: RuleAction, source: z.enum(["agent", "default"]) }),
    tighteners: z.array(z.strictObject({ action: RuleAction, source: z.string().min(1) })).optional(),
  })
  export type Input = z.infer<typeof Input>

  export const Outcome = z.strictObject({
    action: Action,
    allowForSession: z.boolean(),
    source: z.string().min(1),
  })
  export type Outcome = z.infer<typeof Outcome>

  export function normalise(action: z.infer<typeof RuleAction>): Action {
    return action === "ask_allow_session" ? "ask" : action
  }

  export function strictness(action: Action): number {
    return ACTIONS.indexOf(action)
  }

  type Candidate = { readonly action: Action; readonly source: string }

  function candidates(input: Input): readonly Candidate[] {
    const elevated: Candidate[] =
      input.elevated === "refuse"
        ? [{ action: "deny", source: "elevated" }]
        : input.elevated === "approve"
          ? [{ action: "ask_every_time", source: "elevated" }]
          : []
    const builtIn: Candidate[] = input.builtIn ? [{ action: "deny", source: "built_in" }] : []
    const controls: Candidate[] = input.controls ? [{ action: input.controls, source: "control" }] : []
    const base: Candidate = input.custom
      ? { action: normalise(input.custom.action), source: "custom_rule" }
      : { action: normalise(input.fallback.action), source: input.fallback.source }
    const tighteners = (input.tighteners ?? []).map((entry) => ({ action: normalise(entry.action), source: entry.source }))
    return [...elevated, ...builtIn, ...controls, base, ...tighteners]
  }

  export function resolve(input: Input): Outcome {
    if (input.contract === "unsupported") {
      return { action: "deny", allowForSession: false, source: "engine_contract" }
    }
    const decided = candidates(input).reduce((current, candidate) =>
      strictness(candidate.action) > strictness(current.action) ? candidate : current,
    )
    return { action: decided.action, allowForSession: decided.action === "ask", source: decided.source }
  }
}
