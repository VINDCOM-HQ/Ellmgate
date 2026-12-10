import type { BackgroundProcess, ExecutionStatus, PolicyHold } from "./agent-bridge"
import { EngineRefusalError } from "./engine-v1"
import type { EngineFrame, HostToWebviewMessage, PolicyChoice } from "./protocol"
import { MAX_BACKGROUND_PROCESSES } from "./protocol"

export const POLICY_UPDATE_TEXT =
  "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it."
export const POLICY_RETRY_PROMPT = "Try that again."
export const POLICY_CONTINUE_PROMPT = "Continue without that action."

const ELEVATED_CLASS = "elevated_execution"

function choicePrompt(choice: PolicyChoice): string {
  return choice === "retry" ? POLICY_RETRY_PROMPT : POLICY_CONTINUE_PROMPT
}

export interface PolicyBridge {
  readonly sessionId: string | undefined
  policyHold(sessionId: string): Promise<PolicyHold | null>
  executionStatus(): Promise<ExecutionStatus | null>
  acknowledgePolicyHold(sessionId: string): Promise<void>
  listBackgroundProcesses(sessionId: string): Promise<BackgroundProcess[]>
  stopBackgroundProcess(sessionId: string, processId: string): Promise<void>
  submitPrompt(text: string, context: [], agent?: string): Promise<void>
}

export type PolicyPorts = {
  readonly bridge: () => PolicyBridge | undefined
  readonly post: (message: HostToWebviewMessage) => void
  readonly failed: () => void
}

const PROCESS_EVENTS: ReadonlySet<string> = new Set([
  "session.turn.finished",
  "session.turn.failed",
  "session.policy_blocked",
  "stream.resync_required",
])

function frameSessionId(frame: EngineFrame): string | undefined {
  const data: object = frame.data
  return "sessionId" in data && typeof data.sessionId === "string" ? data.sessionId : undefined
}

function elevatedFloorBlocked(frame: EngineFrame): boolean {
  return frame.event === "session.policy_blocked" && frame.data.hold.class === ELEVATED_CLASS
}

function finishedToolCall(frame: EngineFrame): boolean {
  if (frame.event !== "message.block.changed") return false
  const block = frame.data.block
  return block.type === "tool_call" && (block.progress.status === "succeeded" || block.progress.status === "failed")
}

export class PolicyCenter {
  constructor(private readonly ports: PolicyPorts) {}

  async refresh(): Promise<void> {
    await Promise.all([this.refreshHold(), this.refreshProcesses(), this.refreshExecution()])
  }

  async refreshExecution(): Promise<void> {
    const bridge = this.ports.bridge()
    if (!bridge) return
    const execution = await bridge.executionStatus().catch(() => null)
    this.ports.post({ type: "execution.changed", execution })
  }

  async refreshHold(): Promise<void> {
    const bridge = this.ports.bridge()
    const sessionId = bridge?.sessionId
    if (!bridge || !sessionId) return
    const hold = await bridge.policyHold(sessionId).catch(() => null)
    this.ports.post({ type: "policy.hold.changed", sessionId, hold })
  }

  async refreshProcesses(): Promise<void> {
    const bridge = this.ports.bridge()
    const sessionId = bridge?.sessionId
    if (!bridge || !sessionId) return
    const processes = await bridge.listBackgroundProcesses(sessionId).catch((): BackgroundProcess[] => [])
    this.ports.post({
      type: "background_processes.changed",
      sessionId,
      processes: processes.slice(0, MAX_BACKGROUND_PROCESSES),
    })
  }

  onFrame(frame: EngineFrame): void {
    const sessionId = frameSessionId(frame)
    const active = this.ports.bridge()?.sessionId
    const mine = sessionId === undefined || sessionId === active
    if (!mine) return
    if (PROCESS_EVENTS.has(frame.event)) void this.refreshProcesses()
    if (elevatedFloorBlocked(frame)) void this.refreshExecution()
    if (frame.event === "message.block.changed" && finishedToolCall(frame) && frame.data.block.sessionId === active)
      void this.refreshProcesses()
  }

  onRefusal(error: unknown): boolean {
    if (!(error instanceof EngineRefusalError)) return false
    if (error.code === "engine_update_required") {
      this.ports.post({ type: "engine.update_required" })
      return true
    }
    if (error.code === "policy_hold") {
      void this.refreshHold()
      return true
    }
    return false
  }

  async choose(choice: PolicyChoice, acknowledgeHold: boolean, agent?: string): Promise<void> {
    const bridge = this.ports.bridge()
    const sessionId = bridge?.sessionId
    if (!bridge || !sessionId) return
    if (acknowledgeHold && !(await this.acknowledged(bridge, sessionId))) return
    try {
      await bridge.submitPrompt(choicePrompt(choice), [], agent)
    } catch (error) {
      if (!this.onRefusal(error)) this.ports.failed()
    }
  }

  private async acknowledged(bridge: PolicyBridge, sessionId: string): Promise<boolean> {
    try {
      await bridge.acknowledgePolicyHold(sessionId)
    } catch {
      this.ports.post({ type: "panel.operation.failed", code: "policy_hold_acknowledge_failed" })
      return false
    }
    this.ports.post({ type: "policy.hold.changed", sessionId, hold: null })
    return true
  }

  async stopProcess(processId: string): Promise<void> {
    const bridge = this.ports.bridge()
    const sessionId = bridge?.sessionId
    if (!bridge || !sessionId) return
    try {
      await bridge.stopBackgroundProcess(sessionId, processId)
    } catch {
      this.ports.failed()
    }
    await this.refreshProcesses()
  }
}
