import type * as vscode from "vscode"
import type * as gate from "../enterprise/gate"
import { extensionLog } from "../enterprise/extension-log"
import type { ReleasePolicy } from "../enterprise/release-policy"
import type { EnterpriseState } from "../enterprise/types"

export type BootPanel = {
  beginBoot(): void
  engineSignInSettings: gate.GateOptions["signInSettings"]
  setEnterprise(state: EnterpriseState | null): Promise<void>
  settleStartupProblem(failure: string | undefined): Promise<void>
  failActivation(): void
  markGateSettled(): void
  reinitialiseWebviews(): Promise<void>
}

export type BootDeps = {
  readonly context: vscode.ExtensionContext
  readonly build: ReleasePolicy.Build
  readonly panel: BootPanel
  readonly initialize: typeof gate.initialize
  readonly adopt: (state: EnterpriseState) => void
  readonly settled: (state: EnterpriseState) => Promise<void>
}

export type Boot = {
  readonly start: () => Promise<void>
  readonly retry: () => Promise<void>
}

export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name
  return typeof error
}

function logOutcome(outcome: gate.GateOutcome): void {
  if (outcome.kind === "signed_in") extensionLog().info("Signed in to Ellmgate")
  if (outcome.kind === "sign_in_required") extensionLog().info("Waiting for sign-in")
}

export function createBoot(deps: BootDeps): Boot {
  const initialize = deps.initialize
  const running: { current: Promise<void> | undefined } = { current: undefined }

  const settle = async (): Promise<EnterpriseState | null> => {
    try {
      const outcome = await initialize(deps.context, {
        build: deps.build,
        signInSettings: () => deps.panel.engineSignInSettings(),
      })
      const state = outcome.kind === "signed_in" ? outcome.state : null
      if (state) deps.adopt(state)
      await deps.panel.setEnterprise(state)
      await deps.panel.settleStartupProblem(outcome.kind === "unconfigured" ? outcome.failure : undefined)
      logOutcome(outcome)
      return state
    } catch (error) {
      extensionLog().error("Ellmgate could not finish starting", { errorName: errorName(error) })
      deps.panel.failActivation()
      return null
    } finally {
      deps.panel.markGateSettled()
    }
  }

  const run = async (again: boolean): Promise<void> => {
    deps.panel.beginBoot()
    extensionLog().info(again ? "Starting Ellmgate again" : "Starting Ellmgate")
    const state = await settle()
    if (again) await deps.panel.reinitialiseWebviews()
    if (!state) return
    await deps.settled(state).catch((error: unknown) => {
      extensionLog().error("Ellmgate could not finish signing in", { errorName: errorName(error) })
    })
  }

  const once = (again: boolean): Promise<void> => {
    if (running.current) return again ? running.current.then(() => deps.panel.reinitialiseWebviews()) : running.current
    const current = run(again).finally(() => {
      running.current = undefined
    })
    running.current = current
    return current
  }

  return { start: () => once(false), retry: () => once(true) }
}
