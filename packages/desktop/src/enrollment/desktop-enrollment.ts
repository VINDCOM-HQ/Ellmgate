import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import type { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import { tauriEnrollmentTransport, type EnrollmentInvoke } from "./engine-transport"

export type Prompt = { readonly kind: "host"; readonly preview: EnrollmentTarget.Preview }

export type DesktopEnrollmentDeps = {
  readonly invoke: EnrollmentInvoke
  readonly relaunch: () => Promise<void>
  readonly endSession: () => Promise<void>
  readonly onPrompt: (prompt: Prompt | null) => void
}

export type EnrolHooks = { readonly beforeRestart?: () => Promise<void> }

export type DesktopEnrollment = {
  readonly enrol: (input: EnrollmentFlow.Input, hooks?: EnrolHooks) => Promise<EnrollmentFlow.Outcome>
  readonly answer: (accepted: boolean) => void
  readonly status: () => Promise<EngineEnrollment.Result<EngineEnrollment.Status>>
  readonly unenroll: (scope: EngineEnrollment.Scope) => Promise<EngineEnrollment.Result<EngineEnrollment.Unenrolled>>
  readonly active: () => boolean
}

type Waiting = { readonly resolve: (accepted: boolean) => void }

export function createDesktopEnrollment(deps: DesktopEnrollmentDeps): DesktopEnrollment {
  const client = EngineEnrollment.client(tauriEnrollmentTransport(deps.invoke))
  const state: { waiting: Waiting | null; hooks: EnrolHooks } = { waiting: null, hooks: {} }

  const answer = (accepted: boolean) => {
    const waiting = state.waiting
    state.waiting = null
    deps.onPrompt(null)
    waiting?.resolve(accepted)
  }

  const flow = EnrollmentFlow.create({
    client,
    prompts: {
      confirmHost: (preview) =>
        new Promise<boolean>((resolve) => {
          state.waiting = { resolve }
          deps.onPrompt({ kind: "host", preview })
        }),
      confirmFingerprint: async () => true,
    },
    restart: async () => {
      await state.hooks.beforeRestart?.()
      await deps.relaunch()
    },
  })

  const enrol = async (input: EnrollmentFlow.Input, hooks: EnrolHooks = {}): Promise<EnrollmentFlow.Outcome> => {
    if (flow.active()) return { kind: "busy" }
    state.hooks = hooks
    try {
      const outcome = await flow.run(input)
      if (outcome.kind === "enrolled" && !outcome.restartRequired) await hooks.beforeRestart?.()
      return outcome
    } finally {
      state.hooks = {}
    }
  }

  return {
    enrol,
    answer,
    active: flow.active,
    status: client.status,
    unenroll: async (scope) => {
      const result = await client.unenroll(scope)
      if (result.ok && scope === "user") await deps.endSession()
      return result
    },
  }
}
