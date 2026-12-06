import { type Accessor, Match, Show, Switch } from "solid-js"
import { EnterpriseLogo } from "@ellmgate-ai/ui/brand/logo"
import type { SignInState } from "./bindings"
import { CommunitySignInForm } from "./community-sign-in-form"
import { EnrollmentForm } from "./enrollment/enrollment-form"
import { t } from "./l10n"
import { TronBackdrop } from "./tron-backdrop"
import { useSignInAppearance } from "./auth-appearance"
import { AuthButton, AuthCard, AuthHead, AuthNotice, AuthStatus } from "./auth-ui"
import { drawsOwnWindowChrome } from "./platform"
import { WindowDragStrip } from "./window-captions"

export type SignInScreenView = Readonly<{
  cachedLogoUrl: () => null
  authState: Accessor<string>
  authError: Accessor<string | null>
  onPasswordSignIn: (state: SignInState) => void | Promise<void>
}>

const restart = () => globalThis.location.reload()

function BrowserSignInCard() {
  return (
    <AuthCard>
      <AuthHead
        badge="square-arrow-top-right"
        title={t("desktop.signIn.sso.title")}
        body={t("desktop.signIn.sso.body")}
      />
      <AuthStatus>{t("desktop.signIn.sso.waiting")}</AuthStatus>
    </AuthCard>
  )
}

function PasswordSignInCard(props: { onSignedIn: SignInScreenView["onPasswordSignIn"] }) {
  return (
    <AuthCard>
      <CommunitySignInForm
        heading={{ title: t("desktop.signIn.password.title"), body: t("desktop.signIn.password.subtitle") }}
        onSignedIn={props.onSignedIn}
      />
    </AuthCard>
  )
}

function EnrolmentCard(props: { error: string | null }) {
  return (
    <AuthCard component="enrollment-first-run">
      <AuthHead
        badge="server"
        title={t("desktop.enrollment.firstRun.title")}
        body={t("desktop.enrollment.firstRun.body")}
      />
      <Show when={props.error}>{(message) => <AuthNotice>{message()}</AuthNotice>}</Show>
      <EnrollmentForm />
    </AuthCard>
  )
}

function FailureCard(props: { error: string | null }) {
  return (
    <AuthCard tone="error">
      <AuthHead
        badge="circle-alert"
        title={t("desktop.signIn.error.title")}
        body={props.error ?? t("errors.unknown")}
      />
      <AuthButton icon="refresh" onClick={restart}>
        {t("desktop.signIn.error.retry")}
      </AuthButton>
    </AuthCard>
  )
}

export function EnterpriseSignInScreen(view: SignInScreenView) {
  useSignInAppearance()
  return (
    <main data-component="auth-screen">
      <TronBackdrop />
      <Show when={drawsOwnWindowChrome}>
        <WindowDragStrip />
      </Show>
      <div data-component="auth-stack">
        <div data-slot="auth-logo">
          <EnterpriseLogo
            logoUrl={view.cachedLogoUrl()}
            fallback={<img src="/full-logo-light.svg" alt="Ellmgate" height="40" draggable={false} />}
            class="max-h-10"
          />
        </div>
        <Switch fallback={<AuthStatus>{t("desktop.signIn.checking")}</AuthStatus>}>
          <Match when={view.authState() === "authenticating"}>
            <BrowserSignInCard />
          </Match>
          <Match when={view.authState() === "password"}>
            <PasswordSignInCard onSignedIn={view.onPasswordSignIn} />
          </Match>
          <Match when={view.authState() === "syncing"}>
            <AuthStatus>{t("desktop.signIn.syncing")}</AuthStatus>
          </Match>
          <Match when={view.authState() === "enrol"}>
            <EnrolmentCard error={view.authError()} />
          </Match>
          <Match when={view.authState() === "error"}>
            <FailureCard error={view.authError()} />
          </Match>
        </Switch>
        <p data-slot="auth-version">{t("desktop.signIn.version", { version: __APP_VERSION__ })}</p>
      </div>
    </main>
  )
}
