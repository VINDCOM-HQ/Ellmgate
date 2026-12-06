import { createEffect, on } from "solid-js"
import type { useWorkbench } from "@/context/workbench/workbench"
import { planTabHandoff } from "./tab-handoff"

type Layout = ReturnType<typeof useWorkbench>
type Tabs = ReturnType<Layout["tabs"]>

export function useTabHandoff(input: {
  layout: Layout
  sessionId: () => string | undefined
  directory: () => string
  workspaceTabs: () => Tabs
  sessionTabs: () => Tabs
}) {
  createEffect(
    on(
      input.sessionId,
      (sessionId, previous) => {
        if (!sessionId || previous) return
        const plan = planTabHandoff({
          pending: input.layout.handoff.tabs(),
          now: Date.now(),
          sessionId,
          directory: input.directory(),
          workspace: input.workspaceTabs().tabs(),
          session: input.sessionTabs().tabs(),
        })
        if (plan.action === "keep") return
        input.layout.handoff.clearTabs()
        if (plan.action !== "move") return
        input.sessionTabs().setAll(plan.tabs)
        input.sessionTabs().setActive(plan.active)
        input.workspaceTabs().setAll([])
        input.workspaceTabs().setActive(undefined)
      },
      { defer: true },
    ),
  )
}
