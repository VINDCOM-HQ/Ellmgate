<script lang="ts">
  import Configuration from "../Configuration.svelte"
  import { page } from "$app/state"
</script>

{#key page.url.pathname}
  <Configuration editorId="new" />
{/key}
