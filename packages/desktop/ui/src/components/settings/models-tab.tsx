import { For, Show, type Component } from "solid-js"
import { createSearchableList } from "@ellmgate-ai/ui/primitives/searchable-list"
import { ProviderIcon } from "@ellmgate-ai/ui/brand/provider-icon"
import { Switch } from "@ellmgate-ai/ui/controls/switch"
import type { IconName } from "@ellmgate-ai/ui/icons/provider"
import { useLocale } from "@/context/locale/locale"
import { useModelCatalog } from "@/context/models/model-catalog"
import { FEATURED_PROVIDER_IDS } from "@/hooks/provider-catalog"
import { SettingsGroup, SettingsNotice, SettingsPanel, SettingsSearch } from "@/components/settings/layout"
import { compareProviderGroups } from "@/components/settings/provider-order"

type ModelItem = ReturnType<ReturnType<typeof useModelCatalog>["list"]>[number]

const modelKey = (model: ModelItem) => `${model.provider.id}:${model.id}`

function ModelToggle(props: { model: ModelItem }) {
  const models = useModelCatalog()
  const ref = () => ({ providerId: props.model.provider.id, modelId: props.model.id })
  return (
    <div class="flex flex-wrap items-center justify-between gap-4 py-3 border-b border-border last:border-none">
      <span class="block min-w-0 truncate type-body text-foreground">{props.model.name}</span>
      <Switch hideLabel checked={models.visible(ref())} onChange={(shown) => models.setVisibility(ref(), shown)}>
        {props.model.name}
      </Switch>
    </div>
  )
}

export const ModelsTab: Component = () => {
  const i18n = useLocale()
  const models = useModelCatalog()

  const catalogue = createSearchableList<ModelItem>({
    items: () => models.list(),
    keyOf: modelKey,
    matchOn: ["provider.name", "name", "id"],
    order: (left, right) => left.name.localeCompare(right.name),
    groupOf: (model) => model.provider.id,
    orderGroups: compareProviderGroups(FEATURED_PROVIDER_IDS),
  })

  const loadingText = () => `${i18n.t("shared.state.loading")}${i18n.t("shared.state.ellipsis")}`

  return (
    <SettingsPanel
      heading={i18n.t("preferences.page.models")}
      toolbar={
        <SettingsSearch
          value={catalogue.query()}
          placeholder={i18n.t("models.picker.filter")}
          onInput={catalogue.setQuery}
        />
      }
    >
      <Show when={!catalogue.sections.loading} fallback={<SettingsNotice message={loadingText()} />}>
        <Show
          when={catalogue.entries().length > 0}
          fallback={<SettingsNotice message={i18n.t("models.picker.nothing")} query={catalogue.query()} />}
        >
          <For each={catalogue.sections.latest}>
            {(group) => (
              <SettingsGroup
                heading={
                  <>
                    <ProviderIcon id={group.heading as IconName} class="size-5 shrink-0 text-foreground" />
                    {group.entries[0].provider.name}
                  </>
                }
              >
                <For each={group.entries}>{(model) => <ModelToggle model={model} />}</For>
              </SettingsGroup>
            )}
          </For>
        </Show>
      </Show>
    </SettingsPanel>
  )
}
