import { describe, expect, it } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { parseManifest, isHttpTool } from "../schema"
import { renderString, type RenderMode } from "../template"
import { validateArgs } from "../input-schema"
import { buildRequest, makeContext } from "../request"
import { mapResponse } from "../response"
import { retryWaitMs, type RetryOutcome } from "../retry"
import type { HttpRequest } from "../schema"

interface TemplateCase {
  kind: "template"
  name: string
  template: string
  mode: RenderMode
  context: Record<string, unknown>
  output: string
}

interface ValidateCase {
  kind: "validate"
  name: string
  input: Record<string, unknown>
  args: Record<string, unknown>
  ok: boolean
  values?: Record<string, unknown>
}

interface RequestCase {
  kind: "request"
  name: string
  manifest: unknown
  tool: string
  args: Record<string, unknown>
  secrets: Record<string, unknown>
  expect: { method: string; url: string; headers: Record<string, string>; body?: unknown }
}

interface ResponseCase {
  kind: "response"
  name: string
  mapping: { whenOk?: string; whenError?: string } | null
  context: Record<string, unknown>
  upstream: { status: number; headers: Record<string, string>; body: unknown }
  output: string
}

interface RetryCase {
  kind: "retry"
  name: string
  request: Pick<HttpRequest, "method" | "retry">
  attempt: number
  outcome: { status: number; headers: Record<string, string> } | { error: true }
  now_ms: number
  wait_ms: number | null
}

type Fixture = TemplateCase | ValidateCase | RequestCase | ResponseCase | RetryCase

function retryOutcome(outcome: RetryCase["outcome"]): RetryOutcome {
  return "error" in outcome ? { kind: "error" } : { kind: "response", ...outcome }
}

const fixtures = JSON.parse(readFileSync(join(import.meta.dir, "fixtures.json"), "utf-8")) as Fixture[]

describe("conformance fixtures", () => {
  for (const fixture of fixtures) {
    it(`${fixture.kind}: ${fixture.name}`, () => {
      switch (fixture.kind) {
        case "template":
          expect(renderString(fixture.template, fixture.context, fixture.mode)).toBe(fixture.output)
          break
        case "validate": {
          const result = validateArgs(fixture.input as never, fixture.args)
          expect(result.ok).toBe(fixture.ok)
          if (fixture.values) expect(result.values).toEqual(fixture.values as never)
          break
        }
        case "request": {
          const parsed = parseManifest(fixture.manifest)
          expect(parsed.ok).toBe(true)
          const tool = parsed.manifest!.tools.find((t) => t.name === fixture.tool)!
          expect(isHttpTool(tool)).toBe(true)
          const httpTool = tool as never as { request: never; input?: never; auth?: never }
          const validated = validateArgs(httpTool.input, fixture.args)
          expect(validated.ok).toBe(true)
          const context = makeContext({
            input: validated.values,
            config: parsed.manifest!.config,
            secrets: fixture.secrets,
          })
          const rendered = buildRequest(httpTool.request, context, parsed.manifest!.auth)
          expect(rendered.method).toBe(fixture.expect.method)
          expect(rendered.url).toBe(fixture.expect.url)
          expect(rendered.headers).toEqual(fixture.expect.headers)
          if (fixture.expect.body !== undefined) {
            expect(JSON.parse(rendered.body!)).toEqual(fixture.expect.body as never)
          }
          break
        }
        case "response": {
          const out = mapResponse(fixture.mapping ?? undefined, fixture.upstream, fixture.context)
          expect(out).toBe(fixture.output)
          break
        }
        case "retry": {
          const wait = retryWaitMs(
            fixture.request,
            fixture.attempt,
            retryOutcome(fixture.outcome),
            fixture.now_ms,
            () => 0.5,
          )
          expect(wait).toBe(fixture.wait_ms)
          break
        }
      }
    })
  }
})
