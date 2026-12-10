import z from "zod"
import contractData from "./policy-capabilities.json"
import allowListData from "./policy-readonly-allowlist.json"
import { Policy } from "./policy"
import { PolicyControlContract } from "./policy-control-contract"

export namespace PolicyCapabilities {
  const Entry = z.strictObject({
    id: z.string().regex(/^[a-z_]+$/),
    label: z.string().min(1),
    description: z.string().min(1),
  })

  const Preset = Entry.extend({ capabilities: z.array(z.string()).min(1) })

  const EditPreset = Preset.extend({ action: Policy.Action })

  const SensitiveFile = Entry.extend({ pathPattern: z.string().min(1) })

  const Contract = z.strictObject({
    permissionPrefix: z.literal("capability:"),
    legacyPermissionPrefix: z.literal("bash:"),
    capabilities: z.array(Entry).min(1),
    presets: z.array(Preset),
    editPresets: z.array(EditPreset),
    sensitiveFiles: z.array(SensitiveFile),
    controlGroups: z.array(Entry).min(1),
    surfaces: z.array(PolicyControlContract.Surface).min(1),
    engineOnlyTools: z.array(z.string().min(1)).min(1),
    gatewayCapabilities: z.array(z.string().regex(/^[a-z_]+$/)),
    executionClasses: z.array(Entry).min(1),
    closure: PolicyControlContract.Closure,
    controlParams: z.array(PolicyControlContract.ParamDefinition),
    controls: z.array(PolicyControlContract.Control).min(1),
    policyBlock: PolicyControlContract.PolicyBlockDefaults,
    backgroundProcesses: z.strictObject({ perSessionCap: z.number().int().min(1) }),
  })

  export type Capability = z.infer<typeof Entry>
  export type Preset = z.infer<typeof Preset>
  export type EditPreset = z.infer<typeof EditPreset>
  export type SensitiveFile = z.infer<typeof SensitiveFile>
  export type ControlGroup = z.infer<typeof Entry>
  export type ExecutionClass = z.infer<typeof Entry>
  export type Control = PolicyControlContract.Control
  export type ControlKind = PolicyControlContract.Kind
  export type ControlParamDefinition = PolicyControlContract.ParamDefinition
  export type ReadOnlyAllowList = PolicyControlContract.AllowList
  export type ReadOnlyProgram = PolicyControlContract.Program

  const contract = Contract.parse(contractData)

  export const PERMISSION_PREFIX = contract.permissionPrefix
  export const LEGACY_PERMISSION_PREFIX = contract.legacyPermissionPrefix
  export const CAPABILITIES: readonly Capability[] = contract.capabilities
  export const PRESETS: readonly Preset[] = contract.presets
  export const EDIT_PRESETS: readonly EditPreset[] = contract.editPresets
  export const SENSITIVE_FILES: readonly SensitiveFile[] = contract.sensitiveFiles
  export const CONTROL_GROUPS: readonly ControlGroup[] = contract.controlGroups
  export const EXECUTION_CLASSES: readonly ExecutionClass[] = contract.executionClasses
  export const CLOSURE: PolicyControlContract.Closure = contract.closure
  export const CONTROL_PARAMS: readonly ControlParamDefinition[] = contract.controlParams
  export const CONTROLS: readonly Control[] = contract.controls
  export const POLICY_BLOCK: PolicyControlContract.PolicyBlockDefaults = contract.policyBlock
  export const BACKGROUND_PROCESS_CAP: number = contract.backgroundProcesses.perSessionCap
  export const READ_ONLY_ALLOWLIST: ReadOnlyAllowList = PolicyControlContract.AllowList.parse(allowListData)

  export type SurfaceId = PolicyControlContract.SurfaceId
  export type Surface = PolicyControlContract.Surface
  export const SURFACES: readonly Surface[] = contract.surfaces
  export const ENGINE_ONLY_TOOLS: readonly string[] = contract.engineOnlyTools
  export const GATEWAY_CAPABILITIES: readonly string[] = contract.gatewayCapabilities
  const EVERY_SURFACE: readonly SurfaceId[] = PolicyControlContract.SURFACE_IDS
  const ENGINE_SURFACE: readonly SurfaceId[] = ["engine"]
  const ALL_APPS_LABEL = "Applies to: all apps"

  function inSurfaceOrder(surfaces: readonly SurfaceId[]): SurfaceId[] {
    return EVERY_SURFACE.filter((surface) => surfaces.includes(surface))
  }

  export function surfaceScopeLabel(surfaces: readonly SurfaceId[]): string {
    const ordered = inSurfaceOrder(surfaces)
    if (ordered.length === EVERY_SURFACE.length) return ALL_APPS_LABEL
    const labels = SURFACES.filter((surface) => ordered.includes(surface.id)).map((surface) => surface.label)
    return `Applies to: ${labels.join(", ")}`
  }

  export type ScopedRule = {
    readonly permission: string
    readonly intent?: string | null
  }

  export function ruleSurfaces(rule: ScopedRule): readonly SurfaceId[] {
    if (rule.intent !== undefined && rule.intent !== null) {
      return rule.intent === "network" ? EVERY_SURFACE : ENGINE_SURFACE
    }
    const capability = capabilityOf(rule.permission)
    if (capability !== undefined) {
      return GATEWAY_CAPABILITIES.includes(capability.id) ? EVERY_SURFACE : ENGINE_SURFACE
    }
    return ENGINE_ONLY_TOOLS.includes(rule.permission) ? ENGINE_SURFACE : EVERY_SURFACE
  }

  export function appliesOn(surfaces: readonly SurfaceId[], surface: SurfaceId): boolean {
    return surfaces.includes(surface)
  }

  const KNOWN = new Set(CAPABILITIES.map((capability) => capability.id))

  export function isCapability(id: string): boolean {
    return KNOWN.has(id)
  }

  export function permissionOf(id: string): string {
    if (!isCapability(id)) throw new Error(`Unknown capability: ${id}`)
    return `${PERMISSION_PREFIX}${id}`
  }

  export function capabilityOf(permission: string): Capability | undefined {
    const id = [PERMISSION_PREFIX, LEGACY_PERMISSION_PREFIX]
      .filter((prefix) => permission.startsWith(prefix))
      .map((prefix) => permission.slice(prefix.length))
      .find((candidate) => KNOWN.has(candidate))
    return CAPABILITIES.find((capability) => capability.id === id)
  }

  export function capabilityRules(ids: readonly string[], action: Policy.Action): Policy.Rule[] {
    return ids.map((id) => ({ permission: permissionOf(id), pattern: "*", action }))
  }

  export function sensitiveFileRules(id: string, action: Policy.Action): Policy.Rule[] {
    const file = SENSITIVE_FILES.find((candidate) => candidate.id === id)
    if (!file) throw new Error(`Unknown sensitive file group: ${id}`)
    return (["write", "delete"] as const).map((intent) => ({
      permission: "*",
      pattern: "*",
      intent,
      pathPattern: file.pathPattern,
      action,
    }))
  }

  export function controlOf(id: string): Control | undefined {
    return CONTROLS.find((control) => control.id === id)
  }

  export function controlSurfaces(id: string): readonly SurfaceId[] {
    const control = controlOf(id)
    if (!control) throw new Error(`Unknown control: ${id}`)
    return inSurfaceOrder(control.surfaces)
  }

  export function isControl(id: string): boolean {
    return controlOf(id) !== undefined
  }

  export function controlsInGroup(group: string): readonly Control[] {
    return CONTROLS.filter((control) => control.group === group)
  }

  export function expandControl(id: string): readonly Control[] {
    const control = controlOf(id)
    if (!control) throw new Error(`Unknown control: ${id}`)
    if (control.kind !== "bundle") return [control]
    return control.includes.flatMap((included) => expandControl(included))
  }

  export const PolicyControl = PolicyControlContract.StoredControl
  export type PolicyControl = PolicyControlContract.StoredControl

  export const TrustedProgram = PolicyControlContract.TrustedProgram
  export type TrustedProgram = PolicyControlContract.TrustedProgram

  export const OnBlock = PolicyControlContract.OnBlock
  export type OnBlock = PolicyControlContract.OnBlock

  export function parseControl(input: unknown): PolicyControl {
    const stored = PolicyControl.parse(input)
    const control = controlOf(stored.id)
    if (!control) throw new Error(`Unknown control: ${stored.id}`)
    if (stored.version > control.version) {
      throw new Error(`Control ${stored.id} version ${stored.version} is newer than this contract (${control.version})`)
    }
    const unexpected = Object.keys(stored.params).filter((name) => !control.params.includes(name))
    if (unexpected.length > 0) throw new Error(`Control ${stored.id} does not take ${unexpected.join(", ")}`)
    PolicyControlContract.paramsSchema(SENSITIVE_FILES.map((file) => file.id)).parse(stored.params)
    return stored
  }

  export function newControl(id: string): PolicyControl {
    const control = controlOf(id)
    if (!control) throw new Error(`Unknown control: ${id}`)
    const params = control.id === "protect_sensitive_files" ? { groups: SENSITIVE_FILES.map((file) => file.id) } : {}
    return { id: control.id, version: control.version, params }
  }

  export type Redundancy = { readonly id: string; readonly coveredBy: string }

  function deniedCapabilities(control: Control): ReadonlySet<string> {
    return new Set(control.action === "deny" ? control.capabilities : [])
  }

  function covers(stronger: Control, weaker: Control): boolean {
    if (stronger.id === weaker.id) return false
    if (stronger.kind === "bundle") return stronger.includes.includes(weaker.id)
    if (stronger.kind === "allow_list") return weaker.kind !== "tool_off" && weaker.kind !== "allow_list"
    if (stronger.kind !== "capability_deny" || weaker.kind !== "capability_deny") return false
    const denied = deniedCapabilities(stronger)
    const capabilitiesCovered = weaker.capabilities.every((capability) => denied.has(capability))
    const classesCovered = weaker.classes.every((executionClass) => stronger.classes.includes(executionClass))
    const toolsCovered = weaker.tools.every((tool) => stronger.tools.includes(tool))
    return capabilitiesCovered && classesCovered && toolsCovered
  }

  export function redundancies(ids: readonly string[]): readonly Redundancy[] {
    const chosen = ids.map(controlOf).filter((control): control is Control => control !== undefined)
    return chosen.flatMap((weaker) => {
      const stronger = chosen.find((candidate) => covers(candidate, weaker))
      return stronger ? [{ id: weaker.id, coveredBy: stronger.id }] : []
    })
  }
}
