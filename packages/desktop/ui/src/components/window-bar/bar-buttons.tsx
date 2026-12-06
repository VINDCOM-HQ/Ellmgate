import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Tooltip, ShortcutTip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useWorkbench } from "@/context/workbench/workbench"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"

const HISTORY_TOOLTIP_DELAY_MS = 2000

export function MobileMenuButton(props: { width: string }) {
  const { mobileSidebar } = useWorkbench()
  const { t } = useLocale()
  return (
    <div class={`flex shrink-0 items-center justify-center xl:hidden ${props.width}`}>
      <GlyphButton
        glyph="menu"
        look="quiet"
        class="size-8 rounded-md"
        onClick={() => mobileSidebar.toggle()}
        aria-label={t("nav.menu")}
      />
    </div>
  )
}

function SidebarGlyph(props: { opened: boolean }) {
  const resting = () => (props.opened ? "layout-left-full" : "layout-left")
  const pressed = () => (props.opened ? "layout-left" : "layout-left-full")
  return (
    <div class="relative flex size-4 items-center justify-center [&>*]:absolute [&>*]:inset-0">
      <Icon size="sm" name={resting()} class="group-hover/sidebar-toggle:hidden" />
      <Icon size="sm" name="layout-left-partial" class="hidden group-hover/sidebar-toggle:inline-block" />
      <Icon size="sm" name={pressed()} class="hidden group-active/sidebar-toggle:inline-block" />
    </div>
  )
}

export function SidebarToggleButton(props: { offset: string }) {
  const { sidebar } = useWorkbench()
  const commands = useActions()
  const { t } = useLocale()
  const label = () => t("run.nav.toggle")
  return (
    <ShortcutTip
      class={`hidden shrink-0 xl:flex ${props.offset}`}
      placement="bottom"
      label={label()}
      shortcut={commands.keybind("layout:sidebar")}
    >
      <Button
        look="quiet"
        class="group/sidebar-toggle size-6 p-0"
        onClick={() => sidebar.toggle()}
        aria-label={label()}
        aria-expanded={sidebar.opened()}
      >
        <SidebarGlyph opened={sidebar.opened()} />
      </Button>
    </ShortcutTip>
  )
}

export function HistoryButton(props: {
  label: string
  icon: "arrow-left" | "arrow-right"
  enabled: boolean
  onGo: () => void
}) {
  return (
    <Tooltip placement="bottom" content={props.label} openDelay={HISTORY_TOOLTIP_DELAY_MS}>
      <Button
        look="quiet"
        leadingIcon={props.icon}
        class="size-6 p-0"
        disabled={!props.enabled}
        onClick={() => props.onGo()}
        aria-label={props.label}
      />
    </Tooltip>
  )
}

export function WindowsCaptionSlot() {
  return (
    <>
      <span class="w-3 shrink-0" aria-hidden="true" />
      <div class="h-full shrink-0" style={{ width: "var(--window-captions-width, 0px)" }} aria-hidden="true" />
    </>
  )
}
