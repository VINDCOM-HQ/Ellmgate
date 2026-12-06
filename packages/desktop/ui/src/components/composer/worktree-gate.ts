import { WorkspaceReadiness } from "@/utils/workspace-readiness"

type Outcome = Awaited<ReturnType<typeof WorkspaceReadiness.whenSettled>>

type Waiter = {
  controller: AbortController
  rollback: VoidFunction
}

const waiters = new Map<string, Waiter>()

export const WORKTREE_WAIT_LIMIT_MS = 5 * 60 * 1000

export function isWorktreePending(directory: string): boolean {
  return WorkspaceReadiness.lookup(directory)?.status === "pending"
}

export function cancelQueuedPrompt(sessionId: string): boolean {
  const waiter = waiters.get(sessionId)
  if (!waiter) return false
  waiters.delete(sessionId)
  waiter.controller.abort()
  waiter.rollback()
  return true
}

export function forgetQueuedPrompt(sessionId: string) {
  waiters.delete(sessionId)
}

function whenAborted(signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve) => {
    const settle = () => resolve({ status: "failed", message: "aborted" })
    if (signal.aborted) settle()
    else signal.addEventListener("abort", settle, { once: true })
  })
}

type GateInput = {
  directory: string
  sessionId: string
  timeoutMessage: string
  rollback: VoidFunction
  limitMs?: number
}

export async function passWorktreeGate(input: GateInput): Promise<boolean> {
  if (!isWorktreePending(input.directory)) return true
  const controller = new AbortController()
  waiters.set(input.sessionId, { controller, rollback: input.rollback })

  const timer = { handle: undefined as ReturnType<typeof setTimeout> | undefined }
  const expiry = new Promise<Outcome>((resolve) => {
    timer.handle = setTimeout(
      () => resolve({ status: "failed", message: input.timeoutMessage }),
      input.limitMs ?? WORKTREE_WAIT_LIMIT_MS,
    )
  })

  const outcome = await Promise.race([
    WorkspaceReadiness.whenSettled(input.directory),
    whenAborted(controller.signal),
    expiry,
  ]).finally(() => clearTimeout(timer.handle))
  waiters.delete(input.sessionId)
  if (controller.signal.aborted) return false
  if (outcome.status === "failed") throw new Error(outcome.message)
  return true
}
