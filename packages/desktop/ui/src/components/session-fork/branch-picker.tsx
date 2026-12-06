import { createMemo, type Component } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { PickerList } from "@ellmgate-ai/ui/controls/picker-list"
import { idempotencyKey } from "@ellmgate-ai/sdk"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useLocale } from "@/context/locale/locale"
import { useComposerDraft } from "@/context/composer/composer-draft"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { draftFromMessageBlocks } from "@/utils/message-draft"
import { STRETCH_SCROLL } from "@/components/model-picker/model-list"
import { forkPoints, shortTime, type ForkPoint } from "@/components/session-fork/forkable"

function useForkPoints() {
  const route = useParams()
  const synced = useConversations()
  const blocksOf = (messageId: string) => synced.data.block[messageId] ?? []
  const points = createMemo(() => {
    const sessionId = route.id
    return sessionId ? forkPoints(synced.data.message[sessionId] ?? [], blocksOf, shortTime) : []
  })
  return { route, blocksOf, points }
}

function useForkRunner(blocksOf: (messageId: string) => Parameters<typeof draftFromMessageBlocks>[0]) {
  const go = useNavigate()
  const workspace = useDirectoryClient()
  const composer = useComposerDraft()
  const dialogs = useModalStack()
  const { t } = useLocale()

  return async (sessionId: string, messageId: string) => {
    const restored = draftFromMessageBlocks(blocksOf(messageId), {
      directory: workspace.directory,
      attachmentName: t("shared.state.attachment"),
    })
    dialogs.dismiss()
    const response = await workspace.client.forkSession({
      "Idempotency-Key": idempotencyKey(),
      sessionId,
      forkSessionRequest: { messageId },
    })
    const child = response.data?.data
    if (!child) return
    go(`/${toBase64Url(workspace.directory)}/session/${child.id}`)
    requestAnimationFrame(() => composer.set(restored))
  }
}

function ForkRow(props: { point: ForkPoint }) {
  return (
    <div class="flex gap-2 items-center w-full font-normal">
      <span class="flex-1 min-w-0 text-left truncate">{props.point.text}</span>
      <span class="shrink-0 text-muted-foreground">{props.point.time}</span>
    </div>
  )
}

export const BranchPickerDialog: Component = () => {
  const { t } = useLocale()
  const { route, blocksOf, points } = useForkPoints()
  const runFork = useForkRunner(blocksOf)

  const choose = (point: ForkPoint | undefined) => {
    const sessionId = route.id
    if (point && sessionId) void runFork(sessionId, point.id)
  }

  return (
    <Dialog title={t("run.chat.branch")}>
      <PickerList
        class={STRETCH_SCROLL}
        searchBar={{ placeholder: t("shared.input.filter"), autofocus: true }}
        emptyText={t("branch.none")}
        items={points}
        keyOf={(point) => point.id}
        matchOn={["text"]}
        onChoose={choose}
      >
        {(point) => <ForkRow point={point} />}
      </PickerList>
    </Dialog>
  )
}
