import { createEffect, createSignal, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { normalizeServerUrl } from "@/context/engine/engine-connection"
import { useConversations } from "@/context/conversation/conversation-store"
import { checkServerHealth, type ServerHealth } from "@/utils/server-health"

const HEALTH_POLL_MS = 10_000

export function useServerHealth(urls: () => readonly string[]) {
  const host = useHost()
  const request = host.fetch ?? globalThis.fetch
  const [byUrl, setByUrl] = createStore<Record<string, ServerHealth | undefined>>({})

  const refresh = async (list: readonly string[]) => {
    const checks = await Promise.all(list.map(async (url) => [url, await checkServerHealth(url, request)] as const))
    setByUrl(reconcile(Object.fromEntries(checks)))
  }

  createEffect(() => {
    const list = urls()
    void refresh(list)
    const handle = setInterval(() => void refresh(urls()), HEALTH_POLL_MS)
    onCleanup(() => clearInterval(handle))
  })

  return byUrl
}

export function usePreferredServer() {
  const host = useHost()
  const [preferred, setPreferred] = createSignal<string>()
  const accept = (url: string | null | undefined) => setPreferred(url ? normalizeServerUrl(url) : undefined)

  createEffect(() => {
    const saved = host.getDefaultServerUrl?.()
    if (saved instanceof Promise) void saved.then(accept)
    else accept(saved)
  })

  return preferred
}
