import { createSignal, type Accessor } from "solid-js"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import type { WebuiExtensionLoader } from "@/utils/enterprise-loader"

export type WebuiExtensionState = {
  readonly extension: Accessor<WebuiEnterpriseExtension | null>
  readonly settled: Accessor<boolean>
}

export function createWebuiExtensionState(load: WebuiExtensionLoader): WebuiExtensionState {
  const [extension, setExtension] = createSignal<WebuiEnterpriseExtension | null>(null)
  const [settled, setSettled] = createSignal(false)
  const settle = (loaded: WebuiEnterpriseExtension | null): void => {
    setExtension(() => loaded)
    setSettled(true)
  }
  void load().then(settle, () => settle(null))
  return { extension, settled }
}
