import { useEffect, useReducer, useState } from "preact/hooks"
import { parseHostMessage } from "../panel/protocol"
import { post } from "./vscode-api"
import {
  bootScreen,
  reduce,
  initialState,
  hasUnsupportedAttachments,
  ownQuestionWaits,
  policyRetryOffered,
  type ChatState,
} from "./store"
import {
  BackgroundProcessList,
  ElevatedBanner,
  PolicyHoldCard,
  UpdateRequiredCard,
  type PolicyChoiceOffer,
} from "./policy-view"
import { policyStops } from "./transcript-map"
import type { PolicyChoice } from "../panel/protocol"
import { BootLoading, BootProblemCard } from "./boot-view"
import type { BootAction } from "../panel/protocol"
import { Transcript } from "./message-view"
import { shellCommandFrom } from "./shell-command"
import { Header } from "./header"
import { Composer } from "./composer"
import { WorkDock } from "./work-dock"
import { LessonsPanel } from "./lessons-view"
import { StandingNotice, Toasts } from "./notices"
import { StartHero, TranscriptUnavailable } from "./start-view"
import { useScrollFollow } from "./scroll-follow"
import { LoginView } from "./login-view"
import { DeviceReportPanel } from "./device-report"
import { ATTACHMENT_LIMITS } from "../panel/attachment-rules"
import { droppedUris, partition, readDroppedFile } from "./attachment-drop"

function useHostMessages() {
  const [state, dispatch] = useReducer(reduce, initialState)
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const message = parseHostMessage(event.data)
      if (message) dispatch({ kind: "host", message, receivedAt: Date.now() })
    }
    window.addEventListener("message", listener)
    post({ type: "webviewReady" })
    return () => window.removeEventListener("message", listener)
  }, [])
  return [state, dispatch] as const
}

export function App(props: { onSigningIn?: (signingIn: boolean) => void }) {
  const [state, dispatch] = useHostMessages()
  const onSigningIn = props.onSigningIn
  useEffect(() => onSigningIn?.(state.loginRequired), [onSigningIn, state.loginRequired])
  const [input, setInput] = useState("")
  const scroll = useScrollFollow([state.messages, state.streaming], state.activeSessionId)

  const trimmedInput = input.trim()
  const isShellMode = trimmedInput.startsWith("!")
  const shellCommand = shellCommandFrom(trimmedInput)
  const starting = state.messages.length === 0 && !state.streaming && !state.transcriptFailed

  const canSend = () => {
    if ((!trimmedInput && state.attachments.length === 0) || state.streaming || state.transcriptFailed) return false
    if (trimmedInput === "/compact" && (state.attachments.length || state.context.length)) {
      dispatch({ kind: "refuseAttachments", message: "Remove attached files and context before sending /compact." })
      return false
    }
    if (ownQuestionWaits(state) || (!isShellMode && hasUnsupportedAttachments(state))) return false
    if (!state.policyHold) return true
    dispatch({ kind: "sendRefused" })
    return false
  }

  const sent = (kind: "submit" | "improve") => {
    dispatch({ kind })
    setInput("")
    scroll.jumpToLatest()
  }

  const improve = () => {
    if (isShellMode || !canSend()) return
    post({
      type: "improvement.start",
      text: trimmedInput,
      context: state.context,
      agent: state.selectedAgent,
      attachments: state.attachments,
    })
    sent("improve")
  }

  const send = () => {
    if (!canSend()) return
    if (isShellMode) {
      if (!shellCommand) return
      post({ type: "submitShell", command: shellCommand, agent: state.selectedAgent })
    } else {
      post({
        type: "submitPrompt",
        text: trimmedInput,
        context: state.context,
        agent: state.selectedAgent,
        attachments: state.attachments,
      })
    }
    sent("submit")
  }

  const onDropFiles = async (event: DragEvent) => {
    event.preventDefault()
    const transfer = event.dataTransfer
    if (!transfer) return
    const files = Array.from(transfer.files)
    if (files.length === 0) {
      const uris = droppedUris(transfer)
      if (uris.length > 0)
        post({
          type: "attachUris",
          uris: uris.slice(0, ATTACHMENT_LIMITS.count + 1),
          agent: state.selectedAgent,
        })
      return
    }
    const dropped = partition(await Promise.all(files.slice(0, ATTACHMENT_LIMITS.count + 1).map(readDroppedFile)))
    if (dropped.attachments.length > 0) dispatch({ kind: "addAttachments", attachments: dropped.attachments })
    if (dropped.refusal) dispatch({ kind: "refuseAttachments", message: dropped.refusal })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      send()
    }
  }

  const onBootAction = (action: BootAction) => {
    dispatch({ kind: "bootAction", action })
    post({ type: "boot.action", action })
  }

  const screen = bootScreen(state)
  if (screen !== "chat") {
    return (
      <div class="eg-app">
        <main class="eg-main eg-main--start">
          {state.bootProblem ? (
            <BootProblemCard problem={state.bootProblem} onAction={onBootAction} />
          ) : (
            <BootLoading stage={state.bootStage} />
          )}
        </main>
      </div>
    )
  }

  return (
    <div class="eg-app">
      {state.loginRequired ? null : <Header state={state} onToggleLessons={() => toggleLessons(state, dispatch)} />}
      {state.loginRequired ? (
        <LoginView state={state} />
      ) : (
        <main class={`eg-main${starting ? " eg-main--start" : ""}`}>
          <StandingNotice state={state} />
          <ElevatedBanner execution={state.execution} />
          {state.deviceReport ? <DeviceReportPanel view={state.deviceReport} /> : null}
          {state.lessonsOpen ? <Lessons state={state} dispatch={dispatch} /> : null}
          <Toasts state={state} onDismiss={() => dispatch({ kind: "dismissError" })} />
          <div class="eg-scroll" ref={scroll.ref} onScroll={scroll.onScroll}>
            <ChatBody state={state} dispatch={dispatch} />
          </div>
          <PolicyDock state={state} dispatch={dispatch} />
          {state.transcriptFailed || state.updateRequired ? null : <WorkDock state={state} dispatch={dispatch} />}
          {state.updateRequired ? null : (
            <Composer
              input={input}
              state={state}
              isShellMode={isShellMode}
              showJump={!starting && scroll.showJump}
              onJump={scroll.jumpToLatest}
              onInput={setInput}
              onKeyDown={onKeyDown}
              onSend={send}
              onImprove={improve}
              onStop={() => post({ type: "abort" })}
              onRemoveContext={(index) => dispatch({ kind: "removeContext", index })}
              onSelectAgent={(agent) => dispatch({ kind: "selectAgent", agent })}
              onAttach={() => post({ type: "pickAttachments", agent: state.selectedAgent })}
              onRemoveAttachment={(index) => dispatch({ kind: "removeAttachment", index })}
              onDropFiles={(event) => void onDropFiles(event)}
            />
          )}
        </main>
      )}
    </div>
  )
}

export type Dispatch = (action: Parameters<typeof reduce>[1]) => void

function choosePolicy(state: ChatState, dispatch: Dispatch, choice: PolicyChoice): void {
  dispatch({ kind: "choosePolicy" })
  post({
    type: "policy.choose",
    choice,
    acknowledgeHold: state.policyHold !== undefined,
    agent: state.selectedAgent,
  })
}

function stoppedTurnOffer(state: ChatState, dispatch: Dispatch): PolicyChoiceOffer | undefined {
  if (state.policyHold || state.updateRequired) return undefined
  const last = state.messages.at(-1)
  const stop = last ? policyStops(state.messages).get(last.id) : undefined
  if (!stop) return undefined
  return {
    retry: policyRetryOffered(stop.action, state.execution),
    onChoose: (choice) => choosePolicy(state, dispatch, choice),
  }
}

function PolicyDock(props: { state: ChatState; dispatch: Dispatch }) {
  const { state, dispatch } = props
  const hasContent = state.updateRequired || state.policyHold || state.backgroundProcesses.length > 0
  if (!hasContent) return null
  return (
    <div class="eg-policy-dock">
      <BackgroundProcessList
        processes={state.backgroundProcesses}
        open={state.backgroundOpen}
        confirming={state.confirmingStop}
        onToggle={() => dispatch({ kind: "toggleBackground" })}
        onAskStop={(processId) => dispatch({ kind: "askStop", processId })}
        onCancel={() => dispatch({ kind: "cancelStop" })}
        onConfirm={(processId) => {
          dispatch({ kind: "cancelStop" })
          post({ type: "backgroundProcess.stop", processId })
        }}
      />
      {state.updateRequired ? (
        <UpdateRequiredCard />
      ) : state.policyHold ? (
        <PolicyHoldCard
          hold={state.policyHold}
          retry={policyRetryOffered(state.policyHold.action, state.execution)}
          onChoose={(choice) => choosePolicy(state, dispatch, choice)}
        />
      ) : null}
    </div>
  )
}

function toggleLessons(state: ChatState, dispatch: Dispatch): void {
  if (!state.lessonsOpen) post({ type: "lessons.load" })
  dispatch({ kind: "toggleLessons" })
}

function Lessons({ state, dispatch }: { state: ChatState; dispatch: Dispatch }) {
  return (
    <LessonsPanel
      lessons={state.lessons}
      confirming={state.confirmingClear}
      disabled={state.connection !== "ready" || state.licenseBlocked}
      onClose={() => dispatch({ kind: "toggleLessons" })}
      onDelete={(lessonId) => post({ type: "lesson.delete", lessonId })}
      onAskClear={() => dispatch({ kind: "askClearLessons" })}
      onCancelClear={() => dispatch({ kind: "cancelClearLessons" })}
      onClear={() => {
        dispatch({ kind: "cancelClearLessons" })
        post({ type: "lessons.clear" })
      }}
    />
  )
}

function ChatBody(props: { state: ChatState; dispatch: Dispatch }) {
  const { state } = props
  if (state.transcriptFailed) return <TranscriptUnavailable sessionId={state.failedSessionId} />
  if (state.messages.length === 0 && !state.streaming) return <StartHero />
  return (
    <Transcript
      key={state.transcriptView}
      messages={state.messages}
      streaming={state.streaming}
      triggerResults={state.triggerResults}
      openSessionId={state.activeSessionId}
      liveReasoningMessageId={state.liveReasoningMessageId}
      policyChoice={stoppedTurnOffer(state, props.dispatch)}
    />
  )
}
