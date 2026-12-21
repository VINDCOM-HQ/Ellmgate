<script lang="ts">
  import PersonaConfiguration from "../PersonaConfiguration.svelte"
  import { page } from "$app/state"
  let { data } = $props()
</script>
{#key page.url.pathname}
  <PersonaConfiguration enterpriseToolCategories={data.enterpriseToolCategories} options={data.options} />
{/key}
