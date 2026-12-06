import { onCleanup, onMount } from "solid-js"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { clientEventReporter } from "@/utils/client-event-reporter"
import { createClientEventsSender } from "@/utils/client-events-sender"

export function ClientEventsReporting() {
  const enterprise = useEnterpriseConfig()

  onMount(() => {
    if (!enterprise) return
    const release = clientEventReporter.attach(createClientEventsSender(enterprise))
    onCleanup(release)
  })

  return null
}
