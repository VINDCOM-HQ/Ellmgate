import { Show, createMemo, type JSX } from "solid-js"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { PickerList } from "@ellmgate-ai/ui/controls/picker-list"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useLocale } from "@/context/locale/locale"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useModelCatalog } from "@/context/models/model-catalog"
import { ProviderSetupDialog } from "@/components/provider-connect/provider-setup"
import { ModelCard } from "@/components/model-picker/model-card"

export const STRETCH_SCROLL =
  "flex-1 min-h-0 [&_[data-slot=picker-scroll]]:flex-1 [&_[data-slot=picker-scroll]]:min-h-0"

const MODEL_FILTER_KEYS = ["provider.name", "name", "id"]

export function ModelList(props: { provider?: string; class?: string; onSelect: () => void; action?: JSX.Element }) {
  const turnSetup = useTurnSetup()
  type Choice = ReturnType<typeof turnSetup.model.list>[number]
  const models = useModelCatalog()
  const { t } = useLocale()
  const dialog = useModalStack()

  const choices = createMemo(() =>
    turnSetup.model
      .list()
      .filter((model) => turnSetup.model.visible({ modelId: model.id, providerId: model.provider.id }))
      .filter((model) => !props.provider || model.provider.id === props.provider),
  )

  const activeChoice = createMemo(() => {
    const current = turnSetup.model.current()
    return current && !models.needsAuth(current.provider.id) ? current : undefined
  })

  const pick = (choice: Choice | undefined) => {
    if (!choice) return
    if (!models.needsAuth(choice.provider.id)) {
      turnSetup.model.set({ modelId: choice.id, providerId: choice.provider.id }, { recent: true })
      props.onSelect()
      return
    }
    props.onSelect()
    dialog.open(() => <ProviderSetupDialog provider={choice.provider.id} />)
  }

  return (
    <PickerList
      class={`${STRETCH_SCROLL} ${props.class ?? ""}`}
      searchBar={{ placeholder: t("models.picker.filter"), autofocus: true, action: props.action }}
      emptyText={t("models.picker.nothing")}
      items={choices}
      selected={activeChoice()}
      keyOf={(choice) => `${choice.provider.id}:${choice.id}`}
      matchOn={MODEL_FILTER_KEYS}
      order={(left, right) => left.name.localeCompare(right.name)}
      groupOf={(choice) => choice.provider.name}
      orderGroups={(left, right) => left.heading.localeCompare(right.heading)}
      wrapRow={(choice, node) => (
        <Tooltip
          class="w-full"
          placement="right-start"
          gutter={12}
          content={<ModelCard model={choice} latest={choice.latest} />}
        >
          {node}
        </Tooltip>
      )}
      onChoose={pick}
    >
      {(choice) => {
        const locked = () => models.needsAuth(choice.provider.id)
        return (
          <div class="flex items-center gap-2 w-full type-body">
            <span class="truncate">{choice.name}</span>
            <Show when={locked()}>
              <Chip class="text-warning border-warning">{t("models.badge.signIn")}</Chip>
            </Show>
            <Show when={choice.latest && !locked()}>
              <Chip>{t("models.badge.newest")}</Chip>
            </Show>
          </div>
        )
      }}
    </PickerList>
  )
}
