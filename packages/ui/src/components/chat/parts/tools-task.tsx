import type { ApprovalDecision, ApprovalRequest, ToolCallBlock } from "@ellmgate-ai/sdk"
import { createMemo, For, Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { useSessionData } from "../../../providers/session-data"
import { useKitStrings } from "../../../providers/kit-strings"
import { createFollowScroll } from "../../../primitives/follow-scroll"
import { ToolCard, FallbackToolCard, type ToolHeading } from "../tool-card"
import { Icon } from "../../display/icon"
import { ApprovalActions } from "../approval-actions"
import { metadataOf } from "../tool-metadata"
import { toolStateInput, toolStateMetadata, toolStateOutput, toolStateTitle } from "../tool-state"
import { toolViewFor, defineToolView, type ToolViewProps } from "./renderers"
import { sessionToolCalls } from "./shared"
import { toolSummaryFor } from "./tool-info"
import { textField } from "./tool-input"

function ChildToolLine(props: { call: ToolCallBlock }) {
  const summary = createMemo(() => toolSummaryFor(props.call.toolName, toolStateInput(props.call.progress)))
  const detail = () => summary().detail || toolStateTitle(props.call.progress)
  return (
    <div data-slot="subtask-row">
      <Icon name={summary().glyph} size="sm" />
      <span data-slot="subtask-title">{summary().label}</span>
      <Show when={detail()}>
        <span data-slot="subtask-subtitle">{detail()}</span>
      </Show>
    </div>
  )
}

function ChildToolView(props: { call: ToolCallBlock }) {
  return (
    <Dynamic
      component={toolViewFor(props.call.toolName) ?? FallbackToolCard}
      name={props.call.toolName}
      input={toolStateInput(props.call.progress)}
      metadata={toolStateMetadata(props.call.progress)}
      output={toolStateOutput(props.call.progress)}
      status={props.call.progress.status}
      startOpen={true}
    />
  )
}

function TaskTool(props: ToolViewProps) {
  const data = useSessionData()
  const i18n = useKitStrings()
  const childSession = () => metadataOf(props.metadata, "task")?.sessionId
  const childCalls = createMemo(() => {
    const id = childSession()
    return id ? sessionToolCalls(data.store, id) : []
  })
  const pending = createMemo((): ApprovalRequest | undefined => {
    const id = childSession()
    return id ? data.store.permission?.[id]?.[0] : undefined
  })
  const pendingCall = createMemo(() => {
    const request = pending()
    const id = childSession()
    const target = request?.toolCall
    if (!target || !id) return undefined
    const message = (data.store.message[id] ?? []).findLast((item) => item.id === target.messageId)
    if (!message) return undefined
    return (data.store.block[message.id] ?? []).find(
      (block): block is ToolCallBlock & { type: "tool_call" } =>
        block.type === "tool_call" && block.callId === target.callId,
    )
  })
  const heading = (): ToolHeading => ({
    label: i18n.t("kit.tool.name.agent", { type: textField(props.input, "subagent_type") || props.name }),
    labelClass: "capitalize",
    detail: textField(props.input, "description"),
  })
  const openChild = () => {
    const id = childSession()
    if (id) data.navigateToSession?.(id)
  }
  const respond = (decision: ApprovalDecision["decision"], message?: string) => {
    const request = pending()
    if (!request || !data.respondToPermission) return
    data.respondToPermission({ sessionId: request.sessionId, approvalId: request.id, decision, message })
  }
  const follow = createFollowScroll({ active: () => true, anchoring: "auto" })

  return (
    <div data-component="call-frame" data-permission={Boolean(pending())}>
      <Show
        when={pending()}
        fallback={
          <ToolCard glyph="task" startOpen={true} heading={heading()} onDetailClick={openChild}>
            <div ref={follow.bindViewport} onScroll={follow.onScroll} data-component="call-output" data-scrollable>
              <div ref={follow.bindContent} data-component="subtask-list">
                <For each={childCalls()}>{(call) => <ChildToolLine call={call} />}</For>
              </div>
            </div>
          </ToolCard>
        }
      >
        <Show
          when={pendingCall()}
          fallback={<ToolCard glyph="task" startOpen={true} heading={heading()} onDetailClick={openChild} />}
        >
          {(call) => <ChildToolView call={call()} />}
        </Show>
        <div data-component="approval">
          <ApprovalActions onDecide={respond} />
        </div>
      </Show>
    </div>
  )
}

defineToolView("task", TaskTool)
