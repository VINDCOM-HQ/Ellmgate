import { Match, Show, Switch, createSignal, type ParentProps } from "solid-js"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import type { TokenSet } from "@/utils/oidc"
import { CommunitySignIn } from "@/utils/community-sign-in"
import { SolarLockKeyhole } from "@/components/solar-linear-icons"
import { LoginNotice } from "@/components/login-notice"

function clearSecrets(form: HTMLFormElement): void {
  form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input) => {
    input.value = ""
  })
}

type Step = { readonly kind: "credentials" } | { readonly kind: "change_password"; readonly authSession: string }

export function CommunitySignInForm(props: {
  readonly signal: AuthMode.Signal
  readonly onSignedIn: (tokens: TokenSet) => void
}) {
  const [step, setStep] = createSignal<Step>({ kind: "credentials" })
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<string | null>(null)

  function apply(transition: CommunitySignIn.Transition): void {
    if (transition.kind === "signed_in") {
      props.onSignedIn(transition.tokens)
      return
    }
    if (transition.kind === "change_password") {
      setStep({ kind: "change_password", authSession: transition.authSession })
      setMessage(transition.message)
      return
    }
    setStep({ kind: "credentials" })
    setMessage(transition.message)
  }

  async function run(form: HTMLFormElement, submit: (data: FormData) => Promise<CommunitySignIn.Transition>) {
    const data = new FormData(form)
    clearSecrets(form)
    setBusy(true)
    setMessage(null)
    try {
      apply(await submit(data))
    } finally {
      setBusy(false)
    }
  }

  function text(data: FormData, name: string): string {
    const value = data.get(name)
    return typeof value === "string" ? value : ""
  }

  function onCredentials(event: SubmitEvent): void {
    event.preventDefault()
    const form = event.currentTarget
    if (!(form instanceof HTMLFormElement)) return
    void run(form, (data) =>
      CommunitySignIn.submitCredentials(props.signal, {
        email: text(data, "email"),
        password: text(data, "password"),
      }),
    )
  }

  function onPasswordChange(authSession: string, event: SubmitEvent): void {
    event.preventDefault()
    const form = event.currentTarget
    if (!(form instanceof HTMLFormElement)) return
    void run(form, (data) =>
      CommunitySignIn.submitNewPassword(props.signal, {
        authSession,
        newPassword: text(data, "new-password"),
        confirmPassword: text(data, "confirm-password"),
      }),
    )
  }

  return (
    <>
      <Show when={message()}>{(msg) => <LoginNotice tone="error">{msg()}</LoginNotice>}</Show>
      <Switch>
        <Match when={step().kind === "credentials"}>
          <form data-component="auth-form" onSubmit={onCredentials} data-testid="community-sign-in-form">
            <LoginField label="Email">
              <input
                data-slot="auth-field-input"
                type="email"
                name="email"
                autocomplete="username"
                spellcheck={false}
                required
                maxLength={320}
                disabled={busy()}
              />
            </LoginField>
            <LoginField label="Password">
              <input
                data-slot="auth-field-input"
                type="password"
                name="password"
                autocomplete="current-password"
                required
                maxLength={1024}
                disabled={busy()}
              />
            </LoginField>
            <SubmitButton busy={busy()} busyLabel="Signing in…" icon>
              Sign in
            </SubmitButton>
          </form>
        </Match>
        <Match
          when={(() => {
            const current = step()
            return current.kind === "change_password" ? current : null
          })()}
        >
          {(current) => (
            <form
              data-component="auth-form"
              onSubmit={(event) => onPasswordChange(current().authSession, event)}
              data-testid="community-password-change-form"
            >
              <p data-slot="auth-hint">Choose a new password to finish signing in.</p>
              <LoginField label="New password">
                <input
                  data-slot="auth-field-input"
                  type="password"
                  name="new-password"
                  autocomplete="new-password"
                  required
                  minLength={12}
                  maxLength={1024}
                  disabled={busy()}
                />
              </LoginField>
              <LoginField label="Confirm new password">
                <input
                  data-slot="auth-field-input"
                  type="password"
                  name="confirm-password"
                  autocomplete="new-password"
                  required
                  minLength={12}
                  maxLength={1024}
                  disabled={busy()}
                />
              </LoginField>
              <SubmitButton busy={busy()} busyLabel="Saving…">
                Set password and sign in
              </SubmitButton>
              <button
                type="button"
                data-component="auth-button"
                data-look="link"
                disabled={busy()}
                onClick={() => apply({ kind: "credentials", message: "" })}
              >
                Use a different account
              </button>
            </form>
          )}
        </Match>
      </Switch>
    </>
  )
}

function LoginField(props: ParentProps<{ readonly label: string }>) {
  return (
    <label data-component="auth-field">
      <span data-slot="auth-field-label">{props.label}</span>
      <span data-slot="auth-field-control">{props.children}</span>
    </label>
  )
}

function SubmitButton(
  props: ParentProps<{ readonly busy: boolean; readonly busyLabel: string; readonly icon?: boolean }>,
) {
  return (
    <button
      type="submit"
      data-component="auth-button"
      data-look="primary"
      disabled={props.busy}
      aria-busy={props.busy ? "true" : undefined}
    >
      <Show when={props.busy} fallback={<Show when={props.icon}>{<SolarLockKeyhole size={16} />}</Show>}>
        <Spinner />
      </Show>
      <span>{props.busy ? props.busyLabel : props.children}</span>
    </button>
  )
}
