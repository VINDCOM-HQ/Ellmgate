<script lang="ts">
  import ModelConfiguration from "../ModelConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <ModelConfiguration modelId={page.params.id} />
{/key}
