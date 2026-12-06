import type { JSX } from "solid-js"
import { Show } from "solid-js"
import { ProviderIcon } from "@ellmgate-ai/ui/brand/provider-icon"

import { ComposerModelIcon } from "@/components/composer-pill"
import { resolveProviderIconId } from "@/utils/resolve-provider-icon"

type ProviderModelIconProps = {
  providerId?: string | null
  size?: number
  class?: string
}

export function ProviderModelIcon(props: ProviderModelIconProps): JSX.Element {
  const iconId = () => resolveProviderIconId(props.providerId)
  const dimension = () => props.size ?? 16

  return (
    <Show when={iconId()} keyed fallback={<ComposerModelIcon class={props.class} />}>
      {(id) => (
        <ProviderIcon id={id} width={dimension()} height={dimension()} class={`shrink-0 ${props.class ?? ""}`.trim()} />
      )}
    </Show>
  )
}
