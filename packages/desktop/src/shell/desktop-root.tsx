import { AppBaseProviders, AppInterface, HostProvider, useActions } from "@ellmgate-ai/desktop-ui"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { authLocked } from "../auth-lock"
import { drawsOwnWindowChrome } from "../platform"
import { WindowCaptions, WindowDragStrip } from "../window-captions"
import { EnrollmentPrompt } from "../enrollment/enrollment-prompt"
import { EnterpriseAuthGate, resumeEngineSignIn } from "../enterprise-auth"
import { desktopHost } from "../host/desktop-host"
import { routeExternalLinkClicks } from "./external-links"
import { ServerGate, type SidecarEndpoint } from "./server-gate"

function MenuActionSink(props: { attach: (run: (id: string) => void) => void }) {
  const actions = useActions()
  const modals = useModalStack()
  props.attach((id) => {
    if (!authLocked()) actions.trigger(id)
  })
  createEffect(() => {
    if (!authLocked()) return
    modals.dismiss()
    actions.keybinds(false)
    onCleanup(() => actions.keybinds(true))
  })
  return null
}

export function DesktopRoot(props: { attachMenu: (run: (id: string) => void) => void }) {
  const [sidecar, setSidecar] = createSignal<SidecarEndpoint | null>(null)
  const host = desktopHost(sidecar)
  routeExternalLinkClicks((href) => void host.openLink(href))

  const connect = (endpoint: SidecarEndpoint) => {
    setSidecar(endpoint)
    resumeEngineSignIn()
    return endpoint.url
  }

  return (
    <HostProvider value={host}>
      <Show when={drawsOwnWindowChrome}>
        <WindowDragStrip whileOverlaid />
        <WindowCaptions snapTarget />
      </Show>
      <AppBaseProviders>
        <EnrollmentPrompt />
        <EnterpriseAuthGate>
          <ServerGate>
            {(endpoint) => {
              const url = connect(endpoint())
              return (
                <AppInterface defaultUrl={url}>
                  <MenuActionSink attach={props.attachMenu} />
                </AppInterface>
              )
            }}
          </ServerGate>
        </EnterpriseAuthGate>
      </AppBaseProviders>
    </HostProvider>
  )
}
