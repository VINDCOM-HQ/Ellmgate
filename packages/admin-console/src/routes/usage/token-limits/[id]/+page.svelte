<script lang="ts">
  import TokenLimitConfiguration from "../TokenLimitConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <TokenLimitConfiguration limitId={page.params.id} />
{/key}
