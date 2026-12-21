import type { ModelChangeRef, ModelChangeSummary } from "../panel/model-changes"

const actions = { add: "Added", update: "Edited", delete: "Deleted", move: "Moved" }

export function SessionChanges(props: {
  changes: ModelChangeSummary[]
  disabled: boolean
  onOpen: (ref: ModelChangeRef) => void
}) {
  if (props.changes.length === 0) return null
  return (
    <details class="eg-work-card eg-model-changes">
      <summary>
        Changes <span class="eg-work-meta">{props.changes.length}</span>
      </summary>
      <ul class="eg-model-change-list">
        {props.changes.map((change) => {
          const label = actions[change.change]
          return (
            <li key={change.blockId + "/" + change.fileIndex}>
              <button
                type="button"
                class="eg-model-change"
                disabled={props.disabled}
                aria-label={label + " " + change.label + ", " + change.additions + " additions, " + change.deletions + " deletions"}
                onClick={() => props.onOpen({
                  sessionId: change.sessionId,
                  messageId: change.messageId,
                  blockId: change.blockId,
                  fileIndex: change.fileIndex,
                })}
              >
                <span class="eg-model-change-path" title={change.label}>{change.label}</span>
                <span class="eg-model-change-counts" aria-hidden="true">
                  {change.additions === 0 && change.deletions === 0 ? <span>{label}</span> : (
                    <>
                      <span class="eg-model-change-add">+{change.additions}</span>
                      <span class="eg-model-change-remove">−{change.deletions}</span>
                    </>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </details>
  )
}
