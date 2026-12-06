import { z } from "zod"
import { HeaderCheck } from "../case/header-check"
import { durationMs } from "../case/duration"
import { rememberSecret, renderText, renderValue, type RenderScope } from "../case/render"
import { ControlCase } from "../case/schema"
import { type ApiResult, bodyErrorCode, ConsoleClient, OWNER_EMAIL } from "../stack/console-client"
import { ANONYMOUS_ACTOR, type AuditReader, auditFailures, newRows } from "./audit"
import { bodyFailures, captureInto } from "./checks"
import { loopbackSource } from "../stack/loopback-http"
import { SIGN_IN_LIMIT_DEPS, SIGN_IN_LIMITED_STATUS, withinSignInLimit } from "../stack/sign-in-limit"
import type { Principals } from "./principals"
import type { BotStepInput } from "../bot/lane"

export type StepContext = {
  readonly owner: ConsoleClient
  readonly consoleUrl: string
  readonly cell: string
  readonly scope: RenderScope
  readonly principals: Principals | null
  readonly audit: AuditReader
  readonly ownerAppToken: () => Promise<string>
  readonly refresh: (target: ControlCase.RefreshStep["refresh"]) => Promise<void>
  readonly clock: (advanceMs: number) => Promise<void>
  readonly sleep: (ms: number) => Promise<void>
  readonly engine: EngineCaller | null
  readonly engineFile?: ((path: string) => Promise<string | null>) | null
  readonly engineFileChange?: ((step: ControlCase.EngineFileStep) => Promise<string[]>) | null
  readonly gateway: GatewayCaller | null
  readonly keyGateway?: KeyGatewayCaller | null
  readonly deactivateLicence?: (() => Promise<void>) | null
  readonly communityLicence?: (() => Promise<void>) | null
  readonly deviceRoutes?: ((state: ControlCase.ConsoleDeviceRoutesStep["consoleDeviceRoutes"]) => Promise<void>) | null
  readonly rotateRecoveryKey?: (() => Promise<string>) | null
  readonly bot: BotActor | null
}

export type EngineStepCall = {
  readonly method: ControlCase.EngineStep["engine"]
  readonly path: string
  readonly body: unknown
}

export type EngineCaller = (call: EngineStepCall) => Promise<{ readonly status: number; readonly body: unknown }>

export type KeyGatewayCaller = (
  key: string,
  method: ControlCase.GatewayStep["gateway"],
  path: string,
  body: unknown,
) => Promise<{ readonly status: number; readonly body: unknown; readonly errorCode: string | null }>

export type BotActor = (step: BotStepInput) => Promise<readonly string[]>

export type GatewayCaller = (
  as: string,
  method: ControlCase.GatewayStep["gateway"],
  path: string,
  body: unknown,
) => Promise<{ readonly status: number; readonly body: unknown; readonly errorCode: string | null }>

export function appliesTo(step: { readonly cells?: readonly string[] }, cell: string): boolean {
  return step.cells === undefined || step.cells.includes(cell) || step.cells.includes(ControlCase.WILDCARD_CELL)
}

export const ANONYMOUS_SOURCE = loopbackSource("conformance-anonymous-caller")

type Sender = { readonly client: ConsoleClient; readonly bearer: string | undefined }

async function senderFor(step: ControlCase.ConsoleStep, context: StepContext): Promise<Sender> {
  if (step.as === ControlCase.ANONYMOUS)
    return { client: new ConsoleClient(context.consoleUrl, ANONYMOUS_SOURCE), bearer: undefined }
  if (step.as === ControlCase.OWNER) {
    if (step.auth === "session") return { client: context.owner, bearer: undefined }
    return { client: new ConsoleClient(context.consoleUrl), bearer: await context.ownerAppToken() }
  }
  if (context.principals === null) throw new Error(`the case acts as ${step.as} but declares no principals`)
  if (step.auth === "session") return { client: await context.principals.session(step.as), bearer: undefined }
  return { client: new ConsoleClient(context.consoleUrl), bearer: await context.principals.appToken(step.as) }
}

function rememberSessions(client: ConsoleClient, caller: string, scope: RenderScope): void {
  client.sessionSecrets().forEach((value, index) => rememberSecret(scope, `session:${caller}:${index}`, value))
}

function label(step: ControlCase.ConsoleStep): string {
  const token = step.auth === "bearer" && step.as !== ControlCase.ANONYMOUS ? " (app token)" : ""
  const who = step.as === ControlCase.OWNER && token === "" ? "" : ` as ${step.as}${token}`
  return `console ${step.method} ${step.path}${who}`
}

function captureFailures(step: ControlCase.ConsoleStep, result: ApiResult, scope: RenderScope): string[] {
  return captureInto(result.body, step.capture, scope, label(step))
}

function actorEmails(context: StepContext): (caller: string) => string | null {
  return (caller) => {
    if (caller === ControlCase.OWNER) return OWNER_EMAIL
    if (caller === ControlCase.ANONYMOUS) return ANONYMOUS_ACTOR
    if (context.principals === null) return null
    return context.principals.get(caller).email
  }
}

type Checked = { readonly failures: readonly string[]; readonly result: ApiResult | null }

const PASSWORD_PLACEHOLDER = /\{\{(owner:password|principal:[A-Za-z0-9_-]+\.password)\}\}/

export function isStepUp(step: Pick<ControlCase.ConsoleStep, "body" | "expectStatus">): boolean {
  return (
    !step.expectStatus.includes(SIGN_IN_LIMITED_STATUS) &&
    step.body !== undefined &&
    PASSWORD_PLACEHOLDER.test(JSON.stringify(step.body))
  )
}

async function sendStep(step: ControlCase.ConsoleStep, context: StepContext, sender: Sender): Promise<ApiResult> {
  const { scope } = context
  const send = () =>
    sender.client.call(
      step.method,
      renderText(step.path, scope),
      step.body === undefined ? undefined : renderValue(step.body, scope),
      {
        csrf: step.csrf,
        ...(sender.bearer === undefined ? {} : { bearer: sender.bearer }),
        ...(step.ifMatch === undefined ? {} : { ifMatch: step.ifMatch }),
        headers: renderHeaders(step.headers, scope),
      },
    )
  if (!isStepUp(step)) return send()
  return withinSignInLimit(
    `the step-up in ${label(step)}`,
    async () => {
      const result = await send()
      return { ...result, retryAfter: result.headers["retry-after"] ?? null }
    },
    { ...SIGN_IN_LIMIT_DEPS, sleep: context.sleep },
  )
}

async function callOnce(step: ControlCase.ConsoleStep, context: StepContext): Promise<Checked> {
  const { scope } = context
  const sender = await senderFor(step, context)
  const result = await sendStep(step, context, sender)
  rememberSessions(sender.client, step.as, context.scope)
  if (!step.expectStatus.includes(result.status)) {
    return {
      failures: [`${label(step)} answered ${result.status}: ${JSON.stringify(result.body).slice(0, 300)}`],
      result,
    }
  }
  const code =
    step.expectErrorCode !== undefined && result.errorCode !== step.expectErrorCode
      ? [`${label(step)} gave error code ${result.errorCode ?? "none"}, expected ${step.expectErrorCode}`]
      : []
  const body = bodyFailures(step.expectBody, result.body, scope).map((failure) => `${label(step)}: ${failure}`)
  const headers = HeaderCheck.failures(
    step.expectHeaders,
    result.headers,
    (text) => renderText(text, scope),
    `${label(step)}: `,
  )
  return { failures: [...code, ...body, ...headers], result }
}

function renderHeaders(headers: Readonly<Partial<Record<string, string>>>, scope: RenderScope): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, renderText(value, scope)]])),
  )
}

export async function poll(
  attempt: () => Promise<Checked>,
  until: ControlCase.Until | undefined,
  sleep: (ms: number) => Promise<void>,
  now: () => number = Date.now,
): Promise<Checked> {
  const first = await attempt()
  if (until === undefined || first.failures.length === 0) return first
  const deadline = now() + until.timeoutMs
  const retry = async (previous: Checked): Promise<Checked> => {
    if (now() >= deadline)
      return {
        ...previous,
        failures: previous.failures.map((failure) => `did not hold within ${until.timeoutMs} ms: ${failure}`),
      }
    await sleep(until.intervalMs)
    const next = await attempt()
    return next.failures.length === 0 ? next : retry(next)
  }
  return retry(first)
}

export async function runConsoleStep(step: ControlCase.ConsoleStep, context: StepContext): Promise<string[]> {
  const { scope } = context
  const before = step.expectAudit.length > 0 ? await context.audit() : []
  const checked = await poll(() => callOnce(step, context), step.until, context.sleep)
  if (checked.failures.length > 0 || checked.result === null) return [...checked.failures]
  const captured = captureFailures(step, checked.result, scope)
  const audited =
    step.expectAudit.length === 0
      ? []
      : auditFailures(step.expectAudit, newRows(before, await context.audit()), actorEmails(context), scope).map(
          (failure) => `${label(step)}: ${failure}`,
        )
  return [...captured, ...audited]
}

function engineLabel(step: ControlCase.EngineStep): string {
  return `engine ${step.engine} ${step.path}`
}

async function engineOnce(step: ControlCase.EngineStep, context: StepContext): Promise<Checked> {
  if (context.engine === null) return { failures: [`${engineLabel(step)}: no engine is running`], result: null }
  const read = await context.engine({
    method: step.engine,
    path: renderText(step.path, context.scope),
    body: step.body === undefined ? undefined : renderValue(step.body, context.scope),
  })
  const errorCode = bodyErrorCode(read.body)
  const result: ApiResult = {
    status: read.status,
    body: read.body,
    location: null,
    errorCode,
    headers: HeaderCheck.NONE,
  }
  if (!step.expectStatus.includes(read.status))
    return {
      failures: [`${engineLabel(step)} answered ${read.status}: ${JSON.stringify(read.body).slice(0, 300)}`],
      result,
    }
  const code =
    step.expectErrorCode !== undefined && errorCode !== step.expectErrorCode
      ? [`${engineLabel(step)} gave error code ${errorCode ?? "none"}, expected ${step.expectErrorCode}`]
      : []
  const body = bodyFailures(step.expectBody, read.body, context.scope).map(
    (failure) => `${engineLabel(step)}: ${failure}`,
  )
  return { failures: [...code, ...body], result }
}

export async function runEngineStep(step: ControlCase.EngineStep, context: StepContext): Promise<string[]> {
  const checked = await poll(() => engineOnce(step, context), step.until, context.sleep)
  if (checked.failures.length > 0 || checked.result === null) return [...checked.failures]
  return captureInto(checked.result.body, step.capture, context.scope, engineLabel(step))
}

export async function runEngineFileStep(step: ControlCase.EngineFileStep, context: StepContext): Promise<string[]> {
  const label = `engine file ${step.engineFile}`
  if (context.engineFile === undefined || context.engineFile === null) return [`${label}: no engine is running`]
  const text = await context.engineFile(step.engineFile)
  if (text === null) return [`${label} does not exist`]
  const missing = step.includes
    .filter((needle) => !text.includes(renderText(needle, context.scope)))
    .map((needle) => `${label} does not include ${JSON.stringify(needle)}`)
  const present = step.excludes
    .filter((needle) => text.includes(renderText(needle, context.scope)))
    .map((needle) => `${label} includes ${JSON.stringify(needle)}`)
  if (missing.length + present.length > 0 || (step.remove === undefined && step.jsonSet === undefined))
    return [...missing, ...present]
  if (context.engineFileChange === undefined || context.engineFileChange === null)
    return [`${label}: no engine is running to change it`]
  return context.engineFileChange(step)
}

function formLabel(step: ControlCase.FormStep): string {
  return `form ${step.form}${step.as === ControlCase.OWNER ? "" : ` as ${step.as}`}`
}

async function formClient(step: ControlCase.FormStep, context: StepContext): Promise<ConsoleClient> {
  if (step.as === ControlCase.OWNER) return context.owner
  if (context.principals === null) throw new Error(`the case acts as ${step.as} but declares no principals`)
  return context.principals.session(step.as)
}

const ActionReply = z
  .object({ type: z.string(), status: z.number().int().optional(), data: z.unknown().optional() })
  .passthrough()

export function formReplyFailures(
  step: ControlCase.FormStep,
  result: ApiResult,
  render: (text: string) => string,
): string[] {
  const reply = ActionReply.safeParse(result.body)
  if (!reply.success)
    return [
      `${formLabel(step)} answered ${result.status} without an action reply: ${JSON.stringify(result.body).slice(0, 300)}`,
    ]
  const status = reply.data.status ?? result.status
  const data = JSON.stringify(reply.data.data ?? null)
  const type =
    reply.data.type === step.expectType
      ? []
      : [
          `${formLabel(step)} answered ${reply.data.type} (${status}), expected ${step.expectType}: ${data.slice(0, 300)}`,
        ]
  const statuses =
    step.expectStatus === undefined || step.expectStatus.includes(status)
      ? []
      : [`${formLabel(step)} answered status ${status}, expected ${step.expectStatus.join(" or ")}`]
  const missing = step.expectDataIncludes
    .map(render)
    .filter((text) => !data.includes(text))
    .map((text) => `${formLabel(step)} reply does not include ${JSON.stringify(text)}`)
  return [...type, ...statuses, ...missing]
}

export async function runFormStep(step: ControlCase.FormStep, context: StepContext): Promise<string[]> {
  const { scope } = context
  const before = step.expectAudit.length > 0 ? await context.audit() : []
  const client = await formClient(step, context)
  const [page = "", name = ""] = step.form.split("?/")
  const fields = Object.fromEntries(Object.entries(step.fields).map(([key, value]) => [key, renderText(value, scope)]))
  const result = await client.action(page, name, fields)
  rememberSessions(client, step.as, scope)
  const failures = formReplyFailures(step, result, (text) => renderText(text, scope))
  if (failures.length > 0 || step.expectAudit.length === 0) return failures
  return auditFailures(step.expectAudit, newRows(before, await context.audit()), actorEmails(context), scope).map(
    (failure) => `${formLabel(step)}: ${failure}`,
  )
}

function gatewayLabel(step: ControlCase.GatewayStep): string {
  const caller =
    step.key !== undefined ? ` with key ${step.key}` : step.as === ControlCase.OWNER ? "" : ` as ${step.as}`
  return `gateway ${step.gateway} ${step.path}${caller}`
}

type GatewayStepReply = { readonly status: number; readonly body: unknown; readonly errorCode: string | null }

function sendGatewayStep(step: ControlCase.GatewayStep, context: StepContext): Promise<GatewayStepReply> | string {
  const { scope } = context
  const path = renderText(step.path, scope)
  const body = step.body === undefined ? undefined : renderValue(step.body, scope)
  if (step.key !== undefined) {
    const keyGateway = context.keyGateway ?? null
    if (keyGateway === null) return "no integration key caller is available"
    return keyGateway(step.key, step.gateway, path, body)
  }
  if (context.gateway === null) return "no WebUI caller is signed in"
  return context.gateway(step.as, step.gateway, path, body)
}

async function gatewayOnce(step: ControlCase.GatewayStep, context: StepContext): Promise<Checked> {
  const { scope } = context
  const sent = sendGatewayStep(step, context)
  if (typeof sent === "string") return { failures: [`${gatewayLabel(step)}: ${sent}`], result: null }
  const reply = await sent
  const result: ApiResult = { ...reply, location: null, headers: HeaderCheck.NONE }
  if (!step.expectStatus.includes(reply.status))
    return {
      failures: [`${gatewayLabel(step)} answered ${reply.status}: ${JSON.stringify(reply.body).slice(0, 300)}`],
      result,
    }
  const code =
    step.expectErrorCode !== undefined && reply.errorCode !== step.expectErrorCode
      ? [`${gatewayLabel(step)} gave error code ${reply.errorCode ?? "none"}, expected ${step.expectErrorCode}`]
      : []
  const body = bodyFailures(step.expectBody, reply.body, scope).map((failure) => `${gatewayLabel(step)}: ${failure}`)
  return { failures: [...code, ...body], result }
}

export async function runGatewayStep(step: ControlCase.GatewayStep, context: StepContext): Promise<string[]> {
  const checked = await poll(() => gatewayOnce(step, context), step.until, context.sleep)
  if (checked.failures.length > 0 || checked.result === null) return [...checked.failures]
  return captureInto(checked.result.body, step.capture, context.scope, gatewayLabel(step))
}

async function changeLicence(step: ControlCase.LicenceStep, context: StepContext): Promise<string[]> {
  const change = (step.licence === "community" ? context.communityLicence : context.deactivateLicence) ?? null
  if (change === null) return [`licence ${step.licence}: this run cannot change the licence`]
  try {
    await change()
    return []
  } catch (error) {
    return [`licence ${step.licence}: ${error instanceof Error ? error.message : String(error)}`]
  }
}

async function advanceClock(step: ControlCase.ClockStep, context: StepContext): Promise<string[]> {
  const ms = durationMs(step.clock.advance)
  if (ms === null) return [`clock ${step.clock.advance}: not a duration`]
  try {
    await context.clock(ms)
    return []
  } catch (error) {
    return [`clock ${step.clock.advance}: ${error instanceof Error ? error.message : String(error)}`]
  }
}

export async function runBotStep(step: ControlCase.BotStep, context: StepContext): Promise<string[]> {
  if (context.bot === null) return [`bot ${step.bot}: no bot host is running for this case`]
  const rendered = Object.fromEntries(
    Object.entries(step.with).map(([name, value]) => [name, renderValue(value, context.scope)]),
  )
  const before = step.expectAudit.length > 0 ? await context.audit() : []
  const acted = await context.bot({ action: step.bot, with: rendered })
  const audited =
    acted.length > 0 || step.expectAudit.length === 0
      ? []
      : auditFailures(step.expectAudit, newRows(before, await context.audit()), actorEmails(context), context.scope)
  return [...acted, ...audited].map((failure) => `bot ${step.bot}: ${failure}`)
}

export async function setDeviceRoutes(
  step: ControlCase.ConsoleDeviceRoutesStep,
  context: StepContext,
): Promise<string[]> {
  const label = `console device routes ${step.consoleDeviceRoutes}`
  if (context.deviceRoutes === undefined || context.deviceRoutes === null)
    return [`${label}: this stack cannot take the console device routes down`]
  try {
    await context.deviceRoutes(step.consoleDeviceRoutes)
    return []
  } catch (error) {
    return [`${label}: ${error instanceof Error ? error.message : String(error)}`]
  }
}

export async function rotateRecovery(context: StepContext): Promise<string[]> {
  if (context.rotateRecoveryKey === undefined || context.rotateRecoveryKey === null)
    return ["recovery key rotation: this stack cannot sign a recovery key rotation"]
  try {
    const kid = await context.rotateRecoveryKey()
    context.scope.captures.set(ControlCase.RECOVERY_KID_CAPTURE, kid)
    return []
  } catch (error) {
    return [`recovery key rotation: ${error instanceof Error ? error.message : String(error)}`]
  }
}

export async function runSteps(steps: readonly ControlCase.Step[], context: StepContext): Promise<string[]> {
  const failures: string[] = []
  for (const step of steps) {
    if (!appliesTo(step, context.cell)) continue
    if (ControlCase.isConsoleStep(step) || ControlCase.isEngineStep(step)) {
      const found = ControlCase.isConsoleStep(step)
        ? await runConsoleStep(step, context)
        : await runEngineStep(step, context)
      failures.push(...found)
      if (found.length > 0 && step.capture.length > 0) break
      continue
    }
    if (ControlCase.isFormStep(step)) {
      const found = await runFormStep(step, context)
      failures.push(...found)
      if (found.length > 0) break
      continue
    }
    if (ControlCase.isGatewayStep(step)) {
      const found = await runGatewayStep(step, context)
      failures.push(...found)
      if (found.length > 0 && step.capture.length > 0) break
      continue
    }
    if (ControlCase.isBotStep(step)) {
      const found = await runBotStep(step, context)
      failures.push(...found)
      if (found.length > 0) break
      continue
    }
    if (ControlCase.isEngineFileStep(step)) {
      failures.push(...(await runEngineFileStep(step, context)))
      continue
    }
    if ("refresh" in step) {
      await context.refresh(step.refresh)
      continue
    }
    if (ControlCase.isClockStep(step)) {
      const failed = await advanceClock(step, context)
      failures.push(...failed)
      if (failed.length > 0) break
      continue
    }
    if (ControlCase.isRecoveryKeyStep(step)) {
      const failed = await rotateRecovery(context)
      failures.push(...failed)
      if (failed.length > 0) break
      continue
    }
    if (ControlCase.isConsoleDeviceRoutesStep(step)) {
      const failed = await setDeviceRoutes(step, context)
      failures.push(...failed)
      if (failed.length > 0) break
      continue
    }
    if (ControlCase.isLicenceStep(step)) {
      const failed = await changeLicence(step, context)
      failures.push(...failed)
      if (failed.length > 0) break
      continue
    }
    await context.sleep(step.waitMs)
  }
  return failures
}
