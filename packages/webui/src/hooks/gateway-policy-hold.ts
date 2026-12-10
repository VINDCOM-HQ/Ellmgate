import { createMemo, createSignal, type Accessor } from "solid-js"
import type { GatewaySession } from "@/api/gateway-client"
import type { PolicyHold } from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { PolicyStopEvent } from "./gateway-chat-stream"
import {
  POLICY_HOLD_ACKNOWLEDGE_FAILED,
  POLICY_HOLD_SEND_BLOCKED,
  policyStopView,
  type PolicyStopView,
} from "@/utils/policy-turn-notice"

export type GatewayPolicyHoldOptions = {
  acknowledge: (sessionId: string) => Promise<void>
  rawSessions: Accessor<readonly GatewaySession[]>
  selectedSessionId: Accessor<string | null>
  refetchSessions: () => Promise<void>
  setFlowError: (message: string | null) => void
}

export function createGatewayPolicyHold(options: GatewayPolicyHoldOptions) {
  const [lastStop, setLastStop] = createSignal<PolicyStopEvent | null>(null)
  const [heldOverrides, setHeldOverrides] = createSignal<ReadonlyMap<string, PolicyHold | null>>(new Map())
  const [acknowledging, setAcknowledging] = createSignal(false)

  function override(sessionId: string, hold: PolicyHold | null): void {
    setHeldOverrides((previous) => new Map([...previous, [sessionId, hold]]))
  }

  function holdFor(sessionId: string): PolicyHold | null {
    const overrides = heldOverrides()
    if (overrides.has(sessionId)) return overrides.get(sessionId) ?? null
    return options.rawSessions().find((session) => session.id === sessionId)?.policyHold ?? null
  }

  function heldFor(sessionId: string | null): boolean {
    return sessionId !== null && holdFor(sessionId)?.acknowledgementRequired === true
  }

  function notePolicyStop(stop: PolicyStopEvent | null): void {
    setLastStop(stop)
    if (stop?.policyHold) override(stop.sessionId, stop.policyHold)
  }

  function sessionsReloaded(): void {
    setHeldOverrides(new Map())
  }

  const view = createMemo<PolicyStopView | null>(() => {
    const sessionId = options.selectedSessionId()
    if (!sessionId) return null
    const stop = lastStop()
    const current = stop && stop.sessionId === sessionId ? stop : null
    return policyStopView({
      hold: holdFor(sessionId),
      finishReason: current?.finishReason,
      refusalClass: current?.refusalClass,
    })
  })

  const held = createMemo(() => heldFor(options.selectedSessionId()))

  function refuseSendWhileHeld(sessionId: string): boolean {
    if (!heldFor(sessionId)) return false
    options.setFlowError(POLICY_HOLD_SEND_BLOCKED)
    return true
  }

  async function acknowledgeIfHeld(sessionId: string): Promise<boolean> {
    if (!heldFor(sessionId)) return true
    if (acknowledging()) return false
    setAcknowledging(true)
    options.setFlowError(null)
    try {
      await options.acknowledge(sessionId)
      override(sessionId, null)
      void options.refetchSessions()
      return true
    } catch {
      options.setFlowError(POLICY_HOLD_ACKNOWLEDGE_FAILED)
      return false
    } finally {
      setAcknowledging(false)
    }
  }

  return {
    policyStop: view,
    policyHeld: held,
    acknowledgingPolicyHold: acknowledging,
    notePolicyStop,
    sessionsReloaded,
    refuseSendWhileHeld,
    acknowledgeIfHeld,
  }
}
