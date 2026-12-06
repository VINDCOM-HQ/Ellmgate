import { afterEach, describe, expect, it } from "bun:test"
import type * as vscode from "vscode"
import type * as gate from "../enterprise/gate"
import { bindExtensionLog, type ExtensionLogChannel } from "../enterprise/extension-log"
import type { EnterpriseState } from "../enterprise/types"
import { createBoot, errorName, type BootPanel } from "./boot"

type Logged = { readonly level: string; readonly message: string; readonly args: readonly unknown[] }

function recordingChannel(): { readonly channel: ExtensionLogChannel; readonly lines: Logged[] } {
  const lines: Logged[] = []
  const record =
    (level: string) =>
    (message: string | Error, ...args: unknown[]) =>
      lines.push({ level, message: String(message), args })
  return {
    lines,
    channel: { debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error") },
  }
}

function recordingPanel(): { readonly panel: BootPanel; readonly calls: string[] } {
  const calls: string[] = []
  const panel: BootPanel = {
    beginBoot: () => calls.push("beginBoot"),
    engineSignInSettings: async () => ({ ok: false, code: "engine_unreachable" }),
    setEnterprise: async (state) => {
      calls.push(`setEnterprise:${state ? "state" : "null"}`)
    },
    settleStartupProblem: async (failure) => {
      calls.push(`settleStartupProblem:${failure ?? "none"}`)
    },
    failActivation: () => calls.push("failActivation"),
    markGateSettled: () => calls.push("markGateSettled"),
    reinitialiseWebviews: async () => {
      calls.push("reinitialiseWebviews")
    },
  }
  return { panel, calls }
}

const context = {} as vscode.ExtensionContext
const signedInState = { userEmail: "dev@example.com" } as EnterpriseState

function outcomeOf(outcome: gate.GateOutcome): typeof gate.initialize {
  return async () => outcome
}

const bindings: vscode.Disposable[] = []

function withLog(): Logged[] {
  const { channel, lines } = recordingChannel()
  bindings.push(bindExtensionLog(channel))
  return lines
}

afterEach(() => {
  bindings.splice(0).forEach((binding) => binding.dispose())
})

describe("the boot sequence", () => {
  it("settles the gate with the settings failure so the panel can explain it", async () => {
    const lines = withLog()
    const { panel, calls } = recordingPanel()
    const settled: EnterpriseState[] = []
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: outcomeOf({ kind: "unconfigured", failure: "enrolled_device_required" }),
      adopt: () => calls.push("adopt"),
      settled: async (state) => {
        settled.push(state)
      },
    })
    await boot.start()
    expect(calls).toEqual([
      "beginBoot",
      "setEnterprise:null",
      "settleStartupProblem:enrolled_device_required",
      "markGateSettled",
    ])
    expect(settled).toEqual([])
    expect(lines.map((line) => line.message)).toContain("Starting Ellmgate")
  })

  it("adopts a signed-in state before the gate settles, so commands waiting on the gate see it", async () => {
    withLog()
    const { panel, calls } = recordingPanel()
    const settled: EnterpriseState[] = []
    const boot = createBoot({
      context,
      build: "release",
      panel,
      initialize: outcomeOf({ kind: "signed_in", state: signedInState }),
      adopt: () => calls.push("adopt"),
      settled: async (state) => {
        settled.push(state)
      },
    })
    await boot.start()
    expect(calls).toEqual(["beginBoot", "adopt", "setEnterprise:state", "settleStartupProblem:none", "markGateSettled"])
    expect(settled).toEqual([signedInState])
  })

  it("never replaces a sign-in made during the boot with an empty state", async () => {
    withLog()
    const { panel, calls } = recordingPanel()
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: outcomeOf({ kind: "sign_in_required" }),
      adopt: () => calls.push("adopt"),
      settled: async () => {
        calls.push("settled")
      },
    })
    await boot.start()
    expect(calls).not.toContain("adopt")
    expect(calls).not.toContain("settled")
  })

  it("re-initialises open views when a retry is pressed while the first boot runs", async () => {
    withLog()
    const { panel, calls } = recordingPanel()
    const gateOpen: { release: () => void } = { release: () => undefined }
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: () =>
        new Promise((resolve) => {
          gateOpen.release = () => resolve({ kind: "sign_in_required" })
        }),
      adopt: () => undefined,
      settled: async () => undefined,
    })
    const first = boot.start()
    const retry = boot.retry()
    gateOpen.release()
    await Promise.all([first, retry])
    expect(calls.filter((call) => call === "beginBoot")).toHaveLength(1)
    expect(calls.at(-1)).toBe("reinitialiseWebviews")
  })

  it("still settles the gate and logs the error class when initialisation throws", async () => {
    const lines = withLog()
    const { panel, calls } = recordingPanel()
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: async () => {
        throw new TypeError("secret detail that must not be logged")
      },
      adopt: () => undefined,
      settled: async () => undefined,
    })
    await boot.start()
    expect(calls).toEqual(["beginBoot", "failActivation", "markGateSettled"])
    const error = lines.find((line) => line.level === "error")
    expect(error?.message).toBe("Ellmgate could not finish starting")
    expect(error?.args).toEqual([{ errorName: "TypeError" }])
    expect(JSON.stringify(lines)).not.toContain("secret detail")
  })

  it("re-initialises open chat views on a retry and runs one boot at a time", async () => {
    withLog()
    const { panel, calls } = recordingPanel()
    const gateOpen: { release: () => void } = { release: () => undefined }
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: () =>
        new Promise((resolve) => {
          gateOpen.release = () => resolve({ kind: "sign_in_required" })
        }),
      adopt: () => undefined,
      settled: async () => undefined,
    })
    const first = boot.retry()
    const second = boot.retry()
    gateOpen.release()
    await Promise.all([first, second])
    expect(calls.filter((call) => call === "beginBoot")).toHaveLength(1)
    expect(calls.at(-1)).toBe("reinitialiseWebviews")
  })

  it("logs a failure after the gate settled without throwing", async () => {
    const lines = withLog()
    const { panel } = recordingPanel()
    const boot = createBoot({
      context,
      build: "development",
      panel,
      initialize: outcomeOf({ kind: "signed_in", state: signedInState }),
      adopt: () => undefined,
      settled: async () => {
        throw new RangeError("x")
      },
    })
    await boot.start()
    expect(lines.find((line) => line.level === "error")?.args).toEqual([{ errorName: "RangeError" }])
  })
})

describe("errorName", () => {
  it("names errors by class and anything else by type", () => {
    expect(errorName(new SyntaxError("x"))).toBe("SyntaxError")
    expect(errorName("boom")).toBe("string")
  })
})
