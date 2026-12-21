import { For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { ChatTurn, type TerminalAction } from "@ellmgate-ai/ui/chat/turn"
import type { PromptMessage } from "@ellmgate-ai/sdk"
import { normalizeWheelDelta } from "@/pages/chat/message-gesture"
import { gestureReachesTimeline } from "./timeline-gesture"
import type { ScrollFlags } from "./scroll-metrics"
import { MAX_HELD_MESSAGES } from "@/context/conversation/message-history"
import type { PolicyStop } from "@/context/policy/policy-outcome"
import type { PolicyChoices } from "@/pages/chat/policy/policy-notices"
import { PolicyBlockNotice } from "@/pages/chat/policy/policy-notices"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const CENTERED_COLUMN = "md:max-w-200 3xl:max-w-[1200px]"

export type MessageTimelineProps = {
  sessionId: string
  terminalAction?: TerminalAction
  showHeader: boolean
  header?: JSX.Element
  centered: boolean
  isDesktop: boolean
  scroll: ScrollFlags
  t: Translate
  turnStart: number
  renderedUserMessages: readonly PromptMessage[]
  lastUserMessageID?: string
  expanded: Record<string, boolean>
  anchor: (id: string) => string
  setScrollRef: (el: HTMLDivElement | undefined) => void
  setContentRef: (el: HTMLDivElement) => void
  hasScrollGesture: () => boolean
  onMarkScrollGesture: (target?: EventTarget | null) => void
  onScheduleScrollState: (el: HTMLDivElement) => void
  onTimelineScroll: () => void
  onTimelineInteract: (event: MouseEvent) => void
  onScrollSpyScroll: () => void
  onResumeScroll: () => void
  onRenderEarlier: () => void
  hasOlderHistory: boolean
  loadingOlderHistory: boolean
  historyCapped: boolean
  onLoadOlderHistory: () => void
  onNearTop: (scrollTop: number) => void
  onRegisterMessage: (el: HTMLDivElement, id: string) => void
  onUnregisterMessage: (id: string) => void
  onFirstTurnMount?: () => void
  onToggleExpanded: (id: string) => void
  policyStop?: (turnId: string) => PolicyStop | undefined
  policyChoices?: (turnId: string, stop: PolicyStop) => PolicyChoices | undefined
  turnResults?: (turnId: string) => JSX.Element
}

function JumpToLatest(props: { visible: boolean; onJump: () => void }) {
  return (
    <div
      class="pointer-events-none absolute bottom-[calc(var(--prompt-height,8rem)+32px)] left-1/2 z-[60] -translate-x-1/2 transition-all duration-200 ease-out"
      classList={{
        "opacity-100 translate-y-0 scale-100": props.visible,
        "opacity-0 translate-y-2 scale-95": !props.visible,
      }}
    >
      <button
        type="button"
        class="pointer-events-auto size-8 grid place-items-center rounded-full bg-card text-foreground shadow-float transition-colors hover:bg-raised-hover"
        onClick={props.onJump}
      >
        <Icon name="arrow-down-to-line" />
      </button>
    </div>
  )
}

function HistoryControls(props: MessageTimelineProps) {
  const control = (label: string, onClick: () => void, disabled = false) => (
    <div class="flex w-full justify-center">
      <Button look="quiet" size="lg" class="type-label-sm opacity-50" disabled={disabled} onClick={onClick}>
        {label}
      </Button>
    </div>
  )
  return (
    <Switch>
      <Match when={props.turnStart > 0}>{control(props.t("timeline.showEarlier"), props.onRenderEarlier)}</Match>
      <Match when={props.historyCapped}>
        <p role="status" class="w-full px-4 text-center type-body-sm text-muted-foreground">
          {props.t("timeline.historyCapped", { count: MAX_HELD_MESSAGES.toLocaleString() })}
        </p>
      </Match>
      <Match when={props.hasOlderHistory}>
        {control(
          props.t(props.loadingOlderHistory ? "timeline.fetching" : "timeline.showEarlier"),
          props.onLoadOlderHistory,
          props.loadingOlderHistory,
        )}
      </Match>
    </Switch>
  )
}

function TurnSlot(props: { message: PromptMessage; timeline: MessageTimelineProps }) {
  const timeline = props.timeline
  const turnID = props.message.id
  if (import.meta.env.DEV && timeline.onFirstTurnMount) onMount(() => timeline.onFirstTurnMount?.())

  return (
    <div
      id={timeline.anchor(turnID)}
      data-message-id={turnID}
      class="min-w-0 w-full max-w-full"
      classList={{ [CENTERED_COLUMN]: timeline.centered }}
      ref={(el) => {
        timeline.onRegisterMessage(el, turnID)
        onCleanup(() => timeline.onUnregisterMessage(turnID))
      }}
    >
      <ChatTurn
        sessionId={timeline.sessionId}
        turnId={turnID}
        terminalAction={timeline.terminalAction}
        latestTurnId={timeline.lastUserMessageID}
        showSteps={timeline.expanded[turnID] ?? false}
        onToggleSteps={() => timeline.onToggleExpanded(turnID)}
        slotClasses={{
          frame: "relative w-full min-w-0",
          body: "!overflow-visible flex flex-col justify-between",
          message: "px-4 md:px-6 w-full",
        }}
      />
      <Show when={timeline.policyStop?.(turnID)}>
        {(stop) => (
          <PolicyBlockNotice stop={stop()} t={timeline.t} choices={timeline.policyChoices?.(turnID, stop())} />
        )}
      </Show>
      {timeline.turnResults?.(turnID)}
    </div>
  )
}

export function MessageTimeline(props: MessageTimelineProps) {
  let lastTouchY: number | undefined

  const onWheel = (event: WheelEvent & { currentTarget: HTMLDivElement }) => {
    const root = event.currentTarget
    const delta = normalizeWheelDelta({
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      rootHeight: root.clientHeight,
    })
    if (gestureReachesTimeline(root, event.target, delta)) props.onMarkScrollGesture(root)
  }

  const onTouchMove = (event: TouchEvent & { currentTarget: HTMLDivElement }) => {
    const previous = lastTouchY
    lastTouchY = event.touches[0]?.clientY
    if (previous === undefined || lastTouchY === undefined) return
    const delta = previous - lastTouchY
    if (delta && gestureReachesTimeline(event.currentTarget, event.target, delta)) {
      props.onMarkScrollGesture(event.currentTarget)
    }
  }

  const onScroll = (event: Event & { currentTarget: HTMLDivElement }) => {
    const root = event.currentTarget
    props.onScheduleScrollState(root)
    props.onNearTop(root.scrollTop)
    if (!props.hasScrollGesture()) return
    props.onTimelineScroll()
    props.onMarkScrollGesture(root)
    if (props.isDesktop) props.onScrollSpyScroll()
  }

  const forgetTouch = () => {
    lastTouchY = undefined
  }

  return (
    <div class="relative size-full min-w-0">
      <JumpToLatest visible={props.scroll.overflow && !props.scroll.bottom} onJump={props.onResumeScroll} />
      <div
        ref={props.setScrollRef}
        class="relative min-w-0 w-full h-full overflow-y-auto scroll-thin"
        style={{ "--session-title-height": props.showHeader ? "40px" : "0px" }}
        onWheel={onWheel}
        onTouchStart={(event) => {
          lastTouchY = event.touches[0]?.clientY
        }}
        onTouchMove={onTouchMove}
        onTouchEnd={forgetTouch}
        onTouchCancel={forgetTouch}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) props.onMarkScrollGesture(event.currentTarget)
        }}
        onScroll={onScroll}
        onClick={props.onTimelineInteract}
      >
        <Show when={props.showHeader}>{props.header}</Show>
        <div
          ref={props.setContentRef}
          role="log"
          class="w-full flex flex-col gap-12 items-start justify-start transition-[margin] pb-[calc(var(--prompt-height,8rem)+64px)] md:pb-[calc(var(--prompt-height,10rem)+64px)]"
          classList={{ [`md:mx-auto ${CENTERED_COLUMN} mt-0.5`]: props.centered, "mt-0": !props.centered }}
        >
          <HistoryControls {...props} />
          <For each={props.renderedUserMessages}>{(message) => <TurnSlot message={message} timeline={props} />}</For>
        </div>
      </div>
    </div>
  )
}
