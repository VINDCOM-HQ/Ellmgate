import { Component, createMemo, createResource, createSignal, For, Show } from "solid-js"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useLocale } from "@/context/locale/locale"
import { type Timestamp, timestampMillis } from "@ellmgate-ai/sdk"

interface MemoryFact {
  id: string
  hall: string
  text: string
  createdAt: Timestamp
}

const MEMORY_PAGE_LIMIT = 500
const MEMORY_PAGE_CAP = 10

type DirectoryClient = ReturnType<typeof useDirectoryClient>["client"]

async function memoryFacts(client: DirectoryClient, hall: string | undefined): Promise<MemoryFact[]> {
  const facts: MemoryFact[] = []
  let cursor: string | undefined
  for (let page = 0; page < MEMORY_PAGE_CAP; page += 1) {
    const res = await client.listMemories({ ...(hall ? { hall } : {}), limit: MEMORY_PAGE_LIMIT, cursor })
    const body = res.data
    if (!body) break
    facts.push(
      ...body.data.map((fact) => ({ id: fact.id, hall: fact.hall, text: fact.text, createdAt: fact.createdAt })),
    )
    if (!body.nextCursor) break
    cursor = body.nextCursor
  }
  return facts
}

function relativeTime(stamp: Timestamp): string {
  const ts = timestampMillis(stamp)
  const diff = Date.now() - ts
  const days = Math.floor(diff / 86_400_000)
  if (days === 0) return "today"
  if (days === 1) return "yesterday"
  if (days < 30) return `${days}d ago`
  return new Date(ts).toLocaleDateString()
}

export const DialogMemory: Component = () => {
  const dirClient = useDirectoryClient()
  const dialog = useModalStack()
  const i18n = useLocale()
  const [hall, setHall] = createSignal<string | undefined>(undefined)
  const [filter, setFilter] = createSignal("")

  const [status, { refetch: refetchStatus }] = createResource(async () => {
    const res = await dirClient.client.getMemoryStatus()
    return res.data?.data
  })
  const [facts, { refetch: refetchFacts }] = createResource(
    () => ({ hall: hall() }),
    ({ hall: selected }) => memoryFacts(dirClient.client, selected),
  )
  const refetch = async () => {
    await Promise.all([refetchStatus(), refetchFacts()])
  }

  const enabled = createMemo(() => status()?.enabled === true)
  const halls = createMemo(() => {
    const set = new Set<string>((facts() ?? []).map((f) => f.hall))
    return [...set].sort()
  })
  const filtered = createMemo<MemoryFact[]>(() => {
    const q = filter().trim().toLowerCase()
    const all = facts() ?? []
    if (!q) return all
    return all.filter((f) => f.text.toLowerCase().includes(q) || f.hall.toLowerCase().includes(q))
  })

  async function handleForget(id: string, e: MouseEvent) {
    e.stopPropagation()
    const res = await dirClient.client.forgetMemory({ memoryId: id })
    if (res.response?.ok) {
      showToast({ title: i18n.t("memory.forgotten"), tone: "success" })
      await refetch()
    }
  }

  return (
    <Dialog title={i18n.t("memory.heading")}>
      <div class="flex flex-col gap-3 p-4 min-w-[560px] max-h-[640px]">
        <Show
          when={enabled()}
          fallback={<div class="text-muted-foreground type-body py-8 text-center">{i18n.t("memory.off")}</div>}
        >
          <div class="flex items-center gap-3">
            <TextField
              type="text"
              value={filter()}
              onChange={(v) => setFilter(v)}
              placeholder={i18n.t("memory.filter")}
              class="flex-1"
            />
            <span class="type-body-sm text-muted-foreground">
              {status()?.totalCount ?? 0} {i18n.t("memory.facts")}
            </span>
          </div>

          <Show when={halls().length > 0}>
            <div class="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setHall(undefined)}
                class={`type-body-sm px-2 py-0.5 rounded ${
                  hall() === undefined ? "bg-inset text-foreground" : "text-muted-foreground"
                }`}
              >
                {i18n.t("memory.all")}
              </button>
              <For each={halls()}>
                {(h) => (
                  <button
                    type="button"
                    onClick={() => setHall(h)}
                    class={`type-body-sm px-2 py-0.5 rounded ${
                      hall() === h ? "bg-inset text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {h}
                  </button>
                )}
              </For>
            </div>
          </Show>

          <div class="flex flex-col gap-2 overflow-auto">
            <Show
              when={filtered().length > 0}
              fallback={<div class="text-muted-foreground type-body py-6 text-center">{i18n.t("memory.none")}</div>}
            >
              <For each={filtered()}>
                {(fact) => (
                  <div class="flex items-start gap-2 p-2 rounded hover:bg-hover">
                    <span class="type-label-sm text-muted-foreground shrink-0 mt-0.5">{fact.hall}</span>
                    <span class="flex-1 type-body text-foreground whitespace-pre-wrap">{fact.text}</span>
                    <span class="type-body-sm text-muted-foreground shrink-0">{relativeTime(fact.createdAt)}</span>
                    <button
                      type="button"
                      onClick={(e) => handleForget(fact.id, e)}
                      class="text-muted-foreground hover:text-foreground type-body-sm px-1"
                      aria-label={i18n.t("memory.forget")}
                    >
                      ×
                    </button>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </Show>

        <div class="flex justify-end pt-2">
          <Button look="quiet" onClick={() => dialog.dismiss()}>
            {i18n.t("shared.btn.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
