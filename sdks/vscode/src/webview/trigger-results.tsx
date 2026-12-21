import type { TriggerResultView } from "./harness-store"
import { outcomeTone, triggerResultText } from "./harness-text"
import { LabelText } from "./label-text"

export function TriggerResults(props: { results: readonly TriggerResultView[]; openSessionId?: string }) {
  if (props.results.length === 0) return null
  return (
    <ul class="eg-trigger-results" aria-label="Harness check results">
      {props.results.map((result) => (
        <li key={result.resultId} class="eg-trigger-result" data-tone={outcomeTone(result.outcome)}>
          <span class="eg-trigger-mark" aria-hidden="true" />
          <span><LabelText text={triggerResultText(result, props.openSessionId)} /></span>
        </li>
      ))}
    </ul>
  )
}

type Placed = { readonly id: string; readonly createdAt?: number }

function anchorOf(result: TriggerResultView, messages: readonly Placed[], known: ReadonlySet<string>): string | undefined {
  if (result.afterMessageId !== undefined && known.has(result.afterMessageId)) return result.afterMessageId
  const at = result.at
  if (at === undefined || !Number.isFinite(at)) return undefined
  return messages.filter((message) => message.createdAt !== undefined && message.createdAt <= at).at(-1)?.id
}

export function resultsAfter(
  results: readonly TriggerResultView[],
  messages: readonly Placed[],
): ReadonlyMap<string, readonly TriggerResultView[]> {
  const known = new Set(messages.map((message) => message.id))
  const placed = results.flatMap((result) => {
    const anchor = anchorOf(result, messages, known)
    return anchor === undefined ? [] : [{ anchor, result }]
  })
  const anchors = [...new Set(placed.map((entry) => entry.anchor))]
  return new Map(
    anchors.map((anchor) => [anchor, placed.filter((entry) => entry.anchor === anchor).map((entry) => entry.result)]),
  )
}
