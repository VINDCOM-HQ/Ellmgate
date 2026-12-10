import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js"
import { useParams } from "@solidjs/router"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { showToast, toaster, type ToastAction } from "@ellmgate-ai/ui/feedback/toast"
import { useTurnSetup } from "./turn-setup/turn-setup"
import { useDirectoryClient } from "./engine/directory-client"
import { useConversations } from "./conversation/conversation-store"
import { useLocale } from "./locale/locale"
import { classifyTurnRefusal } from "./turn-refusal"
import { locateById } from "./workspace/store/sorted-slot"
import { policySignals } from "./policy/policy-signals"
import {
  isForegroundSessionRefusal,
  refusalNotice,
  refusalNoticeKey,
  replacementNotice,
  withOpenNotice,
  withoutOpenNotice,
  type ModelNotice,
  type NoticeAction,
} from "./model-notices"

type ToastId = ReturnType<typeof showToast>

export const { use: useModelNoticeCenter, Provider: ModelNoticeCenterProvider } = defineScopedContext({
  label: "ModelNoticeCenter",
  holdUntilReady: false,
  build: (props: { openModelPicker: () => void }) => {
    const turnSetup = useTurnSetup()
    const dirClient = useDirectoryClient()
    const chats = useConversations()
    const i18n = useLocale()
    const params = useParams()
    const [open, setOpen] = createSignal<ReadonlyMap<string, ToastId>>(new Map())

    const toToastAction = (action: NoticeAction): ToastAction => ({
      label: action.label,
      onClick:
        action.kind === "switch"
          ? () =>
              turnSetup.model.set(
                { providerId: action.model.providerId, modelId: action.model.modelId },
                { recent: true },
              )
          : () => props.openModelPicker(),
    })

    const prune = (key: string, id: ToastId) => setOpen((current) => withoutOpenNotice(current, key, id))

    const show = (notice: ModelNotice, tone: "neutral" | "error", key?: string) => {
      const id = showToast({
        title: notice.title,
        description: notice.description,
        tone,
        glyph: tone === "error" ? "circle-ban-sign" : undefined,
        sticky: notice.actions.length > 0,
        actions: notice.actions.map(toToastAction),
        onDismiss: () => {
          if (key) prune(key, id)
        },
      })
      if (!key) return
      const next = withOpenNotice(untrack(open), key, id)
      setOpen(next.open)
      if (next.replaced !== undefined) toaster.dismiss(next.replaced)
    }

    createEffect(
      on([() => dirClient.directory, () => params.id], () => setOpen(new Map()), {
        defer: true,
      }),
    )

    const refreshHold = (sessionId: string) =>
      dirClient.client
        .getSession({ sessionId })
        .then((response) => {
          const hold = response.data?.data.policyHold
          const hit = locateById(chats.data.session, sessionId)
          if (hold && hit.found) chats.set("session", hit.index, "policyHold", { ...hold })
        })
        .catch(() => undefined)

    const handleRefusal = (error: unknown, sessionId?: string): boolean => {
      const refusal = classifyTurnRefusal(error)
      if (!refusal) return false
      if (refusal.code === "engine_update_required") {
        policySignals.markUpdateRequired()
        return true
      }
      if (refusal.code === "policy_hold") {
        if (sessionId) {
          policySignals.markHeldByRefusal(sessionId)
          void refreshHold(sessionId)
        }
        return true
      }
      if (refusal.code === "config_pending") turnSetup.model.markConfigPending()
      show(
        refusalNotice(refusal, { t: i18n.t, resolve: turnSetup.model.resolve }),
        "error",
        refusalNoticeKey(sessionId, refusal.code),
      )
      return true
    }

    const handleSessionError = (sessionId: string | undefined, error: unknown) => {
      const parentId = sessionId ? chats.session.get(sessionId)?.parentId : undefined
      if (!isForegroundSessionRefusal({ sessionId, viewedSessionID: params.id, parentId })) return false
      return handleRefusal(error, sessionId)
    }

    onCleanup(turnSetup.model.replaced.listen((event) => show(replacementNotice(event, i18n.t), "neutral")))
    onCleanup(
      dirClient.event.on("session.turn.failed", (frame) => {
        handleSessionError(frame.data.sessionId, frame.data.error)
      }),
    )

    return { handleRefusal }
  },
})
