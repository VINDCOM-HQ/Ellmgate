import { createRoot, createSignal } from "solid-js"

export function createPolicySignals() {
  const [updateRequired, setUpdateRequired] = createSignal(false)
  const [refused, setRefused] = createSignal<ReadonlySet<string>>(new Set())

  return {
    updateRequired,
    markUpdateRequired: () => setUpdateRequired(true),
    heldByRefusal: (sessionId: string | undefined) => (sessionId ? refused().has(sessionId) : false),
    markHeldByRefusal: (sessionId: string) => setRefused((current) => new Set([...current, sessionId])),
    clearHeldByRefusal: (sessionId: string) =>
      setRefused((current) => new Set([...current].filter((entry) => entry !== sessionId))),
  }
}

export type PolicySignals = ReturnType<typeof createPolicySignals>

export const policySignals: PolicySignals = createRoot(() => createPolicySignals())
