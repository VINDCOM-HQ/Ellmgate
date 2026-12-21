import { Fragment } from "preact"
import { useRef, useState } from "preact/hooks"
import { renderMarkdown } from "./markdown"
import { logoMark } from "./logo"
import { ChevronRightIcon } from "./icons"
import type { ToolInfo, TranscriptMessage, TranscriptPart } from "./store"
import { policyStops, type TurnPolicyStop } from "./transcript-map"
import { PolicyBlockNotice, type PolicyChoiceOffer } from "./policy-view"
import type { TriggerResultView } from "./harness-store"
import { resultsAfter, TriggerResults } from "./trigger-results"
import {
  classifyToolDenial,
  denialDetail,
  denialPolicyDetail,
  POLICY_DETAIL_SUMMARY,
  type ToolDenial,
} from "./tool-denial"

function turnAuthor(agent: string | undefined): string {
  if (agent === "build") return "Build Agent"
  if (agent === "plan") return "Plan Agent"
  return agent || "Assistant"
}

export function Transcript(props: {
  messages: TranscriptMessage[]
  streaming: boolean
  liveReasoningMessageId?: string
  policyChoice?: PolicyChoiceOffer
  triggerResults?: readonly TriggerResultView[]
  openSessionId?: string
}) {
  const results = resultsAfter(props.triggerResults ?? [], props.messages)
  if (props.messages.length === 0) {
    return props.streaming ? (
      <div class="eg-transcript eg-view-enter">
        <StreamingCue />
      </div>
    ) : null
  }
  const lastIndex = props.messages.length - 1
  const awaitingAssistant = props.streaming && props.messages[lastIndex]?.role !== "assistant"
  const stops = policyStops(props.messages)
  const offer = props.streaming ? undefined : props.policyChoice
  return (
    <div class="eg-transcript eg-view-enter">
      {props.messages.map((message, index) => (
        <Fragment key={message.id}>
          <MessageRow
            message={message}
            active={props.streaming && index === lastIndex}
            liveReasoning={props.streaming && props.liveReasoningMessageId === message.id}
            stop={stops.get(message.id)}
            offer={index === lastIndex ? offer : undefined}
          />
          <TriggerResults results={results.get(message.id) ?? []} openSessionId={props.openSessionId} />
        </Fragment>
      ))}
      {awaitingAssistant ? <StreamingCue /> : null}
    </div>
  )
}

function MessageRow(props: {
  message: TranscriptMessage
  active: boolean
  liveReasoning: boolean
  stop?: TurnPolicyStop
  offer?: PolicyChoiceOffer
}) {
  const { message } = props
  if (message.role === "user") {
    return (
      <div class="eg-row eg-row--user">
        <div class="eg-bubble eg-bubble--user">
          {message.parts.map((part) => (
            <UserPart key={part.id} part={part} />
          ))}
        </div>
      </div>
    )
  }
  const hasReply = message.parts.some((part) => part.kind === "text" && part.text?.trim())
  const showTyping = props.active && message.parts.length === 0
  return (
    <div class="eg-row eg-row--assistant">
      <img class="eg-agent-logo" src={logoMark} alt="" draggable={false} />
      <div class="eg-agent-body">
        <span class="eg-turn-author">{turnAuthor(message.agent)}</span>
        {showTyping ? (
          <TypingDots />
        ) : (
          message.parts.map((part) => (
            <AssistantPart key={part.id} part={part} liveReasoning={props.liveReasoning} hasReply={hasReply} />
          ))
        )}
        {props.stop ? <PolicyBlockNotice stop={props.stop} offer={props.offer} /> : null}
      </div>
    </div>
  )
}

function UserPart(props: { part: TranscriptPart }) {
  if (props.part.kind !== "text") return null
  return <div class="eg-user-text">{props.part.text}</div>
}

function AssistantPart(props: { part: TranscriptPart; liveReasoning: boolean; hasReply: boolean }) {
  const { part } = props
  if (part.kind === "text") {
    return <div class="eg-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(part.text ?? "") }} />
  }
  if (part.kind === "reasoning") {
    if (!part.text?.trim()) return null
    return <ReasoningDisclosure text={part.text} live={props.liveReasoning} hasReply={props.hasReply} />
  }
  if (part.kind === "tool" && part.tool) {
    return <ToolCard tool={part.tool} />
  }
  return null
}

function ReasoningDisclosure(props: { text: string; live: boolean; hasReply: boolean }) {
  const [manualOpen, setManualOpen] = useState<boolean>()
  const sawReply = useRef(false)
  if (props.hasReply) sawReply.current = true
  const open = manualOpen ?? (props.live && !sawReply.current)
  return (
    <details class="eg-reasoning" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          setManualOpen(!open)
        }}
      >
        Thinking
      </summary>
      <div class="eg-reasoning-body">{props.text}</div>
    </details>
  )
}

function toolDenialOf(tool: ToolInfo): ToolDenial | undefined {
  if (tool.status !== "error") return undefined
  return classifyToolDenial({
    failure: tool.failure,
    feedback: tool.feedback,
    errorMessage: tool.error,
    refusalSource: tool.refusalSource,
    policyDetail: tool.policyDetail,
  })
}

function PolicyDetail(props: { detail: string }) {
  return (
    <details class="eg-reasoning eg-tool-policy-detail">
      <summary>{POLICY_DETAIL_SUMMARY}</summary>
      <div class="eg-reasoning-body">{props.detail}</div>
    </details>
  )
}

function ToolCard(props: { tool: ToolInfo }) {
  const { tool } = props
  const denial = toolDenialOf(tool)
  const modifier = denial?.label ?? tool.status
  const detail = denial ? denialDetail(denial) : undefined
  const policyDetail = denial ? denialPolicyDetail(denial) : undefined
  return (
    <div class={`eg-tool eg-tool--${modifier}`}>
      <div class="eg-tool-head">
        <span class="eg-tool-glyph">
          <ChevronRightIcon size={14} />
        </span>
        <span class="eg-tool-name">{tool.name}</span>
        <StatusChip status={tool.status} denial={denial} />
      </div>
      {tool.title ? <div class="eg-tool-title">{tool.title}</div> : null}
      {denial ? (
        detail ? (
          <div class="eg-tool-denial">{detail}</div>
        ) : null
      ) : tool.status === "error" && tool.error ? (
        <div class="eg-tool-denial">{clamp(tool.error)}</div>
      ) : null}
      {policyDetail ? <PolicyDetail detail={policyDetail} /> : null}
      {tool.output ? <pre class="eg-tool-output">{clamp(tool.output)}</pre> : null}
    </div>
  )
}

function StatusChip(props: { status: ToolInfo["status"]; denial?: ToolDenial }) {
  const label =
    props.denial?.caption ??
    (props.status === "running"
      ? "running"
      : props.status === "completed"
        ? "done"
        : props.status === "error"
          ? "error"
          : "pending")
  const modifier = props.denial?.label ?? props.status
  return <span class={`eg-chip eg-chip--${modifier}`}>{label}</span>
}

function TypingDots() {
  return (
    <div class="eg-typing">
      <span></span>
      <span></span>
      <span></span>
    </div>
  )
}

function StreamingCue() {
  return (
    <div class="eg-row eg-row--assistant">
      <img class="eg-agent-logo eg-agent-logo--pulse" src={logoMark} alt="Ellmgate" draggable={false} />
      <div class="eg-agent-body">
        <TypingDots />
      </div>
    </div>
  )
}

function clamp(text: string): string {
  const limit = 4000
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text
}
