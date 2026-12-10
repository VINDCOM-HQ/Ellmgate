import { createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useComposerDraft, type ImageAttachmentPart, type MediaAttachmentPart } from "@/context/composer/composer-draft"
import { useConversations } from "@/context/conversation/conversation-store"
import { generateSuggestions } from "@/utils/smart-suggestions"
import { countComments } from "./composer-rules"
import { composerSendBlock, useComposerFolder } from "./composer-folder"

const isImage = (part: { type: string }): part is ImageAttachmentPart => part.type === "image"
const isMedia = (part: { type: string }): part is MediaAttachmentPart => part.type === "media"

export function useComposerState() {
  const route = useParams()
  const synced = useConversations()
  const turnSetup = useTurnSetup()
  const draft = useComposerDraft()
  const folder = useComposerFolder()

  const sessionId = () => route.id
  const info = createMemo(() => {
    const id = sessionId()
    return id ? synced.session.get(id) : undefined
  })
  const working = createMemo(() => {
    const status = synced.data.session_status[sessionId() ?? ""]?.status ?? "idle"
    return status !== "idle"
  })
  const sendBlock = createMemo(() =>
    composerSendBlock({ model: turnSetup.model.sendBlock(), folderResolved: folder.resolved(), newChat: !sessionId() }),
  )
  const sendBlocked = createMemo(() => (working() ? undefined : sendBlock()))
  const images = createMemo(() => draft.current().filter(isImage))
  const media = createMemo(() => draft.current().filter(isMedia))
  const commentCount = createMemo(() => countComments(draft.context.items()))
  const suggestions = createMemo(() => {
    const id = sessionId()
    const history = id && id !== "new" ? (synced.data.message[id] ?? []) : []
    return history.length === 0 ? [] : generateSuggestions(history, synced.data.block)
  })

  return { sessionId, info, working, sendBlock, sendBlocked, images, media, commentCount, suggestions }
}
