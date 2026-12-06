import { createResource, Show, type Accessor, type JSX } from "solid-js"
import { commands } from "../bindings"
import { invokeChecked } from "../ipc-error"
import { drawsOwnWindowChrome } from "../platform"
import { WindowDragStrip } from "../window-captions"

export type SidecarEndpoint = { url: string; password: string | null }

function SidecarSplash() {
  return (
    <div class="h-screen w-screen flex flex-col items-center justify-center bg-background">
      <Show when={drawsOwnWindowChrome}>
        <WindowDragStrip />
      </Show>
      <img src="/logo-mark-eg.svg" alt="" class="-my-6 h-28 w-28 animate-pulse" draggable={false} />
    </div>
  )
}

export function ServerGate(props: { children: (endpoint: Accessor<SidecarEndpoint>) => JSX.Element }) {
  const [endpoint] = createResource(() => invokeChecked(() => commands.awaitInitialization()))
  if (endpoint.state === "errored") throw endpoint.error
  return (
    <Show when={endpoint.state !== "pending" && endpoint()} fallback={<SidecarSplash />}>
      {(ready) => props.children(ready)}
    </Show>
  )
}
