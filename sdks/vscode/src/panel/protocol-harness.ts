import { z } from "zod"
import { zHarnessLesson, zSessionId, zSessionUsage, zSubAgentRun, zTriggerResult } from "@ellmgate-ai/sdk/engine-zod"
import { ATTACHMENT_LIMITS, PromptAttachment } from "./attachment-rules"

export const MAX_SUB_AGENT_RUNS = 256
export const MAX_LESSONS = 500
export const MAX_TRIGGER_RESULTS = 200

const LessonId = zHarnessLesson.shape.id

export const OpenedSession = z.object({
  id: zSessionId,
  title: z.string(),
  parentId: zSessionId.optional(),
  parentTitle: z.string().optional(),
})
export type OpenedSession = z.infer<typeof OpenedSession>

export const LessonDecision = z.enum(["keep", "discard"])
export type LessonDecision = z.infer<typeof LessonDecision>

export function harnessWebviewMessages<Context extends z.ZodType>(context: Context) {
  return [
    z.object({
      type: z.literal("improvement.start"),
      text: z.string(),
      context: z.array(context).default([]),
      agent: z.string().min(1).optional(),
      attachments: z.array(PromptAttachment).max(ATTACHMENT_LIMITS.count).default([]),
    }),
    z.object({ type: z.literal("lesson.decide"), lessonId: LessonId, decision: LessonDecision }),
    z.object({ type: z.literal("lessons.load") }),
    z.object({ type: z.literal("lesson.delete"), lessonId: LessonId }),
    z.object({ type: z.literal("lessons.clear") }),
  ] as const
}

export const HarnessHostMessages = [
  z.object({
    type: z.literal("session.agents.loaded"),
    sessionId: zSessionId,
    runs: z.array(zSubAgentRun).max(MAX_SUB_AGENT_RUNS).optional(),
    usage: zSessionUsage.nullable().optional(),
    opened: OpenedSession.optional(),
  }),
  z.object({
    type: z.literal("lesson.decision.finished"),
    lessonId: LessonId,
    decision: LessonDecision,
    success: z.boolean(),
  }),
  z.object({ type: z.literal("lessons.loaded"), lessons: z.array(zHarnessLesson).max(MAX_LESSONS) }),
  z.object({
    type: z.literal("trigger.results.loaded"),
    sessionId: zSessionId,
    results: z.array(zTriggerResult).max(MAX_TRIGGER_RESULTS),
  }),
] as const

export const HARNESS_FAILURE_CODES = ["improvement_unavailable", "lessons_failed"] as const
