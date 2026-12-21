<script lang="ts">
  import DepartmentConfiguration from "../DepartmentConfiguration.svelte"
  import { page } from "$app/state"
</script>
{#key page.url.pathname}
  <DepartmentConfiguration />
{/key}
