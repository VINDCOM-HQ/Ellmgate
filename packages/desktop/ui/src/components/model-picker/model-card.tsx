import { Show, type Component } from "solid-js"
import { useLocale } from "@/context/locale/locale"
import { acceptedInputs, supportsReasoning, vendorOf, type DescribedModel } from "@/components/model-picker/describe"

export const ModelCard: Component<{ model: DescribedModel; latest?: boolean }> = (props) => {
  const i18n = useLocale()

  const vendor = () => {
    const key = vendorOf(props.model)
    return key ? i18n.t(`models.vendor.${key}`) : props.model.provider.name
  }

  const heading = () => {
    const suffix = props.latest ? ` (${i18n.t("models.badge.newest")})` : ""
    return `${vendor()} ${props.model.name}${suffix}`
  }

  const inputSummary = () => {
    const inputs = acceptedInputs(props.model)
    if (inputs.length === 0) return undefined
    return inputs.map((kind) => i18n.t(`models.accepts.${kind}`)).join(", ")
  }

  const reasoningLine = () => i18n.t(supportsReasoning(props.model) ? "models.info.thinks" : "models.info.noThinking")

  return (
    <div class="flex flex-col gap-1 py-1">
      <div class="type-label">{heading()}</div>
      <div class="flex flex-col gap-1 type-body-sm text-inverse-foreground">
        <Show when={inputSummary()}>
          {(inputs) => <div>{i18n.t("models.info.accepts", { inputs: inputs() })}</div>}
        </Show>
        <div>{reasoningLine()}</div>
        <div>{i18n.t("models.info.window", { limit: props.model.limits.contextTokens.toLocaleString() })}</div>
      </div>
    </div>
  )
}
