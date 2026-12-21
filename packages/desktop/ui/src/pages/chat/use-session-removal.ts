import { timestampOf } from "@ellmgate-ai/sdk"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useDirectoryClient } from "@/context/engine/directory-client"
import type { useConversations } from "@/context/conversation/conversation-store"
import type { useLocale } from "@/context/locale/locale"
import { formatRequestError } from "./error-message"
import { landingAfterRemoval, neighbourOf, rootSessionsOnly, withoutSubtree } from "./session-tree"

type RemovalDeps = {
  dirClient: ReturnType<typeof useDirectoryClient>
  conversations: ReturnType<typeof useConversations>
  i18n: ReturnType<typeof useLocale>
  directory: () => string | undefined
  currentID: () => string | undefined
  navigate: (path: string) => void
}

export function createSessionRemoval(deps: RemovalDeps) {
  const failureText = (err: unknown) => formatRequestError(err, deps.i18n.t("shared.state.requestFailed"))

  const leaveIfViewing = (removedID: string, parentId: string | undefined, neighbourID: string | undefined) => {
    if (deps.currentID() !== removedID) return
    deps.navigate(landingAfterRemoval({ directory: deps.directory(), parentId, neighbourID }))
  }

  const archive = async (sessionId: string) => {
    const directory = deps.directory()
    const target = deps.conversations.session.get(sessionId)
    if (!target) return
    const neighbour = neighbourOf(deps.conversations.data.session ?? [], sessionId)
    try {
      await deps.dirClient.client.updateSession({
        sessionId,
        updateSessionRequest: { archivedAt: timestampOf(Date.now()) },
      })
    } catch (err) {
      showToast({ title: deps.i18n.t("shared.state.requestFailed"), description: failureText(err) })
      return
    }
    if (deps.directory() !== directory) return
    deps.conversations.set("session", (list) => list.filter((item) => item.id !== sessionId))
    leaveIfViewing(sessionId, target.parentId, neighbour?.id)
  }

  const remove = async (sessionId: string): Promise<boolean> => {
    const directory = deps.directory()
    const target = deps.conversations.session.get(sessionId)
    if (!target) return false
    const neighbour = neighbourOf(rootSessionsOnly(deps.conversations.data.session ?? []), sessionId)
    const confirmed = await deps.dirClient.client
      .deleteSession({ sessionId })
      .then((response) => response.response?.ok === true)
      .catch((err: unknown) => {
        showToast({ title: deps.i18n.t("chats.delete.failed"), description: failureText(err) })
        return false
      })
    if (!confirmed) return false
    if (deps.directory() !== directory) return true
    deps.conversations.set("session", (list) => withoutSubtree(list, sessionId))
    leaveIfViewing(sessionId, target.parentId, neighbour?.id)
    return true
  }

  return { archive, remove }
}
