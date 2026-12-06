import type { MessageBlock, ToolCallBlock } from "@ellmgate-ai/sdk"
import { parentDirOf as parentDirectory } from "@ellmgate-ai/util/file-path"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { useSessionData } from "../../../providers/session-data"

export const TEXT_RENDER_THROTTLE_MS = 100

export function same<T>(left: readonly T[], right: readonly T[]): boolean {
  return left === right || (left.length === right.length && left.every((item, index) => item === right[index]))
}

export function createThrottledValue(source: () => string) {
  const [value, setValue] = createSignal(source())
  let lastEmit = 0
  let pending: ReturnType<typeof setTimeout> | undefined
  const emit = (next: string) => {
    lastEmit = Date.now()
    setValue(next)
  }
  createEffect(() => {
    const next = source()
    clearTimeout(pending)
    const wait = TEXT_RENDER_THROTTLE_MS - (Date.now() - lastEmit)
    if (wait <= 0) {
      emit(next)
      return
    }
    pending = setTimeout(() => emit(next), wait)
  })
  onCleanup(() => clearTimeout(pending))
  return value
}

export function relativizeProjectPaths(text: string, directory?: string): string {
  if (!text) return ""
  return directory ? text.replaceAll(directory, "") : text
}

export function parentDirOf(path: string | undefined): string {
  const data = useSessionData()
  return relativizeProjectPaths(parentDirectory(path), data.directory)
}

function isToolCall(block: MessageBlock | undefined): block is ToolCallBlock & { type: "tool_call" } {
  return block?.type === "tool_call"
}

export function sessionToolCalls(
  store: ReturnType<typeof useSessionData>["store"],
  sessionId: string,
): ToolCallBlock[] {
  return (store.message[sessionId] ?? [])
    .filter((message) => message.role === "assistant")
    .flatMap((message) => (store.block[message.id] ?? []).filter(isToolCall))
}
