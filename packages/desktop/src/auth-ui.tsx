import { type JSX, onCleanup, onMount, type ParentProps, Show } from "solid-js"
import { Icon, type IconName } from "@ellmgate-ai/ui/display/icon"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { identityInitials, identityLabel, type AuthIdentity } from "./auth-identity"
import { drawsOwnWindowChrome } from "./platform"
import { WindowCaptions, WindowDragStrip } from "./window-captions"

export type AuthTone = "primary" | "warning" | "error"

export function AuthOverlay(props: ParentProps) {
  let dialog: HTMLDialogElement | undefined
  const lifecycle = { mounted: false }
  const refuseDismiss = (event: Event) => event.preventDefault()
  const keepOpen = () => {
    if (lifecycle.mounted && dialog?.isConnected && !dialog.open) dialog.showModal()
  }
  onMount(() => {
    if (!dialog) return
    lifecycle.mounted = true
    dialog.addEventListener("cancel", refuseDismiss)
    dialog.addEventListener("close", keepOpen)
    keepOpen()
  })
  onCleanup(() => {
    lifecycle.mounted = false
    dialog?.removeEventListener("cancel", refuseDismiss)
    dialog?.removeEventListener("close", keepOpen)
    if (dialog?.open) dialog.close()
  })
  return (
    <dialog ref={dialog} data-component="auth-overlay">
      <Show when={drawsOwnWindowChrome}>
        <WindowDragStrip />
        <WindowCaptions snapTarget={false} />
      </Show>
      {props.children}
    </dialog>
  )
}

export function AuthCard(
  props: ParentProps<{ tone?: AuthTone; component?: string; role?: "dialog" | "alertdialog"; labelledBy?: string }>,
) {
  let card: HTMLElement | undefined
  onMount(() => {
    if (props.role) card?.focus()
  })
  return (
    <section
      ref={card}
      data-component="auth-card"
      data-tone={props.tone ?? "primary"}
      data-card={props.component}
      role={props.role}
      tabIndex={props.role ? -1 : undefined}
      aria-modal={props.role ? "true" : undefined}
      aria-labelledby={props.labelledBy}
    >
      {props.children}
    </section>
  )
}

export function AuthHead(props: { badge?: IconName; title: string; body?: JSX.Element; titleId?: string }) {
  return (
    <header data-slot="auth-head">
      <Show when={props.badge}>
        {(badge) => (
          <span data-slot="auth-badge" aria-hidden="true">
            <Icon name={badge()} />
          </span>
        )}
      </Show>
      <h1 data-slot="auth-title" id={props.titleId}>
        {props.title}
      </h1>
      <Show when={props.body}>
        <p data-slot="auth-body">{props.body}</p>
      </Show>
    </header>
  )
}

export function AuthNotice(props: ParentProps<{ tone?: "error" | "warning" }>) {
  return (
    <div data-component="auth-notice" data-tone={props.tone ?? "error"} role="alert">
      <span data-slot="auth-notice-icon" aria-hidden="true">
        <Icon name={props.tone === "warning" ? "triangle-alert" : "circle-alert"} size="sm" />
      </span>
      <span>{props.children}</span>
    </div>
  )
}

export type AuthButtonProps = ParentProps<{
  look?: "primary" | "secondary" | "link"
  type?: "button" | "submit"
  busy?: boolean
  busyLabel?: string
  disabled?: boolean
  icon?: IconName
  slot?: string
  autofocus?: boolean
  onClick?: () => void
}>

export function AuthButton(props: AuthButtonProps) {
  let button: HTMLButtonElement | undefined
  onMount(() => {
    if (props.autofocus) button?.focus()
  })
  return (
    <button
      ref={button}
      type={props.type ?? "button"}
      data-component="auth-button"
      data-look={props.look ?? "primary"}
      data-slot={props.slot}
      disabled={props.disabled || props.busy}
      aria-busy={props.busy ? "true" : undefined}
      onClick={() => props.onClick?.()}
    >
      <Show when={props.busy} fallback={<Show when={props.icon}>{(icon) => <Icon name={icon()} size="sm" />}</Show>}>
        <Spinner />
      </Show>
      <Show when={props.busy && props.busyLabel} fallback={props.children}>
        {props.busyLabel}
      </Show>
    </button>
  )
}

export function AuthStatus(props: ParentProps) {
  return (
    <p data-component="auth-status" role="status">
      <Spinner />
      <span>{props.children}</span>
    </p>
  )
}

export function AuthIdentityChip(props: ParentProps<{ identity: AuthIdentity }>) {
  return (
    <div data-component="auth-identity">
      <span data-slot="auth-avatar" aria-hidden="true">
        {identityInitials(props.identity)}
      </span>
      <span data-slot="auth-identity-text">
        <span data-slot="auth-identity-name">{identityLabel(props.identity)}</span>
        <Show when={props.identity.displayName}>
          <span data-slot="auth-identity-email">{props.identity.email}</span>
        </Show>
      </span>
      {props.children}
    </div>
  )
}
