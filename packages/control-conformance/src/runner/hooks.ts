import { auditReader } from "../console/audit"
import type { Principals } from "../console/principals"
import { refreshEngine } from "../engine/client"
import { fakeGatewayEnv, fakeIdpBase, fakeMcpBase, fakesOf, fakeWebBase } from "../fakes/env"
import { tlsPaths } from "../fakes/tls"
import { type ConsoleClient, pick } from "../stack/console-client"
import { consoleUrl, gatewayUrl } from "../stack/launch"
import { engineProfileRoot } from "../engine/launch"
import { ControlCase } from "../case/schema"
import { type EngineFixture, NO_FIXTURE } from "../engine/fixture"
import {
  type Cell,
  forgetGatewayEnv,
  ownerIdentity,
  restartEngine,
  signInEngineAs,
  type Stack,
  useEngineAs,
  useGateway,
} from "../stack/stack"
import { fakeMcpSecret } from "../stack/state"
import { advanceClock } from "../stack/clock"
import { extensionBlocksOf, extensionContext, requireExtension, usesExtension } from "../extension/runtime"
import { deploymentTenant } from "../stack/services"
import { clockDrivers, clockStore } from "../stack/clock-drivers"
import { newDeviceKey } from "../webui/device-proof"
import type { CaseHooks, FakeTargets, Target } from "./execute"
import type { BotLaneRuntime } from "../bot/runtime"
import { type MachineEngine, startMachineEngine, systemMachineDeps } from "../engine/machine-session"
import type { EngineCaller } from "../engine/client"

export type HookInput = {
  readonly stack: Stack
  readonly client: ConsoleClient
  readonly cell: Cell
  readonly engineAgent: string
  readonly spec: {
    readonly engineProfile?: EngineFixture
    readonly id: string
    readonly gatewayEnv: Readonly<Record<string, string>>
    readonly mcp?: unknown
    readonly web?: unknown
    readonly idp?: unknown
    readonly needs?: readonly ControlCase.Need[]
    readonly extensionBlocks?: Readonly<Record<string, unknown>>
  }
  readonly roleId: string
  readonly models: readonly string[]
  readonly bot: BotLaneRuntime
}

function extensionGatewayEnv(stack: Stack, spec: HookInput["spec"]): Readonly<Record<string, string>> {
  if (!usesExtension(spec)) return {}
  const hook = requireExtension(stack.extension)
  return hook.gatewayEnv(extensionContext(stack, hook))
}

export function caseGatewayEnv(stack: Stack, spec: HookInput["spec"]): Record<string, string> {
  return {
    ...fakeGatewayEnv(stack.state, stack.dir, fakesOf(spec)),
    ...extensionGatewayEnv(stack, spec),
    ...spec.gatewayEnv,
  }
}

export async function prepareExtension(stack: Stack, cell: Pick<Cell, "licence">, spec: object): Promise<void> {
  if (!usesExtension(spec)) return
  const hook = requireExtension(stack.extension)
  const tenant = await deploymentTenant(stack.state)
  if (tenant === null) throw new Error("the deployment tenant does not exist, so the case cannot be prepared")
  await hook.prepare(extensionContext(stack, hook), {
    tenantId: tenant.id,
    entitled: cell.licence === "enterprise",
    blocks: extensionBlocksOf(spec),
  })
}

export function fakeTargets(stack: Stack, spec: HookInput["spec"]): FakeTargets {
  const token = stack.state.secrets.controlToken
  return {
    mcp:
      spec.mcp === undefined
        ? null
        : { base: fakeMcpBase(stack.state), controlToken: token, caFile: tlsPaths(stack.dir).ca },
    web: spec.web === undefined ? null : { base: fakeWebBase(stack.state), controlToken: token, caFile: null },
    idp:
      spec.idp === undefined
        ? null
        : { base: fakeIdpBase(stack.state), controlToken: token, caFile: tlsPaths(stack.dir).ca },
    mcpSecret: fakeMcpSecret(stack.state),
  }
}

async function principalKey(
  input: HookInput,
  userId: string,
): Promise<{ readonly token: string; readonly id: string }> {
  const result = await input.client.call("POST", "/api/v1/integration-access-keys", {
    label: `conformance principal ${new Date().toISOString()}`,
    roleIds: [input.roleId],
    allowedModelIds: [...input.models],
    assignedUserId: userId,
    expiresInHours: 1,
    rateLimitRpm: 10_000,
    allowClientDeclaredTools: true,
  })
  const token = pick(result.body, "data.plaintextToken")
  const id = pick(result.body, "data.id")
  if (result.status >= 300 || typeof token !== "string" || typeof id !== "string")
    throw new Error(`creating an integration key for a principal answered ${result.status}`)
  return { token, id }
}

export function caseHooks(input: HookInput): CaseHooks {
  const { stack, client, cell, spec } = input
  const keys: string[] = []
  const ownerAppToken = () => stack.ownerTokens.token("engine")
  const fixture = spec.engineProfile ?? NO_FIXTURE
  const machineScope = (spec.needs ?? []).includes("machine-scope")
  const machine: { current: MachineEngine | null } = { current: null }
  const machineEngine = async (): Promise<EngineCaller> => {
    if (machine.current !== null) return machine.current.caller
    const started = await startMachineEngine(stack, client, systemMachineDeps())
    machine.current = started
    await signInEngineAs(started.caller, ownerIdentity(stack))
    return started.caller
  }
  const engineFor = async (name: string, principals: Principals | null) => {
    if (machineScope) {
      if (name !== ControlCase.OWNER) throw new Error("the machine-scope engine lane signs in as the owner only")
      return { ...(await machineEngine()), agent: input.engineAgent }
    }
    const identity =
      name === ControlCase.OWNER || principals === null
        ? ownerIdentity(stack)
        : { name: `${spec.id}:${principals.runTag}:${name}`, bearer: () => principals.appToken(name) }
    const caller = await useEngineAs(stack, cell, client, identity, fixture)
    return { ...caller, agent: input.engineAgent }
  }
  const actAs = async (target: Target, name: string, principals: Principals): Promise<Target> => {
    if (target.surface === "webui") {
      const accessToken = await principals.webuiToken(name)
      return {
        ...target,
        webui: {
          gatewayUrl: gatewayUrl(stack.state),
          accessToken,
          deviceKey: newDeviceKey(),
          now: () => Date.now() + stack.state.clockOffsetMs,
        },
      }
    }
    if (target.surface === "engine") return { ...target, engine: await engineFor(name, principals) }
    const key = await principalKey(input, principals.get(name).id)
    keys.push(key.id)
    return { ...target, defaultKey: key.token }
  }
  return {
    consoleUrl: consoleUrl(stack.state),
    cell: cell.id,
    audit: auditReader(client, stack.state),
    ownerAppToken,
    refresh: async (what) => {
      if (what === "gateway") {
        forgetGatewayEnv(stack)
        await useGateway(stack, cell, caseGatewayEnv(stack, spec))
        return
      }
      if (what === "engine-restart") {
        await restartEngine(stack, cell)
        return
      }
      const engine = machine.current?.caller ?? stack.engines.get(cell.id)
      if (engine === undefined) throw new Error("no engine is running in this cell to refresh")
      await refreshEngine(engine)
    },
    clock: async (advanceMs) => {
      await advanceClock(clockDrivers(stack, cell), clockStore(stack), advanceMs)
      if (!(await client.ensureSignedIn(stack.state.secrets.ownerPassword)))
        throw new Error("the owner could not sign in again after the clock moved")
    },
    fakes: fakeTargets(stack, spec),
    engineRoot: engineProfileRoot(stack.dir, cell.id),
    actAs,
    engineFor,
    ownerSecrets: () => stack.ownerTokens.secrets(),
    botSession: (bot) => input.bot.start(bot, { cell: cell.id, licensed: cell.licence === "enterprise" }),
    release: async () => {
      const stopped = machine.current
      machine.current = null
      if (stopped !== null) await stopped.stop()
      const results = await Promise.all(
        keys.splice(0).map((id) => client.call("DELETE", `/api/v1/integration-access-keys/${id}`)),
      )
      return results
        .filter((result) => result.status >= 300)
        .map((result) => `revoking a principal key answered ${result.status}`)
    },
  }
}
