import { render } from "solid-js/web"
import { AppBaseProviders, AppInterface } from "@/app"
import { HostProvider } from "@/context/host/host-bridge"
import pkg from "../../package.json"
import { createBrowserTestHost } from "./browser-host"

function mountPoint(): HTMLElement {
  const host = document.getElementById("root")
  if (host instanceof HTMLElement) return host
  throw new Error("The browser test harness page has no #root element")
}

render(
  () => (
    <HostProvider value={createBrowserTestHost(pkg.version)}>
      <AppBaseProviders>
        <AppInterface />
      </AppBaseProviders>
    </HostProvider>
  ),
  mountPoint(),
)
