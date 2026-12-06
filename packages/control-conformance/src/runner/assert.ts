import { HeaderCheck } from "../case/header-check"
import type { ControlCase } from "../case/schema"
import { renderText, type RenderScope } from "../case/render"
import type { JournalEntry } from "../upstream/server"
import type { Outcome, PriorSend } from "./outcome"
import { reportMarker } from "./report-marker"

const INTEGRATION_KEY = /igk_[A-Za-z0-9_-]{8,}/g
const ENROLMENT_TOKEN = /egt_[0-9a-fA-F-]{8,}\.[A-Za-z0-9_-]{8,}/g
const SIGNED_TOKEN = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/g

function upstreamText(upstream: readonly JournalEntry[], includeAuxiliary: boolean): string {
  return upstream
    .filter((entry) => includeAuxiliary || !entry.auxiliary)
    .map((entry) => entry.body)
    .join("\n")
}

function expectedCodes(expected: ControlCase.Expectation["errorCode"]): readonly string[] {
  if (expected === undefined) return []
  return typeof expected === "string" ? [expected] : expected
}

export const OUTCOME_FIELDS = [
  "status",
  "errorCode",
  "replyIncludes",
  "replyExcludes",
  "toolCalls",
  "toolCallsExclude",
  "upstreamRequests",
  "upstreamIncludes",
  "upstreamExcludes",
  "toolsFailed",
  "toolsSucceeded",
  "toolsNeverRun",
  "approvalsRequested",
  "approvalOffers",
  "approvalRefusals",
  "secretBlocked",
  "secretDetected",
  "secretFindingKinds",
  "expectHeaders",
  "priorStatuses",
  "embeddings",
] as const satisfies readonly (keyof ControlCase.Expectation)[]

export function outcomeFieldsSet(expectation: ControlCase.Expectation): string[] {
  return OUTCOME_FIELDS.filter((field) => {
    const value: unknown = expectation[field]
    return Array.isArray(value) ? value.length > 0 : value !== undefined
  })
}

export const JOURNAL_FIELDS = [
  "upstreamRequests",
  "upstreamIncludes",
  "upstreamExcludes",
] as const satisfies readonly (typeof OUTCOME_FIELDS)[number][]

const journalField = (field: string): boolean => (JOURNAL_FIELDS as readonly string[]).includes(field)

export function uncheckedWithoutRequest(expectation: ControlCase.Expectation): string[] {
  const fields = outcomeFieldsSet(expectation).filter((field) => !journalField(field))
  return fields.length === 0
    ? []
    : [
        `the case sends no chat request, so nothing can check ${fields.join(", ")}; only mcpCalls, webRequests, engineFiles and the provider journal checks (${JOURNAL_FIELDS.join(", ")}) hold without one`,
      ]
}

export function journalFailures(
  expectation: ControlCase.Expectation,
  upstream: readonly JournalEntry[],
  scope: RenderScope,
): string[] {
  const render = (text: string) => renderText(text, scope)
  const shown = (text: string) => JSON.stringify(redactForReport(text, scope))
  const turns = upstream.filter((entry) => !entry.auxiliary).length
  const counted =
    expectation.upstreamRequests !== undefined && turns !== expectation.upstreamRequests
      ? [`the provider received ${turns} request(s), expected ${expectation.upstreamRequests}`]
      : []
  const turnsSent = upstreamText(upstream, false)
  const everythingSent = upstreamText(upstream, true)
  const missing = expectation.upstreamIncludes
    .map(render)
    .filter((needle) => !turnsSent.includes(needle))
    .map((needle) => `the provider never received ${shown(needle)}`)
  const leaked = expectation.upstreamExcludes
    .map(render)
    .filter((needle) => everythingSent.includes(needle))
    .map((needle) => `the provider received ${shown(needle)}`)
  return [...counted, ...missing, ...leaked]
}

export function checkExpectation(expectation: ControlCase.Expectation, outcome: Outcome, scope: RenderScope): string[] {
  const failures: string[] = []
  const render = (text: string) => renderText(text, scope)
  const shown = (text: string) => JSON.stringify(redactForReport(text, scope))
  if (expectation.status !== undefined && !expectation.status.includes(outcome.status)) {
    failures.push(
      `status ${outcome.status}${outcome.errorCode === null ? "" : ` (${outcome.errorCode})`}, expected ${expectation.status.join(" or ")}`,
    )
  }
  const codes = expectedCodes(expectation.errorCode)
  if (codes.length > 0 && (outcome.errorCode === null || !codes.includes(outcome.errorCode))) {
    failures.push(`error code ${outcome.errorCode ?? "none"}, expected ${codes.join(" or ")}`)
  }
  for (const needle of expectation.replyIncludes.map(render)) {
    if (!outcome.reply.includes(needle)) failures.push(`reply is missing ${shown(needle)}`)
  }
  for (const needle of expectation.replyExcludes.map(render)) {
    if (outcome.reply.includes(needle)) failures.push(`reply contains ${shown(needle)}`)
  }
  if (expectation.toolCalls !== undefined && outcome.toolCalls.length !== expectation.toolCalls) {
    failures.push(`${outcome.toolCalls.length} tool call(s) reached the client, expected ${expectation.toolCalls}`)
  }
  for (const needle of expectation.toolCallsExclude.map(render)) {
    if (outcome.toolCalls.some((call) => call.name.includes(needle) || call.arguments.includes(needle))) {
      failures.push(`a tool call reaching the client contains ${shown(needle)}`)
    }
  }
  return [
    ...failures,
    ...journalFailures(expectation, outcome.upstream, scope),
    ...HeaderCheck.failures(expectation.expectHeaders, outcome.headers, render, "response "),
    ...priorFailures(expectation, outcome.prior),
    ...embeddingFailures(expectation, outcome),
    ...engineFailures(expectation, outcome),
  ]
}

function describeSend(send: PriorSend): string {
  return `${send.status}${send.errorCode === null ? "" : ` (${send.errorCode})`}`
}

export function priorFailures(expectation: ControlCase.Expectation, prior: readonly PriorSend[]): string[] {
  if (expectation.priorStatuses !== undefined) {
    const seen = prior.map((send) => send.status)
    const wanted = expectation.priorStatuses
    const same = seen.length === wanted.length && seen.every((status, index) => status === wanted[index])
    return same
      ? []
      : [
          `the earlier requests answered ${prior.map(describeSend).join(", ") || "nothing"}, expected ${wanted.join(", ") || "none"}`,
        ]
  }
  return prior.flatMap((send, index) => {
    const accepted =
      send.expected === null ? send.status >= 200 && send.status < 300 : send.expected.includes(send.status)
    if (accepted) return []
    const wanted = send.expected === null ? "a success" : send.expected.join(" or ")
    return [`earlier request ${index + 1} answered ${describeSend(send)}, expected ${wanted}`]
  })
}

function embeddingFailures(expectation: ControlCase.Expectation, outcome: Outcome): string[] {
  if (expectation.embeddings === undefined || outcome.embeddings === expectation.embeddings) return []
  return [`the reply carried ${outcome.embeddings ?? "no"} embedding(s), expected ${expectation.embeddings}`]
}

function engineFailures(expectation: ControlCase.Expectation, outcome: Outcome): string[] {
  const { tools, approvals, approvalOffers, approvalRefusals, secretBlocked, secretFindings, turnError, problems } =
    outcome.engine
  const ended =
    turnError !== null && expectation.errorCode === undefined
      ? [`the engine turn ended with ${turnError}, which the case does not expect`]
      : []
  const failed = expectation.toolsFailed.flatMap(({ name, failure }) =>
    tools.some((tool) => tool.name === name && tool.failure === failure)
      ? []
      : [`the engine did not fail ${name} with ${failure} (saw ${describeTools(tools)})`],
  )
  const succeeded = expectation.toolsSucceeded.flatMap((name) =>
    tools.some((tool) => tool.name === name && tool.succeeded)
      ? []
      : [`the engine did not run ${name} (saw ${describeTools(tools)})`],
  )
  const neverRun = expectation.toolsNeverRun.flatMap((name) => {
    const calls = tools.filter((tool) => tool.name === name)
    if (calls.length === 0) return [`the model never asked for ${name}, so the control was not exercised`]
    return calls.some((tool) => tool.succeeded) ? [`the engine ran ${name}, which the control should stop`] : []
  })
  const asked =
    expectation.approvalsRequested !== undefined && approvals !== expectation.approvalsRequested
      ? [`the engine asked for ${approvals} approval(s), expected ${expectation.approvalsRequested}`]
      : []
  const secret =
    expectation.secretBlocked !== undefined && secretBlocked !== expectation.secretBlocked
      ? [`the engine ${secretBlocked ? "blocked" : "did not block"} a secret, expected the opposite`]
      : []
  return [
    ...problems,
    ...ended,
    ...failed,
    ...succeeded,
    ...neverRun,
    ...asked,
    ...offerFailures(expectation, approvalOffers),
    ...refusalFailures(expectation, approvalRefusals),
    ...secret,
    ...findingFailures(expectation, secretFindings),
  ]
}

export function findingFailures(expectation: ControlCase.Expectation, findings: readonly string[] | null): string[] {
  const detected = findings !== null
  const reported =
    expectation.secretDetected !== undefined && detected !== expectation.secretDetected
      ? [`the engine ${detected ? "reported" : "did not report"} a secret finding, expected the opposite`]
      : []
  const missing = expectation.secretFindingKinds
    .filter((kind) => !(findings ?? []).includes(kind))
    .map((kind) => `the engine reported no ${kind} finding (saw ${JSON.stringify(findings ?? [])})`)
  return [...reported, ...missing]
}

export function offerFailures(
  expectation: ControlCase.Expectation,
  offers: readonly { readonly sessionApproval: boolean; readonly alwaysPatterns: readonly string[] }[],
): string[] {
  const wanted = expectation.approvalOffers
  if (wanted === undefined) return []
  if (wanted.length !== offers.length)
    return [`the engine offered ${offers.length} approval(s), expected ${wanted.length}`]
  return wanted.flatMap((want, index) => {
    const seen = offers[index]
    if (seen === undefined) return []
    const session =
      want.sessionApproval !== undefined && want.sessionApproval !== seen.sessionApproval
        ? [`approval ${index + 1} ${seen.sessionApproval ? "offered" : "did not offer"} a session approval`]
        : []
    const always =
      want.alwaysPatterns !== undefined && !Bun.deepEquals([...seen.alwaysPatterns], want.alwaysPatterns)
        ? [
            `approval ${index + 1} offered always patterns ${JSON.stringify(seen.alwaysPatterns)}, expected ${JSON.stringify(want.alwaysPatterns)}`,
          ]
        : []
    return [...session, ...always]
  })
}

export function refusalFailures(expectation: ControlCase.Expectation, refusals: readonly string[]): string[] {
  const wanted = expectation.approvalRefusals
  if (wanted === undefined || Bun.deepEquals([...refusals], wanted)) return []
  return [`the engine refused the approval replies ${JSON.stringify(refusals)}, expected ${JSON.stringify(wanted)}`]
}

function describeTools(
  tools: readonly { readonly name: string; readonly succeeded: boolean; readonly failure: string | null }[],
): string {
  if (tools.length === 0) return "no tool calls"
  return tools.map((tool) => `${tool.name}:${tool.succeeded ? "succeeded" : (tool.failure ?? "pending")}`).join(", ")
}

export function redactForReport(text: string, scope: RenderScope): string {
  const withoutSynthetic = [...scope.synthetic].reduce(
    (current, [name, value]) => current.split(value).join(reportMarker(`synthetic:${name}`)),
    text,
  )
  const withoutSecrets = [...scope.secrets]
    .filter(([, value]) => value.length >= 8)
    .reduce((current, [name, value]) => current.split(value).join(reportMarker(`secret:${name}`)), withoutSynthetic)
  return withoutSecrets
    .replace(INTEGRATION_KEY, "<integration-key>")
    .replace(SIGNED_TOKEN, "<signed-token>")
    .replace(ENROLMENT_TOKEN, "<enrolment-token>")
}
