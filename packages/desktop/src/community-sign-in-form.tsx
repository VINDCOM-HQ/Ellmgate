import { createSignal, Match, Show, Switch } from "solid-js"
import { commands, type SignInState } from "./bindings"
import { t } from "./l10n"
import type { AuthIdentity } from "./auth-identity"
import { AuthField, AuthSecretField } from "./auth-field"
import { AuthButton, AuthHead, AuthNotice } from "./auth-ui"
import {
  changeInitialPassword,
  signInWithPassword,
  type PasswordCommands,
  type PasswordResult,
  type PasswordStep,
} from "./community-sign-in"

const DESKTOP_COMMANDS: PasswordCommands = {
  passwordSignIn: (email, password) => commands.passwordSignIn(email, password),
  changeInitialPassword: (newPassword) => commands.changeInitialPassword(newPassword),
}

export type CommunitySignInFormProps = Readonly<{
  onSignedIn: (state: SignInState) => void | Promise<void>
  identity?: AuthIdentity | null
  focusOnOpen?: boolean
  onBusyChange?: (busy: boolean) => void
  heading?: Readonly<{ title: string; body: string }>
}>

export function CommunitySignInForm(props: CommunitySignInFormProps) {
  const [step, setStep] = createSignal<PasswordStep>("credentials")
  const [typedEmail, setTypedEmail] = createSignal("")
  const [password, setPassword] = createSignal("")
  const [newPassword, setNewPassword] = createSignal("")
  const [confirmPassword, setConfirmPassword] = createSignal("")
  const [error, setError] = createSignal<string | null>(null)
  const [submitting, setSubmitting] = createSignal(false)

  const knownEmail = () => props.identity?.email ?? null
  const email = () => knownEmail() ?? typedEmail()
  const focusOnOpen = props.focusOnOpen ?? true

  const setBusy = (busy: boolean) => {
    setSubmitting(busy)
    props.onBusyChange?.(busy)
  }

  const clearSecrets = () => {
    setPassword("")
    setNewPassword("")
    setConfirmPassword("")
  }

  const apply = async (result: PasswordResult) => {
    if (result.kind === "invalid_input") {
      setError(t(result.messageKey))
      return
    }
    clearSecrets()
    if (result.kind === "signed_in") {
      setError(null)
      await props.onSignedIn(result.state)
      return
    }
    setStep(result.step)
    setError(result.error)
  }

  const run = async (attempt: () => Promise<PasswordResult>) => {
    if (submitting()) return
    setBusy(true)
    try {
      await apply(await attempt())
    } finally {
      setBusy(false)
    }
  }

  const submitCredentials = () => run(() => signInWithPassword(DESKTOP_COMMANDS, email(), password()))
  const submitChange = () => run(() => changeInitialPassword(DESKTOP_COMMANDS, newPassword(), confirmPassword()))

  const ErrorNotice = () => <Show when={error()}>{(message) => <AuthNotice>{message()}</AuthNotice>}</Show>

  return (
    <Switch>
      <Match when={step() === "credentials"}>
        <form
          data-component="auth-form"
          data-form="community-sign-in-credentials"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submitCredentials()
          }}
        >
          <Show when={props.heading}>{(heading) => <AuthHead title={heading().title} body={heading().body} />}</Show>
          <ErrorNotice />
          <Show when={!knownEmail()}>
            <AuthField
              label={t("desktop.signIn.password.email")}
              type="email"
              autocomplete="username"
              placeholder={t("desktop.signIn.password.emailPlaceholder")}
              maxLength={320}
              value={typedEmail()}
              onInput={setTypedEmail}
              disabled={submitting()}
              autofocus={focusOnOpen}
              field="sign-in-email"
            />
          </Show>
          <AuthSecretField
            label={t("desktop.signIn.password.password")}
            autocomplete="current-password"
            maxLength={1024}
            value={password()}
            onInput={setPassword}
            disabled={submitting()}
            autofocus={focusOnOpen && !!knownEmail()}
            field="sign-in-password"
          />
          <AuthButton type="submit" busy={submitting()} busyLabel={t("desktop.signIn.password.submitting")}>
            {t("desktop.signIn.password.submit")}
          </AuthButton>
        </form>
      </Match>
      <Match when={step() === "change"}>
        <form
          data-component="auth-form"
          data-form="community-sign-in-change"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submitChange()
          }}
        >
          <AuthHead title={t("desktop.signIn.change.title")} body={t("desktop.signIn.change.body")} />
          <ErrorNotice />
          <AuthSecretField
            label={t("desktop.signIn.change.newPassword")}
            autocomplete="new-password"
            maxLength={1024}
            value={newPassword()}
            onInput={setNewPassword}
            disabled={submitting()}
            autofocus
            field="sign-in-new-password"
          />
          <AuthSecretField
            label={t("desktop.signIn.change.confirmPassword")}
            autocomplete="new-password"
            maxLength={1024}
            value={confirmPassword()}
            onInput={setConfirmPassword}
            disabled={submitting()}
            field="sign-in-confirm-password"
          />
          <AuthButton type="submit" busy={submitting()} busyLabel={t("desktop.signIn.password.submitting")}>
            {t("desktop.signIn.change.submit")}
          </AuthButton>
        </form>
      </Match>
    </Switch>
  )
}
