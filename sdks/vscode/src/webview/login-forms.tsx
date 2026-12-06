import type { ComponentChildren } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import type { ChatState } from "./store"
import { post } from "./vscode-api"
import { SignInEmail, SIGN_IN_LIMITS } from "../panel/protocol"
import { CircleAlertIcon, LockIcon } from "./icons"

const MISMATCH = "The two passwords do not match."
const BAD_EMAIL = "Enter the email address you sign in with."
const ERROR_ID = "eg-login-error"

export function LoginNotice(props: {
  tone: "error" | "info"
  icon: ComponentChildren
  id?: string
  children: ComponentChildren
}) {
  return (
    <div
      data-component="auth-notice"
      data-tone={props.tone}
      id={props.id}
      role={props.tone === "error" ? "alert" : "status"}
    >
      <span data-slot="auth-notice-icon" aria-hidden="true">
        {props.icon}
      </span>
      <span>{props.children}</span>
    </div>
  )
}

function LoginError(props: { text?: string }) {
  if (!props.text) return null
  return (
    <LoginNotice tone="error" id={ERROR_ID} icon={<CircleAlertIcon size={16} />}>
      {props.text}
    </LoginNotice>
  )
}

function useFocusOnProblem(problem: string | undefined, pending: boolean, onMount = false) {
  const ref = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  useEffect(() => {
    const first = !mounted.current
    mounted.current = true
    if (!pending && (problem || (first && onMount))) ref.current?.focus()
  }, [problem, pending, onMount])
  return ref
}

function describedBy(problem: string | undefined): string | undefined {
  return problem ? ERROR_ID : undefined
}

function Field(props: { label: string; children: ComponentChildren }) {
  return (
    <label data-component="auth-field">
      <span data-slot="auth-field-label">{props.label}</span>
      <span data-slot="auth-field-control">{props.children}</span>
    </label>
  )
}

function SubmitButton(props: { ready: boolean; pending: boolean; label: string; busyLabel: string }) {
  return (
    <button
      type="submit"
      data-component="auth-button"
      data-look="primary"
      disabled={!props.ready}
      aria-busy={props.pending ? "true" : undefined}
    >
      <LockIcon size={16} />
      <span>{props.pending ? props.busyLabel : props.label}</span>
    </button>
  )
}

export function CredentialsForm(props: { state: ChatState }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [badEmail, setBadEmail] = useState(false)
  const pending = props.state.loginPending
  const problem = badEmail ? BAD_EMAIL : props.state.loginError
  const emailRef = useFocusOnProblem(badEmail ? BAD_EMAIL : undefined, pending, true)
  const passwordRef = useFocusOnProblem(props.state.loginError, pending)
  const ready = email.trim().length > 0 && password.length > 0 && !pending

  const submit = (event: Event) => {
    event.preventDefault()
    if (!ready) return
    const parsed = SignInEmail.safeParse(email)
    setBadEmail(!parsed.success)
    if (!parsed.success) return
    post({ type: "signIn.password", email: parsed.data, password })
    setPassword("")
  }

  return (
    <form data-component="auth-form" onSubmit={submit} noValidate aria-busy={pending}>
      <LoginError text={problem} />
      <Field label="Email">
        <input
          ref={emailRef}
          data-slot="auth-field-input"
          type="email"
          name="username"
          autocomplete="username"
          spellcheck={false}
          maxLength={SIGN_IN_LIMITS.email}
          value={email}
          aria-invalid={badEmail}
          aria-describedby={describedBy(problem)}
          disabled={pending}
          onInput={(event) => setEmail(event.currentTarget.value)}
        />
      </Field>
      <Field label="Password">
        <input
          ref={passwordRef}
          data-slot="auth-field-input"
          type="password"
          name="password"
          autocomplete="current-password"
          maxLength={SIGN_IN_LIMITS.password}
          value={password}
          aria-describedby={describedBy(problem)}
          disabled={pending}
          onInput={(event) => setPassword(event.currentTarget.value)}
        />
      </Field>
      <SubmitButton ready={ready} pending={pending} label="Sign in" busyLabel="Signing in…" />
    </form>
  )
}

export function NewPasswordForm(props: { state: ChatState }) {
  const [chosen, setChosen] = useState("")
  const [confirm, setConfirm] = useState("")
  const [mismatch, setMismatch] = useState(false)
  const pending = props.state.loginPending
  const problem = mismatch ? MISMATCH : props.state.loginError
  const chosenRef = useFocusOnProblem(problem, pending, true)
  const ready = chosen.length > 0 && confirm.length > 0 && !pending

  const submit = (event: Event) => {
    event.preventDefault()
    if (!ready) return
    if (chosen !== confirm) {
      setMismatch(true)
      return
    }
    post({ type: "signIn.newPassword", password: chosen })
    setChosen("")
    setConfirm("")
    setMismatch(false)
  }

  return (
    <form data-component="auth-form" onSubmit={submit} noValidate aria-busy={pending}>
      <LoginError text={problem} />
      <Field label="New password">
        <input
          ref={chosenRef}
          data-slot="auth-field-input"
          type="password"
          name="new-password"
          autocomplete="new-password"
          maxLength={SIGN_IN_LIMITS.password}
          value={chosen}
          aria-invalid={mismatch}
          aria-describedby={describedBy(problem)}
          disabled={pending}
          onInput={(event) => setChosen(event.currentTarget.value)}
        />
      </Field>
      <Field label="Type it again">
        <input
          data-slot="auth-field-input"
          type="password"
          name="confirm-password"
          autocomplete="new-password"
          maxLength={SIGN_IN_LIMITS.password}
          value={confirm}
          aria-invalid={mismatch}
          aria-describedby={describedBy(problem)}
          disabled={pending}
          onInput={(event) => setConfirm(event.currentTarget.value)}
        />
      </Field>
      <SubmitButton ready={ready} pending={pending} label="Set password and sign in" busyLabel="Saving…" />
    </form>
  )
}
