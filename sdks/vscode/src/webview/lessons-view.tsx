import type { HarnessLesson } from "../panel/harness-types"
import { XIcon } from "./icons"

function lessonMeta(lesson: HarnessLesson): string {
  const status = lesson.retired ? "Retired" : lesson.status === "pending" ? "Waiting for you" : "Kept"
  return `${lesson.persona} · ${status} · ${lesson.wins} helped · ${lesson.losses} did not`
}

function LessonRow(props: { lesson: HarnessLesson; disabled: boolean; onDelete: (lessonId: string) => void }) {
  const { lesson } = props
  return (
    <li class="eg-lesson" data-status={lesson.retired ? "retired" : lesson.status}>
      <div class="eg-lesson-body">
        <p class="eg-lesson-note">{lesson.note}</p>
        <p class="eg-work-meta">{lessonMeta(lesson)}</p>
      </div>
      <button type="button" class="eg-btn eg-btn--quiet eg-btn--quiet-danger" disabled={props.disabled}
        aria-label={`Delete lesson: ${lesson.note}`} onClick={() => props.onDelete(lesson.id)}>
        Delete
      </button>
    </li>
  )
}

function ClearControls(props: {
  confirming: boolean
  disabled: boolean
  onAsk: () => void
  onCancel: () => void
  onClear: () => void
}) {
  if (!props.confirming) {
    return (
      <button type="button" class="eg-btn eg-btn--quiet eg-btn--quiet-danger" disabled={props.disabled} onClick={props.onAsk}>
        Clear all
      </button>
    )
  }
  return (
    <div class="eg-lessons-confirm" role="group" aria-label="Clear every lesson">
      <span>Delete every lesson in this workspace?</span>
      <button type="button" class="eg-btn eg-btn--ghost" onClick={props.onCancel}>Cancel</button>
      <button type="button" class="eg-btn eg-btn--danger" disabled={props.disabled} onClick={props.onClear}>Clear all</button>
    </div>
  )
}

export function LessonsPanel(props: {
  lessons?: readonly HarnessLesson[]
  confirming: boolean
  disabled: boolean
  onClose: () => void
  onDelete: (lessonId: string) => void
  onAskClear: () => void
  onCancelClear: () => void
  onClear: () => void
}) {
  const { lessons } = props
  return (
    <section class="eg-work-card eg-lessons eg-view-enter" aria-labelledby="eg-lessons-title">
      <header class="eg-question-header">
        <h2 id="eg-lessons-title">Lessons</h2>
        <button type="button" class="eg-icon-btn" title="Close lessons" aria-label="Close lessons" onClick={props.onClose}>
          <XIcon size={14} />
        </button>
      </header>
      <p class="eg-work-meta">
        Notes the improvement loop learned in this workspace. Kept lessons guide later turns; they never grant permissions.
      </p>
      {lessons === undefined ? (
        <p class="eg-work-meta" role="status">Loading lessons…</p>
      ) : lessons.length === 0 ? (
        <p class="eg-work-meta" role="status">No lessons yet.</p>
      ) : (
        <>
          <ul class="eg-lesson-list">
            {lessons.map((lesson) => (
              <LessonRow key={lesson.id} lesson={lesson} disabled={props.disabled} onDelete={props.onDelete} />
            ))}
          </ul>
          <ClearControls confirming={props.confirming} disabled={props.disabled} onAsk={props.onAskClear}
            onCancel={props.onCancelClear} onClear={props.onClear} />
        </>
      )}
    </section>
  )
}
