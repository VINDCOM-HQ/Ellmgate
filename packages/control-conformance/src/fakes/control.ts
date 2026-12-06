import { z } from "zod"
import type { ControlCase } from "../case/schema"
import { CONTROL_HEADER } from "../upstream/server"
import { FakeScript } from "./schema"

export type FakeEndpoint = { readonly base: string; readonly controlToken: string; readonly caFile: string | null }

export type FakeJournals = {
  readonly mcp: readonly FakeScript.McpCall[]
  readonly web: readonly FakeScript.WebRequest[]
}

export const NO_FAKE_JOURNALS: FakeJournals = { mcp: [], web: [] }

async function control(endpoint: FakeEndpoint, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${endpoint.base}/__control/${path}`, {
    ...init,
    headers: { [CONTROL_HEADER]: endpoint.controlToken, "content-type": "application/json" },
    signal: AbortSignal.timeout(10_000),
    ...(endpoint.caFile === null ? {} : { tls: { ca: Bun.file(endpoint.caFile) } }),
  })
}

export async function loadFake(endpoint: FakeEndpoint, script: unknown, what: string): Promise<void> {
  const reset = await control(endpoint, "reset", { method: "POST" })
  if (reset.status !== 204) throw new Error(`the fake ${what} could not be reset (${reset.status})`)
  const loaded = await control(endpoint, "script", { method: "POST", body: JSON.stringify(script) })
  if (loaded.status !== 204) throw new Error(`the fake ${what} refused its script (${loaded.status})`)
}

async function journal<T>(endpoint: FakeEndpoint, schema: z.ZodType<{ entries: T[] }>, what: string): Promise<T[]> {
  const response = await control(endpoint, "journal")
  if (response.status !== 200) throw new Error(`the fake ${what} journal answered ${response.status}`)
  return schema.parse(await response.json()).entries
}

export async function readJournals(endpoints: {
  readonly mcp: FakeEndpoint | null
  readonly web: FakeEndpoint | null
}): Promise<FakeJournals> {
  return {
    mcp: endpoints.mcp === null ? [] : await journal(endpoints.mcp, FakeScript.McpJournal, "MCP server"),
    web: endpoints.web === null ? [] : await journal(endpoints.web, FakeScript.WebJournal, "web host"),
  }
}

function countFailure(what: string, seen: number, times: number | undefined): string[] {
  if (times === undefined) return seen > 0 ? [] : [`${what} was never made`]
  return seen === times ? [] : [`${what} was made ${seen} time(s), expected ${times}`]
}

export function mcpFailures(
  checks: readonly ControlCase.McpCallCheck[],
  calls: readonly FakeScript.McpCall[],
): string[] {
  return checks.flatMap((check) => {
    const matching = calls.filter(
      (call) =>
        call.method === check.method &&
        (check.tool === undefined || call.tool === check.tool) &&
        (check.server === undefined || call.server === check.server) &&
        (check.authorised === undefined || call.authorised === check.authorised) &&
        check.argumentsInclude.every((needle) => (call.arguments ?? "").includes(needle)),
    )
    const where = check.server === undefined ? "" : ` on ${check.server}`
    const what = check.tool === undefined ? `the MCP ${check.method} request` : `the MCP call to ${check.tool}`
    return countFailure(`${what}${where}`, matching.length, check.times)
  })
}

export function webFailures(
  checks: readonly ControlCase.WebRequestCheck[],
  requests: readonly FakeScript.WebRequest[],
): string[] {
  return checks.flatMap((check) => {
    const matching = requests.filter(
      (request) =>
        request.host === check.host &&
        (check.kind === undefined || request.kind === check.kind) &&
        (check.path === undefined || request.path === check.path),
    )
    return countFailure(`the web request to ${check.host}${check.path ?? ""}`, matching.length, check.times)
  })
}

export function fakeFailures(expectation: ControlCase.Expectation, journals: FakeJournals): string[] {
  return [...mcpFailures(expectation.mcpCalls, journals.mcp), ...webFailures(expectation.webRequests, journals.web)]
}
