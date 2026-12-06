import type { ApprovalDecision, ToolCallBlock } from "@ellmgate-ai/sdk"
import { Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { useSessionData } from "../../../providers/session-data"
import { ApprovalActions } from "../approval-actions"
import { QuestionPrompt } from "../question-prompt"
import { FallbackToolCard } from "../tool-card"
import { toolStateFailure, toolStateInput, toolStateMetadata, toolStateOutput } from "../tool-state"
import { trackCallAsks } from "./call-asks"
import { defineBlockView, type BlockViewProps, toolViewFor } from "./renderers"
import { ToolError } from "./tool-error"

type Decision = ApprovalDecision["decision"]

function ToolCall(props: BlockViewProps & { call: ToolCallBlock }) {
  const data = useSessionData()
  const session = () => props.message.sessionId
  const asks = trackCallAsks({
    callId: () => props.call.callId,
    approvals: () => data.store.permission?.[session()],
    questions: () => data.store.question?.[session()],
  })
  const awaitingUser = () => asks.showApproval() || asks.showQuestion()

  const decide = (decision: Decision, message?: string) => {
    const request = asks.approval()
    const reply = data.respondToPermission
    if (request && reply) reply({ sessionId: request.sessionId, approvalId: request.id, decision, message })
  }

  const renderedTool = () => (
    <Dynamic
      component={toolViewFor(props.call.toolName) ?? FallbackToolCard}
      name={props.call.toolName}
      input={toolStateInput(props.call.progress)}
      metadata={toolStateMetadata(props.call.progress)}
      output={toolStateOutput(props.call.progress)}
      status={props.call.progress.status}
      summaryOnly={props.summaryOnly}
      startOpen={props.startOpen}
      expand={asks.everAsked()}
      pinnedOpen={awaitingUser()}
    />
  )

  return (
    <div data-component="call-frame" data-permission={asks.showApproval()} data-question={asks.showQuestion()}>
      <Show when={toolStateFailure(props.call.progress)} fallback={renderedTool()}>
        {(error) => <ToolError error={error()} />}
      </Show>
      <Show when={asks.showApproval() && asks.approval()}>
        <div data-component="approval">
          <ApprovalActions onDecide={decide} />
        </div>
      </Show>
      <Show when={asks.showQuestion() ? asks.question() : undefined}>
        {(request) => <QuestionPrompt request={request()} />}
      </Show>
    </div>
  )
}

const asToolCall = (props: BlockViewProps) => (props.block.type === "tool_call" ? props.block : undefined)

defineBlockView("tool_call", (props) => (
  <Show when={asToolCall(props)}>{(call) => <ToolCall {...props} call={call()} />}</Show>
))
