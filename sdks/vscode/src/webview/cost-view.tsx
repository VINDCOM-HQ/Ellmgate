import type { SessionUsage } from "../panel/harness-types"
import { displayName } from "../panel/harness-labels"
import { costText } from "./harness-text"

export function CostChip(props: { usage?: SessionUsage }) {
  const usage = props.usage
  if (!usage) return null
  const personas = [...usage.byPersona].sort((a, b) => b.costUsd - a.costUsd)
  const label = `Session cost ${costText(usage.subtree.costUsd)}`
  return (
    <details class="eg-cost">
      <summary class="eg-cost-chip" title={label} aria-label={label}>
        {costText(usage.subtree.costUsd)}
      </summary>
      <div class="eg-cost-panel" role="group" aria-label="Session cost">
        <dl class="eg-cost-totals">
          <div>
            <dt>This chat</dt>
            <dd>{costText(usage.own.costUsd)}</dd>
          </div>
          <div>
            <dt>With sub-agents</dt>
            <dd>{costText(usage.subtree.costUsd)}</dd>
          </div>
        </dl>
        {personas.length > 0 ? (
          <table class="eg-cost-personas">
            <caption>By agent</caption>
            <tbody>
              {personas.map((entry) => (
                <tr key={entry.persona}>
                  <th scope="row">{displayName(entry.persona)}</th>
                  <td>{costText(entry.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </details>
  )
}
