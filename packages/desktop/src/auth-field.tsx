import { createSignal, createUniqueId, type JSX, onMount, Show } from "solid-js"
import { Icon, type IconName } from "@ellmgate-ai/ui/display/icon"
import { t } from "./l10n"

export type AuthFieldProps = Readonly<{
  label: string
  value: string
  onInput: (value: string) => void
  type?: "email" | "url" | "text"
  icon?: IconName
  placeholder?: string
  autocomplete?: JSX.InputHTMLAttributes<HTMLInputElement>["autocomplete"]
  maxLength?: number
  disabled?: boolean
  autofocus?: boolean
  field: string
}>

type ControlProps = Readonly<{
  icon?: IconName
  disabled?: boolean
  children: JSX.Element
}>

function FieldControl(props: ControlProps) {
  return (
    <div data-slot="auth-field-control" data-disabled={props.disabled ? "" : undefined}>
      <Show when={props.icon}>
        {(icon) => (
          <span data-slot="auth-field-icon" aria-hidden="true">
            <Icon name={icon()} size="sm" />
          </span>
        )}
      </Show>
      {props.children}
    </div>
  )
}

function focusWhen(input: HTMLInputElement | undefined, wanted: boolean | undefined) {
  if (wanted && input) input.focus()
}

export function AuthField(props: AuthFieldProps) {
  const id = createUniqueId()
  let input: HTMLInputElement | undefined
  onMount(() => focusWhen(input, props.autofocus))
  return (
    <div data-component="auth-field">
      <label data-slot="auth-field-label" for={id}>
        {props.label}
      </label>
      <FieldControl icon={props.icon} disabled={props.disabled}>
        <input
          ref={input}
          id={id}
          data-slot="auth-field-input"
          data-field={props.field}
          type={props.type ?? "text"}
          autocomplete={props.autocomplete}
          spellcheck={false}
          autocapitalize="off"
          maxLength={props.maxLength}
          placeholder={props.placeholder}
          value={props.value}
          disabled={props.disabled}
          onInput={(event) => props.onInput(event.currentTarget.value)}
        />
      </FieldControl>
    </div>
  )
}

export type AuthSecretFieldProps = Omit<AuthFieldProps, "type">

export function AuthSecretField(props: AuthSecretFieldProps) {
  const id = createUniqueId()
  const hintId = createUniqueId()
  const [revealed, setRevealed] = createSignal(false)
  const [capsLock, setCapsLock] = createSignal(false)
  let input: HTMLInputElement | undefined
  onMount(() => focusWhen(input, props.autofocus))
  const watchCapsLock = (event: KeyboardEvent) => setCapsLock(event.getModifierState("CapsLock"))
  return (
    <div data-component="auth-field">
      <label data-slot="auth-field-label" for={id}>
        {props.label}
      </label>
      <FieldControl icon={props.icon} disabled={props.disabled}>
        <input
          ref={input}
          id={id}
          data-slot="auth-field-input"
          data-field={props.field}
          type={revealed() ? "text" : "password"}
          autocomplete={props.autocomplete}
          spellcheck={false}
          autocapitalize="off"
          maxLength={props.maxLength}
          placeholder={props.placeholder}
          value={props.value}
          disabled={props.disabled}
          aria-describedby={capsLock() ? hintId : undefined}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={watchCapsLock}
          onKeyUp={watchCapsLock}
          onBlur={() => setCapsLock(false)}
        />
        <button
          type="button"
          data-slot="auth-field-reveal"
          aria-pressed={revealed()}
          aria-label={revealed() ? t("desktop.signIn.password.hide") : t("desktop.signIn.password.show")}
          title={revealed() ? t("desktop.signIn.password.hide") : t("desktop.signIn.password.show")}
          disabled={props.disabled}
          onClick={() => setRevealed((value) => !value)}
        >
          <Icon name={revealed() ? "eye-off" : "eye"} size="sm" />
        </button>
      </FieldControl>
      <Show when={capsLock()}>
        <span data-slot="auth-field-hint" id={hintId} role="status">
          <Icon name="triangle-alert" size="sm" />
          {t("desktop.signIn.capsLock")}
        </span>
      </Show>
    </div>
  )
}
