import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"

export namespace EnrollmentFlow {
  export type Input =
    | { readonly kind: "link"; readonly link: string }
    | { readonly kind: "console"; readonly consoleUrl: string; readonly token: string }

  export type FingerprintPrompt = {
    readonly host: string
    readonly fingerprint: string
    readonly formatted: string
    readonly expiresInSeconds: number
  }

  export type Prompts = {
    readonly confirmHost: (preview: EnrollmentTarget.Preview) => Promise<boolean>
    readonly confirmFingerprint: (prompt: FingerprintPrompt) => Promise<boolean>
  }

  export type Outcome =
    | {
        readonly kind: "enrolled"
        readonly status: EngineEnrollment.Status
        readonly restartRequired: boolean
        readonly restarted: boolean
      }
    | { readonly kind: "declined"; readonly stage: "host" | "fingerprint" }
    | { readonly kind: "invalid"; readonly error: EnrollmentTarget.Failure }
    | { readonly kind: "failed"; readonly code: EngineEnrollment.Code; readonly retryAfter?: number }
    | { readonly kind: "busy" }

  export type Deps = {
    readonly client: EngineEnrollment.Client
    readonly prompts: Prompts
    readonly restart: () => Promise<void>
  }

  export type Flow = {
    readonly run: (input: Input) => Promise<Outcome>
    readonly active: () => boolean
  }

  function previewOf(input: Input): EnrollmentTarget.Result {
    return input.kind === "link"
      ? EnrollmentTarget.fromLink(input.link.trim())
      : EnrollmentTarget.fromConsole(input.consoleUrl, input.token)
  }

  function failed(failure: EngineEnrollment.Failure): Outcome {
    return failure.retryAfter === undefined
      ? { kind: "failed", code: failure.code }
      : { kind: "failed", code: failure.code, retryAfter: failure.retryAfter }
  }

  async function restartIfRequired(deps: Deps, required: boolean): Promise<boolean> {
    if (!required) return false
    return deps
      .restart()
      .then(() => true)
      .catch(() => false)
  }

  async function withdraw(deps: Deps, flowId: string): Promise<void> {
    await deps.client.cancel(flowId).catch(() => undefined)
  }

  async function enrol(deps: Deps, input: Input): Promise<Outcome> {
    const previewed = previewOf(input)
    if (!previewed.ok) return { kind: "invalid", error: previewed.error }
    const preview = previewed.preview
    if (!(await deps.prompts.confirmHost(preview))) return { kind: "declined", stage: "host" }

    const prepared = await deps.client.prepare(preview.target)
    if (!prepared.ok) return failed(prepared)
    const { flowId, expiresInSeconds, enrollment } = prepared.value
    const fingerprint = enrollment.deploymentFingerprint
    const formatted = fingerprint ? EnrollmentTarget.formatFingerprint(fingerprint) : null
    if (!fingerprint || !formatted || enrollment.consoleHost !== preview.host) {
      await withdraw(deps, flowId)
      return { kind: "failed", code: "unexpected_reply" }
    }

    const accepted = await deps.prompts.confirmFingerprint({
      host: preview.host,
      fingerprint,
      formatted,
      expiresInSeconds,
    })
    if (!accepted) {
      await withdraw(deps, flowId)
      return { kind: "declined", stage: "fingerprint" }
    }

    const confirmed = await deps.client.confirm(flowId, fingerprint)
    if (!confirmed.ok) {
      if (confirmed.code === "declined") return { kind: "declined", stage: "fingerprint" }
      if (confirmed.code !== "no_pending_enrollment") await withdraw(deps, flowId)
      return failed(confirmed)
    }
    const restartRequired = confirmed.value.restartRequired
    return {
      kind: "enrolled",
      status: confirmed.value.enrollment,
      restartRequired,
      restarted: await restartIfRequired(deps, restartRequired),
    }
  }

  export function create(deps: Deps): Flow {
    const state = { running: false }
    return {
      active: () => state.running,
      run: async (input) => {
        if (state.running) return { kind: "busy" }
        state.running = true
        try {
          return await enrol(deps, input)
        } finally {
          state.running = false
        }
      },
    }
  }
}
