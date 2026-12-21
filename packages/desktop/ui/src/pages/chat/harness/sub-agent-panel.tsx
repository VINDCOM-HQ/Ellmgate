import { createMemo, createSignal, For, Show } from "solid-js"
import type { SubAgentRun } from "@ellmgate-ai/sdk"
import { AgentDot } from "@ellmgate-ai/ui/display/agent-dot"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { agentRoleAccent } from "@/utils/agent-accent"
import { displayName } from "./request-origin"
import { attemptText } from "./request-origin-lines"
import { formatUsd } from "./session-cost"
import { scopeSummary, statusTone, treeRows, treeSummary, type TreeRow } from "./sub-agent-tree"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const INDENT_REM = 0.875

function RunCost(props: { run: SubAgentRun }) {
  return (
    <Show when={props.run.usage}>
      {(usage) => (
        <span data-slot="sub-agent-cost" class="shrink-0 font-mono tabular-nums type-body-sm text-muted-foreground">
          {formatUsd(usage().subtree.costUsd)}
        </span>
      )}
    </Show>
  )
}

function RunScope(props: { scope: readonly string[] | undefined; t: Translate }) {
  return (
    <Show when={scopeSummary(props.scope)}>
      {(scope) => (
        <span data-slot="sub-agent-scope" class="flex min-w-0 items-center gap-1 type-body-sm text-muted-foreground">
          <Icon name="lock" size="sm" class="shrink-0" aria-hidden="true" />
          <code class="truncate font-mono">{scope().first}</code>
          <Show when={scope().more > 0}>
            <span class="shrink-0">{props.t("chat.subAgents.scopeMore", { count: scope().more })}</span>
          </Show>
        </span>
      )}
    </Show>
  )
}

function RunRow(props: { row: TreeRow; t: Translate; onOpen: (sessionId: string) => void }) {
  const run = () => props.row.run
  const agent = () => displayName(run().agent ?? "") ?? props.t("chat.subAgents.unnamed")
  const title = () => displayName(run().title) ?? ""
  return (
    <li data-slot="sub-agent-row" data-status={run().status} style={{ "padding-left": `${props.row.depth * INDENT_REM}rem` }}>
      <button
        type="button"
        data-action="open-sub-agent"
        class="grid w-full gap-0.5 rounded-md px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={props.t("chat.subAgents.open", { agent: agent(), title: title() })}
        onClick={() => props.onOpen(run().sessionId)}
      >
        <span class="flex min-w-0 items-center gap-2">
          <AgentDot class="shrink-0" fallback={agentRoleAccent(run().agent ?? "")} />
          <span class="shrink-0 type-label text-foreground">{agent()}</span>
          <span class="min-w-0 flex-1 truncate type-body-sm text-muted-foreground">{title()}</span>
          <Show when={run().probe}>
            {(probe) => (
              <span class="shrink-0 type-body-sm text-muted-foreground">
                {attemptText(probe().index, props.t)}
              </span>
            )}
          </Show>
          <Chip data-slot="sub-agent-status" tone={statusTone(run().status)} class="shrink-0">
            {props.t(`chat.subAgents.status.${run().status}`)}
          </Chip>
          <RunCost run={run()} />
        </span>
        <RunScope scope={run().scope} t={props.t} />
      </button>
    </li>
  )
}

function Summary(props: { runs: readonly SubAgentRun[]; t: Translate }) {
  const summary = createMemo(() => treeSummary(props.runs))
  return (
    <>
      <span data-slot="sub-agent-count" class="rounded-full bg-inset px-1.5 type-label-sm text-muted-foreground">
        {summary().total}
      </span>
      <Show when={summary().waiting > 0}>
        <Chip tone="warning" data-slot="sub-agent-waiting">
          {props.t("chat.subAgents.waiting", { count: summary().waiting })}
        </Chip>
      </Show>
      <Show when={summary().waiting === 0 && summary().active > 0}>
        <span class="type-body-sm text-muted-foreground">{props.t("chat.subAgents.running", { count: summary().active })}</span>
      </Show>
    </>
  )
}

export function SubAgentPanel(props: {
  rootId: string
  runs: readonly SubAgentRun[]
  t: Translate
  onOpen: (sessionId: string) => void
}) {
  const [open, setOpen] = createSignal(false)
  const rows = createMemo(() => treeRows(props.runs, props.rootId))
  return (
    <Show when={props.runs.length > 0}>
      <section data-component="sub-agent-tree" class="mb-2 rounded-lg border border-border bg-raised">
        <button
          type="button"
          data-slot="sub-agent-toggle"
          aria-expanded={open()}
          aria-controls="sub-agent-tree-list"
          class="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name="task" size="sm" class="text-muted-foreground" aria-hidden="true" />
          <span class="type-label text-foreground">{props.t("chat.subAgents.title")}</span>
          <Summary runs={props.runs} t={props.t} />
          <span class="ml-auto flex text-muted-foreground">
            <Icon name="chevron-down" size="sm" class="transition-transform motion-reduce:transition-none" classList={{ "rotate-180": open() }} />
          </span>
        </button>
        <Show when={open()}>
          <ul
            id="sub-agent-tree-list"
            data-slot="sub-agent-list"
            aria-label={props.t("chat.subAgents.title")}
            class="no-scrollbar grid max-h-56 gap-0.5 overflow-y-auto border-t border-border px-1 py-1"
          >
            <For each={rows()}>{(row) => <RunRow row={row} t={props.t} onOpen={props.onOpen} />}</For>
          </ul>
        </Show>
      </section>
    </Show>
  )
}
