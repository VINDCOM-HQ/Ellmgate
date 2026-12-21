import { Match, Show, Switch, type Component, type JSX } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import type { IconName } from "@ellmgate-ai/ui/icons/provider"
import { ProviderIcon } from "@ellmgate-ai/ui/brand/provider-icon"
import { Select } from "@ellmgate-ai/ui/controls/select"
import { Tooltip, ShortcutTip } from "@ellmgate-ai/ui/overlays/tooltip"
import { ModelChooserPopover } from "@/components/model-picker/model-chooser"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useComposerFolder } from "./composer-folder"
import type { WorkspaceLabel } from "./composer-rules"
import { AgentColorDot, AgentPickerOption } from "./agent-picker-option"

type Kit = {
  t: ReturnType<typeof useLocale>["t"]
  turnSetup: ReturnType<typeof useTurnSetup>
  actionRegistry: ReturnType<typeof useActions>
}

const KeybindHint: Component<{ kit: Kit; title: string; command: string; children: JSX.Element }> = (props) => (
  <ShortcutTip
    placement="top"
    gutter={8}
    label={props.title}
    shortcut={props.kit.actionRegistry.keybind(props.command)}
  >
    {props.children}
  </ShortcutTip>
)

const ShellModeBadge: Component<{ kit: Kit }> = (props) => (
  <div class="flex h-6 items-center gap-2 px-2">
    <Icon name="console" size="sm" class="text-primary-strong" />
    <span class="type-body-sm text-primary-strong">{props.kit.t("compose.shellMode.label")}</span>
    <span class="type-body-sm text-muted-foreground">{props.kit.t("compose.shellMode.leave")}</span>
  </div>
)

const folderText = (kit: Kit, label: WorkspaceLabel) => {
  if (label.resolving) return kit.t("compose.folder.resolving")
  return label.chatOnly ? kit.t("compose.folder.none") : label.name
}

const folderHint = (kit: Kit, label: WorkspaceLabel) => {
  if (label.resolving) return kit.t("compose.wait.folder")
  return label.chatOnly ? kit.t("compose.folder.noneHint") : label.path
}

const WorkspaceButton: Component<{ kit: Kit }> = (props) => {
  const folder = useComposerFolder()
  return (
    <Tooltip placement="top" gutter={8} content={folderHint(props.kit, folder.label())}>
      <Button
        data-action="prompt-directory"
        data-state={folder.label().resolving ? "resolving" : "resolved"}
        aria-busy={folder.label().resolving}
        look="quiet"
        class="max-w-[160px] min-w-0 shrink-0"
        onClick={() => props.kit.actionRegistry.trigger("project:browse")}
      >
        <Icon name="folder" size="sm" class="shrink-0 text-muted-foreground" />
        <span class="type-body-sm truncate" classList={{ "text-muted-foreground": folder.label().resolving }}>
          {folderText(props.kit, folder.label())}
        </span>
      </Button>
    </Tooltip>
  )
}

const AgentPicker: Component<{ kit: Kit }> = (props) => {
  const agents = () => props.kit.turnSetup.agent
  const width = () => (props.kit.turnSetup.model.variant.list().length > 0 ? "max-w-full" : "max-w-[120px]")
  return (
    <KeybindHint kit={props.kit} title={props.kit.t("run.agent.next")} command="agent:next">
      <Select
        options={agents().list()}
        selected={agents().current()}
        keyOf={(entry) => entry.name}
        textOf={(entry) => entry.name}
        optionView={(entry) => <AgentPickerOption agent={entry} />}
        anchorLead={(entry) => <AgentColorDot agent={entry} />}
        onChoose={(entry) => agents().set(entry?.name)}
        class={`capitalize ${width()}`}
        valueClass="truncate"
        look="quiet"
      />
    </KeybindHint>
  )
}

const ModelPicker: Component<{ kit: Kit }> = (props) => {
  const model = () => props.kit.turnSetup.model.current()
  return (
    <KeybindHint kit={props.kit} title={props.kit.t("run.model.pick")} command="model:pick">
      <ModelChooserPopover triggerAs={Button} triggerProps={{ look: "quiet", class: "min-w-0 max-w-[240px]" }}>
        <Show when={model()?.provider?.id}>
          {(provider) => <ProviderIcon id={provider() as IconName} class="size-4 shrink-0" />}
        </Show>
        <span class="truncate">{model()?.name ?? props.kit.t("models.picker.heading")}</span>
        <Icon name="chevron-down" size="sm" class="shrink-0" />
      </ModelChooserPopover>
    </KeybindHint>
  )
}

const VariantCycler: Component<{ kit: Kit }> = (props) => {
  const variants = () => props.kit.turnSetup.model.variant
  return (
    <Show when={variants().list().length > 0}>
      <KeybindHint kit={props.kit} title={props.kit.t("run.model.effort")} command="model:next-variant">
        <Button
          data-action="model-variant-cycle"
          look="quiet"
          class="type-body-sm text-foreground capitalize"
          onClick={() => variants().cycle()}
        >
          {variants().current() ?? props.kit.t("shared.state.default")}
        </Button>
      </KeybindHint>
    </Show>
  )
}

export const ComposerToolbar: Component<{ mode: "normal" | "shell" }> = (props) => {
  const kit: Kit = { t: useLocale().t, turnSetup: useTurnSetup(), actionRegistry: useActions() }
  return (
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <Switch>
        <Match when={props.mode === "shell"}>
          <ShellModeBadge kit={kit} />
        </Match>
        <Match when={props.mode === "normal"}>
          <WorkspaceButton kit={kit} />
          <AgentPicker kit={kit} />
          <ModelPicker kit={kit} />
          <VariantCycler kit={kit} />
        </Match>
      </Switch>
    </div>
  )
}
