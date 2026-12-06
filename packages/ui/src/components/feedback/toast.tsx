import {
  type ToastCloseButtonProps,
  type ToastDescriptionProps,
  type ToastRootProps,
  type ToastTitleProps,
  Toast as Kobalte,
  toaster,
} from "@kobalte/core/toast"
import { type Accessor, type ComponentProps, createSignal, For, type JSX, onCleanup, Show, splitProps } from "solid-js"
import { Portal } from "solid-js/web"
import { useKitStrings } from "../../providers/kit-strings"
import { mergeClassList } from "../../primitives/class-list"
import { Icon, type IconName } from "../display/icon"
import { GlyphButton } from "../controls/glyph-button"
import { Spinner } from "./spinner"
import {
  createToastLedger,
  glyphForToast,
  isTransientToast,
  ledgerExpiry,
  toastDuration,
  toastKey,
  type ToastAction,
  type ToastOptions,
  type ToastTone,
} from "./toast-rules"

export { toaster }
export type { ToastAction, ToastOptions, ToastTone } from "./toast-rules"

const HELD_TOAST_ID = -1

type Div = ComponentProps<"div">
type Task<T> = Promise<T> | (() => Promise<T>)

const ledger = createToastLedger()

export type ToastPromiseOptions<T, U = unknown> = {
  loading?: JSX.Element
  success?(data: T): JSX.Element
  error?(reason: U): JSX.Element
}

export type ToastRootComponentProps = ToastRootProps & {
  class?: string
  classList?: ComponentProps<"li">["classList"]
  children?: JSX.Element
}

function NoticeRoot(props: ToastRootComponentProps) {
  const [classes, rest] = splitProps(props, ["class", "classList"])
  return <Kobalte {...rest} data-component="notice" classList={mergeClassList(classes)} />
}

function NoticeRegion(props: ComponentProps<typeof Kobalte.Region>) {
  return (
    <Portal>
      <Kobalte.Region {...props} data-component="notice-region">
        <Kobalte.List data-slot="notice-list" />
      </Kobalte.Region>
    </Portal>
  )
}

function NoticeDismiss(props: ToastCloseButtonProps & ComponentProps<"button">) {
  const { t } = useKitStrings()
  const label = t("kit.button.dismiss")
  return (
    <Kobalte.CloseButton
      data-slot="notice-close"
      as={GlyphButton}
      glyph="close"
      look="quiet"
      aria-label={label}
      {...props}
    />
  )
}

function NoticeIcon(props: { name: IconName }) {
  return (
    <span data-slot="notice-icon">
      <Icon name={props.name} />
    </span>
  )
}

const slotted = (slot: string) => (props: Div) => <div {...props} data-slot={slot} />

export const Toast = Object.assign(NoticeRoot, {
  Region: NoticeRegion,
  Icon: NoticeIcon,
  Content: slotted("notice-body"),
  Title: (props: ToastTitleProps & Div) => <Kobalte.Title {...props} data-slot="notice-title" />,
  Description: (props: ToastDescriptionProps & Div) => <Kobalte.Description {...props} data-slot="notice-desc" />,
  Actions: slotted("notice-actions"),
  CloseButton: NoticeDismiss,
  ProgressTrack: (props: ComponentProps<typeof Kobalte.ProgressTrack>) => (
    <Kobalte.ProgressTrack {...props} data-slot="notice-timer" />
  ),
  ProgressFill: (props: ComponentProps<typeof Kobalte.ProgressFill>) => (
    <Kobalte.ProgressFill {...props} data-slot="notice-timer-fill" />
  ),
})

function NoticeButtons(props: { actions: ToastAction[]; id: number }) {
  const press = (action: ToastAction) => {
    if (typeof action.onClick === "function") action.onClick()
    toaster.dismiss(props.id)
  }
  return (
    <Toast.Actions>
      <For each={props.actions}>
        {(action) => (
          <button type="button" data-slot="notice-action" onClick={() => press(action)}>
            {action.label}
          </button>
        )}
      </For>
    </Toast.Actions>
  )
}

function normalise(input: ToastOptions | string): ToastOptions {
  return typeof input === "string" ? { description: input } : input
}

function NoticeLead(props: { notice: ToastOptions }) {
  return (
    <Show
      when={props.notice.tone !== "loading"}
      fallback={
        <span data-slot="notice-icon">
          <Spinner />
        </span>
      }
    >
      <Show when={glyphForToast(props.notice)}>{(glyph) => <NoticeIcon name={glyph()} />}</Show>
    </Show>
  )
}

function NoticeRepeats(props: { count: Accessor<number> }) {
  return (
    <Show when={props.count() > 1}>
      <span data-slot="notice-count">×{props.count()}</span>
    </Show>
  )
}

function NoticeText(props: { notice: ToastOptions; count: Accessor<number> }) {
  const description = () => props.notice.description
  return (
    <Show
      when={props.notice.title}
      fallback={
        <Show when={description()}>
          {(text) => (
            <div data-slot="notice-heading">
              <Toast.Description>{text()}</Toast.Description>
              <NoticeRepeats count={props.count} />
            </div>
          )}
        </Show>
      }
    >
      {(title) => (
        <>
          <div data-slot="notice-heading">
            <Toast.Title>{title()}</Toast.Title>
            <NoticeRepeats count={props.count} />
          </div>
          <Show when={description()}>{(text) => <Toast.Description>{text()}</Toast.Description>}</Show>
        </>
      )}
    </Show>
  )
}

function NoticeView(props: { notice: ToastOptions; toastId: number; count: Accessor<number> }) {
  const actions = props.notice.actions ?? []
  return (
    <Toast
      toastId={props.toastId}
      duration={toastDuration(props.notice)}
      persistent={props.notice.sticky}
      data-tone={props.notice.tone ?? "neutral"}
    >
      <NoticeLead notice={props.notice} />
      <Toast.Content>
        <NoticeText notice={props.notice} count={props.count} />
        <Show when={actions.length > 0}>
          <NoticeButtons actions={actions} id={props.toastId} />
        </Show>
      </Toast.Content>
      <Toast.CloseButton />
    </Toast>
  )
}

export function holdErrorToasts(): () => void {
  ledger.drain(Date.now()).forEach((id) => toaster.dismiss(id))
  return ledger.hold()
}

export function showToast(input: ToastOptions | string): number {
  const notice = normalise(input)
  if (ledger.held(notice)) return HELD_TOAST_ID
  const transient = isTransientToast(notice)
  const key = toastKey(notice)
  const now = Date.now()
  const repeated = transient ? ledger.repeat(key, now) : undefined
  if (repeated !== undefined) return repeated
  const [count, setCount] = createSignal(1)
  const id = toaster.show(({ toastId }) => {
    onCleanup(() => {
      if (transient) ledger.forget(key, toastId)
      notice.onDismiss?.()
    })
    return <NoticeView notice={notice} toastId={toastId} count={count} />
  })
  if (transient) ledger.track(key, id, () => setCount((value) => value + 1), ledgerExpiry(notice, now))
  return id
}

const TONE_BY_STATE = {
  pending: "loading",
  fulfilled: "success",
  rejected: "error",
} as const satisfies Record<string, ToastTone>

export function showPromiseToast<T, U = unknown>(task: Task<T>, options: ToastPromiseOptions<T, U>) {
  const settled = (data: T | undefined) => (data === undefined ? undefined : options.success?.(data))
  return toaster.promise<T>(task, (state) => (
    <Toast toastId={state.toastId} data-tone={TONE_BY_STATE[state.state]}>
      <NoticeLead notice={{ tone: TONE_BY_STATE[state.state] }} />
      <Toast.Content>
        <Toast.Description>
          <Show when={state.state === "pending"}>{options.loading}</Show>
          <Show when={state.state === "fulfilled"}>{settled(state.data)}</Show>
          <Show when={state.state === "rejected"}>{options.error?.(state.error)}</Show>
        </Toast.Description>
      </Toast.Content>
      <Toast.CloseButton />
    </Toast>
  ))
}
