<script lang="ts">
  import UsersView from "../UsersView.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <UsersView resourceId={page.params.id} />
{/key}
