<script lang="ts">
  import GatewayBudgetConfiguration from "../GatewayBudgetConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <GatewayBudgetConfiguration integrationKeyId={page.url.searchParams.get("integrationKeyId")} />
{/key}
