import { createEffect, on, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { formatRequestError } from "./error-message"
import type { useConversations } from "@/context/conversation/conversation-store"
import type { useDirectoryClient } from "@/context/engine/directory-client"
import type { useLocale } from "@/context/locale/locale"

export type TitleEditorState = {
  draft: string
  editing: boolean
  saving: boolean
  menuOpen: boolean
  pendingRename: boolean
}

const idleTitleEditor = (): TitleEditorState => ({
  draft: "",
  editing: false,
  saving: false,
  menuOpen: false,
  pendingRename: false,
})

export const titleToCommit = (draft: string, current: string | undefined): string | undefined => {
  const cleaned = draft.trim()
  if (!cleaned || cleaned === (current ?? "")) return undefined
  return cleaned
}

export function createTitleEditor(deps: {
  sessionId: () => string | undefined
  sessionKey: Accessor<string>
  currentTitle: () => string | undefined
  dirClient: ReturnType<typeof useDirectoryClient>
  conversations: ReturnType<typeof useConversations>
  i18n: ReturnType<typeof useLocale>
}) {
  const [title, setTitle] = createStore<TitleEditorState>(idleTitleEditor())
  let field: HTMLInputElement | undefined

  createEffect(on(deps.sessionKey, () => setTitle(idleTitleEditor()), { defer: true }))

  const stopEditing = () => setTitle({ editing: false, saving: false })

  const begin = () => {
    if (!deps.sessionId()) return
    setTitle({ editing: true, draft: deps.currentTitle() ?? "" })
    requestAnimationFrame(() => {
      field?.focus()
      field?.select()
    })
  }

  const cancel = () => {
    if (!title.saving) stopEditing()
  }

  const commit = async () => {
    const sessionId = deps.sessionId()
    if (!sessionId || title.saving) return
    const next = titleToCommit(title.draft, deps.currentTitle())
    if (!next) {
      stopEditing()
      return
    }
    setTitle({ saving: true })
    try {
      await deps.dirClient.client.updateSession({ sessionId, updateSessionRequest: { title: next } })
    } catch (err) {
      setTitle({ saving: false })
      const fallback = deps.i18n.t("shared.state.requestFailed")
      showToast({ title: fallback, description: formatRequestError(err, fallback) })
      return
    }
    deps.conversations.set("session", (item) => item.id === sessionId, "title", next)
    stopEditing()
  }

  return {
    state: title,
    update: setTitle,
    setFieldRef: (el: HTMLInputElement | undefined) => {
      field = el
    },
    begin,
    cancel,
    commit,
  }
}
