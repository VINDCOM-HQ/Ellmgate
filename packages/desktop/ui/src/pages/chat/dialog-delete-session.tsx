import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import type { useLocale } from "@/context/locale/locale"
import type { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"

export function DialogDeleteSession(props: {
  name: string
  i18n: ReturnType<typeof useLocale>
  dialog: ReturnType<typeof useModalStack>
  onConfirm: () => Promise<unknown>
}) {
  const t = props.i18n.t
  const dismiss = () => props.dialog.dismiss()
  const confirm = async () => {
    await props.onConfirm()
    dismiss()
  }

  return (
    <Dialog title={t("chats.delete.heading")} fit>
      <section class="grid gap-4 pl-6 pr-2.5 pb-3">
        <p class="type-body text-foreground">{t("chats.delete.question", { name: props.name })}</p>
        <footer class="flex justify-end gap-2">
          <Button look="quiet" size="lg" onClick={dismiss}>
            {t("shared.btn.cancel")}
          </Button>
          <Button look="filled" size="lg" onClick={confirm} data-action="confirm-delete-session">
            {t("chats.delete.go")}
          </Button>
        </footer>
      </section>
    </Dialog>
  )
}
