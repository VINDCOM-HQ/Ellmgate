import { timestampMillis, type HarnessLesson, type LessonStatus } from "@ellmgate-ai/sdk"
import { plainRefusalText } from "@ellmgate-ai/sdk/refusal-text"

const SHORT_LIMIT = 64

export type LessonState = LessonStatus | "retired"

export type LessonRow = {
  readonly id: string
  readonly note: string
  readonly persona: string
  readonly kind: string
  readonly subject: string | undefined
  readonly state: LessonState
  readonly wins: number
  readonly losses: number
  readonly expiresAt: number
}

const short = (raw: string | undefined) => (raw === undefined ? undefined : plainRefusalText(raw, SHORT_LIMIT))

export function lessonState(lesson: Pick<HarnessLesson, "status" | "retired">): LessonState {
  return lesson.retired ? "retired" : lesson.status
}

const STATE_ORDER: Readonly<Record<LessonState, number>> = { pending: 0, kept: 1, retired: 2 }

export function lessonRows(lessons: readonly HarnessLesson[]): LessonRow[] {
  return lessons
    .map((lesson) => ({
      id: lesson.id,
      note: plainRefusalText(lesson.note) ?? "",
      persona: short(lesson.persona) ?? "",
      kind: lesson.kind,
      subject: short(lesson.subject),
      state: lessonState(lesson),
      wins: lesson.wins,
      losses: lesson.losses,
      expiresAt: timestampMillis(lesson.expiresAt),
    }))
    .toSorted((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.expiresAt - b.expiresAt)
}

export const withoutLesson = (rows: readonly LessonRow[], id: string) => rows.filter((row) => row.id !== id)

export function expiryDate(millis: number, locale: string): string {
  if (!Number.isFinite(millis)) return ""
  return new Date(millis).toLocaleDateString(locale, { dateStyle: "medium" })
}
