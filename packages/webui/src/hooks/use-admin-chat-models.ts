import { createResource, createSignal, createEffect, on } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createGatewayClient } from "@/api/gateway-client"
import type { ChatProvider } from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { SelectedChatModel } from "@/types/chat-provider"
import { errorNameOf, webuiLog } from "@/utils/client-log"

const STORAGE_PREFIX = "ellmgate:webui:selected-model:"

function storageKey(email: string): string {
  return `${STORAGE_PREFIX}${email}`
}

function parseStored(email: string): SelectedChatModel | null {
  try {
    const raw = localStorage.getItem(storageKey(email))
    if (!raw) return null
    const parsed = JSON.parse(raw) as SelectedChatModel
    if (typeof parsed.providerId === "string" && typeof parsed.modelId === "string") return parsed
  } catch {}
  return null
}

function persistSelection(email: string, sel: SelectedChatModel): void {
  try {
    localStorage.setItem(storageKey(email), JSON.stringify(sel))
  } catch {}
}

function pickInitialSelection(data: ChatProvider[], email: string): SelectedChatModel | null {
  const first = data[0]
  if (!first) return null

  const stored = parseStored(email)
  if (stored) {
    const bucket = data.find((p) => p.id === stored.providerId)
    if (bucket?.models[stored.modelId]) return stored
  }

  return { providerId: first.id, modelId: first.defaultModelId }
}

export type AdminChatModelsBinding = ReturnType<typeof useAdminChatModels>

export function useAdminChatModels(gatewayUrl: string, enterprise: EnterpriseConfigContextValue | undefined) {
  const [selection, setSelection] = createSignal<SelectedChatModel | null>(null)
  const [lastEmail, setLastEmail] = createSignal("")

  const [resource, { refetch }] = createResource(
    () => {
      if (!enterprise) return null
      return { email: enterprise.state.user.email, enterprise }
    },
    async (src) => {
      if (!src) return null
      const client = createGatewayClient({ baseUrl: gatewayUrl, enterprise: src.enterprise })
      try {
        return await client.listModels()
      } catch (err) {
        webuiLog.warn("model list fetch failed", { errorName: errorNameOf(err) })
        throw err
      }
    },
  )

  createEffect(
    on(
      () => [resource.state === "errored" ? undefined : resource(), enterprise?.state.user.email] as const,
      ([data, email]) => {
        if (!data || !email) return

        if (email !== lastEmail()) {
          setLastEmail(email)
          const next = pickInitialSelection(data, email)
          setSelection(next)
          if (next) persistSelection(email, next)
          return
        }

        if (selection() === null) {
          const next = pickInitialSelection(data, email)
          setSelection(next)
          if (next) persistSelection(email, next)
        }
      },
    ),
  )

  function updateSelection(sel: SelectedChatModel | null): void {
    setSelection(sel)
    const email = enterprise?.state.user.email
    if (sel && email) persistSelection(email, sel)
  }

  function labelForSelection(data: ChatProvider[] | undefined, sel: SelectedChatModel | null): string {
    if (!data || !sel) return "Model"
    const bucket = data.find((p) => p.id === sel.providerId)
    const info = bucket?.models[sel.modelId]
    if (info) return `${bucket?.name ?? sel.providerId} · ${info.name}`
    return `${sel.providerId} / ${sel.modelId}`
  }

  return {
    resource,
    refetch,
    selection,
    updateSelection,
    labelForSelection,
  }
}
