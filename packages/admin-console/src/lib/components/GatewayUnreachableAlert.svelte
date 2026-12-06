<script lang="ts">
  import { AlertTriangle, ExternalLink } from "@lucide/svelte"
  import { GATEWAY_SETUP_DOCS_URL } from "#lib/gateway-reachability.ts"
</script>

<div class="alert alert-warning" role="status" data-testid="gateway-unreachable-notice">
  <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
  <div class="space-y-1">
    <p class="font-medium">The console cannot reach the gateway.</p>
    <p>
      Agents, the WebUI and the console assistant send their model requests through the gateway. Check that the
      gateway is running, that its <code>GATEWAY_CONFIG_TRUST_ANCHOR</code> holds this console's config-signing pin,
      and that the console's <code>GATEWAY_URL</code>, the address users' devices reach the gateway on, is also
      reachable from the console host.
    </p>
    <a
      href={GATEWAY_SETUP_DOCS_URL}
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex items-center gap-1 font-medium underline"
    >
      How to set up the gateway
      <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
    </a>
  </div>
</div>
