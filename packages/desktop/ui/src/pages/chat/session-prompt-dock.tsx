import { For, type JSX, Show } from "solid-js"
import type { ApprovalDecision, ExecutionStatus, QuestionPrompt } from "@ellmgate-ai/sdk"
import { ToolCard } from "@ellmgate-ai/ui/chat/tool-card"
import { ApprovalActions } from "@ellmgate-ai/ui/chat/approval-actions"
import { useKitStrings } from "@ellmgate-ai/ui/providers/kit-strings"
import { AskPanel } from "@/components/ask-panel/ask-panel"
import { CurrentPlan } from "@/components/chat-view/current-plan"
import { questionSubtitle } from "@/pages/chat/session-prompt-helpers"
import { AskingAgent } from "@/pages/chat/asking-agent"
import { askingAgent } from "@/pages/chat/sub-agent-requests"
import { RequestOriginLines } from "@/pages/chat/harness/request-origin-lines"
import type { LabelledRequest } from "@/pages/chat/harness/request-origin"
import { approvalScopeKey, type HoldView } from "@/context/policy/policy-outcome"
import {
  ElevatedBanner,
  PolicyHoldCard,
  UpdateRequiredCard,
  type PolicyChoices,
} from "@/pages/chat/policy/policy-notices"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string
type Verdict = ApprovalDecision["decision"]
type PermissionAsk = LabelledRequest & {
  id: string
  sessionId: string
  rootSessionId?: string
  agent?: string
  patterns: string[]
  permission: string
  allowForSession?: boolean
}

export type PolicyHoldProps = PolicyChoices & { hold: HoldView }

const LOOP_GUARD = "doom_loop"

function QuestionCard(props: { request: QuestionPrompt; openSessionId?: string; t: Translate }) {
  const strings = useKitStrings()
  const agent = () => askingAgent(props.request, props.openSessionId)
  return (
    <div data-component="call-frame" data-question="true" class="mb-3">
      <ToolCard
        glyph="bubble-5"
        pinnedOpen
        startOpen
        heading={{
          label: props.t("kit.tool.name.questions"),
          detail: questionSubtitle(props.request.items.length, strings),
        }}
      >
        {agent() ? <AskingAgent agent={agent()} t={props.t} /> : undefined}
        <RequestOriginLines request={props.request} t={props.t} />
      </ToolCard>
      <AskPanel request={props.request} />
    </div>
  )
}

function PermissionCard(props: {
  ask: PermissionAsk
  openSessionId?: string
  t: Translate
  busy: boolean
  sessionOfferWithdrawn: boolean
  onDecide: (v: Verdict, m?: string) => void
}) {
  const loopGuard = () => props.ask.permission === LOOP_GUARD
  const offersSession = () => props.ask.allowForSession === true && !props.sessionOfferWithdrawn
  const subtitle = () => (loopGuard() ? props.t("approvals.loop.title") : props.ask.permission)

  return (
    <div data-component="call-frame" data-permission="true" class="mb-3">
      <ToolCard
        glyph="checklist"
        pinnedOpen
        startOpen
        heading={{ label: props.t("attention.approval.title"), detail: subtitle() }}
      >
        <AskingAgent agent={askingAgent(props.ask, props.openSessionId)} t={props.t} />
        <RequestOriginLines request={props.ask} t={props.t} />
        <Show when={props.ask.patterns.length}>
          <ul class="no-scrollbar grid max-h-40 gap-1 overflow-y-auto px-3 py-2">
            <For each={props.ask.patterns}>
              {(pattern) => (
                <li>
                  <code class="type-body-sm break-all text-foreground">{pattern}</code>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={loopGuard()}>
          <p class="px-3 pb-2 type-body-sm text-muted-foreground">{props.t("approvals.loop.body")}</p>
        </Show>
        <Show when={offersSession()}>
          <p data-slot="approval-session-scope" class="px-3 pb-2 type-body-sm text-muted-foreground">
            {props.t(approvalScopeKey(props.ask.permission))}
          </p>
        </Show>
      </ToolCard>
      <div data-component="approval">
        <ApprovalActions
          onDecide={props.onDecide}
          disabled={props.busy}
          allowAlways={offersSession()}
          alwaysLabel={props.t("approvals.session.allow")}
        />
      </div>
    </div>
  )
}

export function SessionPromptDock(props: {
  sessionId?: string
  centered: boolean
  empty: boolean
  lead?: JSX.Element
  questionRequest: () => QuestionPrompt | undefined
  permissionRequest: () => PermissionAsk | undefined
  blocked: boolean
  t: Translate
  responding: boolean
  sessionOfferWithdrawn?: (approvalId: string) => boolean
  policyHold?: PolicyHoldProps
  updateRequired?: boolean
  execution?: ExecutionStatus
  backgroundProcesses?: JSX.Element
  harnessItems?: JSX.Element
  onDecide: (response: Verdict, message?: string) => void
  composer: JSX.Element
  setPromptDockRef: (el: HTMLDivElement) => void
}) {
  return (
    <div
      ref={props.setPromptDockRef}
      data-component="prompt-dock"
      data-empty={props.empty ? "" : undefined}
      class="pointer-events-none absolute inset-x-0 z-50 flex flex-col items-center justify-center"
      classList={{
        "bottom-0 bg-gradient-to-t from-background via-background/95 to-transparent pt-16 pb-6": !props.empty,
        "top-1/2 -translate-y-1/2 pb-6": props.empty,
      }}
    >
      <div
        class="pointer-events-auto w-full px-4"
        classList={{ "md:mx-auto md:max-w-200 3xl:max-w-[1200px]": props.centered }}
      >
        <Show when={props.empty && props.lead}>{props.lead}</Show>
        <ElevatedBanner execution={props.execution} t={props.t} />
        <Show when={props.questionRequest()} keyed>
          {(request) => <QuestionCard request={request} openSessionId={props.sessionId} t={props.t} />}
        </Show>
        <Show when={props.permissionRequest()} keyed>
          {(ask) => (
            <PermissionCard
              ask={ask}
              openSessionId={props.sessionId}
              t={props.t}
              busy={props.responding}
              sessionOfferWithdrawn={props.sessionOfferWithdrawn?.(ask.id) ?? false}
              onDecide={props.onDecide}
            />
          )}
        </Show>
        <Show when={props.updateRequired}>
          <UpdateRequiredCard t={props.t} />
        </Show>
        <Show when={!props.updateRequired && props.policyHold}>
          {(hold) => <PolicyHoldCard hold={hold().hold} t={props.t} choices={hold()} />}
        </Show>
        {props.harnessItems}
        <Show when={!props.blocked}>{props.backgroundProcesses}</Show>
        <Show when={!props.blocked && !props.updateRequired && !props.policyHold && props.sessionId} keyed>
          {(sessionId) => <CurrentPlan sessionId={sessionId} />}
        </Show>
        <Show when={!props.blocked && !props.updateRequired}>{props.composer}</Show>
      </div>
    </div>
  )
}
