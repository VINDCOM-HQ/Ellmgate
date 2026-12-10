import { For, createEffect, createResource, createSignal, onCleanup } from "solid-js"
import { GatewayRequestError } from "@/api/gateway-client"
import type { ShareAudienceResponse } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { userLabel, type AudienceEntry, type AudienceKind } from "@/utils/share-form"

const SEARCH_DEBOUNCE_MS = 250

const optionClass =
  "flex items-center justify-between rounded-md px-2 py-1 text-left type-body-sm text-foreground hover:bg-[color:var(--webui-hover-subtle)] disabled:opacity-50"

export function statusOf(error: unknown): number | null {
  return error instanceof GatewayRequestError ? error.status : null
}

export type AudienceLoad = { ok: true; value: ShareAudienceResponse } | { ok: false; status: number | null }

export function createAudienceSearch(loadAudience: (query: string) => Promise<ShareAudienceResponse>) {
  const [draft, setDraft] = createSignal("")
  const [query, setQuery] = createSignal("")
  let timer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const next = draft()
    clearTimeout(timer)
    timer = setTimeout(() => setQuery(next.trim()), SEARCH_DEBOUNCE_MS)
  })
  onCleanup(() => clearTimeout(timer))

  const [audience] = createResource(query, async (q): Promise<AudienceLoad> => {
    try {
      return { ok: true, value: await loadAudience(q) }
    } catch (error) {
      return { ok: false, status: statusOf(error) }
    }
  })

  const loaded = (): ShareAudienceResponse | null => {
    const current = audience.latest
    return current?.ok ? current.value : null
  }
  const failure = (): number | null | undefined => {
    const current = audience.latest
    return current && !current.ok ? current.status : undefined
  }
  return { draft, setDraft, loaded, failure }
}

export function AudienceSearchInput(props: { value: string; onInput: (value: string) => void; label: string }) {
  return (
    <label class="flex flex-col gap-1 text-11-regular text-muted-foreground">
      {props.label}
      <input
        type="search"
        class="rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none"
        placeholder="Search people, roles or departments"
        maxLength={100}
        value={props.value}
        onInput={(event) => props.onInput(event.currentTarget.value)}
      />
    </label>
  )
}

type Candidate = AudienceEntry & { kindLabel: string }

function candidatesOf(view: ShareAudienceResponse): Candidate[] {
  const entry = (kind: AudienceKind, id: string, label: string, kindLabel: string): Candidate => ({
    kind,
    id,
    label,
    includeSubDepartments: false,
    kindLabel,
  })
  return [
    ...view.users.map((user) => entry("users", user.id, userLabel(user), "Person")),
    ...view.roles.map((role) => entry("roles", role.id, role.name, "Role")),
    ...view.departments.map((department) => entry("departments", department.id, department.name, "Department")),
  ]
}

export function AudienceCandidates(props: {
  view: ShareAudienceResponse
  isChosen: (kind: AudienceKind, id: string) => boolean
  chosenLabel: string
  disabled?: boolean
  onPick: (entry: AudienceEntry) => void
}) {
  return (
    <div class="flex max-h-48 flex-col gap-0.5 overflow-y-auto" role="listbox" aria-label="Audience">
      <For each={candidatesOf(props.view)}>
        {(candidate) => (
          <button
            type="button"
            role="option"
            aria-selected={props.isChosen(candidate.kind, candidate.id)}
            class={optionClass}
            disabled={props.disabled === true}
            onClick={() =>
              props.onPick({
                kind: candidate.kind,
                id: candidate.id,
                label: candidate.label,
                includeSubDepartments: false,
              })
            }
          >
            <span class="truncate">{candidate.label}</span>
            <span class="text-11-regular text-subtle-foreground">
              {props.isChosen(candidate.kind, candidate.id) ? props.chosenLabel : candidate.kindLabel}
            </span>
          </button>
        )}
      </For>
    </div>
  )
}
