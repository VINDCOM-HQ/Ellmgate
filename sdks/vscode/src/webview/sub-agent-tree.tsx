import type { SubAgentRun } from "../panel/harness-types"
import { attemptText, displayName } from "../panel/harness-labels"
import { costText, statusTone, subAgentStatusText, type SubAgentStatus } from "./harness-text"

type Row = { run: SubAgentRun; depth: number }

const MAX_DEPTH = 6
const ACTIVE: ReadonlySet<SubAgentStatus> = new Set(["queued", "running", "waiting"])

export function treeRows(runs: readonly SubAgentRun[]): Row[] {
  const depths = new Map<string, number>()
  return runs.map((run) => {
    const depth = Math.min((depths.get(run.parentId) ?? -1) + 1, MAX_DEPTH)
    depths.set(run.sessionId, depth)
    return { run, depth }
  })
}

function countsText(runs: readonly SubAgentRun[]): string {
  const counted = (status: SubAgentStatus) => runs.filter((run) => run.status === status).length
  const parts = [
    [counted("waiting"), "waiting on you"],
    [counted("running"), "running"],
    [counted("queued"), "queued"],
  ] as const
  const live = parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`)
  return live.length > 0 ? live.join(" · ") : `${runs.length} done`
}

function runName(run: SubAgentRun): string {
  if (run.probe) return attemptText(run.probe.index)
  return run.agent ? displayName(run.agent) : "Sub-agent"
}

function SubAgentRow(props: { row: Row; disabled: boolean; onOpen: (sessionId: string) => void }) {
  const { run, depth } = props.row
  const cost = run.usage?.subtree.costUsd
  return (
    <li style={{ "--eg-depth": depth }} data-status={run.status}>
      <button type="button" class="eg-subagent" disabled={props.disabled} onClick={() => props.onOpen(run.sessionId)}
        aria-label={`Open ${runName(run)}: ${run.title}, ${subAgentStatusText(run.status)}`}>
        <span class="eg-subagent-main">
          <span class="eg-subagent-name">{runName(run)}</span>
          <span class="eg-subagent-title">{run.title}</span>
          {run.scope && run.scope.length > 0 ? (
            <span class="eg-subagent-scope" title={run.scope.join(", ")}>{run.scope.join(", ")}</span>
          ) : null}
        </span>
        <span class="eg-subagent-side">
          <span class={`eg-chip eg-chip--${statusTone(run.status)}`}>{subAgentStatusText(run.status)}</span>
          {cost !== undefined ? <span class="eg-work-meta">{costText(cost)}</span> : null}
        </span>
      </button>
    </li>
  )
}

export function SubAgentTree(props: {
  runs: readonly SubAgentRun[]
  returnTo?: string
  disabled: boolean
  onOpen: (sessionId: string) => void
  onReturn: (sessionId: string) => void
}) {
  const { runs, returnTo } = props
  if (runs.length === 0 && !returnTo) return null
  const live = runs.some((run) => ACTIVE.has(run.status))
  return (
    <section class="eg-work-card eg-subagents" aria-label="Sub-agents" data-live={live}>
      {returnTo ? (
        <button type="button" class="eg-btn eg-btn--quiet eg-subagents-back" disabled={props.disabled}
          onClick={() => props.onReturn(returnTo)}>
          Back to the main chat
        </button>
      ) : null}
      {runs.length > 0 ? (
        <details>
          <summary>
            <span>Sub-agents</span>
            <span class="eg-work-meta">{countsText(runs)}</span>
          </summary>
          <ul class="eg-subagent-list">
            {treeRows(runs).map((row) => (
              <SubAgentRow key={row.run.sessionId} row={row} disabled={props.disabled} onOpen={props.onOpen} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
