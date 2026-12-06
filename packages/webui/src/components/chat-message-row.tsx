import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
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
      class="flex w-full min-w-0"
      classList={{
        "justify-end": isUser(),
        "justify-start": !isUser(),
      }}
      data-testid="chat-message"
      data-message-id={props.row.info.id}
      data-message-role={role()}
      aria-label={isUser() ? "User message" : "Assistant message"}
    >
      <Show
        when={isUser()}
        fallback={
          <div class="webui-assistant-message-width flex w-full min-w-0 flex-col items-start gap-1.5">
            <div class="min-w-0 break-words px-0 py-0.5 type-body text-foreground">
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
                  <span
                    class="px-2 text-11-regular text-subtle-foreground"
                    title={`${inTok} prompt tokens + ${outTok} completion tokens`}
                  >
                    {inTok.toLocaleString()} ↑ · {outTok.toLocaleString()} ↓ tokens
                  </span>
                ) : null
              })()}
            </Show>
          </div>
        }
      >
        <Show
          when={props.editingMessageId() === props.row.info.id}
          fallback={
            <div class="webui-user-message-width group relative flex w-fit min-w-0 flex-col items-end">
              <CollapsibleUserMessageBubble contentKey={`${props.row.info.id}-${plainCopyText()}`}>
                <Show when={props.chat.messageSealedUnavailable(props.row.info.id)} fallback={<MessageBody />}>
                  <p class="type-body-sm italic text-muted-foreground">
                    This message could not be decrypted (gateway encryption key may have changed).
                  </p>
                </Show>
              </CollapsibleUserMessageBubble>
              <Show when={props.row.attachments && props.row.attachments.length > 0}>
                <MessageAttachments
                  attachments={props.row.attachments!}
                  messageId={props.row.info.id}
                  load={(mid, aid) => props.chat.getAttachmentBlob(mid, aid)}
                />
              </Show>
              <BranchSwitcher
                nav={() => props.chat.branchNavFor(props.row.info.id)}
                onSelect={(dir) => void props.chat.selectBranch(props.row.info.id, dir)}
                disabled={() => props.chat.sending()}
              />
              <div class="pointer-events-none absolute right-0 top-full z-10 flex justify-end pt-1.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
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
              class="w-full resize-none rounded-2xl border border-border bg-[var(--webui-composer-bg)] px-4 py-2.5 type-body text-foreground shadow-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-blue-400/50"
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
