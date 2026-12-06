import { useEffect, useRef } from "preact/hooks"
import type { ChatState } from "./store"
import { post } from "./vscode-api"
import { mountTronGrid } from "../../../../packages/ui/src/primitives/tron-grid"
import fullLogo from "../../images/full-logo-light.svg"
import watermark from "../../images/logo-light.svg"
import { CircleAlertIcon, ExternalLinkIcon, InfoIcon, LockIcon } from "./icons"
import { CredentialsForm, NewPasswordForm, LoginNotice } from "./login-forms"

export function LoginView(props: { state: ChatState }) {
  const { state } = props
  const changing = state.loginMethod === "password" && state.loginStep === "password_change"
  return (
    <main data-component="auth-screen" class="eg-auth">
      <LoginBackdrop />
      <div data-component="auth-stack">
        <div data-slot="auth-logo">
          <img src={fullLogo} alt="Ellmgate" draggable={false} />
        </div>
        <section data-component="auth-card" aria-labelledby="auth-title">
          <header data-slot="auth-head">
            <h1 data-slot="auth-title" id="auth-title">
              {changing ? "Choose a new password" : "Sign in to Ellmgate"}
            </h1>
            <p data-slot="auth-body">{bodyText(state, changing)}</p>
          </header>
          {state.loginNotice ? (
            <LoginNotice tone="info" icon={<InfoIcon size={16} />}>
              {state.loginNotice}
            </LoginNotice>
          ) : null}
          <LoginBody state={state} changing={changing} />
        </section>
        <p data-slot="auth-secured">
          <LockIcon size={12} />
          <span>Secured by Ellmgate</span>
        </p>
      </div>
    </main>
  )
}

function bodyText(state: ChatState, changing: boolean): string {
  if (changing) return "Your administrator asks you to set a new password before you continue."
  if (state.loginMethod === "browser") return "Use your organisation account to continue."
  return "Use your Ellmgate account to continue."
}

function LoginBackdrop() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => (canvas.current ? mountTronGrid(canvas.current) : undefined), [])
  return (
    <div data-component="auth-backdrop" aria-hidden="true">
      <canvas ref={canvas} data-slot="auth-grid" />
      <div data-slot="auth-orb" data-tone="primary" />
      <div data-slot="auth-orb" data-tone="accent" />
      <img data-slot="auth-watermark" src={watermark} alt="" draggable={false} />
    </div>
  )
}

function LoginBody(props: { state: ChatState; changing: boolean }) {
  const { state } = props
  if (state.loginMethod === "browser") return <BrowserSignIn state={state} />
  if (props.changing) return <NewPasswordForm state={state} />
  return <CredentialsForm state={state} />
}

function BrowserSignIn(props: { state: ChatState }) {
  const pending = props.state.loginPending
  return (
    <div data-component="auth-form">
      {props.state.loginError ? (
        <LoginNotice tone="error" icon={<CircleAlertIcon size={16} />}>
          {props.state.loginError}
        </LoginNotice>
      ) : null}
      <button
        type="button"
        data-component="auth-button"
        data-look="primary"
        disabled={pending}
        aria-busy={pending ? "true" : undefined}
        onClick={() => post({ type: "signIn" })}
      >
        <ExternalLinkIcon size={16} />
        <span>{pending ? "Waiting for your browser…" : "Continue in browser"}</span>
      </button>
      <p data-slot="auth-hint">Your organisation's sign-in page opens in your browser.</p>
    </div>
  )
}
