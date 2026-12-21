import { For, Show, type JSX } from "solid-js"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { DropdownMenu } from "@ellmgate-ai/ui/overlays/dropdown-menu"
import { useLocale } from "@/context/locale/locale"

export type SidebarAction = {
  label: string
  select: () => void
  disabled?: boolean
  separated?: boolean
}

export function SidebarRowMenu(props: {
  items: SidebarAction[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
  class?: string
}): JSX.Element {
  const { t } = useLocale()
  return (
    <DropdownMenu placement="bottom-end" open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenu.Trigger
        as={GlyphButton}
        glyph="dot-grid"
        look="quiet"
        size="sm"
        class={props.class}
        aria-label={t("shared.btn.more")}
      />
      <DropdownMenu.Portal>
        <DropdownMenu.Content>
          <For each={props.items}>
            {(item) => (
              <>
                <Show when={item.separated}><DropdownMenu.Separator /></Show>
                <DropdownMenu.Item onSelect={item.select} disabled={item.disabled}>
                  <DropdownMenu.ItemLabel>{item.label}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}

export function PinnedMark() {
  const { t } = useLocale()
  return <span role="img" aria-label={t("shared.state.pinned")} title={t("shared.state.pinned")} class="shrink-0">
    <Icon name="pin" size="sm" class="text-subtle-foreground" />
  </span>
}
