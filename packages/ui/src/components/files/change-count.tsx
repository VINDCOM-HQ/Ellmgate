import { createMemo, For, Show } from "solid-js"

type Change = { additions: number; deletions: number }

export type ChangeSegment = "add" | "delete" | "idle"

export const SEGMENT_COUNT = 5

export function totalChanges(changes: Change | readonly Change[]): Change {
  const list = Array.isArray(changes) ? changes : [changes]
  return list.reduce<Change>(
    (sum, change) => ({
      additions: sum.additions + (change.additions ?? 0),
      deletions: sum.deletions + (change.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  )
}

export function changeSegments(change: Change): ChangeSegment[] {
  const { additions, deletions } = change
  const total = additions + deletions
  if (total <= 0) return Array<ChangeSegment>(SEGMENT_COUNT).fill("idle")
  const magnitude = Math.min(SEGMENT_COUNT, Math.max(1, Math.ceil(Math.log10(total + 1) * 2)))
  const lit = Math.max(magnitude, (additions > 0 ? 1 : 0) + (deletions > 0 ? 1 : 0))
  const addShare = Math.round((additions / total) * lit)
  const added = additions > 0 ? Math.min(lit - (deletions > 0 ? 1 : 0), Math.max(1, addShare)) : 0
  const deleted = lit - added
  return [
    ...Array<ChangeSegment>(added).fill("add"),
    ...Array<ChangeSegment>(deleted).fill("delete"),
    ...Array<ChangeSegment>(SEGMENT_COUNT - lit).fill("idle"),
  ]
}

export type ChangeCountProps = {
  class?: string
  changes: Change | Change[]
  display?: "numbers" | "bars"
}

export function ChangeCount(props: ChangeCountProps) {
  const sum = createMemo(() => totalChanges(props.changes))
  const display = () => props.display ?? "numbers"
  const visible = () => display() === "bars" || sum().additions + sum().deletions > 0

  return (
    <Show when={visible()}>
      <div
        data-component="change-count"
        data-display={display()}
        classList={{ [props.class ?? ""]: Boolean(props.class) }}
      >
        <Show
          when={display() === "bars"}
          fallback={
            <>
              <span data-slot="change-count-added">+{sum().additions}</span>
              <span data-slot="change-count-removed">-{sum().deletions}</span>
            </>
          }
        >
          <svg viewBox="0 0 18 12" fill="none" aria-hidden="true">
            <For each={changeSegments(sum())}>
              {(segment, index) => <rect data-segment={segment} x={index() * 4} width="2" height="12" rx="1" />}
            </For>
          </svg>
        </Show>
      </div>
    </Show>
  )
}
