import { createEffect, createSignal, on, onCleanup } from "solid-js"
import type { BackgroundProcess, EngineApi, EventFrame } from "@ellmgate-ai/sdk"
import type { FramesByName } from "@/context/engine/directory-client"
import { refusalCode } from "@/context/policy/refusal-code"

type ProcessClient = Pick<EngineApi, "listBackgroundProcesses" | "stopBackgroundProcess">

type EventSource = {
  on<Name extends keyof FramesByName>(name: Name, handler: (frame: FramesByName[Name]) => void): VoidFunction
}

const REFRESH_EVENTS = [
  "session.turn.finished",
  "session.turn.failed",
  "session.policy_blocked",
  "stream.resync_required",
] as const satisfies readonly EventFrame["event"][]

function frameSessionId(frame: EventFrame): string | undefined {
  const data: object = frame.data
  return "sessionId" in data && typeof data.sessionId === "string" ? data.sessionId : undefined
}

function finishedToolCall(frame: FramesByName["message.block.changed"]): boolean {
  const block = frame.data.block
  return block.type === "tool_call" && (block.progress.status === "succeeded" || block.progress.status === "failed")
}

export function createBackgroundProcesses(input: {
  client: () => ProcessClient
  sessionId: () => string | undefined
  events: EventSource
  onStopFailed: () => void
}) {
  const [processes, setProcesses] = createSignal<readonly BackgroundProcess[]>([])
  const [stopping, setStopping] = createSignal<ReadonlySet<string>>(new Set())
  const generation = { current: 0 }

  const refresh = async () => {
    const sessionId = input.sessionId()
    const ticket = ++generation.current
    if (!sessionId) {
      setProcesses([])
      return
    }
    try {
      const response = await input.client().listBackgroundProcesses({ sessionId })
      if (ticket === generation.current) setProcesses(response.data?.data ?? [])
    } catch {
      if (ticket === generation.current) setProcesses([])
    }
  }

  const forThisSession = (frame: EventFrame) => {
    const sessionId = frameSessionId(frame)
    return sessionId === undefined || sessionId === input.sessionId()
  }

  createEffect(on(input.sessionId, () => void refresh()))

  for (const name of REFRESH_EVENTS) {
    onCleanup(
      input.events.on(name, (frame: EventFrame) => {
        if (forThisSession(frame)) void refresh()
      }),
    )
  }
  onCleanup(
    input.events.on("message.block.changed", (frame) => {
      if (frame.data.block.sessionId === input.sessionId() && finishedToolCall(frame)) void refresh()
    }),
  )

  const stop = async (processId: string) => {
    const sessionId = input.sessionId()
    if (!sessionId || stopping().has(processId)) return
    setStopping((current) => new Set([...current, processId]))
    try {
      await input.client().stopBackgroundProcess({ sessionId, processId })
    } catch (error) {
      if (refusalCode(error) !== "not_found") input.onStopFailed()
    } finally {
      setStopping((current) => new Set([...current].filter((entry) => entry !== processId)))
      await refresh()
    }
  }

  return { processes, stop, refresh, stopping: (processId: string) => stopping().has(processId) }
}
