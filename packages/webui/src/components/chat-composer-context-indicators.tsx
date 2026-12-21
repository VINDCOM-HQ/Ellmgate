import type { Accessor, JSX } from "solid-js"
import { Show } from "solid-js"
import { ProviderModelIcon } from "@/components/provider-model-icon"
import { ComposerContextIndicatorIcon } from "@/components/composer-context-indicator-icon"
import { SolarGlobal } from "@/components/solar-linear-icons"

export type ChatComposerContextIndicatorsProps = {
  modelLabel: Accessor<string | undefined>
  modelProviderId: Accessor<string | undefined>
  modelTitle: Accessor<string | undefined>
  webSearchEnabled: Accessor<boolean>
  extensionIndicator?: JSX.Element
}

export function ChatComposerContextIndicators(props: ChatComposerContextIndicatorsProps) {
  const showModel = () => !!props.modelLabel()?.trim()
  const showWebSearch = () => props.webSearchEnabled()
  const hasExtension = () => props.extensionIndicator !== undefined
  const showBar = () => showModel() || showWebSearch() || hasExtension()

  return (
    <Show when={showBar()}>
      <div
        class="webui-chat-composer-context-indicators"
        data-testid="chat-composer-context-indicators"
        aria-hidden="false"
      >
        <div class="flex flex-col items-end gap-2">
          <div class="webui-chat-composer-context-indicators__cluster" role="group" aria-label="Active chat settings">
            <Show when={showWebSearch()}>
              <ComposerContextIndicatorIcon label="Web search enabled">
                <SolarGlobal size={16} class="shrink-0 text-link" />
              </ComposerContextIndicatorIcon>
            </Show>
            {props.extensionIndicator}
            <Show when={showModel()}>
              <ComposerContextIndicatorIcon label={props.modelTitle() ?? `Model: ${props.modelLabel()}`} caption={props.modelLabel()}>
                <ProviderModelIcon providerId={props.modelProviderId()} size={16} class="text-link" />
              </ComposerContextIndicatorIcon>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  )
}
