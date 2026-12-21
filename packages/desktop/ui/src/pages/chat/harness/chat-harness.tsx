import { Show, createMemo, type Accessor } from "solid-js"
import type { EventFrame, PromptMessage, ReplyMessage } from "@ellmgate-ai/sdk"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useDirectoryClient } from "@/context/engine/directory-client"
import { turnAnchors, turnOfMessageIn } from "./earlier-triggers"
import { ImprovementCard } from "./improvement-card"
import { SubAgentPanel } from "./sub-agent-panel"
import { TriggerResultList } from "./trigger-result-list"
import { createSessionHarness } from "./use-session-harness"
import { createSubAgentTree } from "./use-sub-agent-tree"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

type ChatHarnessInput = {
  sessionId: Accessor<string | undefined>
  latestTurnId: Accessor<string | undefined>
  turns: Accessor<readonly PromptMessage[]>
  messages: Accessor<readonly (PromptMessage | ReplyMessage)[]>
  onReconnect: (handler: () => void) => () => void
  dirClient: ReturnType<typeof useDirectoryClient>
  t: Translate
  openSession: (sessionId: string) => void
  openLessons: () => void
}

export function createChatHarness(input: ChatHarnessInput) {
  const client = () => input.dirClient.client
  const listen = (handler: (frame: EventFrame) => void) =>
    input.dirClient.event.listen((message) => handler(message.details))

  const tree = createSubAgentTree({
    sessionId: input.sessionId,
    list: async (sessionId) => (await client().listSubAgents({ sessionId })).data?.data ?? [],
    listen,
  })

  const treeSessions = createMemo<ReadonlySet<string>>(() => new Set(tree.runs().map((run) => run.sessionId)))

  const harness = createSessionHarness({
    sessionId: input.sessionId,
    latestTurnId: input.latestTurnId,
    treeSessions,
    turns: () => turnAnchors(input.turns()),
    turnOfMessage: (messageId) => turnOfMessageIn(input.messages(), messageId),
    listTriggers: async (sessionId) => (await client().listTriggerResults({ sessionId })).data?.data ?? [],
    onReconnect: input.onReconnect,
    listen,
    lessons: () => ({
      keep: (lessonId) => client().keepLesson({ lessonId }),
      discard: (lessonId) => client().discardLesson({ lessonId }),
    }),
    onDecided: (decision) =>
      showToast({
        tone: "success",
        title: input.t(decision === "keep" ? "chat.improve.lesson.kept" : "chat.improve.lesson.discarded"),
      }),
    onGone: () => showToast({ title: input.t("chat.improve.lesson.gone") }),
    onFailed: () => showToast({ tone: "error", title: input.t("chat.improve.lesson.failed") }),
  })

  const dockItems = () => (
    <>
      <Show when={harness.loop()}>
        {(loop) => (
          <ImprovementCard
            loop={loop()}
            lesson={harness.pendingLesson()}
            deciding={!!harness.deciding()}
            t={input.t}
            onDecide={(lesson, decision) => void harness.decide(lesson, decision)}
            onDismiss={() => harness.dismissLoop(loop().loopId)}
            onManageLessons={input.openLessons}
          />
        )}
      </Show>
      <Show when={input.sessionId()}>
        {(rootId) => <SubAgentPanel rootId={rootId()} runs={tree.runs()} t={input.t} onOpen={input.openSession} />}
      </Show>
    </>
  )

  const turnResults = (turnId: string) => (
    <TriggerResultList results={harness.triggersFor(turnId)} t={input.t} onOpenSession={input.openSession} />
  )

  return { dockItems, turnResults, loopRunning: harness.loopRunning }
}
