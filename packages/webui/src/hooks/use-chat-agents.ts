import { createEffect, createResource, createSignal, on, onCleanup } from "solid-js"
import { filterSelectableAgentPersonas } from "@vindcom/platform-core/agent-persona/selectable-personas"
import { agentHexColor } from "@ellmgate-ai/ui/display/agent-dot"
import { WebuiBootstrap } from "@vindcom/platform-core/config/managed-config-webui"

import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createGatewayClient } from "@/api/gateway-client"
import type { SelectablePersona } from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { ChatAgentOption } from "@/types/agent-persona"

const STORAGE_PREFIX = "ellmgate:webui:agent:"

function storageKey(enterprise: EnterpriseConfigContextValue): string {
  return `${STORAGE_PREFIX}${enterprise.state.user.email}`
}

function parseStored(key: string): string | null {
  try {
    const raw = localStorage.getItem(key)
    if (typeof raw === "string" && raw.length > 0) return raw
  } catch {}
  return null
}

function persistAgentName(key: string, name: string): void {
  try {
    localStorage.setItem(key, name)
  } catch {}
}

function colorOf(value: string | null): Pick<ChatAgentOption, "color"> {
  const color = agentHexColor(value)
  return color ? { color } : {}
}

export function toChatAgentOptions(rows: SelectablePersona[]): ChatAgentOption[] {
  return filterSelectableAgentPersonas(rows).map((p) => ({
    name: p.name,
    description: p.description ?? undefined,
    ...(p.permission ? { permission: p.permission } : {}),
    ...colorOf(p.color),
  }))
}

export function startingAgentOf(config: unknown): string | undefined {
  return WebuiBootstrap.defaultAgent(config)
}

export function resolveInitialAgent(
  agents: ChatAgentOption[],
  startingAgent: string | undefined,
  stored: string | null,
): string {
  const offered = (name: string | null | undefined): name is string =>
    Boolean(name) && agents.some((a) => a.name === name)
  if (offered(stored)) return stored
  if (offered(startingAgent)) return startingAgent
  return agents[0]!.name
}

export type ChatAgentsBinding = ReturnType<typeof useChatAgents>

export function useChatAgents(gatewayUrl: string, enterprise: EnterpriseConfigContextValue) {
  const [selection, setSelection] = createSignal<string | null>(null)
  const [lastKey, setLastKey] = createSignal("")

  const [resource, { refetch }] = createResource(
    () => ({ enterprise }),
    async (src): Promise<ChatAgentOption[]> => {
      const client = createGatewayClient({ baseUrl: gatewayUrl, enterprise: src.enterprise })
      const rows = await client.listPersonas()
      return toChatAgentOptions(rows)
    },
  )

  createEffect(() => {
    if (typeof document === "undefined") return
    const handler = () => {
      if (document.visibilityState === "visible") void refetch()
    }
    document.addEventListener("visibilitychange", handler)
    onCleanup(() => document.removeEventListener("visibilitychange", handler))
  })

  createEffect(
    on(
      () => [resource.state === "errored" ? undefined : resource(), storageKey(enterprise)] as const,
      ([agents, key]) => {
        if (!agents?.length) {
          if (key !== lastKey()) setLastKey(key)
          setSelection(null)
          return
        }

        const startingAgent = startingAgentOf(enterprise.state.config)

        if (key !== lastKey()) {
          setLastKey(key)
          const pick = resolveInitialAgent(agents, startingAgent, parseStored(key))
          setSelection(pick)
          persistAgentName(key, pick)
          return
        }

        if (selection() === null) {
          const pick = resolveInitialAgent(agents, startingAgent, parseStored(key))
          setSelection(pick)
          persistAgentName(key, pick)
        }
      },
    ),
  )

  function updateSelection(name: string | null): void {
    setSelection(name)
    const key = storageKey(enterprise)
    if (name) persistAgentName(key, name)
  }

  function labelForAgent(sel: string | null, agents: ChatAgentOption[] | undefined): string {
    if (!sel || !agents?.length) return "Agent"
    const row = agents.find((a) => a.name === sel)
    return row?.description ? `${row.name} — ${row.description}` : (row?.name ?? sel)
  }

  return {
    resource,
    selection,
    updateSelection,
    labelForAgent,
  }
}
