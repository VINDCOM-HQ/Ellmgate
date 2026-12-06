import { type Accessor, createUniqueId, Show } from "solid-js"
import { blockedOverlayMessage, blockedResetLabel } from "@ellmgate-ai/desktop-ui"
import { t } from "./l10n"
import { AuthButton, AuthCard, AuthHead, AuthOverlay } from "./auth-ui"

export type BlockedOverlayProps = Readonly<{
  reason: Accessor<string | null>
  until: Accessor<string | null>
  onSignOut: () => void
}>

export function BlockedOverlay(props: BlockedOverlayProps) {
  const titleId = createUniqueId()
  return (
    <AuthOverlay>
      <AuthCard tone="error" role="alertdialog" labelledBy={titleId} component="blocked">
        <AuthHead
          badge="shield-alert"
          title={t("desktop.blocked.title")}
          body={blockedOverlayMessage(props.reason())}
          titleId={titleId}
        />
        <Show when={blockedResetLabel(props.until())}>{(reset) => <span data-slot="auth-pill">{reset()}</span>}</Show>
        <p data-slot="auth-body">{t("desktop.blocked.resume")}</p>
        <div data-slot="auth-split">
          <span data-slot="auth-live">{t("desktop.blocked.watching")}</span>
          <AuthButton look="link" slot="blocked-sign-out" onClick={props.onSignOut}>
            {t("desktop.reauth.signOut")}
          </AuthButton>
        </div>
      </AuthCard>
    </AuthOverlay>
  )
}
