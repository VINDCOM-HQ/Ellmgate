import { createEffect, on } from "solid-js"
import { noteNavMilestone, noteNavParams } from "@/utils/nav-timing"

type Milestone = { name: string; reached: () => boolean }

export function useNavMarks(input: {
  directory: () => string | undefined
  sessionId: () => string | undefined
  milestones: readonly Milestone[]
}) {
  if (!import.meta.env.DEV) return

  createEffect(
    on(
      () => [input.directory(), input.sessionId()] as const,
      ([dir, to], previous) => {
        if (to) noteNavParams({ dir, from: previous?.[1], to })
      },
    ),
  )

  for (const milestone of input.milestones) {
    createEffect(() => {
      const to = input.sessionId()
      if (!to || !milestone.reached()) return
      noteNavMilestone({ dir: input.directory(), to, name: milestone.name })
    })
  }
}
