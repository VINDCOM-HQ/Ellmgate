import { createEffect, untrack } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"

const NOTICE_FLAG = "ellmgate_openrouter_warning"
const ROUTED_PROVIDER = "openrouter"

const claimNotice = (): boolean => {
  try {
    if (localStorage.getItem(NOTICE_FLAG)) return false
    localStorage.setItem(NOTICE_FLAG, "true")
    return true
  } catch {
    return false
  }
}

export function useRoutedProviderNotice(providerId: () => string | undefined) {
  createEffect(() => {
    if (providerId() !== ROUTED_PROVIDER) return
    untrack(() => {
      if (!claimNotice()) return
      showToast({
        tone: "neutral",
        title: "OpenRouter Notice",
        description:
          "While OpenRouter is a convenient way to access LLMs, your request may be routed to providers with varying levels of compatibility. For reliable access to models, contact your administrator about enterprise provider options.",
        duration: 10_000,
      })
    })
  })
}
