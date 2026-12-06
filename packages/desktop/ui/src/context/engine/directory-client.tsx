import { connectEngine, type EventFrame } from "@ellmgate-ai/sdk"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createEffect, createMemo, onCleanup, type Accessor } from "solid-js"
import { useEngineClient } from "./engine-client"

export type FramesByName = { [Name in EventFrame["event"]]: Extract<EventFrame, { event: Name }> }

function createDirectoryClient(props: { directory: Accessor<string> }) {
  const root = useEngineClient()
  const workspace = createMemo(() => props.directory())
  const client = createMemo(() =>
    connectEngine({ baseUrl: root.url, fetch: root.fetch, workspace: workspace() || undefined, throwOnError: true }),
  )
  const bus = createGlobalEmitter<FramesByName>()

  createEffect(() => {
    const forward = (frame: EventFrame) => bus.emit(frame.event, frame)
    onCleanup(root.event.on(workspace(), forward))
  })

  return {
    get directory() {
      return workspace()
    },
    get client() {
      return client()
    },
    event: bus,
    get url() {
      return root.url
    },
  }
}

export const { use: useDirectoryClient, Provider: DirectoryClientProvider } = defineScopedContext({
  label: "DirectoryClient",
  build: createDirectoryClient,
})
