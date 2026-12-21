import { post } from "./vscode-api"
import type { ChatState } from "./store"
import { visibleQuestion } from "./store"
import type { Dispatch } from "./app"
import { QuestionCard, SessionPlan } from "./session-work"
import { SessionChanges } from "./session-changes"
import { SubAgentTree } from "./sub-agent-tree"
import { ImprovementCard } from "./improvement-view"
import { improvementShown, mainChatReturn } from "./harness-store"
import { askedBy } from "../panel/sub-agent-request"
import { requestLabels } from "../panel/harness-labels"

function openSession(dispatch: Dispatch, sessionId: string, jump: boolean): void {
  if (jump) dispatch({ kind: "openSubAgent", sessionId })
  post({ type: "selectSession", sessionId })
}

function HarnessCards({ state, dispatch }: { state: ChatState; dispatch: Dispatch }) {
  const loop = improvementShown(state)
  const offline = state.connection !== "ready" || state.licenseBlocked
  return (
    <>
      {loop ? (
        <ImprovementCard
          key={loop.loopId}
          loop={loop}
          decision={state.lessonDecision}
          disabled={offline}
          onDismiss={() => dispatch({ kind: "dismissImprovement" })}
          onDecide={(lessonId, decision) => {
            dispatch({ kind: "decideLesson", lessonId })
            post({ type: "lesson.decide", lessonId, decision })
          }}
        />
      ) : null}
      <SubAgentTree
        runs={state.subAgents}
        returnTo={mainChatReturn(state)}
        disabled={offline}
        onOpen={(sessionId) => openSession(dispatch, sessionId, true)}
        onReturn={(sessionId) => openSession(dispatch, sessionId, false)}
      />
    </>
  )
}

export function WorkDock({ state, dispatch }: { state: ChatState; dispatch: Dispatch }) {
  const question = visibleQuestion(state)
  const changes = state.messages.flatMap((message) => message.role === "assistant"
    ? message.parts.flatMap((part) => part.changes?.filter((change) => change.sessionId === state.activeSessionId) ?? [])
    : [],
  ).reverse()
  const harness = improvementShown(state) !== undefined || state.subAgents.length > 0 || mainChatReturn(state) !== undefined
  if (!question && !harness && state.plan.length === 0 && changes.length === 0) return null
  const phase = state.questionReply?.id === question?.id ? state.questionReply?.phase : undefined
  return (
    <div class="eg-policy-dock eg-work-dock">
      {question ? (
        <QuestionCard
          key={question.id}
          request={question}
          askedBy={askedBy(question, state.activeSessionId)}
          labels={requestLabels(question)}
          pending={phase === "pending"}
          retry={phase === "retry"}
          disconnected={state.connection !== "ready"}
          onReply={(answers) => {
            dispatch({ kind: "questionReply", questionId: question.id })
            post({
              type: "session.question.reply",
              sessionId: state.activeSessionId ?? question.sessionId,
              questionId: question.id,
              answers,
            })
          }}
        />
      ) : null}
      <HarnessCards state={state} dispatch={dispatch} />
      <SessionPlan items={state.plan} />
      <SessionChanges
        key={state.activeSessionId}
        changes={changes}
        disabled={state.connection !== "ready" || state.licenseBlocked}
        onOpen={(ref) => post({ type: "session.change.open", ...ref })}
      />
    </div>
  )
}

