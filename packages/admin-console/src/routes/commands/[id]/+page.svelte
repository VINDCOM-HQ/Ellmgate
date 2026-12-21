<script lang="ts">
  import CommandConfiguration from "../CommandConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <CommandConfiguration resourceId={page.params.id} />
{/key}
