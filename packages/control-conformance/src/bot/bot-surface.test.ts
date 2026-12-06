import { describe, expect, it } from "bun:test"
import { resolve } from "node:path"
import { newScope } from "../case/render"
import { ControlCase } from "../case/schema"
import type { AuditRow } from "../console/audit"
import { runBotStep, runSteps, type StepContext } from "../console/steps"
import { formatResult } from "../runner/results"
import { stateNeedles } from "../runner/leaks"
import { ConsoleClient } from "../stack/console-client"
import { consoleArgv, VITE_BIN } from "../stack/launch"
import { freshState } from "../stack/state"
import {
  type BotLaneHook,
  botLaneHookPaths,
  botLaneSecrets,
  type BotStepInput,
  isBotLaneHook,
  NO_BOT_LANE_REASON,
} from "./lane"
import { botLaneEnvironment, botLaneRuntime, UNAVAILABLE } from "./runtime"

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..")

function botCase(overrides: Record<string, unknown> = {}) {
  return {
    id: "enterprise.bots.example",
    title: "t",
    control: "c",
    proves: ["console.bots.example"],
    enforcedBy: "bot",
    surfaces: ["bot"],
    covers: ["packages/control-conformance/src/bot/**"],
    bot: { host: { name: "example" } },
    steps: [{ bot: "turn", with: { text: "hello" } }],
    cells: { "*": {} },
    ...overrides,
  }
}

function issuesOf(value: unknown): string[] {
  const parsed = ControlCase.Schema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe("the bot surface in the case schema", () => {
  it("accepts a bot case with a bot block and bot steps", () => {
    expect(issuesOf(botCase())).toEqual([])
    const parsed = ControlCase.Schema.parse(botCase())
    expect(ControlCase.isChatSurface("bot")).toBe(false)
    expect(parsed.steps.every(ControlCase.isBotStep)).toBe(true)
  })

  it("keeps bot steps and the bot block on the bot surface alone", () => {
    expect(issuesOf(botCase({ surfaces: ["bot", "console-api"] }))).toContain(
      "bot steps and a bot block need the bot surface alone",
    )
    expect(
      issuesOf(
        botCase({ surfaces: ["console-api"], steps: [{ method: "GET", path: "/api/v1/bot-hosts" }], bot: { a: 1 } }),
      ),
    ).toContain("bot steps and a bot block need the bot surface alone")
  })

  it("needs a bot block, at least one bot step, no chat request and no clock move on the bot surface", () => {
    const withoutBlock = Object.fromEntries(Object.entries(botCase()).filter(([key]) => key !== "bot"))
    expect(issuesOf(withoutBlock)).toContain("a case on the bot surface needs a bot block naming its bot host")
    expect(issuesOf(botCase({ steps: [{ method: "GET", path: "/api/v1/bot-hosts" }] }))).toContain(
      "a case on the bot surface needs at least one bot step",
    )
    expect(
      issuesOf(botCase({ request: { messages: [{ role: "user", content: "hi" }] } })).some((issue) =>
        issue.includes("not a chat request"),
      ),
    ).toBe(true)
    expect(
      issuesOf(
        botCase({
          steps: [
            { bot: "turn", with: {} },
            { clock: { advance: "PT1H" }, reason: "move the clock forward" },
          ],
        }),
      ).some((issue) => issue.includes("may not move the clock")),
    ).toBe(true)
  })

  it("refuses a live block, since the bot surface sends no model request", () => {
    expect(
      issuesOf(botCase({ live: { providers: ["openai"], minPassRate: 1, cells: { "*": {} } } })).some((issue) =>
        issue.includes("has no live block"),
      ),
    ).toBe(true)
  })

  it("refuses a malformed bot action name and an undeclared audit actor", () => {
    expect(issuesOf(botCase({ steps: [{ bot: "Turn Now", with: {} }] })).length).toBeGreaterThan(0)
    expect(
      issuesOf(botCase({ steps: [{ bot: "turn", with: {}, expectAudit: [{ action: "x", actor: "stranger" }] }] })),
    ).toContain("the case acts as stranger, which it does not declare")
  })

  it("lets a case name the bot host as what enforces a control", () => {
    expect(ControlCase.Schema.parse(botCase()).enforcedBy).toBe("bot")
  })
})

type Acted = { readonly calls: BotStepInput[] }

function context(
  bot: ((step: BotStepInput) => Promise<readonly string[]>) | null,
  audits: readonly (readonly AuditRow[])[] = [[]],
): { readonly context: StepContext; readonly acted: Acted } {
  const scope = newScope({})
  scope.captures.set("botHostId", "11111111-1111-4111-8111-111111111111")
  const acted: Acted = { calls: [] }
  const reads = { index: 0 }
  return {
    acted,
    context: {
      owner: new ConsoleClient("http://127.0.0.1:1"),
      consoleUrl: "http://127.0.0.1:1",
      cell: "enterprise",
      scope,
      principals: null,
      audit: async () => {
        const rows = audits[Math.min(reads.index, audits.length - 1)] ?? []
        reads.index += 1
        return rows
      },
      ownerAppToken: async () => "owner-app-token-0123456789",
      refresh: async () => undefined,
      clock: async () => undefined,
      sleep: async () => undefined,
      engine: null,
      gateway: null,
      bot:
        bot === null
          ? null
          : async (step) => {
              acted.calls.push(step)
              return bot(step)
            },
    },
  }
}

const refusal: AuditRow = {
  id: "a1",
  actorId: null,
  actorEmail: "conformance.owner@example.com",
  action: "bot_delegate_refuse",
  resource: "bot_host",
  resourceId: "11111111-1111-4111-8111-111111111111",
  details: { reason: "not_directory_user" },
}

function step(value: unknown): ControlCase.BotStep {
  return ControlCase.BotStep.parse(value)
}

describe("running bot steps", () => {
  it("fails a bot step when the case has no bot host running", async () => {
    const { context: ctx } = context(null)
    expect(await runBotStep(step({ bot: "turn" }), ctx)).toEqual(["bot turn: no bot host is running for this case"])
  })

  it("renders the step's fields before the lane sees them and prefixes the lane's failures", async () => {
    const { context: ctx, acted } = context(async () => ["the supervisor answered 503"])
    const failures = await runBotStep(step({ bot: "bindings", with: { host: "{{capture:botHostId}}" } }), ctx)
    expect(acted.calls).toEqual([{ action: "bindings", with: { host: "11111111-1111-4111-8111-111111111111" } }])
    expect(failures).toEqual(["bot bindings: the supervisor answered 503"])
  })

  it("checks the audit rows the bot action wrote", async () => {
    const audited = step({
      bot: "turn",
      expectAudit: [
        {
          action: "bot_delegate_refuse",
          resourceId: "{{capture:botHostId}}",
          detailsInclude: { reason: "not_directory_user" },
        },
      ],
    })
    const written = context(async () => [], [[], [refusal]])
    expect(await runBotStep(audited, written.context)).toEqual([])
    const missing = context(async () => [], [[], []])
    expect((await runBotStep(audited, missing.context)).length).toBe(1)
    const absent = step({ bot: "turn", expectAudit: [{ action: "bot_delegate_refuse", absent: true }] })
    expect((await runBotStep(absent, context(async () => [], [[], [refusal]]).context)).length).toBe(1)
  })

  it("stops the step list at the first failing bot step and skips steps for other cells", async () => {
    const { context: ctx, acted } = context(async (input) => (input.action === "health" ? ["down"] : []))
    const failures = await runSteps(
      [step({ bot: "turn", cells: ["community"] }), step({ bot: "health" }), step({ bot: "bindings" })],
      ctx,
    )
    expect(failures).toEqual(["bot health: down"])
    expect(acted.calls.map((call) => call.action)).toEqual(["health"])
  })
})

const fakeHook = (overrides: Partial<BotLaneHook> = {}): BotLaneHook => ({
  availability: async () => ({ available: true }),
  validate: () => [],
  start: async () => ({ captures: {}, secrets: [], act: async () => [], stop: async () => [] }),
  down: async () => undefined,
  ...overrides,
})

const stack = { repoRoot: REPO_ROOT, dir: "D:\\stack", logDir: "D:\\stack\\logs", state: freshState({}) }
const owner = { call: async () => ({ status: 200, body: null }) }

describe("the bot lane seam", () => {
  it("finds the Enterprise bot lane through editions.json and checks it exports the hook", () => {
    const paths = botLaneHookPaths(REPO_ROOT)
    expect(paths.length).toBeLessThanOrEqual(1)
    expect(isBotLaneHook(fakeHook())).toBe(true)
    expect(isBotLaneHook({ availability: () => undefined })).toBe(false)
    expect(isBotLaneHook(null)).toBe(false)
  })

  it("reports the bot surface unavailable in a tree without the Enterprise lane", async () => {
    const runtime = await botLaneRuntime(null, botLaneEnvironment(stack, false), owner)
    expect(runtime.availability).toEqual({ available: false, reason: NO_BOT_LANE_REASON })
    expect(UNAVAILABLE.availability.available).toBe(false)
    await expect(runtime.start({}, { cell: "enterprise", licensed: true })).rejects.toThrow(NO_BOT_LANE_REASON)
  })

  it("turns a failing availability check into a recorded reason instead of a crash", async () => {
    const runtime = await botLaneRuntime(
      fakeHook({
        availability: async () => {
          throw new Error("docker hung")
        },
      }),
      botLaneEnvironment(stack, true),
      owner,
    )
    expect(runtime.availability).toEqual({
      available: false,
      reason: "the bot lane could not check its runtime: docker hung",
    })
  })

  it("hands the lane the stack's ports, derived secrets and the cell's licence", async () => {
    const started: unknown[] = []
    const runtime = await botLaneRuntime(
      fakeHook({
        start: async (environment, _owner, bot, run) => {
          started.push({ bot, run, ports: environment.ports, preCommit: environment.preCommit })
          return { captures: {}, secrets: [], act: async () => [], stop: async () => [] }
        },
      }),
      botLaneEnvironment(stack, true),
      owner,
    )
    await runtime.start({ host: "x" }, { cell: "enterprise", licensed: true })
    expect(started).toEqual([
      {
        bot: { host: "x" },
        run: { cell: "enterprise", licensed: true },
        ports: { console: stack.state.ports.console, gateway: stack.state.ports.gateway, bot: stack.state.ports.bot },
        preCommit: true,
      },
    ])
  })

  it("derives the adapter password and key-encryption key from the control token, so scan-leaks finds them", () => {
    const state = freshState({})
    const secrets = botLaneSecrets(state.secrets.controlToken)
    expect(secrets).toEqual(botLaneSecrets(state.secrets.controlToken))
    expect(secrets.adapterPassword).toMatch(/^[0-9a-f]{64}$/)
    expect(secrets.kek).toMatch(/^[0-9a-f]{64}$/)
    expect(secrets.kek).not.toBe(secrets.adapterPassword)
    expect(botLaneSecrets("other").kek).not.toBe(secrets.kek)
    const needles = stateNeedles(state)
    expect(needles).toContainEqual({ label: "the bot lane adapter password", value: secrets.adapterPassword })
    expect(needles).toContainEqual({ label: "the bot lane key-encryption key", value: secrets.kek })
  })

  it("prints a skipped bot case with its reason and no failure list", () => {
    const line = formatResult({
      caseId: "enterprise.bots.example",
      title: "t",
      cell: "enterprise",
      lane: "deterministic",
      provider: null,
      surface: "bot",
      verdict: "skipped",
      failures: ["Docker is not available"],
      rate: null,
      latencyMs: null,
      knownGap: null,
    })
    expect(line).toBe("SKIP enterprise.bots.example [enterprise bot deterministic]\n  skipped: Docker is not available")
  })
})

describe("the conformance console start", () => {
  it("starts vite with node directly when node is on PATH, and through bun run otherwise", () => {
    const state = freshState({})
    const port = String(state.ports.console)
    expect(consoleArgv(state, true)).toEqual([
      "node",
      VITE_BIN,
      "dev",
      "--port",
      port,
      "--strictPort",
      "--host",
      "127.0.0.1",
    ])
    expect(consoleArgv(state, false).slice(0, 5)).toEqual(["bun", "--no-env-file", "run", "vite", "dev"])
    expect(consoleArgv(state, true).join(" ")).toContain(`--port ${port} --strictPort`)
  })
})
