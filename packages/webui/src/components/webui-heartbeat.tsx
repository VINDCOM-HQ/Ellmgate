import { onMount, onCleanup, type ParentProps } from "solid-js"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { createWebuiHeartbeatRunner } from "@/utils/webui-heartbeat"
import packageJson from "../../package.json"

export function WebuiHeartbeat(props: ParentProps) {
  const enterprise = useEnterpriseConfig()

  onMount(() => {
    const cfg = enterprise
    if (!cfg) return

    const runner = createWebuiHeartbeatRunner({
      adminConsoleUrl: cfg.state.adminConsoleUrl,
      origin: window.location.origin,
      agentVersion: packageJson.version,
      getBearerToken: () => bearerFor(cfg.state.tokens),
    })

    runner.start()
    onCleanup(() => runner.stop())
  })

  return <>{props.children}</>
}
