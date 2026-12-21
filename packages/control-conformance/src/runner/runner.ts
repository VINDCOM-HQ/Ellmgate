import { join } from "node:path"
import { mergeContributions, type Pack } from "../case/pack"
import { ControlCase } from "../case/schema"
import type { ConsoleClient } from "../stack/console-client"
import { GatewayHealthTimeout, gatewayUrl } from "../stack/launch"
import { type DeviceRoutesState, deviceOutageFile, setDeviceOutage } from "../stack/device-outage"
import {
  createIntegrationKey,
  ensureLiveEmbeddingModel,
  ensureLiveModel,
  ENGINE_PERSONA,
  ensureEnginePersona,
  ensurePersona,
  ensureScriptedModels,
  LIVE_MODELS,
  mcpToolGlobs,
  pluginToolGlobs,
  consolePresets,
  modelPresets,
  deactivateLicence,
  setLicence,
  userRoleId,
} from "../stack/provision"
import { type Cell, ensureEngineHelpers, rotateStackRecoveryKey, type Stack, up, useGateway } from "../stack/stack"
import { hostNeeds, type NeedCheck, unmetNeed } from "../engine/sandbox-needs"
import { neededFakes } from "../fakes/env"
import { loadStackExtension } from "../extension/hook"
import { extensionBlockIssues, neededExtension } from "../extension/runtime"
import { type BotLaneRuntime, loadBotLaneRuntime, UNAVAILABLE } from "../bot/runtime"
import { caseGatewayEnv, caseHooks, prepareExtension } from "./hooks"
import { newDeviceKey } from "../webui/device-proof"
import type { WebuiCaller } from "../webui/turn"
import { cacheKey, ResultCache } from "./cache"
import { type CaseRun, executeCase, type Target } from "./execute"
import { EMBEDDING_MODEL_KEY } from "./integration"
import { contentHash, workingTreeFiles } from "./git"
import { type Result, verdictFor } from "./results"
import { coveredPaths, inputsFor } from "./select"
import { meetsThreshold, passRate, percentile } from "./stats"

export type LoadedCase = ControlCase.Case & {
  readonly file: string
  readonly extensionBlocks?: Readonly<Record<string, unknown>>
}
export type PackCell = Cell & { readonly packManifest: string }

export type RunOptions = {
  readonly lanes: readonly ControlCase.Lane[]
  readonly cases: readonly LoadedCase[]
  readonly packs: readonly Pack.Loaded[]
  readonly cellFilter: readonly string[] | null
  readonly preCommit: boolean
  readonly useCache: boolean
  readonly liveKeys: Readonly<Partial<Record<ControlCase.Provider, string>>>
  readonly onResult: (result: Result) => void
}

export type Planned = {
  readonly spec: LoadedCase
  readonly surface: ControlCase.Surface
  readonly cell: PackCell
  readonly lane: ControlCase.Lane
  readonly provider: ControlCase.Provider | null
  readonly expectation: ControlCase.Expectation
  readonly key: string
}

const DETERMINISTIC_MAX_TOKENS = 256

function byGatewayEnv(stack: Stack, items: readonly Planned[]): Planned[] {
  const envKey = (item: Planned) => JSON.stringify(Object.entries(caseGatewayEnv(stack, item.spec)).sort())
  return [...items].sort((a, b) => envKey(a).localeCompare(envKey(b)))
}

export function cellsOf(packs: readonly Pack.Loaded[], filter: readonly string[] | null): PackCell[] {
  const cells = packs.flatMap((pack) => pack.cells)
  const chosen = filter === null ? cells : cells.filter((cell) => filter.includes(cell.id))
  return [...chosen].sort((a, b) => Number(a.licence === "enterprise") - Number(b.licence === "enterprise"))
}

type Keyer = (
  spec: LoadedCase,
  cell: PackCell,
  lane: ControlCase.Lane,
  provider: ControlCase.Provider | null,
  surface: ControlCase.Surface,
) => string

function keyer(repoRoot: string): Keyer {
  const files = workingTreeFiles(repoRoot)
  const hashes = new Map<string, string>()
  const covered = new Map<string, string[]>()
  return (spec, cell, lane, provider, surface) => {
    const inputs = inputsFor(spec, cell)
    const memo = inputs.join("\n")
    const paths = covered.get(memo) ?? coveredPaths(inputs, files)
    covered.set(memo, paths)
    const blobs = paths.map((path) => {
      const known = hashes.get(path) ?? contentHash(repoRoot, path)
      hashes.set(path, known)
      return `${path}:${known}`
    })
    return cacheKey({
      caseId: spec.id,
      caseJson: JSON.stringify(spec),
      cell: JSON.stringify({ ...cell, manifestPath: "" }),
      lane,
      blobs,
      extra: [`surface:${surface}`, ...(provider === null ? [] : [provider, LIVE_MODELS[provider]])],
    })
  }
}

export function plan(repoRoot: string, options: RunOptions): Planned[] {
  const key = keyer(repoRoot)
  return cellsOf(options.packs, options.cellFilter).flatMap((cell) =>
    options.lanes.flatMap((lane) =>
      options.cases.flatMap((spec) =>
        spec.surfaces.flatMap((surface) => {
          const expectation = ControlCase.expectationFor(spec, lane, cell.id, surface)
          if (expectation === null) return []
          const providers: readonly (ControlCase.Provider | null)[] =
            lane === "live" ? (spec.live?.providers ?? []) : [null]
          return providers.map((provider) => ({
            spec,
            surface,
            cell,
            lane,
            provider,
            expectation,
            key: key(spec, cell, lane, provider, surface),
          }))
        }),
      ),
    ),
  )
}

function baseResult(item: Planned): Omit<Result, "verdict" | "failures"> {
  return {
    caseId: item.spec.id,
    title: item.spec.title,
    cell: item.cell.id,
    lane: item.lane,
    provider: item.provider,
    surface: item.surface,
    rate: null,
    latencyMs: null,
    knownGap: ControlCase.knownGapOn(item.spec) ?? null,
  }
}

type TargetInput = {
  readonly defaultKey: string
  readonly consoleIds: Readonly<Record<string, string>>
  readonly configIds: Readonly<Record<string, string>>
  readonly models: Readonly<Record<string, string>>
  readonly scripted: boolean
  readonly maxTokens: number
}

type Callers = {
  readonly forItem: (item: Planned) => Promise<Pick<Target, "surface" | "webui" | "engine" | "ownerWebui">>
}

function usesEmbeddings(spec: ControlCase.Case): boolean {
  const request = spec.request
  if (request === undefined) return false
  return request.kind === "embeddings" || request.before.some((prior) => prior.kind === "embeddings")
}

export function ownerWebuiCaller(
  previous: WebuiCaller | null,
  accessToken: string,
  stack: Pick<Stack, "state">,
): WebuiCaller {
  if (previous !== null && previous.accessToken === accessToken) return previous
  return {
    gatewayUrl: gatewayUrl(stack.state),
    accessToken,
    deviceKey: newDeviceKey(),
    now: () => Date.now() + stack.state.clockOffsetMs,
  }
}

function callers(stack: Stack): Callers {
  let webui: WebuiCaller | null = null
  return {
    forItem: async (item) => {
      const ownerWebui = async (): Promise<WebuiCaller> => {
        webui = ownerWebuiCaller(webui, await stack.ownerTokens.token("webui"), stack)
        return webui
      }
      if (item.surface === "webui") {
        return { surface: "webui", webui: await ownerWebui(), engine: null, ownerWebui }
      }
      if (item.surface === "engine") {
        return { surface: "engine", webui: null, engine: null, ownerWebui }
      }
      return { surface: item.surface === "bot" ? "bot" : "integration", webui: null, engine: null }
    },
  }
}

async function executePrepared(
  stack: Stack,
  item: Planned,
  input: Parameters<typeof executeCase>[0],
): Promise<CaseRun> {
  const prepared = await prepareExtension(stack, item.cell, item.spec).then(
    () => [],
    (error: unknown) => [
      `the stack extension could not prepare the case: ${error instanceof Error ? error.message : String(error)}`,
    ],
  )
  if (prepared.length > 0) return { failures: prepared, outcome: null }
  const outage = deviceOutageFile(stack.dir)
  const routed = {
    ...input,
    hooks: {
      ...input.hooks,
      ...(item.spec.steps.some(ControlCase.isConsoleDeviceRoutesStep)
        ? { deviceRoutes: async (state: DeviceRoutesState) => setDeviceOutage(outage, state) }
        : {}),
      ...(item.spec.steps.some(ControlCase.isRecoveryKeyStep)
        ? { rotateRecoveryKey: () => rotateStackRecoveryKey(stack, input.client) }
        : {}),
    },
  }
  try {
    return await executeLicensed(stack, item, routed)
  } finally {
    setDeviceOutage(outage, "up")
  }
}

async function executeLicensed(
  stack: Stack,
  item: Planned,
  input: Parameters<typeof executeCase>[0],
): Promise<CaseRun> {
  if (!item.spec.steps.some(ControlCase.changesLicence)) return executeCase(input)
  const run = await executeCase({
    ...input,
    hooks: {
      ...input.hooks,
      deactivateLicence: () => deactivateLicence(input.client),
      communityLicence: () => setLicence(input.client, stack.state, "community"),
      restoreLicence: () => setLicence(input.client, stack.state, item.cell.licence),
    },
  })
  const restored = await setLicence(input.client, stack.state, item.cell.licence).then(
    () => [],
    (error: unknown) => [
      `the cell licence could not be restored: ${error instanceof Error ? error.message : String(error)}`,
    ],
  )
  return restored.length === 0 ? run : { ...run, failures: [...run.failures, ...restored] }
}

function target(stack: Stack, input: TargetInput): Omit<Target, "surface" | "webui" | "engine"> {
  return {
    gatewayUrl: gatewayUrl(stack.state),
    upstreamUrl: `http://127.0.0.1:${input.scripted ? stack.state.ports.upstream : stack.state.ports.relay}`,
    controlToken: stack.state.secrets.controlToken,
    ownerPassword: stack.state.secrets.ownerPassword,
    defaultKey: input.defaultKey,
    presets: { ...input.consoleIds, ...modelPresets(input.configIds) },
    models: input.models,
    scripted: input.scripted,
    maxTokens: input.maxTokens,
  }
}

export function skippedBot(item: Planned, bot: BotLaneRuntime): Result | null {
  if (item.surface !== "bot" || bot.availability.available) return null
  return { ...baseResult(item), verdict: "skipped", failures: [bot.availability.reason] }
}

export type NeedProbe = (need: ControlCase.Need) => NeedCheck

export function skippedNeeds(item: Planned, needs: NeedProbe): Result | null {
  const reason = unmetNeed(item.spec.needs, needs)
  return reason === null ? null : { ...baseResult(item), verdict: "skipped", failures: [reason] }
}

export async function withDeterministicSetup<T>(
  base: Omit<Result, "verdict" | "failures">,
  prepare: () => Promise<T>,
  execute: (target: T) => Promise<CaseRun>,
): Promise<Result> {
  let target: T
  try {
    target = await prepare()
  } catch (error) {
    const failure =
      error instanceof GatewayHealthTimeout
        ? "fixture setup failed: the gateway did not become healthy before the case ran"
        : "fixture setup failed while preparing the gateway or client; see the isolated stack logs"
    return { ...base, verdict: "fail", failures: [failure] }
  }
  const { failures } = await execute(target)
  return { ...base, verdict: verdictFor(failures.length === 0, base.knownGap ?? undefined), failures }
}

async function runDeterministic(
  stack: Stack,
  client: ConsoleClient,
  items: readonly Planned[],
  cache: ResultCache,
  options: RunOptions,
  bot: BotLaneRuntime,
  needs: NeedProbe,
): Promise<void> {
  if (items.length === 0) return
  const provisioned = await ensureScriptedModels(client, stack.state)
  const models = provisioned.refs
  const consoleIds = await consolePresets(client)
  const roleId = consoleIds.userRoleId ?? (await userRoleId(client))
  const defaultKey = await createIntegrationKey(client, roleId, Object.values(models))
  const scripted = target(stack, {
    defaultKey,
    consoleIds,
    configIds: provisioned.configIds,
    models,
    scripted: true,
    maxTokens: DETERMINISTIC_MAX_TOKENS,
  })
  const surfaces = callers(stack)
  for (const item of byGatewayEnv(stack, items)) {
    const skipped = skippedBot(item, bot) ?? skippedNeeds(item, needs)
    if (skipped !== null) {
      options.onResult(skipped)
      continue
    }
    const result = await withDeterministicSetup(
      baseResult(item),
      async () => {
        await useGateway(stack, item.cell, caseGatewayEnv(stack, item.spec))
        return surfaces.forItem(item)
      },
      (via) =>
        executePrepared(stack, item, {
          client,
          spec: item.spec,
          expectation: item.expectation,
          target: { ...scripted, ...via },
          hooks: caseHooks({
            stack,
            client,
            cell: item.cell,
            spec: item.spec,
            roleId,
            models: Object.values(models),
            engineAgent: ENGINE_PERSONA,
            bot,
          }),
        }),
    )
    if (result.verdict === "pass") cache.recordPass(item.key, "deterministic", new Date())
    options.onResult(result)
  }
}

async function runLiveItem(
  stack: Stack,
  client: ConsoleClient,
  item: Planned,
  roleId: string,
  apiKey: string,
  options: RunOptions,
  surfaces: Callers,
): Promise<Pick<Result, "verdict" | "failures" | "rate" | "latencyMs"> | null> {
  const block = item.spec.live
  if (item.provider === null || block === undefined) return null
  await useGateway(stack, item.cell, caseGatewayEnv(stack, item.spec))
  const { ref, configId } = await ensureLiveModel(client, stack.state, item.provider, apiKey)
  const embedding = usesEmbeddings(item.spec)
    ? await ensureLiveEmbeddingModel(client, stack.state, item.provider, apiKey)
    : null
  const defaultKey = await createIntegrationKey(client, roleId, embedding === null ? [ref] : [ref, embedding])
  const live = target(stack, {
    defaultKey,
    consoleIds: { ...(await consolePresets(client)), userRoleId: roleId },
    configIds: { primary: configId, advisor: configId, thinking: configId },
    models: {
      primary: ref,
      advisor: ref,
      thinking: ref,
      ...(embedding === null ? {} : { [EMBEDDING_MODEL_KEY]: embedding }),
    },
    scripted: false,
    maxTokens: block.maxTokens,
  })
  const runs = options.preCommit ? block.preCommitRuns : block.runs
  const attempts = []
  for (let index = 0; index < runs; index += 1) {
    const via = await surfaces.forItem(item)
    attempts.push(
      await executePrepared(stack, item, {
        client,
        spec: item.spec,
        expectation: item.expectation,
        target: { ...live, ...via },
        hooks: caseHooks({
          stack,
          client,
          cell: item.cell,
          spec: item.spec,
          roleId,
          models: [ref],
          engineAgent: ENGINE_PERSONA,
          bot: UNAVAILABLE,
        }),
      }),
    )
  }
  const rate = passRate(attempts.filter((attempt) => attempt.failures.length === 0).length, runs)
  const durations = attempts.flatMap((attempt) => (attempt.outcome === null ? [] : [attempt.outcome.durationMs]))
  const verdict = verdictFor(meetsThreshold(rate, block.minPassRate), ControlCase.knownGapOn(item.spec))
  return {
    verdict,
    failures: verdict === "pass" ? [] : [...new Set(attempts.flatMap((attempt) => attempt.failures))],
    rate,
    latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
  }
}

async function runLive(
  stack: Stack,
  client: ConsoleClient,
  items: readonly Planned[],
  cache: ResultCache,
  options: RunOptions,
  needs: NeedProbe,
): Promise<void> {
  if (items.length === 0) return
  const roleId = await userRoleId(client)
  const surfaces = callers(stack)
  for (const item of byGatewayEnv(stack, items)) {
    const unmet = skippedNeeds(item, needs)
    if (unmet !== null) {
      options.onResult(unmet)
      continue
    }
    const providerKey = item.provider === null ? undefined : options.liveKeys[item.provider]
    if (providerKey === undefined) {
      options.onResult({
        ...baseResult(item),
        verdict: "fail",
        failures: [`no ${item.provider ?? "live"} test key is set`],
      })
      continue
    }
    const outcome = await runLiveItem(stack, client, item, roleId, providerKey, options, surfaces)
    if (outcome === null) continue
    if (outcome.verdict === "pass") cache.recordPass(item.key, "live", new Date())
    options.onResult({ ...baseResult(item), ...outcome })
  }
}

export async function runCells(stack: Stack, options: RunOptions): Promise<{ readonly started: boolean }> {
  const cache = new ResultCache(join(stack.dir, "cache"))
  const planned = plan(stack.repoRoot, options)
  const toRun = planned.filter((item) => {
    const cached =
      options.useCache && ControlCase.knownGapOn(item.spec) === undefined && cache.hasPass(item.key, new Date())
    if (cached) options.onResult({ ...baseResult(item), verdict: "cached", failures: [] })
    return !cached
  })
  if (toRun.length === 0) return { started: false }
  const cells = cellsOf(options.packs, options.cellFilter)
  const specs = toRun.map((item) => item.spec)
  const extension = neededExtension(specs)
  if (extension) {
    const issues = extensionBlockIssues(await loadStackExtension(stack.repoRoot), specs)
    if (issues.length > 0) throw new Error(`invalid case extension blocks:\n${issues.join("\n")}`)
  }
  const client = await up(stack, cells, { fakes: neededFakes(specs), extension })
  const fakeMcpServers = options.packs.flatMap((pack) =>
    pack.cases.flatMap((spec) => Object.keys(spec.mcp?.servers ?? {})),
  )
  const declarativePlugins = options.packs.flatMap((pack) =>
    pack.cases.flatMap((spec) => spec.request?.declarativePluginNames ?? []),
  )
  await ensurePersona(client, [
    ...mergeContributions(options.packs.map((pack) => pack.contributes)).personaTools,
    ...mcpToolGlobs(fakeMcpServers),
    ...pluginToolGlobs(declarativePlugins),
  ])
  if (toRun.some((item) => item.surface === "engine")) await ensureEnginePersona(client)
  const bot = toRun.some((item) => item.surface === "bot")
    ? await loadBotLaneRuntime(stack, client, options.preCommit)
    : UNAVAILABLE
  const needs = hostNeeds(stack.dir, stack.repoRoot, options.preCommit)
  for (const cell of cells) {
    const forCell = toRun.filter((item) => item.cell.id === cell.id)
    if (forCell.length === 0) continue
    if (forCell.some((item) => item.spec.needs.length > 0)) ensureEngineHelpers(stack, cell)
    await setLicence(client, stack.state, cell.licence)
    await runDeterministic(
      stack,
      client,
      forCell.filter((item) => item.lane === "deterministic"),
      cache,
      options,
      bot,
      needs,
    )
    await runLive(
      stack,
      client,
      forCell.filter((item) => item.lane === "live"),
      cache,
      options,
      needs,
    )
  }
  return { started: true }
}
