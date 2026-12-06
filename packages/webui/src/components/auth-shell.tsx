import { Show, type JSX, type ParentProps } from "solid-js"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { LoginBackdrop } from "@/components/login-backdrop"
import { SolarRestart } from "@/components/solar-linear-icons"

const WATERMARK = "/assets/branding/logo-light.svg"
const FULL_LOGO = "/assets/branding/full-logo-light.svg"

export function AuthShell(props: ParentProps<{ readonly logo?: JSX.Element }>) {
  return (
    <main data-component="auth-screen">
      <LoginBackdrop watermark={WATERMARK} />
      <div data-component="auth-stack">
        <div data-slot="auth-logo">
          <Show when={props.logo} fallback={<img src={FULL_LOGO} alt="Ellmgate" draggable={false} />}>
            {props.logo}
          </Show>
        </div>
        {props.children}
      </div>
    </main>
  )
}

export function AuthCard(props: ParentProps<{ readonly title: string; readonly body?: string }>) {
  return (
    <section data-component="auth-card" aria-labelledby="auth-title" aria-live="polite">
      <header data-slot="auth-head">
        <h1 data-slot="auth-title" id="auth-title">
          {props.title}
        </h1>
        <Show when={props.body}>{(body) => <p data-slot="auth-body">{body()}</p>}</Show>
      </header>
      {props.children}
    </section>
  )
}

export function AuthStatusLine(props: ParentProps) {
  return (
    <p data-component="auth-status" role="status">
      <Spinner />
      <span>{props.children}</span>
    </p>
  )
}

export function AuthRetryButton(props: ParentProps<{ readonly onClick: () => void }>) {
  return (
    <button type="button" data-component="auth-button" data-look="primary" onClick={() => props.onClick()}>
      <SolarRestart size={16} />
      <span>{props.children}</span>
    </button>
  )
}
