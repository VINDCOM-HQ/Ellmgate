import type {
  ApprovalRequest,
  MessageBlock,
  QuestionPrompt,
  ReplyMessage,
  SessionActivity,
  SessionMessage,
} from "@ellmgate-ai/sdk"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { createEffect, createMemo, For, type ParentProps, Show } from "solid-js"
import { useSessionData } from "../../providers/session-data"
import { useKitStrings } from "../../providers/kit-strings"
import { createFollowScroll } from "../../primitives/follow-scroll"
import { Card } from "../layout/card"
import { CompactionBar, CompactionNotice } from "./compaction"
import { BlockBody, MessageBody } from "./parts"
import { same } from "./parts/shared"
import { ReplySteps } from "./turn/reply-steps"
import {
  activityBlock,
  answeredQuestions,
  type CallRef,
  compactionTokenTotal,
  hasToolSteps,
  isAttachment,
  latestResponse,
  latestUserMessageId,
  turnThinking,
  repliesAfter,
  shellCommandBlock,
  userMessageIndex,
} from "./turn/turn-model"
import { createCountdown, createSteadyText, createTicker, elapsedLabel } from "./turn/turn-timing"
import { TurnProgress } from "./turn/turn-progress"
import { TurnThinking } from "./turn-thinking"
import { TurnResponse } from "./turn/turn-response"
import { formatTokens, readableError, statusForBlock } from "./turn/turn-text"

const NO_MESSAGES: SessionMessage[] = []
const NO_BLOCKS: MessageBlock[] = []
const NO_APPROVALS: ApprovalRequest[] = []
const NO_QUESTIONS: QuestionPrompt[] = []
const NO_REPLIES: ReplyMessage[] = []

export type { TerminalAction, TerminalCommand } from "../../markdown/enhance"
import type { TerminalAction } from "../../markdown/enhance"

type TurnSlotClasses = Partial<Record<"frame" | "body" | "message", string>>

export type ChatTurnProps = ParentProps<{
  sessionId: string
  turnId: string
  latestTurnId?: string
  showSteps?: boolean
  onToggleSteps?(): void
  onUserScroll?(): void
  terminalAction?: TerminalAction
  slotClasses?: TurnSlotClasses
}>

function FailureCard(props: { text: string }) {
  return (
    <Card class="error-card" tone="error">
      {props.text}
    </Card>
  )
}

export function ChatTurn(props: ChatTurnProps) {
  const i18n = useKitStrings()
  const data = useSessionData()
  const blocksOf = (messageId: string) => data.store.block[messageId] ?? NO_BLOCKS

  const messages = createMemo(() => data.store.message[props.sessionId] ?? NO_MESSAGES)
  const index = createMemo(() => userMessageIndex(messages(), props.turnId))
  const prompt = createMemo(() => {
    const message = messages()[index()]
    return message?.role === "user" ? message : undefined
  })
  const isLatest = createMemo(() => props.turnId === (props.latestTurnId ?? latestUserMessageId(messages())))
  const promptBlocks = createMemo(() => {
    const message = prompt()
    return message ? blocksOf(message.id) : NO_BLOCKS
  })
  const attachments = createMemo(() => promptBlocks().filter(isAttachment))
  const promptBody = createMemo(() => promptBlocks().filter((block) => !isAttachment(block)))
  const replies = createMemo(() => (prompt() ? repliesAfter(messages(), index()) : NO_REPLIES), NO_REPLIES, {
    equals: same,
  })

  const failure = createMemo(() => replies().find((message) => message.error)?.error)
  const failureText = createMemo(() => {
    const raw = failure()?.message
    return raw ? readableError(raw) : ""
  })
  const response = createMemo(() => latestResponse(replies(), blocksOf))
  const thinking = createMemo(() => turnThinking(replies(), blocksOf))
  const steps = createMemo(() => hasToolSteps(replies(), blocksOf))

  const approvals = createMemo(() => data.store.permission?.[props.sessionId] ?? NO_APPROVALS)
  const questions = createMemo(() => data.store.question?.[props.sessionId] ?? NO_QUESTIONS)
  const pendingCalls = createMemo(() =>
    [approvals()[0]?.toolCall, questions()[0]?.toolCall].filter((call): call is CallRef => call !== undefined),
  )
  const answered = createMemo(() =>
    props.showSteps || questions().length > 0 ? [] : answeredQuestions(replies(), blocksOf),
  )
  const shellBlock = createMemo(() => shellCommandBlock(promptBlocks(), replies(), blocksOf))

  const activity = createMemo(
    (): SessionActivity["status"] => data.store.session_status[props.sessionId]?.status ?? "idle",
  )
  const working = createMemo(() => activity() !== "idle" && isLatest())
  const retrying = createMemo(() => {
    const state = data.store.session_status[props.sessionId]
    if (state?.status !== "retrying" || !isLatest()) return undefined
    return { attempt: state.attempt, message: state.message, next: state.nextAttemptAt }
  })
  const compacted = createMemo(() => promptBlocks().some((block) => block.type === "context_compaction"))
  const compacting = () => working() && compacted()
  const hasSummary = createMemo(() => replies().some((reply) => reply.isSummary && reply.completedAt && !reply.error))
  const compactionTokens = createMemo(() => {
    if (!compacting()) return undefined
    const total = compactionTokenTotal(messages())
    return total === undefined ? undefined : formatTokens(total)
  })

  const status = createSteadyText(() => statusForBlock(activityBlock(replies(), blocksOf), i18n.t))
  const retrySeconds = createCountdown(() => retrying()?.next)
  const elapsed = createTicker(() => {
    const start = prompt()?.createdAt
    return start ? elapsedLabel(start, replies().at(-1)?.completedAt, i18n.locale()) : ""
  }, working)

  const follow = createFollowScroll({ active: working, onDetach: props.onUserScroll, anchoring: "auto" })
  let root: HTMLDivElement | undefined
  let sticky: HTMLDivElement | undefined
  const setStickyHeight = (height: number) =>
    root?.style.setProperty("--session-turn-sticky-height", `${Math.ceil(height)}px`)
  createResizeObserver(
    () => sticky,
    ({ height }) => setStickyHeight(height),
  )
  createEffect(() => {
    prompt()
    setStickyHeight(sticky ? sticky.getBoundingClientRect().height : 0)
  })

  const slots = (): TurnSlotClasses => props.slotClasses ?? {}
  const showProgress = () => steps() || retrying() || compacting() || (working() && !thinking() && !response())

  return (
    <div ref={root} data-component="turn" class={slots().frame}>
      <div ref={follow.bindViewport} onScroll={follow.onScroll} data-slot="turn-body" class={slots().body}>
        <div onClick={follow.onInteract}>
          <Show when={prompt()}>
            {(message) => (
              <div
                ref={follow.bindContent}
                data-message={message().id}
                data-slot="turn-message"
                class={slots().message}
              >
                <Show
                  when={shellBlock()}
                  fallback={
                    <>
                      <Show when={attachments().length}>
                        <div data-slot="turn-attachments" aria-live="off">
                          <MessageBody message={message()} blocks={attachments()} />
                        </div>
                      </Show>
                      <div ref={sticky} data-slot="turn-pinned">
                        <div data-slot="turn-message-body" aria-live="off">
                          <MessageBody message={message()} blocks={promptBody()} />
                        </div>
                        <Show when={showProgress()}>
                          <TurnProgress
                            working={working()}
                            compacting={compacting()}
                            expanded={props.showSteps}
                            expandable={steps()}
                            status={status()}
                            retry={retrying()}
                            retrySeconds={retrySeconds()}
                            elapsed={elapsed()}
                            onToggle={props.onToggleSteps}
                          />
                        </Show>
                        <CompactionBar active={compacting()} tokens={compactionTokens()} />
                      </div>
                      <CompactionNotice visible={!working() && compacted() && hasSummary()} text={i18n.t("kit.reply.compacted")} />
                      <Show when={Boolean(thinking())}>
                        <TurnThinking text={thinking()} replying={Boolean(response())} settled={!working()} />
                      </Show>
                      <Show when={props.showSteps && replies().length > 0}>
                        <div data-slot="turn-fold-inner" aria-hidden={working()}>
                          <For each={replies()}>
                            {(reply) => (
                              <ReplySteps
                                reply={reply}
                                liftedTextId={response()?.block.id}
                                pendingCalls={pendingCalls}
                              />
                            )}
                          </For>
                          <Show when={failure()}>
                            <FailureCard text={failureText()} />
                          </Show>
                        </div>
                      </Show>
                      <Show when={answered().length > 0}>
                        <div data-slot="turn-answered">
                          <For each={answered()}>
                            {(item) => <BlockBody block={item.block} message={item.message} />}
                          </For>
                        </div>
                      </Show>
                      <div aria-live="polite" class="sr-only">
                        {working() ? "" : response()?.block.text}
                      </div>
                      <Show when={response()}>
                        <TurnResponse
                          agent={response()?.agent}
                          text={response()?.block.text ?? ""}
                          blockId={response()?.block.id}
                          terminalAction={props.terminalAction}
                          hasDiffs={(message().summary?.changes?.length ?? 0) > 0}
                        />
                      </Show>
                      <Show when={failure() && !props.showSteps}>
                        <FailureCard text={failureText()} />
                      </Show>
                    </>
                  }
                >
                  {(block) => <BlockBody block={block()} message={message()} startOpen />}
                </Show>
              </div>
            )}
          </Show>
          {props.children}
        </div>
      </div>
    </div>
  )
}
