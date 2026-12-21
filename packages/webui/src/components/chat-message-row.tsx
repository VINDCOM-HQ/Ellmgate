import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import { turnPersonaLabel } from "@ellmgate-ai/ui/primitives/turn-persona"
import { TurnThinking } from "@ellmgate-ai/ui/chat/turn-thinking"
import { STREAMING_ASSISTANT_ID } from "@/hooks/gateway-chat-rows"
import { Markdown } from "@ellmgate-ai/ui/files/markdown"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import { BranchSwitcher } from "@/components/branch-switcher"
import { AssistantMessageActions, type AssistantFeedback } from "@/components/assistant-message-actions"
import { UserMessageActions } from "@/components/user-message-actions"
import { ArtifactPreview } from "@/components/artifact-preview"
import { AssistantMarkdownTypewriter } from "@/components/assistant-markdown-typewriter"
import { CollapsibleUserMessageBubble } from "@/components/collapsible-user-message-bubble"
import { MessageAttachments } from "@/components/message-attachments"
import { extractArtifact } from "@/utils/artifacts"
import { assistantTurnCompleteForWebui } from "@/utils/assistant-turn-complete"
import { markdownSourceFromParts, messageRole, supplementaryPartLines } from "@/utils/message-text"

type ChatApi = ReturnType<typeof useGatewayChat>
type ModelsApi = ReturnType<typeof useAdminChatModels>
type DisplayRow = NonNullable<ReturnType<ChatApi["messagesForDisplay"]>>[number]

export function ChatMessageRow(props: {
  row: DisplayRow
  index: Accessor<number>
  chat: ChatApi
  models: ModelsApi
  assistantFeedback: Accessor<Record<string, "up" | "down">>
  setAssistantFeedback: Setter<Record<string, "up" | "down">>
  editingMessageId: Accessor<string | null>
  editDraft: Accessor<string>
  setEditDraft: Setter<string>
  beginEdit: (messageId: string, current: string) => void
  cancelEdit: () => void
  commitEdit: (messageId: string) => Promise<void>
  scrollLastMessageToTop: () => void
  messageListSafe: ChatApi["messagesForDisplay"]
}) {
  const role = () => messageRole(props.row.info)
  const md = () => markdownSourceFromParts(props.row.parts)
  const extra = () => supplementaryPartLines(props.row.parts)
  const plainCopyText = () => {
    const base = md().trim()
    const ext = extra()
    if (ext.length === 0) return base
    const extraBlock = ext.join("\n\n")
    return base ? `${base}\n\n${extraBlock}` : extraBlock
  }
  const isUser = () => role() === "user"
  const thinking = () => props.chat.thinkingForMessage(props.row.info.id)
  const author = () => {
    const info = props.row.info
    return turnPersonaLabel(info.role === "assistant" ? info.personaName : undefined)
  }
  const canResendUser = () => {
    const list = props.messageListSafe() ?? []
    const next = list[props.index() + 1]
    return next?.info.role === "assistant"
  }
  const MessageBody = () => (
    <>
      <Show when={md().trim()}>
        <Show
          when={!isUser() && props.chat.typingRevealMessageId() === props.row.info.id}
          fallback={<Markdown text={md()} cacheKey={`webui-msg-${props.row.info.id}`} class="webui-chat-markdown" />}
        >
          <AssistantMarkdownTypewriter
            fullText={md()}
            onComplete={() => props.chat.clearTypingReveal()}
            onTick={() => props.scrollLastMessageToTop()}
            cacheKeyPrefix={`webui-msg-${props.row.info.id}`}
            class="webui-chat-markdown"
          />
        </Show>
      </Show>
      <Show when={isUser() || props.chat.typingRevealMessageId() !== props.row.info.id}>
        <For each={extra()}>
          {(line, i) => (
            <p
              class="whitespace-pre-wrap border-l-2 border-border pl-2 type-body-sm text-subtle-foreground"
              classList={{
                "mt-2": i() > 0 || !!md().trim(),
              }}
            >
              {line}
            </p>
          )}
        </For>
      </Show>
    </>
  )
  return (
    <article
      class="webui-thread-row flex w-full min-w-0"
      classList={{
        "justify-end": isUser(),
        "justify-start": !isUser(),
      }}
      data-testid="chat-message"
      data-message-id={props.row.info.id}
      data-message-role={role()}
      aria-label={isUser() ? "User message" : `${author()} message`}
    >
      <Show
        when={isUser()}
        fallback={
          <div class="webui-assistant-message-width flex w-full min-w-0 flex-col items-start gap-1.5">
            <span class="webui-thread-author" aria-hidden="true">
              {author()}
            </span>
            <Show when={thinking()}>
              {(preview) => (
                <TurnThinking
                  text={preview().text}
                  replying={Boolean(md().trim())}
                  settled={props.row.info.id !== STREAMING_ASSISTANT_ID}
                  manualOpen={preview().manualOpen}
                  onManualChange={(open) => props.chat.setThinkingOpen(props.row.info.id, open)}
                />
              )}
            </Show>
            <div class="webui-thread-answer type-body text-foreground">
              <Show when={props.chat.messageSealedUnavailable(props.row.info.id)} fallback={<MessageBody />}>
                <p class="type-body-sm italic text-muted-foreground">
                  This message could not be decrypted (gateway encryption key may have changed). Retry and edit are
                  unavailable for this turn.
                </p>
              </Show>
            </div>
            <Show when={props.chat.typingRevealMessageId() !== props.row.info.id && extractArtifact(md())}>
              {(art) => <ArtifactPreview artifact={art()} />}
            </Show>
            <Show
              when={
                assistantTurnCompleteForWebui(props.row.info) &&
                props.chat.typingRevealMessageId() !== props.row.info.id
              }
            >
              <div class="webui-thread-footer">
                <BranchSwitcher
                  nav={() => props.chat.branchNavFor(props.row.info.id)}
                  onSelect={(dir) => void props.chat.selectBranch(props.row.info.id, dir)}
                  disabled={() => props.chat.sending()}
                />
                <AssistantMessageActions
                  plainText={plainCopyText()}
                  feedback={() => props.assistantFeedback()[props.row.info.id] as AssistantFeedback}
                  onFeedback={(next) => {
                    const id = props.row.info.id
                    props.setAssistantFeedback((prev) => {
                      const n = { ...prev }
                      if (next === undefined) {
                        delete n[id]
                      } else {
                        n[id] = next
                      }
                      return n
                    })
                  }}
                  onTryAgain={() =>
                    props.chat.retryAssistantMessage(props.row.info.id, props.models.selection()?.modelId)
                  }
                  onDelete={
                    props.row.info.id.startsWith("gw-") ? undefined : () => props.chat.deleteMessage(props.row.info.id)
                  }
                  disabled={props.chat.sending()}
                />
                {(() => {
                  const info = props.row.info
                  const t = info.role === "assistant" ? info.tokens : undefined
                  const inTok = t?.input ?? 0
                  const outTok = t?.output ?? 0
                  return inTok + outTok > 0 ? (
                    <span class="webui-thread-usage" title={`${inTok} prompt tokens + ${outTok} completion tokens`}>
                      {inTok.toLocaleString()} ↑ · {outTok.toLocaleString()} ↓ tokens
                    </span>
                  ) : null
                })()}
              </div>
            </Show>
          </div>
        }
      >
        <Show
          when={props.editingMessageId() === props.row.info.id}
          fallback={
            <div class="webui-user-message-width flex w-fit min-w-0 flex-col items-end gap-1.5">
              <span class="webui-thread-author" aria-hidden="true">
                You
              </span>
              <Show when={md().trim() || (!props.row.attachments?.length && !props.row.pendingAttachmentNames?.length)}>
                <CollapsibleUserMessageBubble contentKey={`${props.row.info.id}-${plainCopyText()}`}>
                  <Show when={props.chat.messageSealedUnavailable(props.row.info.id)} fallback={<MessageBody />}>
                    <p class="type-body-sm italic text-muted-foreground">
                      This message could not be decrypted (gateway encryption key may have changed).
                    </p>
                  </Show>
                </CollapsibleUserMessageBubble>
              </Show>
              <Show when={props.row.pendingAttachmentNames?.length}>
                <ul aria-label="Sending attachments" class="flex flex-wrap justify-end gap-2">
                  <For each={props.row.pendingAttachmentNames}>
                    {(name) => (
                      <li class="max-w-full truncate rounded-lg border border-border px-3 py-2 type-body-sm">{name}</li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={props.row.attachments?.length}>
                <MessageAttachments
                  attachments={props.row.attachments!}
                  messageId={props.row.info.id}
                  load={(mid, aid) => props.chat.getAttachmentBlob(props.row.info.sessionId, mid, aid)}
                />
              </Show>
              <BranchSwitcher
                nav={() => props.chat.branchNavFor(props.row.info.id)}
                onSelect={(dir) => void props.chat.selectBranch(props.row.info.id, dir)}
                disabled={() => props.chat.sending()}
              />
              <div class="webui-thread-user-actions">
                <UserMessageActions
                  plainText={plainCopyText()}
                  canResend={canResendUser}
                  onResend={() => props.chat.resendUserMessage(props.row.info.id)}
                  onEdit={
                    props.row.info.id.startsWith("gw-")
                      ? undefined
                      : () => props.beginEdit(props.row.info.id, md().trim())
                  }
                  onDelete={
                    props.row.info.id.startsWith("gw-") ? undefined : () => props.chat.deleteMessage(props.row.info.id)
                  }
                  disabled={props.chat.sending()}
                />
              </div>
            </div>
          }
        >
          <div class="webui-chat-content-width flex w-full flex-col items-stretch gap-2">
            <textarea
              class="webui-thread-edit type-body"
              aria-label="Edit message"
              value={props.editDraft()}
              rows={1}
              ref={(el: HTMLTextAreaElement) => {
                const grow = () => {
                  el.style.height = "auto"
                  el.style.height = `${Math.min(el.scrollHeight, 320)}px`
                }
                queueMicrotask(() => {
                  el.focus()
                  const end = el.value.length
                  el.setSelectionRange(end, end)
                  grow()
                })
                el.addEventListener("input", grow)
              }}
              onInput={(e) => props.setEditDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.isComposing) return
                if (e.key === "Escape") {
                  e.preventDefault()
                  props.cancelEdit()
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void props.commitEdit(props.row.info.id)
                }
              }}
            />
            <div class="flex items-center justify-end gap-2">
              <button
                type="button"
                class="rounded-lg px-3 py-1.5 type-body-sm text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground"
                onClick={props.cancelEdit}
              >
                Cancel
              </button>
              <button
                type="button"
                class="rounded-lg bg-[color:var(--webui-accent)] px-3 py-1.5 type-body-sm font-medium text-[color:var(--webui-accent-fg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!props.editDraft().trim() || props.chat.sending()}
                onClick={() => void props.commitEdit(props.row.info.id)}
              >
                Send
              </button>
            </div>
          </div>
        </Show>
      </Show>
    </article>
  )
}
