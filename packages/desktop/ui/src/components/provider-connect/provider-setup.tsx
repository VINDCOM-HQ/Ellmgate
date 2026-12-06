import { createMemo } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import type { IconName } from "@ellmgate-ai/ui/icons/provider"
import { ProviderIcon } from "@ellmgate-ai/ui/brand/provider-icon"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"

type ProviderSetupProps = { provider: string }

export function ProviderSetupDialog(props: ProviderSetupProps) {
  const workspaceStore = useWorkspaceStore()
  const { t } = useLocale()
  const dialog = useModalStack()
  const close = () => dialog.dismiss()

  const providerName = createMemo(
    () => workspaceStore.data.provider.find((entry) => entry.id === props.provider)?.name ?? props.provider,
  )

  return (
    <Dialog
      title={
        <GlyphButton tabIndex={-1} glyph="arrow-left" look="quiet" onClick={close} aria-label={t("shared.btn.back")} />
      }
    >
      <div class="flex flex-col px-2.5 pb-3 gap-6">
        <div class="flex items-center gap-4 px-2.5">
          <ProviderIcon id={props.provider as IconName} class="size-5 shrink-0 text-foreground" />
          <h2 class="type-title text-foreground">{providerName()}</h2>
        </div>
        <div class="flex flex-col gap-6 px-2.5 pb-10">
          <div class="flex items-center gap-2 type-body text-foreground">
            <Icon name="circle-ban-sign" class="shrink-0 text-destructive" />
            <span>{t("connect.state.adminOnly", { provider: providerName() })}</span>
          </div>
          <Button look="quiet" size="lg" onClick={close}>
            {t("shared.btn.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
