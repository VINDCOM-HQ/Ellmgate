<script lang="ts">
  import IntegrationKeyConfiguration from "#lib/components/integration-access-keys/IntegrationKeyConfiguration.svelte"
  import { page } from "$app/state"
  let { data } = $props()
</script>
{#key page.url.pathname}
  <IntegrationKeyConfiguration {data} keyId={page.params.id} />
{/key}
