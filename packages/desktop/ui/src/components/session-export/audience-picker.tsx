import { createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { Checkbox } from "@ellmgate-ai/ui/controls/checkbox"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { useLocale } from "@/context/locale/locale"
import type { SessionExportClient } from "./client"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import {
  setDepartmentSubtree,
  toggleDepartment,
  toggleRole,
  toggleUser,
  userLabel,
  visibleCandidates,
  type ShareDraft,
} from "./share-state"

const SEARCH_DEBOUNCE_MS = 250

export function AudiencePicker(props: {
  client: () => SessionExportClient
  policy: SessionExport.Policy
  draft: ShareDraft
  onChange: (draft: ShareDraft) => void
}) {
  const i18n = useLocale()
  const [query, setQuery] = createSignal("")
  const [debounced, setDebounced] = createSignal("")
  const timer = { id: undefined as ReturnType<typeof setTimeout> | undefined }

  onCleanup(() => {
    if (timer.id) clearTimeout(timer.id)
  })

  function updateQuery(value: string) {
    setQuery(value)
    if (timer.id) clearTimeout(timer.id)
    timer.id = setTimeout(() => setDebounced(value.trim()), SEARCH_DEBOUNCE_MS)
  }

  const [candidates] = createResource(debounced, async (value) => {
    const result = await props.client().audience(value)
    return result.ok ? result.data : undefined
  })

  const visible = () => visibleCandidates(candidates(), props.policy)
  const isUserSelected = (id: string) => props.draft.users.some((entry) => entry.id === id)
  const isRoleSelected = (id: string) => props.draft.roles.some((entry) => entry.id === id)
  const isDepartmentSelected = (id: string) => props.draft.departments.some((entry) => entry.id === id)
  const hasResults = () => visible().users.length + visible().roles.length + visible().departments.length > 0

  return (
    <div class="flex flex-col gap-2">
      <span class="type-label-sm text-muted-foreground">{i18n.t("sharing.audience.label")}</span>
      <Show when={props.draft.users.length + props.draft.roles.length + props.draft.departments.length > 0}>
        <div class="flex flex-col gap-1.5" aria-label={i18n.t("sharing.audience.selected")}>
          <div class="flex flex-wrap gap-1.5">
            <For each={props.draft.users}>
              {(user) => (
                <SelectedChip
                  label={userLabel(user)}
                  removeLabel={i18n.t("sharing.audience.remove", { name: userLabel(user) })}
                  onRemove={() => props.onChange(toggleUser(props.draft, user))}
                />
              )}
            </For>
            <For each={props.draft.roles}>
              {(role) => (
                <SelectedChip
                  label={role.name}
                  removeLabel={i18n.t("sharing.audience.remove", { name: role.name })}
                  onRemove={() => props.onChange(toggleRole(props.draft, role))}
                />
              )}
            </For>
            <For each={props.draft.departments}>
              {(department) => (
                <SelectedChip
                  label={department.name}
                  removeLabel={i18n.t("sharing.audience.remove", { name: department.name })}
                  onRemove={() => props.onChange(toggleDepartment(props.draft, department))}
                />
              )}
            </For>
          </div>
          <Show when={props.policy.audience.includeSubDepartments}>
            <For each={props.draft.departments}>
              {(department) => (
                <Checkbox
                  checked={department.includeSubDepartments}
                  onChange={(checked: boolean) =>
                    props.onChange(setDepartmentSubtree(props.draft, department.id, checked))
                  }
                >
                  {`${department.name}: ${i18n.t("sharing.audience.includeSub")}`}
                </Checkbox>
              )}
            </For>
          </Show>
        </div>
      </Show>
      <TextField
        type="search"
        value={query()}
        onChange={updateQuery}
        placeholder={i18n.t("sharing.audience.search")}
        maxLength={100}
      />
      <div class="flex flex-col gap-2 max-h-56 overflow-y-auto rounded-md border border-border p-2">
        <Show
          when={!candidates.loading}
          fallback={<span class="type-body-sm text-muted-foreground">{i18n.t("sharing.shared.loading")}</span>}
        >
          <Show
            when={hasResults()}
            fallback={<span class="type-body-sm text-muted-foreground">{i18n.t("sharing.audience.empty")}</span>}
          >
            <CandidateGroup title={i18n.t("sharing.audience.users")} show={visible().users.length > 0}>
              <For each={visible().users}>
                {(user) => (
                  <CandidateRow
                    label={userLabel(user)}
                    detail={user.displayName && user.email ? user.email : undefined}
                    selected={isUserSelected(user.id)}
                    onToggle={() => props.onChange(toggleUser(props.draft, user))}
                  />
                )}
              </For>
            </CandidateGroup>
            <CandidateGroup title={i18n.t("sharing.audience.roles")} show={visible().roles.length > 0}>
              <For each={visible().roles}>
                {(role) => (
                  <CandidateRow
                    label={role.name}
                    selected={isRoleSelected(role.id)}
                    onToggle={() => props.onChange(toggleRole(props.draft, role))}
                  />
                )}
              </For>
            </CandidateGroup>
            <CandidateGroup title={i18n.t("sharing.audience.departments")} show={visible().departments.length > 0}>
              <For each={visible().departments}>
                {(department) => (
                  <CandidateRow
                    label={department.name}
                    detail={department.code ?? undefined}
                    selected={isDepartmentSelected(department.id)}
                    onToggle={() => props.onChange(toggleDepartment(props.draft, department))}
                  />
                )}
              </For>
            </CandidateGroup>
          </Show>
        </Show>
      </div>
    </div>
  )
}

function CandidateGroup(props: { title: string; show: boolean; children: JSX.Element }) {
  return (
    <Show when={props.show}>
      <div class="flex flex-col gap-0.5">
        <span class="type-label-sm text-muted-foreground uppercase px-1">{props.title}</span>
        {props.children}
      </div>
    </Show>
  )
}

function CandidateRow(props: { label: string; detail?: string; selected: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      class="flex items-center justify-between gap-2 rounded-sm px-2 py-1 text-left type-body-sm text-foreground hover:bg-raised-hover"
      classList={{ "bg-raised": props.selected }}
      aria-pressed={props.selected}
      onClick={props.onToggle}
    >
      <span class="min-w-0 truncate">{props.label}</span>
      <Show when={props.detail}>
        <span class="shrink-0 type-body-sm text-muted-foreground truncate">{props.detail}</span>
      </Show>
    </button>
  )
}

function SelectedChip(props: { label: string; removeLabel: string; onRemove: () => void }) {
  return (
    <Chip class="flex items-center gap-1">
      <span class="truncate max-w-48">{props.label}</span>
      <GlyphButton glyph="close-small" look="quiet" size="sm" aria-label={props.removeLabel} onClick={props.onRemove} />
    </Chip>
  )
}
