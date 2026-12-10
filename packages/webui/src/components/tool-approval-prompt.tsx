import { plainRefusalText } from "@ellmgate-ai/sdk/refusal-text"
import { ApprovalActions } from "@ellmgate-ai/ui/chat/approval-actions"
import { createSignal, createUniqueId, For, Show, type Accessor } from "solid-js"
import type { ToolApprovalDecisionKind, ToolApprovalDecisionResult } from "@/api/gateway-client"
import type { PendingToolApproval } from "@/hooks/gateway-chat-stream"

export const APPROVAL_PAUSED_TEXT = "The agent is paused until you answer."
export const APPROVAL_SESSION_LABEL = "Allow for this session"
export const APPROVAL_SESSION_HINT =
  "Allow for this session covers only this exact call (this tool with these same arguments) for the rest of this chat."
export const APPROVAL_ALWAYS_REFUSED_TEXT = "Your administrator requires approval every time this tool is used."
export const APPROVAL_SEND_FAILED_TEXT = "Your answer could not be sent. Try again."
export const APPROVAL_STALE_TEXT = "That tool request is no longer waiting for an answer."
export const APPROVAL_NO_ARGUMENTS_TEXT = "No arguments"

export type ToolApprovalDecider = (
  approval: PendingToolApproval,
  decision: ToolApprovalDecisionKind,
) => Promise<ToolApprovalDecisionResult>

type AnswerPhase = "idle" | "sending" | "sent"

function visibleName(raw: string, fallback: string): string {
  return plainRefusalText(raw, 120) ?? fallback
}

export function toolApprovalTitle(approval: Pick<PendingToolApproval, "toolName" | "serverName">): string {
  return `Allow ${visibleName(approval.toolName, "this tool")} on ${visibleName(approval.serverName, "this server")}?`
}

export const TOOL_APPROVAL_ARGUMENTS_LIMIT = 2000

export function toolApprovalArguments(summary: string): string {
  return plainRefusalText(summary, TOOL_APPROVAL_ARGUMENTS_LIMIT) ?? APPROVAL_NO_ARGUMENTS_TEXT
}

export function ToolApprovalPrompt(props: {
  approval: PendingToolApproval
  decide: ToolApprovalDecider
  onStale: (id: string) => void
}) {
  const titleId = createUniqueId()
  const [phase, setPhase] = createSignal<AnswerPhase>("idle")
  const [alwaysRefused, setAlwaysRefused] = createSignal(false)
  const [failed, setFailed] = createSignal(false)

  const offerAlways = () => props.approval.sessionApproval && !alwaysRefused()

  const answer = async (decision: ToolApprovalDecisionKind): Promise<void> => {
    if (phase() !== "idle") return
    setPhase("sending")
    setFailed(false)
    try {
      const result = await props.decide(props.approval, decision)
      if (result.ok) {
        setPhase("sent")
        return
      }
      if (result.code === "approval_not_pending") {
        props.onStale(props.approval.id)
        return
      }
      setAlwaysRefused(true)
      setPhase("idle")
    } catch {
      setFailed(true)
      setPhase("idle")
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="tool-approval-prompt"
      class="flex w-full flex-col gap-2 rounded-lg border border-border-strong bg-raised p-3"
    >
      <h2 id={titleId} class="type-body font-medium break-words text-foreground">
        {toolApprovalTitle(props.approval)}
      </h2>
      <p class="type-body-sm text-muted-foreground">{APPROVAL_PAUSED_TEXT}</p>
      <pre
        data-testid="tool-approval-arguments"
        class="max-h-40 overflow-y-auto rounded-md border border-border bg-inset px-3 py-2 font-mono text-11-regular whitespace-pre-wrap break-all text-foreground"
      >
        {toolApprovalArguments(props.approval.argumentsSummary)}
      </pre>
      <Show when={offerAlways()}>
        <p class="type-body-sm text-subtle-foreground">{APPROVAL_SESSION_HINT}</p>
      </Show>
      <Show when={alwaysRefused()}>
        <p
          role="status"
          data-testid="tool-approval-always-refused"
          class="rounded-md border border-warning bg-warning-soft px-3 py-2 type-body-sm text-foreground"
        >
          {APPROVAL_ALWAYS_REFUSED_TEXT}
        </p>
      </Show>
      <Show when={failed()}>
        <p
          role="alert"
          data-testid="tool-approval-failed"
          class="rounded-md border border-destructive bg-destructive-soft px-3 py-2 type-body-sm text-foreground"
        >
          {APPROVAL_SEND_FAILED_TEXT}
        </p>
      </Show>
      <div data-component="approval">
        <ApprovalActions
          onDecide={(decision) => void answer(decision)}
          disabled={phase() !== "idle"}
          allowAlways={offerAlways()}
          alwaysLabel={APPROVAL_SESSION_LABEL}
          askReason={false}
        />
      </div>
    </section>
  )
}

export function ToolApprovalPrompts(props: {
  approvals: Accessor<readonly PendingToolApproval[]>
  decide: ToolApprovalDecider
  dismiss: (id: string) => void
}) {
  const [stale, setStale] = createSignal(false)

  const onStale = (id: string) => {
    props.dismiss(id)
    setStale(true)
  }

  return (
    <Show when={props.approvals().length > 0 || stale()}>
      <div class="flex w-full flex-col gap-2" data-testid="tool-approval-prompts">
        <For each={props.approvals()}>
          {(approval) => <ToolApprovalPrompt approval={approval} decide={props.decide} onStale={onStale} />}
        </For>
        <Show when={stale()}>
          <p role="status" data-testid="tool-approval-stale" class="type-body-sm text-muted-foreground">
            {APPROVAL_STALE_TEXT}
          </p>
        </Show>
      </div>
    </Show>
  )
}
