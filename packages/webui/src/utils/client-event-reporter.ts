import packageJson from "../../package.json"
import { ClientEvents } from "@/utils/client-events"

function currentPathname(): string {
  try {
    return typeof window === "undefined" ? "/" : window.location.pathname
  } catch {
    return "/"
  }
}

let extensionRoutes: readonly string[] = []

export function registerClientEventRoute(path: string): void {
  if (!extensionRoutes.includes(path)) extensionRoutes = [...extensionRoutes, path]
}

export const clientEventReporter: ClientEvents.Reporter = ClientEvents.createReporter({
  now: () => Date.now(),
  pathname: currentPathname,
  routes: () => extensionRoutes,
  clientVersion: packageJson.version,
  schedule: (run, delayMs) => {
    setTimeout(run, delayMs)
  },
})

export function recordClientEvent(report: ClientEvents.Report): void {
  clientEventReporter.record(report)
}
