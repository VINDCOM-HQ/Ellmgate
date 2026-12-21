<script lang="ts">
  import RoleConfiguration from "../RoleConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <RoleConfiguration resourceId={page.params.id} />
{/key}
