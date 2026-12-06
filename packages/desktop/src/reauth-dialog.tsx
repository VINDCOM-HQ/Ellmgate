import { type Accessor, createSignal, createUniqueId, Show } from "solid-js"
import type { SignInState } from "./bindings"
import type { AuthIdentity } from "./auth-identity"
import { CommunitySignInForm } from "./community-sign-in-form"
import { t } from "./l10n"
import { AuthButton, AuthCard, AuthHead, AuthIdentityChip, AuthNotice, AuthOverlay } from "./auth-ui"

export type ReauthDialogProps = Readonly<{
  identity: Accessor<AuthIdentity | null>
  passwordSignIn: boolean
  busy: Accessor<boolean>
  error: Accessor<string | null>
  onBrowserSignIn: () => void
  onPasswordSignedIn: (state: SignInState) => void | Promise<void>
  onSignOut: () => void
}>

function SignOutLink(props: { disabled: boolean; onSignOut: () => void }) {
  return (
    <AuthButton look="link" slot="reauth-sign-out" disabled={props.disabled} onClick={props.onSignOut}>
      {t("desktop.reauth.signOut")}
    </AuthButton>
  )
}

function BrowserReauth(props: { busy: boolean; onSignIn: () => void }) {
  return (
    <>
      <AuthButton
        icon="square-arrow-top-right"
        busy={props.busy}
        busyLabel={t("desktop.signIn.sso.waiting")}
        onClick={props.onSignIn}
      >
        {t("desktop.reauth.sso.action")}
      </AuthButton>
      <p data-slot="auth-footer">{t("desktop.reauth.sso.hint")}</p>
    </>
  )
}

export function ReauthDialog(props: ReauthDialogProps) {
  const titleId = createUniqueId()
  const [formBusy, setFormBusy] = createSignal(false)
  const signingIn = () => props.busy() || formBusy()
  return (
    <AuthOverlay>
      <AuthCard role="alertdialog" labelledBy={titleId} component="reauth">
        <AuthHead badge="lock" title={t("desktop.reauth.title")} body={t("desktop.reauth.body")} titleId={titleId} />
        <Show
          when={props.identity()}
          fallback={
            <p data-slot="auth-footer">
              <SignOutLink disabled={signingIn()} onSignOut={props.onSignOut} />
            </p>
          }
        >
          {(identity) => (
            <AuthIdentityChip identity={identity()}>
              <SignOutLink disabled={signingIn()} onSignOut={props.onSignOut} />
            </AuthIdentityChip>
          )}
        </Show>
        <Show when={props.error()}>{(message) => <AuthNotice>{message()}</AuthNotice>}</Show>
        <Show
          when={props.passwordSignIn}
          fallback={<BrowserReauth busy={props.busy()} onSignIn={props.onBrowserSignIn} />}
        >
          <CommunitySignInForm
            identity={props.identity()}
            focusOnOpen={false}
            onBusyChange={setFormBusy}
            onSignedIn={props.onPasswordSignedIn}
          />
        </Show>
      </AuthCard>
    </AuthOverlay>
  )
}
