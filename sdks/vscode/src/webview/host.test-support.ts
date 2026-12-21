import { GlobalRegistrator } from "@happy-dom/global-registrator"

export let posted: readonly unknown[] = []

const host = {
  postMessage(message: unknown) {
    posted = [...posted, message]
  },
  getState: () => undefined,
  setState: () => undefined,
}

export function registerHost() {
  GlobalRegistrator.register()
  Reflect.set(globalThis, "acquireVsCodeApi", () => host)
}

export async function resetHost() {
  const { render } = await import("preact")
  render(null, document.body)
  posted = []
}

export async function unregisterHost() {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi")
  await GlobalRegistrator.unregister()
}
