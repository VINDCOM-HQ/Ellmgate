import type { Policy } from "@vindcom/platform-core/schemas/policy"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { policyScopeFor, type PolicyCaller } from "#lib/policy-targeting.ts"
import { legacyControlRules } from "./legacy-expansion"

export type StoredControl = PolicyCapabilities.PolicyControl

export type ControlRuleIdentity = (controlId: string, index: number, rule: Policy.Rule) => string
export type ManagedControl = PolicyCapabilities.PolicyControl

export type ControlledPolicy = {
  readonly enabled: boolean
  readonly roleIds: readonly string[] | null
  readonly userIds?: readonly string[] | null
  readonly controls?: unknown
  readonly onBlock?: unknown
}

type Params = Readonly<Record<string, unknown>>
type TrustedProgram = PolicyCapabilities.TrustedProgram

export function storedControls(raw: unknown): StoredControl[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    try {
      return [PolicyCapabilities.parseControl(entry)]
    } catch {
      return []
    }
  })
}

export function policyOnBlock(raw: unknown): PolicyBlock.OnBlock {
  const parsed = PolicyBlock.OnBlock.safeParse(raw)
  return parsed.success ? parsed.data : "inherit"
}

export function controlOnBlock(control: StoredControl, policy: ControlledPolicy): PolicyBlock.OnBlock {
  return control.onBlock ?? policyOnBlock(policy.onBlock)
}

export function appliesTo(policy: ControlledPolicy, caller: PolicyCaller): boolean {
  return policy.enabled && policyScopeFor(policy, caller) !== null
}

function trustedPrograms(params: Params): TrustedProgram[] {
  const parsed = PolicyCapabilities.TrustedProgram.array().safeParse(params.trustedPrograms)
  return parsed.success ? parsed.data : []
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

const programKey = (program: TrustedProgram) => `${program.name}\u0000${program.pathGlob}`

function intersectPrograms(lists: readonly TrustedProgram[][]): TrustedProgram[] {
  const [first = [], ...rest] = lists
  return first.filter((program) => rest.every((list) => list.some((other) => programKey(other) === programKey(program))))
}

function intersectStrings(lists: readonly string[][]): string[] {
  const [first = [], ...rest] = lists
  return first.filter((entry) => rest.every((list) => list.includes(entry)))
}

function mergeParams(control: PolicyCapabilities.Control, all: readonly Params[]): Record<string, unknown> {
  return Object.fromEntries(
    control.params.flatMap((name): [string, unknown][] => {
      if (name === "groups") {
        const groups = [...new Set(all.flatMap((params) => stringList(params.groups)))]
        return groups.length > 0 ? [[name, groups]] : []
      }
      if (name === "trustedPrograms") {
        const programs = intersectPrograms(all.map(trustedPrograms))
        return programs.length > 0 ? [[name, programs]] : []
      }
      const tools = intersectStrings(all.map((params) => stringList(params[name])))
      return tools.length > 0 ? [[name, tools]] : []
    }),
  )
}

type Placed = { readonly control: StoredControl; readonly onBlock: PolicyBlock.OnBlock }

function merged(control: PolicyCapabilities.Control, placed: readonly Placed[]): ManagedControl {
  const onBlock = placed.map((entry) => entry.onBlock).reduce(PolicyBlock.strictestOnBlock)
  const delivered = onBlock === "inherit" ? {} : { onBlock }
  return {
    id: control.id,
    version: Math.max(...placed.map((entry) => entry.control.version)),
    params: mergeParams(
      control,
      placed.map((entry) => entry.control.params),
    ),
    ...delivered,
  }
}

export function resolveCallerControls(
  policies: readonly ControlledPolicy[],
  caller: PolicyCaller,
  settings: PolicyBlock.Settings,
): ManagedControl[] {
  const placed = policies
    .filter((policy) => appliesTo(policy, caller))
    .flatMap((policy) =>
      storedControls(policy.controls).map((control) => ({
        control,
        onBlock: PolicyBlock.deliveredOnBlock(settings, controlOnBlock(control, policy)) ?? ("inherit" as const),
      })),
    )
  return PolicyCapabilities.CONTROLS.flatMap((control) => {
    const matching = placed.filter((entry) => entry.control.id === control.id)
    return matching.length > 0 ? [merged(control, matching)] : []
  })
}

function identifiedExpansion(control: StoredControl, identity: ControlRuleIdentity | undefined): Policy.Rule[] {
  const rules = legacyControlRules(control)
  return identity === undefined ? rules : rules.map((rule, index) => ({ ...rule, ruleId: identity(control.id, index, rule) }))
}

export function withControlRules<T extends ControlledPolicy & { readonly rules: unknown }>(
  policy: T,
  settings: PolicyBlock.Settings,
  identity?: ControlRuleIdentity,
): T {
  const rules = Array.isArray(policy.rules) ? (policy.rules as unknown[]) : []
  const policyMode = PolicyBlock.deliveredOnBlock(settings, policyOnBlock(policy.onBlock))
  const tagged = (onBlock: PolicyBlock.Mode | undefined) => (rule: unknown) =>
    onBlock !== undefined && typeof rule === "object" && rule !== null ? { ...rule, onBlock } : rule
  const expanded = storedControls(policy.controls).flatMap((control) =>
    identifiedExpansion(control, identity).map(
      tagged(PolicyBlock.deliveredOnBlock(settings, controlOnBlock(control, policy))),
    ),
  )
  return { ...policy, rules: [...rules.map(tagged(policyMode)), ...expanded] }
}
