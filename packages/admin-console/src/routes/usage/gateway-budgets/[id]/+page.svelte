<script lang="ts">
  import GatewayBudgetConfiguration from "../GatewayBudgetConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <GatewayBudgetConfiguration policyId={page.params.id} />
{/key}
