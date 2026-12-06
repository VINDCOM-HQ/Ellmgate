import { Show, For, createMemo } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import type { AdminChatModelsBinding } from "@/hooks/use-admin-chat-models"
import type { ChatProvider } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { ComposerModelIcon, ComposerPill, ComposerPillStatic } from "@/components/composer-pill"
import { ComposerDropdownHost } from "@/components/composer-dropdown-host"
import { ComposerThemedSelect, type ComposerThemedGroup } from "@/components/composer-themed-select"

const SEP = "\u0000"

function fallbackComposite(data: ChatProvider[] | undefined): string {
  const p = data?.[0]
  if (!p) return ""
  return `${p.id}${SEP}${p.defaultModelId}`
}

function ModelPickerInner(props: { models: AdminChatModelsBinding; variant: "default" | "composer" }) {
  const { resource, selection, updateSelection, labelForSelection } = props.models
  const v = () => props.variant

  const data = () => {
    if (resource.state === "errored") return undefined
    return (resource.latest ?? resource()) as ChatProvider[] | undefined
  }

  const selectValue = createMemo(() => {
    const sel = selection()
    const d = data()
    if (!d?.length) return ""
    if (sel) {
      const bucket = d.find((p) => p.id === sel.providerId)
      if (bucket?.models[sel.modelId]) return `${sel.providerId}${SEP}${sel.modelId}`
    }
    return fallbackComposite(d)
  })

  const composerGroups = createMemo((): ComposerThemedGroup[] => {
    const d = data()
    if (!d?.length) return []
    return d.map((provider) => ({
      label: provider.name,
      options: Object.keys(provider.models).map((id) => ({
        value: `${provider.id}${SEP}${id}`,
        label: provider.models[id]?.name ?? id,
      })),
    }))
  })

  function applyModelValue(raw: string) {
    const i = raw.indexOf(SEP)
    if (i <= 0) return
    const providerId = raw.slice(0, i)
    const modelId = raw.slice(i + SEP.length)
    if (providerId && modelId) updateSelection({ providerId, modelId })
  }

  function onChange(e: Event & { currentTarget: HTMLSelectElement }) {
    applyModelValue(e.currentTarget.value)
  }

  const selectClassDefault =
    "min-w-0 max-w-full truncate rounded-lg border border-border bg-(--webui-input-bg) px-2 py-1.5 type-body-sm text-foreground focus:border-border-strong focus:outline-none focus:ring-1 focus:ring-[color:var(--webui-focus-ring)]"

  return (
    <>
      <Show when={resource.loading || resource.state === "unresolved"}>
        <Show
          when={v() === "composer"}
          fallback={
            <span class="rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-0.5 type-body-sm text-muted-foreground">
              Loading models…
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerModelIcon />} label="Model" class="opacity-90" />
        </Show>
      </Show>
      <Show when={!resource.loading && !!resource.error}>
        <Show
          when={v() === "composer"}
          fallback={
            <span
              class="max-w-[min(280px,50vw)] truncate rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-1 type-body-sm text-muted-foreground"
              title={resource.error?.message}
            >
              Models unavailable
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerModelIcon />} label="Model" title={resource.error?.message} />
        </Show>
      </Show>
      <Show when={!resource.loading && !resource.error && !!data() && (data() as ChatProvider[]).length === 0}>
        <Show
          when={v() === "composer"}
          fallback={
            <span class="rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-0.5 type-body-sm text-muted-foreground">
              No models in Admin Console
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerModelIcon />} label="Model" />
        </Show>
      </Show>
      <Show when={!resource.loading && !resource.error && !!data() && (data() as ChatProvider[]).length > 0}>
        <Show
          when={v() === "composer"}
          fallback={
            <label class="flex min-w-0 max-w-[min(320px,55vw)] items-center gap-2">
              <span class="sr-only">Model</span>
              <select
                class={selectClassDefault}
                value={selectValue()}
                onInput={onChange}
                onChange={onChange}
                aria-label="Model"
                title={labelForSelection(data(), selection())}
              >
                <For each={data()!}>
                  {(provider) => (
                    <optgroup label={provider.name}>
                      <For each={Object.keys(provider.models)}>
                        {(id) => <option value={`${provider.id}${SEP}${id}`}>{provider.models[id]?.name ?? id}</option>}
                      </For>
                    </optgroup>
                  )}
                </For>
              </select>
            </label>
          }
        >
          <ComposerDropdownHost>
            <ComposerPill icon={<ComposerModelIcon />} label="Model" title={labelForSelection(data(), selection())}>
              <ComposerThemedSelect
                value={selectValue()}
                onChange={applyModelValue}
                groups={composerGroups()}
                ariaLabel="Model"
                hideSelectedLabel
              />
            </ComposerPill>
          </ComposerDropdownHost>
        </Show>
      </Show>
    </>
  )
}

export function ModelPicker(props: {
  enterprise: EnterpriseConfigContextValue | undefined
  models: AdminChatModelsBinding
  variant?: "default" | "composer"
}) {
  const variant = () => props.variant ?? "default"
  return (
    <Show
      when={props.enterprise}
      fallback={
        <Show
          when={variant() === "composer"}
          fallback={
            <span
              class="rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-0.5 type-body-sm text-subtle-foreground"
              title="Models are loaded from Admin Console after enterprise sign-in."
            >
              Model
            </span>
          }
        >
          <ComposerPillStatic
            icon={<ComposerModelIcon />}
            label="Model"
            title="Models load after enterprise sign-in."
          />
        </Show>
      }
    >
      <ModelPickerInner models={props.models} variant={variant()} />
    </Show>
  )
}
