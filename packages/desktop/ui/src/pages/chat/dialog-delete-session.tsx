import { createMemo } from "solid-js"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import type { useConversations } from "@/context/conversation/conversation-store"
import type { useLocale } from "@/context/locale/locale"
import type { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"

export function DialogDeleteSession(props: {
  sessionId: string
  conversations: ReturnType<typeof useConversations>
  i18n: ReturnType<typeof useLocale>
  dialog: ReturnType<typeof useModalStack>
  deleteSession: (sessionId: string) => Promise<boolean | undefined>
}) {
  const t = props.i18n.t
  const sessionName = createMemo(() => props.conversations.session.get(props.sessionId)?.title ?? t("chats.untitled"))
  const dismiss = () => props.dialog.dismiss()
  const confirm = async () => {
    await props.deleteSession(props.sessionId)
    dismiss()
  }

  return (
    <Dialog title={t("chats.delete.heading")} fit>
      <section class="grid gap-4 pl-6 pr-2.5 pb-3">
        <p class="type-body text-foreground">{t("chats.delete.question", { name: sessionName() })}</p>
        <footer class="flex justify-end gap-2">
          <Button look="quiet" size="lg" onClick={dismiss}>
            {t("shared.btn.cancel")}
          </Button>
          <Button look="filled" size="lg" onClick={confirm}>
            {t("chats.delete.go")}
          </Button>
        </footer>
      </section>
    </Dialog>
  )
}
